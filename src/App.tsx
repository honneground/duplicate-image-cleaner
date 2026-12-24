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
import { byName, pick, type KeepRuleConfig, type Photo } from "./rules.ts";
import {
  expandEnabledExtensions,
  loadSettings,
  saveSettings,
  type AppSettings,
  type CleanupMode,
} from "./settings.ts";
import {
  androidSupportsTrash,
  copyAndroidText,
  hasAndroidMediaCleanup,
  hasAndroidPhotoAccess,
  isAndroidMediaStoreFolderPath,
  isAndroidScopedStorage,
  notifyAndroidMediaScan,
  openAndroidFolder,
  openAndroidUrl,
  pickAndroidSafFolder,
  requestAndroidPhotoAccess,
  runAndroidMediaCleanup,
  runAndroidMediaMove,
  runAndroidSafMove,
} from "./androidBridge.ts";
import { pushBackHandler } from "./backStack.ts";
import { applyMaterialTheme, resolveIsDark } from "./theme.ts";
import { RELEASES_URL } from "./updates.ts";
import {
  addDroppedWebHandles,
  clearSavedWebDestination,
  clearWebSession,
  getWebCapabilities,
  getWebPreview,
  isTauriRuntime,
  loadSavedWebDestination,
  pickWebDestinationFolder,
  pickWebFolder,
  removeWebRoot,
  runWebCleanup,
  scanWebFolders,
} from "./webEngine.ts";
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
  rule: KeepRuleConfig;
};

type BrowserRequest = {
  title: string;
  initialPath?: string;
  suggestedFolders?: string[];
  allowNewPath?: boolean;
  helperNote?: string;
  validatePath?: (path: string) => string | null;
  onSelect: (path: string) => void;
};

function normalizeFolderKey(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "");
}

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

export function App() {
  const isWeb = !isTauriRuntime();
  const webCaps = useMemo(() => (isWeb ? getWebCapabilities() : null), [isWeb]);
  const webReadOnly = Boolean(isWeb && webCaps?.readOnly);
  const webCancelledRef = useRef(false);
  const revealedRef = useRef(false);
  const [deferredInstallPrompt, setDeferredInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);

  const [platform, setPlatform] = useState<PlatformInfo>(() =>
    isWeb && webCaps ? webCaps.platformInfo(DEFAULT_PLATFORM_INFO.version) : DEFAULT_PLATFORM_INFO
  );
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [isDark, setIsDark] = useState(() => resolveIsDark(loadSettings().themeMode));
  const [nav, setNav] = useState<NavDestination>("scan");

  const [roots, setRoots] = useState<RootFolder[]>([]);
  const [compare, setCompare] = useState(false);
  const [groups, setGroups] = useState<Photo[][] | null>(null);
  const [errors, setErrors] = useState<string[]>([]);

  const [search, setSearch] = useState("");
  const [sort, setSort] = useState(0);
  const [rule, setRule] = useState<KeepRuleConfig>(() => loadSettings().defaultKeepRule);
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
    safUri: string | null;
    safLabel: string | null;
  } | null>(null);
  const [pruneEmpty, setPruneEmpty] = useState(false);
  const [browserReq, setBrowserReq] = useState<BrowserRequest | null>(null);
  const [storageGranted, setStorageGranted] = useState(() => hasAndroidPhotoAccess());

  const syncStoragePermission = useCallback(() => {
    setStorageGranted(hasAndroidPhotoAccess());
  }, []);

  const requestStorageAccess = useCallback(() => {
    requestAndroidPhotoAccess();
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
    return pushBackHandler(() => {
      if (nav !== "scan") {
        setNav("scan");
        return true;
      }
      return false;
    });
  }, [nav]);

  useEffect(() => {
    if (!isWeb || webCaps?.isMobileBrowser || typeof window === "undefined") return;
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => setDeferredInstallPrompt(null);
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, [isWeb, webCaps?.isMobileBrowser]);

  useEffect(() => {
    if (isWeb || typeof window === "undefined") return;
    invoke<PlatformInfo>("get_platform_info")
      .then(setPlatform)
      .catch(() => {});
  }, [isWeb]);

  useEffect(() => {
    if (!isWeb || !webCaps?.supportsFileSystemAccess) return;
    let alive = true;
    void loadSavedWebDestination().then((savedKey) => {
      if (!alive) return;
      setSettings((prev) =>
        prev.defaultDestination === savedKey
          ? prev
          : { ...prev, defaultDestination: savedKey }
      );
    });
    return () => {
      alive = false;
    };
  }, [isWeb, webCaps?.supportsFileSystemAccess]);

  // Apply official Material 3 Expressive 2025 HCT palette, sync native title bar, and track system scheme.
  useEffect(() => {
    const syncNativeTheme = () => {
      const applied = applyMaterialTheme(settings.seedColor, settings.themeMode);
      setIsDark(applied.isDark);
      if ("__TAURI_INTERNALS__" in window && !platform.is_mobile) {
        const shouldReveal = !revealedRef.current;
        if (shouldReveal) revealedRef.current = true;
        invoke("set_window_theme", {
          mode: settings.themeMode,
          captionColor: applied.frameBgHex,
          textColor: applied.textHex,
        })
          .catch(() => {})
          .finally(() => {
            if (!shouldReveal) return;
            window.requestAnimationFrame(() => {
              window.requestAnimationFrame(() => {
                invoke("reveal_main_window").catch(() => {});
              });
            });
          });
      }
    };
    syncNativeTheme();
    saveSettings(settings);
    if (settings.themeMode !== "system") return;

    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", syncNativeTheme);
    return () => mq.removeEventListener("change", syncNativeTheme);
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
    if (!busy || isWeb) return;
    const timer = window.setInterval(() => {
      invoke<ProgressSnapshot>("get_progress")
        .then(setProgress)
        .catch(() => {});
    }, 180);
    return () => window.clearInterval(timer);
  }, [busy, isWeb]);

  useEffect(() => {
    setPreview("");
    if (!activePhoto) return;
    let alive = true;
    const loader = isWeb
      ? getWebPreview(activePhoto.id)
      : invoke<string>("get_preview", { id: activePhoto.id });
    loader
      .then((url) => {
        if (alive) setPreview(url);
      })
      .catch(() => {
        if (alive) setPreview("error");
      });
    return () => {
      alive = false;
    };
  }, [activePhoto, isWeb]);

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

  async function pickFolder(
    title: string,
    onSelect: (path: string) => void,
    options?: Omit<BrowserRequest, "title" | "onSelect">
  ): Promise<void> {
    if (isWeb) {
      try {
        const selected = await pickWebFolder();
        if (selected) onSelect(selected);
      } catch (err) {
        showNotice(err instanceof Error ? err.message : String(err));
      }
      return;
    }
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
    setBrowserReq({ title, onSelect, ...options });
  }

  async function pickQuarantineFolder(
    onPicked: (selection: {
      path: string | null;
      safUri: string | null;
      safLabel: string | null;
    }) => void
  ): Promise<void> {
    if (isWeb) {
      try {
        const folder = await pickWebDestinationFolder();
        if (folder) onPicked({ path: folder, safUri: null, safLabel: null });
      } catch (err) {
        showNotice(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    if (isAndroidScoped && settings.androidUseSafMove) {
      const res = await pickAndroidSafFolder();
      if (!res.cancelled && res.uri) {
        onPicked({
          path: null,
          safUri: res.uri,
          safLabel: res.label || res.uri,
        });
      }
      return;
    }
    if (isAndroidScoped) {
      const mediaPresets = platform.suggested_folders.filter((p) => {
        const lower = p.replace(/\\/g, "/").toLowerCase();
        return lower.endsWith("/pictures") || lower.endsWith("/dcim");
      });
      const fallbackPresets = ["/storage/emulated/0/Pictures", "/storage/emulated/0/DCIM"];
      const suggested = mediaPresets.length > 0 ? mediaPresets : fallbackPresets;
      const initialPath =
        settings.defaultDestination && isAndroidMediaStoreFolderPath(settings.defaultDestination)
          ? settings.defaultDestination
          : suggested[0];
      await pickFolder(
        "Choose quarantine folder",
        (folder) => onPicked({ path: folder, safUri: null, safLabel: null }),
        {
          suggestedFolders: suggested,
          initialPath,
          allowNewPath: true,
          helperNote:
            "Choose or type a folder inside Pictures/ or DCIM/. New subfolders are created automatically.",
          validatePath: (p) =>
            isAndroidMediaStoreFolderPath(p)
              ? null
              : "Destination must be inside Pictures/ or DCIM/ (or enable SAF in Settings).",
        }
      );
      return;
    }
    await pickFolder("Choose quarantine folder", (folder) =>
      onPicked({ path: folder, safUri: null, safLabel: null })
    );
  }

  function addViaPicker(protect: boolean) {
    const title = protect ? "Add protected library" : compare ? "Add target folder" : "Add folder";
    void pickFolder(title, (path) => addRootPaths([path], protect));
  }

  function reorderRoot(from: number, to: number) {
    setRoots((prev) => {
      if (from === to || from < 0 || to < 0 || from >= prev.length || to >= prev.length) {
        return prev;
      }
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }

  function toggleRootProtected(path: string) {
    setRoots((prev) =>
      prev.map((r) => (r.path === path ? { ...r, protected: !r.protected } : r))
    );
  }

  function updateSelection(nextIds: Set<number>, nextRule: KeepRuleConfig = rule) {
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
    if (!isWeb && platform.is_mobile && !storageGranted) {
      showNotice("Grant Photos access first to scan images");
      requestStorageAccess();
      return;
    }
    setBusy(true);
    webCancelledRef.current = false;
    setProgress({ phase: "Finding images", done: 0, total: 0 });
    try {
      const options = {
        include_subfolders: settings.includeSubfolders,
        extensions: expandEnabledExtensions(settings.enabledFormats),
        mode: settings.scanMode,
        include_hidden: settings.includeHidden,
      };
      const report = isWeb
        ? await scanWebFolders(roots, options, setProgress, () => webCancelledRef.current)
        : await invoke<ScanReport>("start_scan", { roots, options });
      setErrors(report.errors);
      const sorted = report.groups.map((g) => [...g].sort(byName));
      const initialRule: KeepRuleConfig = compare
        ? { manual: false, criteria: ["name_asc"] }
        : settings.defaultKeepRule;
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
    const selectedMode = confirmState.mode;
    const useSaf = isAndroidScoped && settings.androidUseSafMove;

    if (selectedMode === "folder") {
      if (useSaf && !confirmState.safUri) return;
      if (!useSaf && !confirmState.folder) return;
      if (isAndroidScoped && !useSaf && confirmState.folder) {
        if (!isAndroidMediaStoreFolderPath(confirmState.folder)) {
          showNotice("Destination must be inside Pictures/ or DCIM/ (or enable SAF in Settings)");
          return;
        }
        const targetNorm = normalizeFolderKey(confirmState.folder);
        const hitsProtected = roots.some((r) => {
          if (!r.protected) return false;
          const rootNorm = normalizeFolderKey(r.path);
          return targetNorm === rootNorm || targetNorm.startsWith(`${rootNorm}/`);
        });
        if (hitsProtected) {
          showNotice("Destination folder cannot be inside a protected library");
          return;
        }
        const hitsExactRoot = roots.some((r) => normalizeFolderKey(r.path) === targetNorm);
        if (hitsExactRoot) {
          showNotice("Choose a separate subfolder inside Pictures/ or DCIM/");
          return;
        }
      }
    }

    const chosenFolder = confirmState.folder;
    const chosenSafUri = confirmState.safUri;
    const chosenPaths = selectedList.map((item) => item.path);
    setConfirmState(null);
    setBusy(true);

    if (isWeb) {
      webCancelledRef.current = false;
      setProgress({ phase: "Removing duplicates", done: 0, total: checked.size });
      try {
        const action =
          selectedMode === "folder" && chosenFolder
            ? { kind: "folder" as const, path: chosenFolder }
            : { kind: "permanent" as const };
        const report = await runWebCleanup(
          [...checked],
          action,
          pruneEmpty,
          setProgress,
          () => webCancelledRef.current
        );
        setErrors(report.errors);
        setGroups(null);
        setActivePhoto(undefined);
        setChecked(new Set());
        setHistory([]);
        setNav("scan");
        const verb = selectedMode === "folder" ? "Moved" : "Deleted";
        showNotice(
          `${verb}: ${report.count} ${report.count === 1 ? "file" : "files"}${
            report.errors.length ? ` · ${report.errors.length} skipped` : ""
          }`
        );
      } catch (err) {
        showNotice(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
      return;
    }

    // Android 11+ (Scoped Storage): Trash/Delete via MediaStore, Folder via MediaStore RELATIVE_PATH (default) or SAF (opt-in).
    if (isAndroidScoped && hasAndroidMediaCleanup()) {
      setProgress({ phase: "Verifying matches", done: 0, total: checked.size });
      try {
        const verified = await invoke<{ paths: string[]; errors: string[] }>(
          "prepare_mobile_cleanup",
          { ids: [...checked] }
        );
        if (verified.paths.length === 0) {
          setErrors(verified.errors);
          showNotice(
            verified.errors.length
              ? `Skipped ${verified.errors.length} changed ${verified.errors.length === 1 ? "file" : "files"}`
              : "No files ready to remove"
          );
          return;
        }

        let res;
        let verb = "Removed";
        if (selectedMode === "folder") {
          setProgress({
            phase: "Moving to folder",
            done: 0,
            total: verified.paths.length,
          });
          verb = "Moved";
          res = useSaf && chosenSafUri
            ? await runAndroidSafMove(verified.paths, chosenSafUri)
            : await runAndroidMediaMove(verified.paths, chosenFolder!);
        } else {
          const mode = selectedMode === "permanent" ? "permanent" : "trash";
          setProgress({
            phase: mode === "trash" ? "Moving to Trash" : "Deleting photos",
            done: 0,
            total: verified.paths.length,
          });
          verb = mode === "trash" ? "Moved to Trash" : "Deleted";
          res = await runAndroidMediaCleanup(verified.paths, mode);
        }

        if (res.cancelled) {
          if (verified.errors.length) setErrors(verified.errors);
          showNotice(res.error || "Cancelled");
          return;
        }
        if (!res.ok) {
          const errs = [...verified.errors, res.error].filter(Boolean);
          setErrors(errs);
          showNotice(res.error || "Cleanup failed");
          return;
        }

        await invoke("clear_scan_session").catch(() => {});
        const errs = [...verified.errors];
        if (res.skipped > 0) {
          errs.push(`${res.skipped} file(s) could not be processed`);
        }
        setErrors(errs);
        setGroups(null);
        setActivePhoto(undefined);
        setChecked(new Set());
        setHistory([]);
        setNav("scan");
        showNotice(
          `${verb}: ${res.count} ${res.count === 1 ? "file" : "files"}${
            errs.length ? ` · ${errs.length} skipped` : ""
          }`
        );
      } catch (err) {
        showNotice(String(err));
      } finally {
        setBusy(false);
      }
      return;
    }

    // Desktop & Android 10 and below (API 24-29): native Rust cleanup (rename + cross-volume fallback + prune empty).
    const action =
      selectedMode === "permanent"
        ? { kind: "permanent" }
        : selectedMode === "folder" && chosenFolder
          ? { kind: "folder", path: chosenFolder }
          : { kind: "trash" };

    setProgress({ phase: "Removing duplicates", done: 0, total: checked.size });
    try {
      const report = await invoke<ScanReport>("run_cleanup", {
        ids: [...checked],
        action,
        pruneEmpty,
      });
      if (platform.is_mobile) {
        const scanTargets = chosenFolder ? [...chosenPaths, chosenFolder] : chosenPaths;
        notifyAndroidMediaScan(scanTargets);
      }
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

  async function copyTextToClipboard(text: string): Promise<boolean> {
    if (platform.is_mobile && copyAndroidText(text)) {
      return true;
    }
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fall through to legacy DOM copy fallback.
    }
    try {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      textarea.style.pointerEvents = "none";
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(textarea);
      return ok;
    } catch {
      return false;
    }
  }

  async function handleOpenUrl(url: string) {
    if (platform.is_mobile) {
      if (!openAndroidUrl(url)) {
        showNotice("Could not open browser");
      }
      return;
    }
    if ("__TAURI_INTERNALS__" in window) {
      try {
        await invoke("open_external_url", { url });
      } catch (err) {
        showNotice(String(err));
      }
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  }

  async function handleOpenFolder(path: string) {
    if (platform.is_mobile) {
      if (!openAndroidFolder(path)) {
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

  const isAndroidScoped = platform.is_mobile && isAndroidScopedStorage();
  const effectiveSupportsTrash =
    platform.supports_trash && (!platform.is_mobile || androidSupportsTrash());
  const effectiveSupportsFolderMove = platform.supports_folder_move;
  const effectiveSupportsPruneEmpty = platform.supports_prune_empty && !isAndroidScoped;

  const resolveInitialCleanupMode = (): CleanupMode => {
    const mode = settings.defaultCleanupMode;
    if (mode === "trash" && effectiveSupportsTrash) return "trash";
    if (mode === "folder" && effectiveSupportsFolderMove) return "folder";
    if (mode === "permanent") return "permanent";
    if (effectiveSupportsTrash) return "trash";
    if (effectiveSupportsFolderMove) return "folder";
    return "permanent";
  };

  const webBanner =
    isWeb && webReadOnly
      ? {
          message: webCaps?.isMobileBrowser
            ? "Mobile browsers cannot modify your photo library. Install the native app for full cleanup."
            : "This browser only supports read-only scanning. Use Chrome/Edge or the native app to clean duplicates.",
          actionLabel: "Get the app",
          onAction: () => void handleOpenUrl(RELEASES_URL),
        }
      : null;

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
              isWeb={isWeb}
              supportsWebDrop={Boolean(webCaps?.supportsFileSystemAccess)}
              webBanner={webBanner}
              storageGranted={storageGranted}
              busy={busy}
              onModeChange={setCompare}
              onAddPicker={addViaPicker}
              onAddPaths={(paths) => addRootPaths(paths, false)}
              onAddDroppedItems={(items, protect) => {
                void addDroppedWebHandles(items).then((keys) => {
                  if (keys.length > 0) addRootPaths(keys, protect);
                });
              }}
              onReorder={reorderRoot}
              onToggleProtected={toggleRootProtected}
              onRemove={(path) => {
                if (isWeb) removeWebRoot(path);
                setRoots((prev) => prev.filter((r) => r.path !== path));
              }}
              onRequestStorageAccess={requestStorageAccess}
              onStartScan={handleScan}
            />
          )}

          {nav === "results" && groups && (
            <ResultsView
              groups={groups}
              compare={compare}
              isWeb={isWeb}
              readOnly={webReadOnly}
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
              onGetApp={() => void handleOpenUrl(RELEASES_URL)}
              onReviewChanges={() => {
                setPruneEmpty(settings.defaultPruneEmpty);
                setConfirmState({
                  mode: resolveInitialCleanupMode(),
                  folder: settings.defaultDestination,
                  safUri: settings.androidSafTreeUri,
                  safLabel: settings.androidSafTreeLabel,
                });
              }}
            />
          )}

          {nav === "activity" && (
            <ActivityView
              errors={errors}
              onClear={() => setErrors([])}
              onCopy={() => {
                void copyTextToClipboard(errors.join("\n")).then((ok) =>
                  showNotice(ok ? "Copied log" : "Copy failed")
                );
              }}
            />
          )}

          {nav === "settings" && (
            <SettingsView
              appVersion={platform.version}
              os={platform.os}
              arch={platform.arch}
              isWeb={isWeb}
              canSelfInstall={platform.can_self_install}
              canInstallPwa={Boolean(isWeb && deferredInstallPrompt)}
              settings={settings}
              isDark={isDark}
              isAndroidScoped={isAndroidScoped}
              supportsTrash={effectiveSupportsTrash}
              supportsFolderMove={effectiveSupportsFolderMove}
              supportsPruneEmpty={effectiveSupportsPruneEmpty}
              onChange={(next) => {
                if (isWeb && settings.defaultDestination !== null && next.defaultDestination === null) {
                  void clearSavedWebDestination();
                }
                setSettings(next);
              }}
              onOpenUrl={handleOpenUrl}
              onCopyText={copyTextToClipboard}
              onInstallPwa={async () => {
                if (!deferredInstallPrompt) return;
                await deferredInstallPrompt.prompt();
                const choice = await deferredInstallPrompt.userChoice;
                if (choice.outcome === "accepted") {
                  setDeferredInstallPrompt(null);
                  showNotice("Web app installed");
                }
              }}
              onInstallSelf={async () => {
                const location = await invoke<string>("install_self");
                setPlatform((prev) => ({ ...prev, can_self_install: false }));
                showNotice("Installed successfully");
                return location;
              }}
              onPickDestination={() => {
                void pickQuarantineFolder((picked) =>
                  setSettings((prev) => ({
                    ...prev,
                    defaultDestination:
                      picked.path !== null ? picked.path : prev.defaultDestination,
                    androidSafTreeUri:
                      picked.safUri !== null ? picked.safUri : prev.androidSafTreeUri,
                    androidSafTreeLabel:
                      picked.safLabel !== null ? picked.safLabel : prev.androidSafTreeLabel,
                  }))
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
              onClick={() => {
                if (isWeb) {
                  webCancelledRef.current = true;
                  clearWebSession();
                } else {
                  invoke("cancel_operation").catch(() => {});
                }
              }}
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

          {(() => {
            const actionOptions = [
              ...(effectiveSupportsTrash ? [{ label: "Trash", value: "trash" }] : []),
              ...(effectiveSupportsFolderMove ? [{ label: "Folder", value: "folder" }] : []),
              { label: "Delete", value: "permanent" },
            ];
            return (
              <div className="dialog-option">
                <span>Action</span>
                {actionOptions.length > 1 ? (
                  <SegmentedControl
                    ariaLabel="Cleanup action"
                    value={confirmState.mode}
                    onChange={(mode) =>
                      setConfirmState((prev) =>
                        prev ? { ...prev, mode: mode as CleanupMode } : prev
                      )
                    }
                    options={actionOptions}
                  />
                ) : (
                  <span className="muted-sm">Delete permanently</span>
                )}
              </div>
            );
          })()}

          {effectiveSupportsFolderMove && confirmState.mode === "folder" && (() => {
            const usingSaf = isAndroidScoped && settings.androidUseSafMove;
            const currentLabel = usingSaf
              ? confirmState.safLabel || "No folder selected"
              : confirmState.folder
                ? formatPath(confirmState.folder)
                : "No folder selected";
            const invalidMediaStorePath =
              isAndroidScoped &&
              !usingSaf &&
              Boolean(confirmState.folder) &&
              !isAndroidMediaStoreFolderPath(confirmState.folder!);
            return (
              <>
                <div className="dest-bar">
                  <span
                    className="dest-value"
                    title={currentLabel !== "No folder selected" ? currentLabel : undefined}
                  >
                    {currentLabel}
                  </span>
                  <button
                    type="button"
                    className="m3-btn m3-btn-outlined"
                    onClick={() => {
                      void pickQuarantineFolder((picked) =>
                        setConfirmState((prev) =>
                          prev
                            ? {
                                ...prev,
                                folder: picked.path !== null ? picked.path : prev.folder,
                                safUri: picked.safUri !== null ? picked.safUri : prev.safUri,
                                safLabel:
                                  picked.safLabel !== null ? picked.safLabel : prev.safLabel,
                              }
                            : prev
                        )
                      );
                    }}
                  >
                    <FolderOpenIcon className="btn-glyph" />
                    Choose folder…
                  </button>
                </div>
                {isWeb && !confirmState.folder && (
                  <p className="muted-sm">
                    Choose a separate folder (for example, Duplicates) — your choice will be remembered.
                  </p>
                )}
                {invalidMediaStorePath && (
                  <p className="danger-note">
                    On Android 11+, destination must be inside Pictures/ or DCIM/ (or enable SAF in Settings).
                  </p>
                )}
              </>
            );
          })()}

          {confirmState.mode === "permanent" && (
            <p className="danger-note">Permanent — files cannot be recovered from Trash.</p>
          )}

          {effectiveSupportsPruneEmpty && (
            <div className="dialog-option">
              <span>Remove empty subfolders</span>
              <Switch
                checked={pruneEmpty}
                ariaLabel="Remove empty subfolders"
                onChange={setPruneEmpty}
              />
            </div>
          )}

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
              disabled={
                confirmState.mode === "folder" &&
                (isAndroidScoped && settings.androidUseSafMove
                  ? !confirmState.safUri
                  : !confirmState.folder ||
                    (isAndroidScoped && !isAndroidMediaStoreFolderPath(confirmState.folder)))
              }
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
          suggestedFolders={browserReq.suggestedFolders ?? platform.suggested_folders}
          initialPath={browserReq.initialPath}
          allowNewPath={browserReq.allowNewPath}
          helperNote={browserReq.helperNote}
          validatePath={browserReq.validatePath}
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
