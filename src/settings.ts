import { DEFAULT_KEEP_RULE, normalizeKeepRule, type KeepRuleConfig } from "./rules.ts";
import { SEED_PRESETS, type ThemeMode } from "./theme.ts";

export type CleanupMode = "trash" | "permanent" | "folder";
export type ScanMode = "standard" | "fast";

export type FormatGroup = {
  id: string;
  label: string;
  extensions: string[];
};

export const FORMAT_GROUPS: FormatGroup[] = [
  { id: "jpg", label: "JPG", extensions: ["jpg", "jpeg", "jpe", "jfif"] },
  { id: "png", label: "PNG", extensions: ["png", "apng"] },
  { id: "gif", label: "GIF", extensions: ["gif"] },
  { id: "webp", label: "WebP", extensions: ["webp"] },
  { id: "bmp", label: "BMP", extensions: ["bmp"] },
  { id: "tiff", label: "TIFF", extensions: ["tif", "tiff"] },
  { id: "avif", label: "AVIF", extensions: ["avif"] },
  { id: "heic", label: "HEIC", extensions: ["heic", "heif", "hif"] },
];

export type AppSettings = {
  schemaVersion?: number;
  themeMode: ThemeMode;
  seedColor: string;
  defaultKeepRule: KeepRuleConfig;
  defaultCleanupMode: CleanupMode;
  defaultDestination: string | null;
  androidUseSafMove: boolean;
  androidSafTreeUri: string | null;
  androidSafTreeLabel: string | null;
  defaultPruneEmpty: boolean;
  scanMode: ScanMode;
  includeSubfolders: boolean;
  includeHidden: boolean;
  enabledFormats: string[];
};

const SCHEMA_VERSION = 3;
const PREVIOUS_DEFAULT_FORMATS = ["jpg", "png", "gif", "webp", "bmp", "tiff"];
const NEW_V3_FORMATS = ["avif", "heic"];
const STORAGE_KEY = "duplicate-image-cleaner.settings.v2";
const LEGACY_STORAGE_KEY = "duplicate-image-cleaner.settings.v1";

export const DEFAULT_SETTINGS: AppSettings = {
  schemaVersion: SCHEMA_VERSION,
  themeMode: "system",
  seedColor: SEED_PRESETS[0].hex,
  defaultKeepRule: { manual: false, criteria: [...DEFAULT_KEEP_RULE.criteria] },
  defaultCleanupMode: "trash",
  defaultDestination: null,
  androidUseSafMove: false,
  androidSafTreeUri: null,
  androidSafTreeLabel: null,
  defaultPruneEmpty: false,
  scanMode: "standard",
  includeSubfolders: true,
  includeHidden: false,
  enabledFormats: FORMAT_GROUPS.map((g) => g.id),
};

export function loadSettings(): AppSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const legacyRaw = !raw ? window.localStorage.getItem(LEGACY_STORAGE_KEY) : null;
    const source = raw ?? legacyRaw;
    if (!source) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(source) as Partial<AppSettings> & { defaultRule?: number };
    const storedVersion = typeof parsed.schemaVersion === "number" ? parsed.schemaVersion : 2;
    let enabled = Array.isArray(parsed.enabledFormats)
      ? parsed.enabledFormats.filter((id) => FORMAT_GROUPS.some((g) => g.id === id))
      : DEFAULT_SETTINGS.enabledFormats;
    const needsV3Migration = storedVersion < SCHEMA_VERSION;
    if (needsV3Migration && Array.isArray(parsed.enabledFormats)) {
      const hasAllPrevDefaults = PREVIOUS_DEFAULT_FORMATS.every((id) => enabled.includes(id));
      if (hasAllPrevDefaults) {
        const merged = new Set([...enabled, ...NEW_V3_FORMATS]);
        enabled = FORMAT_GROUPS.map((g) => g.id).filter((id) => merged.has(id));
      }
    }
    const seedColor =
      typeof parsed.seedColor === "string" && /^#[0-9a-f]{6}$/i.test(parsed.seedColor)
        ? legacyRaw && parsed.seedColor.toLowerCase() === "#50607a"
          ? DEFAULT_SETTINGS.seedColor
          : parsed.seedColor
        : DEFAULT_SETTINGS.seedColor;
    const defaultDestination =
      typeof parsed.defaultDestination === "string" && parsed.defaultDestination.trim()
        ? parsed.defaultDestination
        : null;
    const defaultCleanupMode: CleanupMode =
      parsed.defaultCleanupMode === "trash" ||
      parsed.defaultCleanupMode === "permanent" ||
      parsed.defaultCleanupMode === "folder"
        ? parsed.defaultCleanupMode
        : defaultDestination
          ? "folder"
          : "trash";

    const result: AppSettings = {
      schemaVersion: SCHEMA_VERSION,
      themeMode:
        parsed.themeMode === "light" || parsed.themeMode === "dark" || parsed.themeMode === "system"
          ? parsed.themeMode
          : DEFAULT_SETTINGS.themeMode,
      seedColor,
      defaultKeepRule: normalizeKeepRule(parsed.defaultKeepRule ?? parsed.defaultRule),
      defaultCleanupMode,
      defaultDestination,
      androidUseSafMove: Boolean(parsed.androidUseSafMove),
      androidSafTreeUri:
        typeof parsed.androidSafTreeUri === "string" && parsed.androidSafTreeUri.trim()
          ? parsed.androidSafTreeUri
          : null,
      androidSafTreeLabel:
        typeof parsed.androidSafTreeLabel === "string" && parsed.androidSafTreeLabel.trim()
          ? parsed.androidSafTreeLabel
          : null,
      defaultPruneEmpty: Boolean(parsed.defaultPruneEmpty),
      scanMode: parsed.scanMode === "fast" ? "fast" : "standard",
      includeSubfolders:
        typeof parsed.includeSubfolders === "boolean"
          ? parsed.includeSubfolders
          : DEFAULT_SETTINGS.includeSubfolders,
      includeHidden: Boolean(parsed.includeHidden),
      enabledFormats: enabled.length > 0 ? enabled : DEFAULT_SETTINGS.enabledFormats,
    };
    if (legacyRaw || needsV3Migration) {
      saveSettings(result);
    }
    return result;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...settings, schemaVersion: SCHEMA_VERSION })
    );
  } catch {
    // Ignore storage quota or private mode failures.
  }
}

export function expandEnabledExtensions(enabledIds: string[]): string[] {
  const out: string[] = [];
  for (const group of FORMAT_GROUPS) {
    if (enabledIds.includes(group.id)) {
      out.push(...group.extensions);
    }
  }
  return out;
}
