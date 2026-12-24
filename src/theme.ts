import {
  argbFromHex,
  Hct,
  hexFromArgb,
  MaterialDynamicColors,
  SchemeTonalSpot,
} from "@material/material-color-utilities";
import { setAndroidSystemBarsTheme } from "./androidBridge.ts";

export type ThemeMode = "system" | "light" | "dark";

export type AppliedTheme = {
  isDark: boolean;
  frameBgHex: string;
  textHex: string;
};

export type SeedPreset = {
  id: string;
  label: string;
  hex: string;
};

export const SEED_PRESETS: SeedPreset[] = [
  { id: "iris", label: "Iris", hex: "#6750A4" },
  { id: "blue", label: "Blue", hex: "#2A63C9" },
  { id: "teal", label: "Teal", hex: "#006A6A" },
  { id: "rose", label: "Rose", hex: "#984061" },
  { id: "sage", label: "Sage", hex: "#3B6939" },
  { id: "slate", label: "Slate", hex: "#50607A" },
];

export function resolveIsDark(mode: ThemeMode): boolean {
  if (mode === "dark") return true;
  if (mode === "light") return false;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

/** Theme-aware Accent swatch color: brighter luminous tone in Light mode with crisp contrast check. */
export function getSwatchDisplayColor(seedHex: string, isDark: boolean): { fill: string; check: string } {
  const hct = Hct.fromInt(argbFromHex(seedHex));
  if (!isDark) {
    const bright = Hct.from(hct.hue, Math.min(Math.max(hct.chroma * 1.15, hct.chroma), 64), 68);
    return { fill: hexFromArgb(bright.toInt()), check: "#1C1B1F" };
  }
  const deep = Hct.from(hct.hue, Math.max(hct.chroma, 32), 48);
  return { fill: hexFromArgb(deep.toInt()), check: "#FFFFFF" };
}

/** Generate and apply official Material 3 Expressive (2025 spec) HCT color tokens. */
export function applyMaterialTheme(seedHex: string, mode: ThemeMode): AppliedTheme {
  const isDark = resolveIsDark(mode);
  const scheme = new SchemeTonalSpot(
    Hct.fromInt(argbFromHex(seedHex)),
    isDark,
    0,
    "2025",
    "phone"
  );

  const colors = new MaterialDynamicColors();
  const root = document.documentElement;
  const set = (token: string, argb: number) => {
    root.style.setProperty(`--md-sys-color-${token}`, hexFromArgb(argb));
  };

  set("primary", colors.primary().getArgb(scheme));
  set("on-primary", colors.onPrimary().getArgb(scheme));
  set("primary-container", colors.primaryContainer().getArgb(scheme));
  set("on-primary-container", colors.onPrimaryContainer().getArgb(scheme));

  set("secondary", colors.secondary().getArgb(scheme));
  set("on-secondary", colors.onSecondary().getArgb(scheme));
  set("secondary-container", colors.secondaryContainer().getArgb(scheme));
  set("on-secondary-container", colors.onSecondaryContainer().getArgb(scheme));

  set("tertiary", colors.tertiary().getArgb(scheme));
  set("on-tertiary", colors.onTertiary().getArgb(scheme));
  set("tertiary-container", colors.tertiaryContainer().getArgb(scheme));
  set("on-tertiary-container", colors.onTertiaryContainer().getArgb(scheme));

  set("error", colors.error().getArgb(scheme));
  set("on-error", colors.onError().getArgb(scheme));
  set("error-container", colors.errorContainer().getArgb(scheme));
  set("on-error-container", colors.onErrorContainer().getArgb(scheme));

  set("surface", colors.surface().getArgb(scheme));
  set("surface-dim", colors.surfaceDim().getArgb(scheme));
  set("surface-bright", colors.surfaceBright().getArgb(scheme));
  set("surface-container-lowest", colors.surfaceContainerLowest().getArgb(scheme));
  set("surface-container-low", colors.surfaceContainerLow().getArgb(scheme));
  set("surface-container", colors.surfaceContainer().getArgb(scheme));
  set("surface-container-high", colors.surfaceContainerHigh().getArgb(scheme));
  set("surface-container-highest", colors.surfaceContainerHighest().getArgb(scheme));

  set("on-surface", colors.onSurface().getArgb(scheme));
  set("on-surface-variant", colors.onSurfaceVariant().getArgb(scheme));
  set("outline", colors.outline().getArgb(scheme));
  set("outline-variant", colors.outlineVariant().getArgb(scheme));

  set("inverse-surface", colors.inverseSurface().getArgb(scheme));
  set("inverse-on-surface", colors.inverseOnSurface().getArgb(scheme));
  set("inverse-primary", colors.inversePrimary().getArgb(scheme));

  const surfaceHex = hexFromArgb(colors.surface().getArgb(scheme));
  const frameBgHex = hexFromArgb(colors.surfaceContainerLow().getArgb(scheme));
  const textHex = hexFromArgb(colors.onSurface().getArgb(scheme));
  root.dataset.theme = isDark ? "dark" : "light";
  root.style.colorScheme = isDark ? "dark" : "light";
  const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (themeMeta) themeMeta.content = frameBgHex;
  setAndroidSystemBarsTheme(surfaceHex, isDark);
  return { isDark, frameBgHex, textHex };
}
