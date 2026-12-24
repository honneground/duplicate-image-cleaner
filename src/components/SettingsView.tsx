import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  deleteAndroidUpdateFile,
  downloadAndroidUpdate,
  installAndroidApk,
  openAndroidInstallSettings,
  type AndroidUpdateProgress,
} from "../androidBridge.ts";
import {
  AppMark,
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  FolderOpenIcon,
  HelpIcon,
  TuneIcon,
} from "./Icons.tsx";
import { KeepRuleModal } from "./KeepRuleModal.tsx";
import { Modal } from "./Modal.tsx";
import { SegmentedControl } from "./SegmentedControl.tsx";
import { Switch } from "./Switch.tsx";
import { formatKeepRuleSummary } from "../rules.ts";
import { DEFAULT_SETTINGS, FORMAT_GROUPS, type AppSettings, type CleanupMode, type ScanMode } from "../settings.ts";
import { getSwatchDisplayColor, SEED_PRESETS, type ThemeMode } from "../theme.ts";
import { formatBytes, formatPath } from "../types.ts";
import {
  checkForUpdates,
  expectedAndroidAssetName,
  RELEASES_URL,
  REPO_URL,
  type UpdateCheckResult,
} from "../updates.ts";

type UpdateInstallResult = {
  status: string;
  message: string;
  file_path: string | null;
  command: string | null;
};

type SettingsViewProps = {
  appVersion: string;
  os: string;
  arch?: string;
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
  onCopyText?: (text: string) => Promise<boolean>;
  onInstallSelf: () => Promise<string>;
  onInstallPwa?: () => Promise<void>;
};

type FormatDetail = {
  id: string;
  label: string;
  extensions: string;
  description: string;
};

const FORMAT_DETAILS: FormatDetail[] = [
  {
    id: "jpg",
    label: "JPG",
    extensions: ".jpg, .jpeg, .jpe, .jfif",
    description: "Standard photos; EXIF orientation is applied in Standard mode.",
  },
  {
    id: "png",
    label: "PNG",
    extensions: ".png, .apng",
    description: "8-bit/16-bit PNG and 8-bit animated APNG (16-bit APNG is skipped).",
  },
  {
    id: "gif",
    label: "GIF",
    extensions: ".gif",
    description: "Static and animated images; Standard mode compares every frame.",
  },
  {
    id: "webp",
    label: "WebP",
    extensions: ".webp",
    description: "Static and animated WebP images.",
  },
  {
    id: "bmp",
    label: "BMP",
    extensions: ".bmp",
    description: "Uncompressed and standard bitmap images.",
  },
  {
    id: "tiff",
    label: "TIFF",
    extensions: ".tif, .tiff",
    description: "Standard TIFF images.",
  },
  {
    id: "avif",
    label: "AVIF",
    extensions: ".avif",
    description: "Still and animated AVIF images (decoded in pure Rust on native apps).",
  },
  {
    id: "heic",
    label: "HEIC",
    extensions: ".heic, .heif, .hif",
    description:
      "Still and sequence HEIC/HEIF photos (pure Rust on native apps; Fast mode in browsers without native HEIC decoding).",
  },
];

export function SettingsView({
  appVersion,
  os,
  arch,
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
  onCopyText,
  onInstallSelf,
  onInstallPwa,
}: SettingsViewProps) {
  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [formatsHelpOpen, setFormatsHelpOpen] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [updatingApp, setUpdatingApp] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<AndroidUpdateProgress>({
    phase: "",
    done: 0,
    total: 0,
  });
  const [updateInstallError, setUpdateInstallError] = useState<string | null>(null);
  const [updateInstallResult, setUpdateInstallResult] = useState<UpdateInstallResult | null>(null);
  const [verifiedApkPath, setVerifiedApkPath] = useState<string | null>(null);
  const [needsInstallPerm, setNeedsInstallPerm] = useState(false);
  const [copiedCommand, setCopiedCommand] = useState(false);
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
    setUpdateInstallError(null);
    setUpdateInstallResult(null);
    setVerifiedApkPath(null);
    setNeedsInstallPerm(false);
    setCopiedCommand(false);
    const result = await checkForUpdates(appVersion);
    setUpdateResult(result);
    setCheckingUpdate(false);
    if (result.status === "available") {
      setUpdateModalOpen(true);
    }
  }

  function launchVerifiedApk(apkPath: string) {
    const res = installAndroidApk(apkPath);
    if (res === "started") {
      setNeedsInstallPerm(false);
      setUpdateInstallError(null);
      setUpdateInstallResult({
        status: "launched_installer",
        message: "Verified APK opened in the Android installer.",
        file_path: apkPath,
        command: null,
      });
    } else if (res === "needs_permission") {
      setNeedsInstallPerm(true);
      setUpdateInstallError(null);
    } else {
      setUpdateInstallError(res.replace(/^error:/, "") || "Could not launch APK installer.");
    }
  }

  async function handleDownloadAndUpdate() {
    if (updatingApp || updateResult?.status !== "available") return;
    setUpdatingApp(true);
    setUpdateInstallError(null);
    setUpdateInstallResult(null);
    setNeedsInstallPerm(false);
    setCopiedCommand(false);
    setUpdateProgress({ phase: "Preparing update", done: 0, total: 0 });

    if (os === "android") {
      const assetName = expectedAndroidAssetName(updateResult.tag, arch);
      if (!assetName) {
        setUpdatingApp(false);
        setUpdateInstallError("No compatible Android APK found for this device architecture.");
        return;
      }
      try {
        const downloaded = await downloadAndroidUpdate(
          updateResult.tag,
          assetName,
          setUpdateProgress
        );
        if (!downloaded.ok) {
          setUpdateInstallError(downloaded.error || "Could not download update.");
          return;
        }
        setUpdateProgress({ phase: "Verifying signature", done: 0, total: 0 });
        try {
          await invoke("verify_downloaded_update", {
            filePath: downloaded.filePath,
            sumsText: downloaded.sumsText,
            sigB64: downloaded.sigB64,
            assetName,
          });
        } catch (err) {
          deleteAndroidUpdateFile(downloaded.filePath);
          setUpdateInstallError(String(err));
          return;
        }
        setVerifiedApkPath(downloaded.filePath);
        launchVerifiedApk(downloaded.filePath);
      } finally {
        setUpdatingApp(false);
      }
      return;
    }

    const pollTimer = window.setInterval(() => {
      invoke<AndroidUpdateProgress>("get_update_progress")
        .then(setUpdateProgress)
        .catch(() => {});
    }, 150);

    try {
      const result = await invoke<UpdateInstallResult>("start_desktop_update", {
        tag: updateResult.tag,
      });
      setUpdateInstallResult(result);
    } catch (err) {
      setUpdateInstallError(String(err));
    } finally {
      window.clearInterval(pollTimer);
      setUpdatingApp(false);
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
            <div className="setting-label-cluster">
              <span className="setting-title">Formats</span>
              <button
                type="button"
                className="m3-icon-btn setting-help-btn"
                aria-label="About supported image formats"
                title="Supported formats"
                onClick={() => setFormatsHelpOpen(true)}
              >
                <HelpIcon className="btn-glyph" />
              </button>
            </div>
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

          <div className="setting-row is-inline-action">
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
              <div className="setting-row setting-subrow is-inline-action">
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

          <div className="setting-row is-inline-action">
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
            <div className="setting-row is-inline-action">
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
            <div className="setting-row is-inline-action">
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

          <div className="setting-row is-inline-action">
            <div className="setting-copy">
              <span className="setting-title">GitHub</span>
              <span className="setting-sub">honneground/duplicate-image-cleaner</span>
            </div>
            <button
              type="button"
              className="m3-btn m3-btn-outlined"
              onClick={() => onOpenUrl(REPO_URL)}
            >
              <ExternalLinkIcon className="btn-glyph" />
              Open
            </button>
          </div>
        </section>
      </div>

      {!isWeb && updateModalOpen && updateResult?.status === "available" && (
        <Modal
          ariaLabel="Update available"
          onClose={() => {
            if (!updatingApp) setUpdateModalOpen(false);
          }}
        >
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

          {updatingApp && (
            <div className="update-progress-box" role="status">
              <div className="update-progress-meta tabular">
                <span>{updateProgress.phase || "Downloading update"}</span>
                {updateProgress.total > 0 && (
                  <span>
                    {formatBytes(updateProgress.done)} / {formatBytes(updateProgress.total)}
                  </span>
                )}
              </div>
              <div className="m3-linear-track">
                <div
                  className={`m3-linear-bar ${updateProgress.total > 0 ? "" : "is-indeterminate"}`}
                  style={
                    updateProgress.total > 0
                      ? {
                          width: `${Math.min(100, (updateProgress.done / updateProgress.total) * 100)}%`,
                        }
                      : undefined
                  }
                />
              </div>
            </div>
          )}

          {updateInstallError && <p className="danger-note">{updateInstallError}</p>}

          {needsInstallPerm && verifiedApkPath && (
            <div className="update-status-box">
              <p className="muted-sm">
                Update verified. Allow installing unknown apps for Duplicate Image Cleaner, then tap Install now.
              </p>
            </div>
          )}

          {updateInstallResult && (
            <div className="update-status-box">
              <p className="muted-sm">{updateInstallResult.message}</p>
              {updateInstallResult.command && (
                <div className="update-cmd-row">
                  <code className="update-cmd-code">{updateInstallResult.command}</code>
                  {onCopyText && (
                    <button
                      type="button"
                      className="m3-btn m3-btn-tonal"
                      onClick={() => {
                        void onCopyText(updateInstallResult.command!).then((ok) => {
                          if (ok) setCopiedCommand(true);
                        });
                      }}
                    >
                      {copiedCommand ? <CheckIcon className="btn-glyph" /> : <CopyIcon className="btn-glyph" />}
                      {copiedCommand ? "Copied" : "Copy"}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="dialog-actions">
            <button
              type="button"
              className="m3-btn m3-btn-text"
              disabled={updatingApp}
              onClick={() => setUpdateModalOpen(false)}
            >
              {updateInstallResult ? "Close" : "Later"}
            </button>
            <button
              type="button"
              className="m3-btn m3-btn-outlined"
              disabled={updatingApp}
              onClick={() => onOpenUrl(updateResult.url)}
            >
              <ExternalLinkIcon className="btn-glyph" />
              Open release
            </button>
            {needsInstallPerm && verifiedApkPath ? (
              <>
                <button
                  type="button"
                  className="m3-btn m3-btn-tonal"
                  onClick={() => openAndroidInstallSettings()}
                >
                  Allow installs
                </button>
                <button
                  type="button"
                  className="m3-btn m3-btn-filled"
                  onClick={() => launchVerifiedApk(verifiedApkPath)}
                >
                  Install now
                </button>
              </>
            ) : !updateInstallResult ? (
              <button
                type="button"
                className="m3-btn m3-btn-filled"
                disabled={updatingApp}
                onClick={() => void handleDownloadAndUpdate()}
              >
                {updatingApp ? "Updating…" : "Download & update"}
              </button>
            ) : null}
          </div>
        </Modal>
      )}

      {formatsHelpOpen && (
        <Modal ariaLabel="Supported formats" onClose={() => setFormatsHelpOpen(false)}>
          <h2 className="dialog-title">Supported formats</h2>
          <div className="compare-help-list">
            {FORMAT_DETAILS.map((fmt) => (
              <div key={fmt.id} className="compare-help-item">
                <div className="format-help-row">
                  <span className="m3-tag">{fmt.label}</span>
                  <code className="format-ext-list">{fmt.extensions}</code>
                </div>
                <p>{fmt.description}</p>
              </div>
            ))}
          </div>
          <p className="muted-sm">
            Standard mode compares oriented decoded pixels across formats (skipping images over 512 MiB decoded, or 256 MiB in web browsers). Fast mode matches identical file bytes.
          </p>
          <div className="dialog-actions">
            <button
              type="button"
              className="m3-btn m3-btn-filled"
              onClick={() => setFormatsHelpOpen(false)}
            >
              Got it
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
