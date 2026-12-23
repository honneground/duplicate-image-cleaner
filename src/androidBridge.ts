export type AndroidMediaCleanupResult = {
  ok: boolean;
  count: number;
  skipped: number;
  cancelled: boolean;
  error: string;
};

declare global {
  interface Window {
    AndroidSystemBars?: {
      setTheme?: (surfaceHex: string, isDark: boolean) => void;
      hasPhotoAccess?: () => boolean;
      requestPhotoAccess?: () => void;
      supportsTrash?: () => boolean;
      openFolder?: (path: string) => boolean;
      mediaCleanup?: (pathsJson: string, mode: string) => void;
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

export function runAndroidMediaCleanup(
  paths: string[],
  mode: "trash" | "permanent"
): Promise<AndroidMediaCleanupResult> {
  return new Promise((resolve) => {
    const bridge = window.AndroidSystemBars;
    if (!bridge || typeof bridge.mediaCleanup !== "function") {
      resolve({
        ok: false,
        count: 0,
        skipped: 0,
        cancelled: false,
        error: "Android media cleanup is unavailable",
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
      bridge.mediaCleanup(JSON.stringify(paths), mode);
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
