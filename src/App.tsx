import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { ActivityView } from "./components/ActivityView.tsx";
import { FolderBrowserModal } from "./components/FolderBrowserModal.tsx";
import { FolderOpenIcon } from "./components/Icons.tsx";
import { Modal } from "./components/Modal.tsx";
import { NavRail, type NavDestination } from "./components/NavRail.tsx";
import { ResultsView } from "./components/ResultsView.tsx";
import { ScanView } from "./components/ScanView.tsx";
import { SegmentedControl } from "./components/SegmentedControl.tsx";
import { SettingsView } from "./components/SettingsView.tsx";
import { Switch } from "./components/Switch.tsx";
import { byName, pick, type Photo } from "./rules.ts";
import {
  expandEnabledExtensions,
  loadSettings,
  saveSettings,
  type AppSettings,
  type CleanupMode,
} from "./settings.ts";
import { applyMaterialTheme } from "./theme.ts";
import {
  DEFAULT_PLATFORM_INFO,
  formatBytes,
  formatPath,
  type PlatformInfo,
  type ProgressSnapshot,
  type RootFolder,
  type ScanReport,
} from "./types.ts";

type HistoryEntry = {
  ids: Set<number>;
  rule: number;
};

type BrowserRequest = {
  title: string;
  onSelect: (path: string) => void;
};

export function App() {
  const [platform, setPlatform] = useState<PlatformInfo>(DEFAULT_PLATFORM_INFO);
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [nav, setNav] = useState<NavDestination>("scan");

  const [roots, setRoots] = useState<RootFolder[]>([]);
  const [compare, setCompare] = useState(false);
  const [groups, setGroups] = useState<Photo[][] | null>(null);
  const [errors, setErrors] = useState<string[]>([]);

  const [search, setSearch] = useState("");
  const [sort, setSort] = useState(0);
  const [rule, setRule] = useState(() => loadSettings().defaultRule);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [activePhoto, setActivePhoto] = useState<Photo>();
  const [preview, setPreview] = useState("");

  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ProgressSnapshot>({ phase: "", done: 0, total: 0 });
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<number | undefined>(undefined);

  const [confirmState, setConfirmState] = useState<{
    mode: CleanupMode;
    folder: string | null;
  } | null>(null);
  const [pruneEmpty, setPruneEmpty] = useState(false);
  const [browserReq, setBrowserReq] = useState<BrowserRequest | null>(null);
  const [storageGranted, setStorageGranted] = useState(() =>
    typeof window !== "undefined" ? (window.AndroidSystemBars?.hasStorageAccess?.() ?? true) : true
  );

  const syncStoragePermission = useCallback(() => {
    const check = window.AndroidSystemBars?.hasStorageAccess;
    if (check) {
      setStorageGranted(Boolean(check()));
    }
  }, []);

  const requestStorageAccess = useCallback(() => {
    window.AndroidSystemBars?.requestStorageAccess?.();
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPermEvent = (e: Event) => {
      const detail = (e as CustomEvent<{ granted?: boolean }>).detail;
      if (typeof detail?.granted === "boolean") {
        setStorageGranted(detail.granted);
      } else {
        syncStoragePermission();
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") syncStoragePermission();
    };
    window.addEventListener("android-storage-permission", onPermEvent);
    window.addEventListener("focus", syncStoragePermission);
    document.addEventListener("visibilitychange", onVisible);
    syncStoragePermission();
    return () => {
      window.removeEventListener("android-storage-permission", onPermEvent);
      window.removeEventListener("focus", syncStoragePermission);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [syncStoragePermission]);

  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
    invoke<PlatformInfo>("get_platform_info")
      .then(setPlatform)
      .catch(() => {});
  }, []);

  // Apply official Material 3 Expressive 2025 HCT palette, sync native title bar, and track system scheme.
  useEffect(() => {
    applyMaterialTheme(settings.seedColor, settings.themeMode);
    saveSettings(settings);
    if ("__TAURI_INTERNALS__" in window && !platform.is_mobile) {
      invoke("set_window_theme", { mode: settings.themeMode }).catch(() => {});
    }
    if (settings.themeMode !== "system") return;

    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const listener = () => applyMaterialTheme(settings.seedColor, "system");
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, [settings, platform.is_mobile]);

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 4500);
  }, []);

  useEffect(() => () => {
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
  }, []);

  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => {
      invoke<ProgressSnapshot>("get_progress")
        .then(setProgress)
        .catch(() => {});
    }, 180);
    return () => window.clearInterval(timer);
  }, [busy]);

  useEffect(() => {
    setPreview("");
    if (!activePhoto) return;
    let alive = true;
    invoke<string>("get_preview", { id: activePhoto.id })
      .then((url) => {
        if (alive) setPreview(url);
      })
      .catch(() => {
        if (alive) setPreview("error");
      });
    return () => {
      alive = false;
    };
  }, [activePhoto]);

  useEffect(() => {
    if (!groups) return;
    const query = search.trim().toLowerCase();
    const visible = query
      ? groups.filter((g) => g.some((p) => formatPath(p.path).toLowerCase().includes(query)))
      : groups;
    if (!visible.some((g) => g.some((p) => p.id === activePhoto?.id))) {
      setActivePhoto(visible[0]?.[0]);
    }
  }, [groups, search, activePhoto]);

  const addRootPaths = useCallback(
    (paths: string[], protect = false) => {
      // Only Windows paths are case-insensitive; preserve case on Linux, macOS, and Android.
      const normalizeKey = (p: string) => (platform.os === "windows" ? p.toLowerCase() : p);
      setRoots((prev) => {
        const seen = new Set(prev.map((r) => normalizeKey(r.path)));
        const additions: RootFolder[] = [];
        for (const path of paths) {
          const key = normalizeKey(path);
          if (path && !seen.has(key)) {
            seen.add(key);
            additions.push({ path, protected: protect });
          }
        }
        return additions.length > 0 ? [...prev, ...additions] : prev;
      });
    },
    [platform.os]
  );

  async function pickFolder(title: string, onSelect: (path: string) => void): Promise<void> {
    if (platform.supports_native_picker && "__TAURI_INTERNALS__" in window) {
      try {
        const selected = await openDialog({ directory: true, multiple: false, title });
        if (typeof selected === "string" && selected) {
          onSelect(selected);
        }
      } catch (err) {
        showNotice(String(err));
      }
      return;
    }
    setBrowserReq({ title, onSelect });
  }

  function addViaPicker(protect: boolean) {
    const title = protect ? "Add protected library" : compare ? "Add target folder" : "Add folder";
    void pickFolder(title, (path) => addRootPaths([path], protect));
  }

  function shiftRoot(index: number, delta: number) {
    setRoots((prev) => {
      const next = [...prev];
      const target = index + delta;
      if (target < 0 || target >= next.length) return prev;
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  }

  function updateSelection(nextIds: Set<number>, nextRule = rule) {
    setHistory((prev) => [...prev.slice(-11), { ids: checked, rule }]);
    setChecked(nextIds);
    setRule(nextRule);
  }

  function undoSelection() {
    const previous = history.at(-1);
    if (!previous) return;
    setChecked(previous.ids);
    setRule(previous.rule);
    setHistory((prev) => prev.slice(0, -1));
  }

  async function handleScan() {
    if (platform.is_mobile && !storageGranted) {
      showNotice("Grant All files access first to scan photos");
      requestStorageAccess();
      return;
    }
    setBusy(true);
    setProgress({ phase: "Finding images", done: 0, total: 0 });
    try {
      const options = {
        include_subfolders: settings.includeSubfolders,
        extensions: expandEnabledExtensions(settings.enabledFormats),
      };
      const report = await invoke<ScanReport>("start_scan", { roots, options });
      setErrors(report.errors);
      const sorted = report.groups.map((g) => [...g].sort(byName));
      const initialRule = compare ? 0 : settings.defaultRule;
      setSearch("");
      setHistory([]);
      setGroups(sorted);
      setRule(initialRule);
      setChecked(pick(sorted, initialRule));
      setActivePhoto(sorted[0]?.[0]);
      setNav("results");
      showNotice(
        `${report.count} scanned · ${sorted.length} ${sorted.length === 1 ? "group" : "groups"}${
          report.errors.length ? ` · ${report.errors.length} skipped` : ""
        }`
      );
    } catch (err) {
      showNotice(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleCleanup() {
    if (!confirmState) return;
    if (confirmState.mode === "folder" && !confirmState.folder) return;

    const action =
      confirmState.mode === "permanent"
        ? { kind: "permanent" }
        : confirmState.mode === "folder" && confirmState.folder
          ? { kind: "folder", path: confirmState.folder }
          : { kind: "trash" };

    setConfirmState(null);
    setBusy(true);
    setProgress({ phase: "Removing duplicates", done: 0, total: checked.size });
    try {
      const report = await invoke<ScanReport>("run_cleanup", {
        ids: [...checked],
        action,
        pruneEmpty,
      });
      setErrors(report.errors);
      setGroups(null);
      setActivePhoto(undefined);
      setChecked(new Set());
      setHistory([]);
      setNav("scan");
      showNotice(
        `Removed ${report.count} ${report.count === 1 ? "file" : "files"}${
          report.errors.length ? ` · ${report.errors.length} skipped` : ""
        }`
      );
    } catch (err) {
      showNotice(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleOpenFolder(path: string) {
    if (platform.is_mobile && window.AndroidSystemBars?.openFolder) {
      const ok = window.AndroidSystemBars.openFolder(path);
      if (!ok) {
        showNotice("Could not open file manager");
      }
      return;
    }
    try {
      await invoke("open_containing_folder", { path });
    } catch (err) {
      showNotice(String(err));
    }
  }

  const selectedList = useMemo(
    () => (groups ? groups.flat().filter((p) => checked.has(p.id)) : []),
    [groups, checked]
  );
  const selectedBytes = useMemo(
    () => selectedList.reduce((sum, p) => sum + p.size, 0),
    [selectedList]
  );

  const progressText = progress.total
    ? `${progress.phase} · ${progress.done} / ${progress.total}`
    : `${progress.phase} · ${progress.done}`;

  const resolveInitialCleanupMode = (): CleanupMode => {
    if (platform.supports_trash) return settings.defaultCleanupMode;
    if (settings.defaultCleanupMode === "trash") {
      return settings.defaultDestination ? "folder" : "permanent";
    }
    return settings.defaultCleanupMode;
  };

  return (
    <div className="app-frame">
      <NavRail
        active={nav}
        groupCount={groups ? groups.length : null}
        errorCount={errors.length}
        disabled={busy}
        onSelect={setNav}
      />

      <main className="main-canvas">
        <div className="view-host" key={nav}>
          {nav === "scan" && (
            <ScanView
              roots={roots}
              compare={compare}
              isMobile={platform.is_mobile}
              storageGranted={storageGranted}
              busy={busy}
              onModeChange={setCompare}
              onAddPicker={addViaPicker}
              onAddPaths={(paths) => addRootPaths(paths, false)}
              onShift={shiftRoot}
              onRemove={(path) => setRoots((prev) => prev.filter((r) => r.path !== path))}
              onRequestStorageAccess={requestStorageAccess}
              onStartScan={handleScan}
            />
          )}

          {nav === "results" && groups && (
            <ResultsView
              groups={groups}
              compare={compare}
              supportsOpenFolder={platform.supports_open_folder}
              search={search}
              sort={sort}
              rule={rule}
              checked={checked}
              historyLength={history.length}
              activePhoto={activePhoto}
              preview={preview}
              onSearchChange={setSearch}
              onSortChange={setSort}
              onRuleChange={(nextRule) => updateSelection(pick(groups, nextRule), nextRule)}
              onUndo={undoSelection}
              onSelectionChange={updateSelection}
              onSelectPhoto={setActivePhoto}
              onOpenFolder={handleOpenFolder}
              onReviewChanges={() => {
                setPruneEmpty(settings.defaultPruneEmpty);
                setConfirmState({
                  mode: resolveInitialCleanupMode(),
                  folder: settings.defaultDestination,
                });
              }}
            />
          )}

          {nav === "activity" && (
            <ActivityView
              errors={errors}
              onClear={() => setErrors([])}
              onCopy={() => {
                navigator.clipboard?.writeText(errors.join("\n")).then(
                  () => showNotice("Copied log"),
                  () => showNotice("Copy failed")
                );
              }}
            />
          )}

          {nav === "settings" && (
            <SettingsView
              settings={settings}
              supportsTrash={platform.supports_trash}
              onChange={setSettings}
              onPickDestination={() => {
                void pickFolder("Choose quarantine folder", (folder) =>
                  setSettings((prev) => ({ ...prev, defaultDestination: folder }))
                );
              }}
            />
          )}
        </div>

        {busy && (
          <div className="floating-progress" role="status">
            <div className="progress-info">
              <span className="tabular">{progressText}</span>
              <div className="m3-linear-track">
                <div
                  className={`m3-linear-bar ${progress.total > 0 ? "" : "is-indeterminate"}`}
                  style={
                    progress.total > 0
                      ? { width: `${Math.min(100, (progress.done / progress.total) * 100)}%` }
                      : undefined
                  }
                />
              </div>
            </div>
            <button
              type="button"
              className="m3-btn m3-btn-tonal"
              onClick={() => invoke("cancel_operation").catch(() => {})}
            >
              Cancel
            </button>
          </div>
        )}

        {!busy && notice && (
          <div className="m3-snackbar" role="status">
            <span>{notice}</span>
            <button type="button" className="snackbar-dismiss" onClick={() => setNotice(null)}>
              Dismiss
            </button>
          </div>
        )}
      </main>

      {confirmState !== null && (
        <Modal ariaLabel="Confirm removal" onClose={() => setConfirmState(null)}>
          <h2 className="dialog-title">
            Remove {selectedList.length} {selectedList.length === 1 ? "duplicate" : "duplicates"}
          </h2>
          <p className="dialog-sub tabular">{formatBytes(selectedBytes)}</p>

          <ul className="confirm-list">
            {selectedList.map((item) => (
              <li key={item.id}>{formatPath(item.path)}</li>
            ))}
          </ul>

          <div className="dialog-option">
            <span>Action</span>
            <SegmentedControl
              ariaLabel="Cleanup action"
              value={confirmState.mode}
              onChange={(mode) =>
                setConfirmState((prev) => (prev ? { ...prev, mode: mode as CleanupMode } : prev))
              }
              options={
                platform.supports_trash
                  ? [
                      { label: "Trash", value: "trash" },
                      { label: "Delete", value: "permanent" },
                      { label: "Folder", value: "folder" },
                    ]
                  : [
                      { label: "Delete", value: "permanent" },
                      { label: "Folder", value: "folder" },
                    ]
              }
            />
          </div>

          {confirmState.mode === "folder" && (
            <div className="dest-bar">
              <span
                className="dest-value"
                title={confirmState.folder ? formatPath(confirmState.folder) : undefined}
              >
                {confirmState.folder ? formatPath(confirmState.folder) : "No folder selected"}
              </span>
              <button
                type="button"
                className="m3-btn m3-btn-outlined"
                onClick={() => {
                  void pickFolder("Choose quarantine folder", (folder) =>
                    setConfirmState((prev) => (prev ? { ...prev, folder } : prev))
                  );
                }}
              >
                <FolderOpenIcon className="btn-glyph" />
                Choose folder…
              </button>
            </div>
          )}

          {confirmState.mode === "permanent" && (
            <p className="danger-note">Permanent — files cannot be recovered from Trash.</p>
          )}

          <div className="dialog-option">
            <span>Remove empty subfolders</span>
            <Switch
              checked={pruneEmpty}
              ariaLabel="Remove empty subfolders"
              onChange={setPruneEmpty}
            />
          </div>

          <div className="dialog-actions">
            <button
              type="button"
              className="m3-btn m3-btn-text"
              onClick={() => setConfirmState(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className={`m3-btn ${
                confirmState.mode === "permanent" ? "m3-btn-danger" : "m3-btn-filled"
              }`}
              disabled={confirmState.mode === "folder" && !confirmState.folder}
              onClick={handleCleanup}
            >
              {confirmState.mode === "permanent"
                ? "Delete permanently"
                : confirmState.mode === "folder"
                  ? "Move to folder"
                  : "Send to Trash"}
            </button>
          </div>
        </Modal>
      )}

      {browserReq && (
        <FolderBrowserModal
          title={browserReq.title}
          suggestedFolders={platform.suggested_folders}
          storageGranted={storageGranted}
          onRequestStorageAccess={requestStorageAccess}
          onClose={() => setBrowserReq(null)}
          onSelect={(selected) => {
            const cb = browserReq.onSelect;
            setBrowserReq(null);
            cb(selected);
          }}
        />
      )}
    </div>
  );
}
