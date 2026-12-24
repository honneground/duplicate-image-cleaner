import type { Photo } from "./rules.ts";

export type RootFolder = {
  path: string;
  protected: boolean;
};

export type ScanReport = {
  groups: Photo[][];
  errors: string[];
  count: number;
};

export type ProgressSnapshot = {
  phase: string;
  done: number;
  total: number;
};

export type PlatformInfo = {
  version: string;
  os: string;
  arch?: string;
  install_kind?: string;
  is_mobile: boolean;
  supports_trash: boolean;
  supports_folder_move: boolean;
  supports_prune_empty: boolean;
  supports_open_folder: boolean;
  supports_native_picker: boolean;
  can_self_install: boolean;
  suggested_folders: string[];
};

export const DEFAULT_PLATFORM_INFO: PlatformInfo = {
  version: "0.4.3",
  os: "windows",
  arch: "x64",
  install_kind: "windows_portable",
  is_mobile: false,
  supports_trash: true,
  supports_folder_move: true,
  supports_prune_empty: true,
  supports_open_folder: true,
  supports_native_picker: true,
  can_self_install: false,
  suggested_folders: [],
};

export type DirectoryListing = {
  current: string;
  parent: string | null;
  entries: { name: string; path: string }[];
  image_count: number;
};

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDate(timestampMs: number): string {
  return new Date(timestampMs).toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Strip Windows verbatim path prefixes (`\\?\` / `\\?\UNC\`) for clean UI display. */
export function formatPath(raw: string): string {
  if (raw.startsWith("\\\\?\\UNC\\")) {
    return `\\\\${raw.slice(8)}`;
  }
  if (raw.startsWith("\\\\?\\")) {
    return raw.slice(4);
  }
  return raw;
}

/** Split a real path into its final name segment, parent directory, and clean full path. */
export function splitPathDisplay(raw: string): { name: string; parent: string; full: string } {
  const full = formatPath(raw).replace(/[\\/]+$/, "");
  const lastSep = Math.max(full.lastIndexOf("/"), full.lastIndexOf("\\"));
  if (lastSep <= 0) {
    return { name: full, parent: "", full };
  }
  return {
    name: full.slice(lastSep + 1),
    parent: full.slice(0, lastSep),
    full,
  };
}

/** Insert zero-width break opportunities after path separators so long paths wrap cleanly. */
export function formatWrappablePath(raw: string): string {
  return formatPath(raw).replace(/([\\/])/g, "$1\u200b");
}
