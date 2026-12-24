export type AndroidMediaCleanupResult = {
  ok: boolean;
  count: number;
  skipped: number;
  cancelled: boolean;
  error: string;
};

export type AndroidSafFolderResult = {
  uri: string;
  label: string;
  cancelled: boolean;
};

export type AndroidUpdateProgress = {
  phase: string;
  done: number;
  total: number;
};

export type AndroidUpdateDownloadResult = {
  ok: boolean;
  filePath: string;
  sumsText: string;
  sigB64: string;
  error: string;
};

declare global {
  interface Window {
    AndroidSystemBars?: {
      setTheme?: (surfaceHex: string, isDark: boolean) => void;
      hasPhotoAccess?: () => boolean;
      requestPhotoAccess?: () => void;
      supportsTrash?: () => boolean;
      apiLevel?: () => number;
      copyText?: (text: string) => boolean;
      openUrl?: (url: string) => boolean;
      openFolder?: (path: string) => boolean;
      pickSafFolder?: () => void;
      mediaCleanup?: (pathsJson: string, mode: string) => void;
      mediaMoveToFolder?: (pathsJson: string, targetPath: string) => void;
      mediaSafMove?: (pathsJson: string, treeUri: string) => void;
      scanMediaPaths?: (pathsJson: string) => void;
      canInstallUpdates?: () => boolean;
      openInstallPermissionSettings?: () => void;
      downloadUpdate?: (tag: string, assetName: string) => void;
      installUpdateApk?: (filePath: string) => string;
      deleteUpdateFile?: (filePath: string) => void;
    };
  }
}

export function setAndroidSystemBarsTheme(surfaceHex: string, isDark: boolean): void {
  try {
    window.AndroidSystemBars?.setTheme?.(surfaceHex, isDark);
  } catch {
    // Ignore when bridge is unavailable or host rejects theme updates.
  }
}

export function hasAndroidPhotoAccess(): boolean {
  try {
    const bridge = window.AndroidSystemBars;
    if (!bridge || typeof bridge.hasPhotoAccess !== "function") return true;
    return Boolean(bridge.hasPhotoAccess());
  } catch {
    return true;
  }
}

export function requestAndroidPhotoAccess(): void {
  try {
    window.AndroidSystemBars?.requestPhotoAccess?.();
  } catch {
    // Ignore when bridge is unavailable.
  }
}

export function androidSupportsTrash(): boolean {
  try {
    const bridge = window.AndroidSystemBars;
    if (!bridge || typeof bridge.supportsTrash !== "function") return true;
    return Boolean(bridge.supportsTrash());
  } catch {
    return true;
  }
}

export function getAndroidApiLevel(): number {
  try {
    const bridge = window.AndroidSystemBars;
    if (!bridge || typeof bridge.apiLevel !== "function") return 0;
    const level = Number(bridge.apiLevel());
    return Number.isFinite(level) ? level : 0;
  } catch {
    return 0;
  }
}

export function isAndroidScopedStorage(): boolean {
  return getAndroidApiLevel() >= 30;
}

export function isAndroidMediaStoreFolderPath(rawPath: string): boolean {
  const cleaned = rawPath.replace(/\\/g, "/").trim().replace(/\/+$/, "");
  let withoutPrefix: string;
  if (cleaned === "/storage/emulated/0" || cleaned === "/sdcard") {
    return false;
  } else if (cleaned.startsWith("/storage/emulated/0/")) {
    withoutPrefix = cleaned.slice("/storage/emulated/0/".length);
  } else if (cleaned.startsWith("/sdcard/")) {
    withoutPrefix = cleaned.slice("/sdcard/".length);
  } else {
    withoutPrefix = cleaned.replace(/^\/+/, "");
  }
  if (!withoutPrefix) return false;
  const segments = withoutPrefix.split("/").filter(Boolean);
  if (segments.length === 0) return false;
  if (segments.some((s) => s === "." || s === ".." || s.includes("\0"))) return false;
  const root = segments[0].toLowerCase();
  return root === "pictures" || root === "dcim";
}

export function copyAndroidText(text: string): boolean {
  try {
    const bridge = window.AndroidSystemBars;
    if (!bridge || typeof bridge.copyText !== "function") return false;
    return Boolean(bridge.copyText(text));
  } catch {
    return false;
  }
}

export function openAndroidUrl(url: string): boolean {
  try {
    const bridge = window.AndroidSystemBars;
    if (!bridge || typeof bridge.openUrl !== "function") return false;
    return Boolean(bridge.openUrl(url));
  } catch {
    return false;
  }
}

export function openAndroidFolder(path: string): boolean {
  try {
    const bridge = window.AndroidSystemBars;
    if (!bridge || typeof bridge.openFolder !== "function") return false;
    return Boolean(bridge.openFolder(path));
  } catch {
    return false;
  }
}

export function hasAndroidMediaCleanup(): boolean {
  try {
    return typeof window.AndroidSystemBars?.mediaCleanup === "function";
  } catch {
    return false;
  }
}

export function pickAndroidSafFolder(): Promise<AndroidSafFolderResult> {
  return new Promise((resolve) => {
    const bridge = window.AndroidSystemBars;
    if (!bridge || typeof bridge.pickSafFolder !== "function") {
      resolve({ uri: "", label: "", cancelled: true });
      return;
    }

    const onResult = (event: Event) => {
      window.removeEventListener("android-saf-folder", onResult);
      const detail = (event as CustomEvent<Partial<AndroidSafFolderResult>>).detail;
      resolve({
        uri: typeof detail?.uri === "string" ? detail.uri : "",
        label: typeof detail?.label === "string" ? detail.label : "",
        cancelled: Boolean(detail?.cancelled),
      });
    };

    window.addEventListener("android-saf-folder", onResult);
    try {
      bridge.pickSafFolder();
    } catch {
      window.removeEventListener("android-saf-folder", onResult);
      resolve({ uri: "", label: "", cancelled: true });
    }
  });
}

function awaitMediaCleanupEvent(
  invokeBridge: (bridge: NonNullable<Window["AndroidSystemBars"]>) => void,
  unavailableMessage: string
): Promise<AndroidMediaCleanupResult> {
  return new Promise((resolve) => {
    const bridge = window.AndroidSystemBars;
    if (!bridge) {
      resolve({
        ok: false,
        count: 0,
        skipped: 0,
        cancelled: false,
        error: unavailableMessage,
      });
      return;
    }

    const onResult = (event: Event) => {
      window.removeEventListener("android-media-cleanup", onResult);
      const detail = (event as CustomEvent<Partial<AndroidMediaCleanupResult>>).detail;
      resolve({
        ok: Boolean(detail?.ok),
        count: typeof detail?.count === "number" ? detail.count : 0,
        skipped: typeof detail?.skipped === "number" ? detail.skipped : 0,
        cancelled: Boolean(detail?.cancelled),
        error: typeof detail?.error === "string" ? detail.error : "",
      });
    };

    window.addEventListener("android-media-cleanup", onResult);
    try {
      invokeBridge(bridge);
    } catch (err) {
      window.removeEventListener("android-media-cleanup", onResult);
      resolve({
        ok: false,
        count: 0,
        skipped: 0,
        cancelled: false,
        error: String(err),
      });
    }
  });
}

export function runAndroidMediaCleanup(
  paths: string[],
  mode: "trash" | "permanent"
): Promise<AndroidMediaCleanupResult> {
  return awaitMediaCleanupEvent((bridge) => {
    if (typeof bridge.mediaCleanup !== "function") {
      throw new Error("Android media cleanup is unavailable");
    }
    bridge.mediaCleanup(JSON.stringify(paths), mode);
  }, "Android media cleanup is unavailable");
}

export function runAndroidMediaMove(
  paths: string[],
  targetPath: string
): Promise<AndroidMediaCleanupResult> {
  return awaitMediaCleanupEvent((bridge) => {
    if (typeof bridge.mediaMoveToFolder !== "function") {
      throw new Error("Android MediaStore folder move is unavailable");
    }
    bridge.mediaMoveToFolder(JSON.stringify(paths), targetPath);
  }, "Android MediaStore folder move is unavailable");
}

export function runAndroidSafMove(
  paths: string[],
  treeUri: string
): Promise<AndroidMediaCleanupResult> {
  return awaitMediaCleanupEvent((bridge) => {
    if (typeof bridge.mediaSafMove !== "function") {
      throw new Error("Android SAF folder move is unavailable");
    }
    bridge.mediaSafMove(JSON.stringify(paths), treeUri);
  }, "Android SAF folder move is unavailable");
}

export function notifyAndroidMediaScan(paths: string[]): void {
  try {
    const bridge = window.AndroidSystemBars;
    if (!bridge || typeof bridge.scanMediaPaths !== "function" || paths.length === 0) return;
    bridge.scanMediaPaths(JSON.stringify(paths));
  } catch {
    // Best-effort refresh for Android 10 and below Gallery index.
  }
}

export function canAndroidInstallUpdates(): boolean {
  try {
    const bridge = window.AndroidSystemBars;
    if (!bridge || typeof bridge.canInstallUpdates !== "function") return false;
    return Boolean(bridge.canInstallUpdates());
  } catch {
    return false;
  }
}

export function openAndroidInstallSettings(): void {
  try {
    window.AndroidSystemBars?.openInstallPermissionSettings?.();
  } catch {
    // Ignore when bridge is unavailable.
  }
}

export function downloadAndroidUpdate(
  tag: string,
  assetName: string,
  onProgress: (p: AndroidUpdateProgress) => void
): Promise<AndroidUpdateDownloadResult> {
  return new Promise((resolve) => {
    const bridge = window.AndroidSystemBars;
    if (!bridge || typeof bridge.downloadUpdate !== "function") {
      resolve({
        ok: false,
        filePath: "",
        sumsText: "",
        sigB64: "",
        error: "Android in-app updater is unavailable",
      });
      return;
    }

    const onProgEvent = (event: Event) => {
      const detail = (event as CustomEvent<Partial<AndroidUpdateProgress>>).detail;
      onProgress({
        phase: typeof detail?.phase === "string" ? detail.phase : "Downloading update",
        done: typeof detail?.done === "number" ? detail.done : 0,
        total: typeof detail?.total === "number" ? detail.total : 0,
      });
    };

    const onDone = (event: Event) => {
      window.removeEventListener("android-update-progress", onProgEvent);
      window.removeEventListener("android-update-downloaded", onDone);
      const detail = (event as CustomEvent<Partial<AndroidUpdateDownloadResult>>).detail;
      resolve({
        ok: Boolean(detail?.ok),
        filePath: typeof detail?.filePath === "string" ? detail.filePath : "",
        sumsText: typeof detail?.sumsText === "string" ? detail.sumsText : "",
        sigB64: typeof detail?.sigB64 === "string" ? detail.sigB64 : "",
        error: typeof detail?.error === "string" ? detail.error : "",
      });
    };

    window.addEventListener("android-update-progress", onProgEvent);
    window.addEventListener("android-update-downloaded", onDone);
    try {
      bridge.downloadUpdate(tag, assetName);
    } catch (err) {
      window.removeEventListener("android-update-progress", onProgEvent);
      window.removeEventListener("android-update-downloaded", onDone);
      resolve({
        ok: false,
        filePath: "",
        sumsText: "",
        sigB64: "",
        error: String(err),
      });
    }
  });
}

export function installAndroidApk(filePath: string): string {
  try {
    const bridge = window.AndroidSystemBars;
    if (!bridge || typeof bridge.installUpdateApk !== "function") {
      return "error:Android APK installer is unavailable";
    }
    return String(bridge.installUpdateApk(filePath));
  } catch (err) {
    return `error:${String(err)}`;
  }
}

export function deleteAndroidUpdateFile(filePath: string): void {
  try {
    window.AndroidSystemBars?.deleteUpdateFile?.(filePath);
  } catch {
    // Best-effort cleanup of unverified APK.
  }
}
