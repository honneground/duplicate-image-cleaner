import { useState } from "react";
import { AppMark, CheckIcon, ExternalLinkIcon, FolderOpenIcon, TuneIcon } from "./Icons.tsx";
import { KeepRuleModal } from "./KeepRuleModal.tsx";
import { Modal } from "./Modal.tsx";
import { SegmentedControl } from "./SegmentedControl.tsx";
import { Switch } from "./Switch.tsx";
import { formatKeepRuleSummary } from "../rules.ts";
import { DEFAULT_SETTINGS, FORMAT_GROUPS, type AppSettings, type CleanupMode, type ScanMode } from "../settings.ts";
import { getSwatchDisplayColor, SEED_PRESETS, type ThemeMode } from "../theme.ts";
import { formatPath } from "../types.ts";
import { checkForUpdates, RELEASES_URL, REPO_URL, type UpdateCheckResult } from "../updates.ts";

type SettingsViewProps = {
  appVersion: string;
  os: string;
  isWeb?: boolean;
  canSelfInstall: boolean;
  canInstallPwa?: boolean;
  settings: AppSettings;
  isDark: boolean;
  isAndroidScoped: boolean;
  supportsTrash: boolean;
  supportsFolderMove: boolean;
  supportsPruneEmpty: boolean;
  onChange: (next: AppSettings) => void;
  onPickDestination: () => void;
  onOpenUrl: (url: string) => void;
  onInstallSelf: () => Promise<string>;
  onInstallPwa?: () => Promise<void>;
};

export function SettingsView({
  appVersion,
  os,
  isWeb = false,
  canSelfInstall,
  canInstallPwa = false,
  settings,
  isDark,
  isAndroidScoped,
  supportsTrash,
  supportsFolderMove,
  supportsPruneEmpty,
  onChange,
  onPickDestination,
  onOpenUrl,
  onInstallSelf,
  onInstallPwa,
}: SettingsViewProps) {
  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [installingSelf, setInstallingSelf] = useState(false);
  const [installedPath, setInstalledPath] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);

  async function handleInstallClick() {
    if (installingSelf) return;
    setInstallingSelf(true);
    setInstallError(null);
    try {
      const location = await onInstallSelf();
      setInstalledPath(location);
    } catch (err) {
      setInstallError(String(err));
    } finally {
      setInstallingSelf(false);
    }
  }

  async function handleCheckUpdates() {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    setUpdateResult(null);
    const result = await checkForUpdates(appVersion);
    setUpdateResult(result);
    setCheckingUpdate(false);
    if (result.status === "available") {
      setUpdateModalOpen(true);
    }
  }

  function update<K extends keyof AppSettings>(key: K, value: AppSettings[K]) {
    onChange({ ...settings, [key]: value });
  }

  function toggleFormat(id: string) {
    const exists = settings.enabledFormats.includes(id);
    if (exists && settings.enabledFormats.length === 1) return;
    const next = exists
      ? settings.enabledFormats.filter((x) => x !== id)
      : [...settings.enabledFormats, id];
    update("enabledFormats", next);
  }

  return (
    <div className="view">
      <header className="view-header">
        <h1 className="view-title">Settings</h1>
        <button
          type="button"
          className="m3-btn m3-btn-text"
          onClick={() => onChange({ ...DEFAULT_SETTINGS })}
        >
          Reset
        </button>
      </header>

      <div className="settings-scroll">
        <section className="settings-group">
          <h2 className="settings-heading">Appearance</h2>

          <div className="setting-row">
            <span className="setting-title">Theme</span>
            <SegmentedControl
              ariaLabel="Theme mode"
              value={settings.themeMode}
              onChange={(mode) => update("themeMode", mode as ThemeMode)}
              options={[
                { label: "Light", value: "light" },
                { label: "System", value: "system" },
                { label: "Dark", value: "dark" },
              ]}
            />
          </div>

          <div className="setting-row">
            <span className="setting-title">Accent</span>
            <div className="swatch-row" role="radiogroup" aria-label="Accent color">
              {SEED_PRESETS.map((preset) => {
                const selected = settings.seedColor.toLowerCase() === preset.hex.toLowerCase();
                const swatch = getSwatchDisplayColor(preset.hex, isDark);
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-label={preset.label}
                    title={preset.label}
                    className={`swatch ${selected ? "is-selected" : ""}`}
                    style={{ background: swatch.fill }}
                    onClick={() => update("seedColor", preset.hex)}
                  >
                    {selected && (
                      <CheckIcon className="swatch-check" style={{ color: swatch.check }} />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        <section className="settings-group">
          <h2 className="settings-heading">Scanning</h2>

          <div className="setting-row is-wrap">
            <div className="setting-copy">
              <span className="setting-title">Scan mode</span>
              <span className="setting-sub is-wrap">
                {settings.scanMode === "fast"
                  ? isWeb
                    ? "Exact file · Matches identical bytes via file size and SHA-256"
                    : "Exact file · Matches identical bytes via file size and BLAKE3"
                  : "Exact pixels · Matches identical images across formats and metadata"}
              </span>
            </div>
            <SegmentedControl
              ariaLabel="Scan mode"
              value={settings.scanMode}
              onChange={(mode) => update("scanMode", mode as ScanMode)}
              options={[
                { label: "Standard", value: "standard" },
                { label: "Fast", value: "fast" },
              ]}
            />
          </div>

          <div className="setting-row">
            <span className="setting-title">Include subfolders</span>
            <Switch
              checked={settings.includeSubfolders}
              ariaLabel="Include subfolders"
              onChange={(val) => update("includeSubfolders", val)}
            />
          </div>

          <div className="setting-row">
            <span className="setting-title">Include hidden files</span>
            <Switch
              checked={settings.includeHidden}
              ariaLabel="Include hidden files"
              onChange={(val) => update("includeHidden", val)}
            />
          </div>

          <div className="setting-row is-wrap">
            <span className="setting-title">Formats</span>
            <div className="filter-chips" role="group" aria-label="Enabled formats">
              {FORMAT_GROUPS.map((group) => {
                const active = settings.enabledFormats.includes(group.id);
                return (
                  <button
                    key={group.id}
                    type="button"
                    className={`m3-filter-chip ${active ? "is-selected" : ""}`}
                    aria-pressed={active}
                    onClick={() => toggleFormat(group.id)}
                  >
                    {active && <CheckIcon className="chip-glyph" />}
                    {group.label}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        <section className="settings-group">
          <h2 className="settings-heading">Cleanup</h2>

          <div className="setting-row is-wrap">
            <span className="setting-title">Default keep rule</span>
            <button
              type="button"
              className="m3-select-trigger keep-rule-trigger"
              aria-label="Edit default keep rule"
              onClick={() => setRuleModalOpen(true)}
            >
              <TuneIcon className="btn-glyph" />
              <span className="m3-select-label">
                {formatKeepRuleSummary(settings.defaultKeepRule)}
              </span>
            </button>
          </div>

          {(() => {
            const actionOptions = [
              ...(supportsTrash ? [{ label: "Trash", value: "trash" }] : []),
              ...(supportsFolderMove ? [{ label: "Folder", value: "folder" }] : []),
              { label: "Delete", value: "permanent" },
            ];
            const effectiveMode = actionOptions.some((o) => o.value === settings.defaultCleanupMode)
              ? settings.defaultCleanupMode
              : actionOptions[0].value;
            return (
              <div className="setting-row is-wrap">
                <span className="setting-title">Cleanup action</span>
                {actionOptions.length > 1 ? (
                  <SegmentedControl
                    ariaLabel="Default cleanup action"
                    value={effectiveMode}
                    onChange={(mode) => update("defaultCleanupMode", mode as CleanupMode)}
                    options={actionOptions}
                  />
                ) : (
                  <span className="muted-sm">
                    {isWeb ? "Read-only in this browser" : "Delete permanently"}
                  </span>
                )}
              </div>
            );
          })()}

          {isAndroidScoped && (
            <div className="setting-row is-toggle-row">
              <div className="setting-copy">
                <span className="setting-title">Move to any folder (SAF)</span>
                <span className="setting-sub is-wrap">
                  Allow moving outside Pictures/ and DCIM/ via Android folder picker
                </span>
              </div>
              <Switch
                checked={settings.androidUseSafMove}
                ariaLabel="Move to any folder using Android SAF"
                onChange={(val) => update("androidUseSafMove", val)}
              />
            </div>
          )}

          {supportsFolderMove &&
            (settings.defaultCleanupMode === "folder" ||
              (!supportsTrash && settings.defaultCleanupMode === "trash")) && (() => {
            const usingSaf = isAndroidScoped && settings.androidUseSafMove;
            const currentLabel = usingSaf
              ? settings.androidSafTreeLabel || "No folder selected"
              : settings.defaultDestination
                ? formatPath(settings.defaultDestination)
                : "No folder selected";
            return (
              <div className="setting-row setting-subrow is-wrap">
                <div className="setting-copy">
                  <span
                    className="setting-sub is-wrap"
                    title={currentLabel !== "No folder selected" ? currentLabel : undefined}
                  >
                    {currentLabel}
                  </span>
                  {isWeb && !settings.defaultDestination && (
                    <span className="setting-sub is-wrap">
                      Pick a separate folder (e.g. Duplicates); remembered for future sessions
                    </span>
                  )}
                  {isAndroidScoped && !usingSaf && (
                    <span className="setting-sub is-wrap">Must be under Pictures/ or DCIM/</span>
                  )}
                </div>
                <button type="button" className="m3-btn m3-btn-outlined" onClick={onPickDestination}>
                  <FolderOpenIcon className="btn-glyph" />
                  Choose folder…
                </button>
              </div>
            );
          })()}

          {supportsPruneEmpty && (
            <div className="setting-row">
              <span className="setting-title">Remove empty subfolders</span>
              <Switch
                checked={settings.defaultPruneEmpty}
                ariaLabel="Remove empty subfolders by default"
                onChange={(val) => update("defaultPruneEmpty", val)}
              />
            </div>
          )}
        </section>

        <section className="settings-group">
          <h2 className="settings-heading">About</h2>

          <div className="setting-row is-wrap">
            <div className="about-brand">
              <AppMark className="about-app-icon" />
              <div className="setting-copy">
                <span className="setting-title">Duplicate Image Cleaner</span>
                <span className="setting-sub is-wrap tabular">Version {appVersion}</span>
              </div>
            </div>
            {!isWeb &&
              (updateResult?.status === "up_to_date" ? (
                <span className="m3-tag update-status-pill" role="status">
                  <CheckIcon className="tag-glyph" />
                  Up to date
                </span>
              ) : updateResult?.status === "available" ? (
                <button
                  type="button"
                  className="m3-btn m3-btn-filled"
                  onClick={() => setUpdateModalOpen(true)}
                >
                  v{updateResult.latestVersion} available
                </button>
              ) : (
                <button
                  type="button"
                  className="m3-btn m3-btn-tonal"
                  disabled={checkingUpdate}
                  onClick={() => void handleCheckUpdates()}
                >
                  {checkingUpdate
                    ? "Checking…"
                    : updateResult?.status === "error"
                      ? "Try again"
                      : "Check for updates"}
                </button>
              ))}
          </div>

          {!isWeb && updateResult?.status === "error" && (
            <div className="setting-row setting-subrow is-wrap update-error-row">
              <p className="danger-note update-error-note">{updateResult.message}</p>
              <button
                type="button"
                className="m3-btn m3-btn-outlined"
                onClick={() => onOpenUrl(RELEASES_URL)}
              >
                <ExternalLinkIcon className="btn-glyph" />
                Open Releases
              </button>
            </div>
          )}

          {canInstallPwa && onInstallPwa && (
            <div className="setting-row is-wrap">
              <div className="setting-copy">
                <span className="setting-title">Install web app</span>
                <span className="setting-sub is-wrap">
                  Add Duplicate Image Cleaner to your apps for offline use
                </span>
              </div>
              <button
                type="button"
                className="m3-btn m3-btn-outlined"
                onClick={() => void onInstallPwa()}
              >
                Install
              </button>
            </div>
          )}

          {(canSelfInstall || installedPath) && (
            <div className="setting-row is-wrap">
              <div className="setting-copy">
                <span className="setting-title">
                  {os === "linux" ? "Install to Applications" : "Install to this PC"}
                </span>
                <span className="setting-sub is-wrap">
                  {installedPath
                    ? `Installed to ${installedPath}`
                    : os === "linux"
                      ? "Copy this AppImage to ~/.local/bin and add an app launcher entry"
                      : "Install per-user with a Start Menu shortcut and Uninstall entry"}
                </span>
              </div>
              {installedPath ? (
                <span className="m3-tag">Installed</span>
              ) : (
                <button
                  type="button"
                  className="m3-btn m3-btn-outlined"
                  disabled={installingSelf}
                  onClick={() => void handleInstallClick()}
                >
                  {installingSelf
                    ? "Installing…"
                    : os === "linux"
                      ? "Install"
                      : "Install to this PC"}
                </button>
              )}
            </div>
          )}

          {installError && (
            <div className="setting-row setting-subrow is-wrap">
              <p className="danger-note update-error-note">{installError}</p>
            </div>
          )}

          <div className="setting-row is-wrap">
            <div className="setting-copy">
              <span className="setting-title">GitHub</span>
              <span className="setting-sub">honneground/duplicate-image-cleaner</span>
            </div>
            <button
              type="button"
              className="m3-btn m3-btn-text"
              onClick={() => onOpenUrl(REPO_URL)}
            >
              <ExternalLinkIcon className="btn-glyph" />
              Open
            </button>
          </div>
        </section>
      </div>

      {!isWeb && updateModalOpen && updateResult?.status === "available" && (
        <Modal ariaLabel="Update available" onClose={() => setUpdateModalOpen(false)}>
          <h2 className="dialog-title">Update available</h2>
          <p className="dialog-sub tabular">
            v{updateResult.currentVersion} → v{updateResult.latestVersion}
            {updateResult.publishedAt
              ? ` · ${new Date(updateResult.publishedAt).toLocaleDateString("en-US", {
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                })}`
              : ""}
          </p>
          {updateResult.notes && <pre className="update-notes">{updateResult.notes}</pre>}
          <div className="dialog-actions">
            <button
              type="button"
              className="m3-btn m3-btn-text"
              onClick={() => setUpdateModalOpen(false)}
            >
              Later
            </button>
            <button
              type="button"
              className="m3-btn m3-btn-filled"
              onClick={() => {
                setUpdateModalOpen(false);
                onOpenUrl(updateResult.url);
              }}
            >
              <ExternalLinkIcon className="btn-glyph" />
              Open release
            </button>
          </div>
        </Modal>
      )}

      {ruleModalOpen && (
        <KeepRuleModal
          title="Default keep rule"
          applyLabel="Save"
          value={settings.defaultKeepRule}
          onClose={() => setRuleModalOpen(false)}
          onApply={(next) => {
            setRuleModalOpen(false);
            update("defaultKeepRule", next);
          }}
        />
      )}
    </div>
  );
}
