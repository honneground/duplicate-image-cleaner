import type { CleanerAppConfig } from "@cleaner-core/appConfig.ts";
import { AppMark } from "./AppMark.tsx";
import { ScanHeroArt } from "./ScanHeroArt.tsx";

export const IMAGE_CLEANER_CONFIG: CleanerAppConfig = {
  appName: "Duplicate Image Cleaner",
  appVersion: "1.1.0",
  slug: "duplicate-image-cleaner",
  repoSlug: "honneground/duplicate-image-cleaner",
  storagePrefix: "duplicate-image-cleaner",
  defaultSeedColor: "#6750A4",
  defaultLightBgHex: "#F8F1FA",
  defaultDarkBgHex: "#141218",
  itemNounSingular: "image",
  itemNounPlural: "images",
  findingPhaseLabel: "Finding images",
  webMobileBannerMessage:
    "Mobile browsers cannot modify your photo library. Install the native app for full cleanup.",
  webReadOnlyBannerMessage:
    "This browser only supports read-only scanning. Use Chrome/Edge or the native app to clean duplicates.",
  androidPermissionBannerMessage:
    "Photos access is needed to scan and clean duplicate images.",
  androidStorageMode: "media_images",
  scanModes: "standard_and_fast",
  standardDescription:
    "Exact pixels · Images match when they show the same picture. The switches below choose which other details must match too",
  detailsLabel: "Photo info",
  matchOptions: [
    {
      id: "color_profile",
      title: "Color profile must match",
      description:
        "Off (default): the embedded ICC profile is ignored, although it can make the same pixels look different on screen.",
      web: true,
    },
    {
      id: "photo_info",
      title: "Photo info must match",
      description:
        "Off (default): capture date, location, camera, captions, and other EXIF, XMP, or IPTC data are ignored. On: TIFF images only match exact copies.",
      web: true,
    },
    {
      id: "file_format",
      title: "File format must match",
      description: "Off (default): the same picture saved as PNG, WebP, or BMP counts as a duplicate.",
      web: true,
    },
    {
      id: "animation_timing",
      title: "Animation speed must match",
      description:
        "On (default): animations with the same frames but another speed are not duplicates. Still images are not affected.",
      web: true,
      defaultOn: true,
    },
    {
      id: "hidden_colors",
      title: "Hidden colors must match",
      description:
        "Off (default): colors stored under fully transparent areas are ignored because they are never visible.",
      web: false,
    },
  ],
  exactFileDescriptionNative: "Exact file · Matches identical bytes via file size and BLAKE3",
  exactFileDescriptionWeb: "Exact file · Matches identical bytes via file size and SHA-256",
  formatFilterMode: "formats",
  formatFilterTitle: "Formats",
  formatHelpTitle: "Supported formats",
  formatHelpNote:
    "Standard mode compares oriented decoded pixels across formats (skipping images over 512 MiB decoded, or 256 MiB in web browsers). Fast mode matches identical file bytes.",
  formatGroups: [
    {
      id: "jpg",
      label: "JPG",
      extensions: ["jpg", "jpeg", "jpe", "jfif"],
      description: "Standard photos; EXIF orientation is applied in Standard mode.",
    },
    {
      id: "png",
      label: "PNG",
      extensions: ["png", "apng"],
      description: "8-bit/16-bit PNG and 8-bit animated APNG (16-bit APNG is skipped).",
    },
    {
      id: "gif",
      label: "GIF",
      extensions: ["gif"],
      description: "Static and animated images; Standard mode compares every frame.",
    },
    {
      id: "webp",
      label: "WebP",
      extensions: ["webp"],
      description: "Static and animated WebP images.",
    },
    {
      id: "bmp",
      label: "BMP",
      extensions: ["bmp"],
      description: "Uncompressed and standard bitmap images.",
    },
    {
      id: "tiff",
      label: "TIFF",
      extensions: ["tif", "tiff"],
      description: "Single- and multi-page TIFF images; Standard mode compares every page.",
      webStandardLimited: true,
    },
    {
      id: "avif",
      label: "AVIF",
      extensions: ["avif"],
      description: "Still and animated AVIF images (decoded in pure Rust on native apps).",
    },
    {
      id: "heic",
      label: "HEIC",
      extensions: ["heic", "heif", "hif"],
      description:
        "Still and sequence HEIC/HEIF photos (pure Rust on native apps; Fast mode in browsers without native HEIC decoding).",
      webStandardLimited: true,
    },
  ],
  legacyDefaultFormatIds: ["jpg", "png", "gif", "webp", "bmp", "tiff"],
  newV3FormatIds: ["avif", "heic"],
  supportsMinSizeFilter: false,
  supportsVisualThumbnails: true,
  compareLibraryDescription:
    "Protected reference folders. Images inside a Library are never modified or removed.",
  compareTargetDescription:
    "Folders you want to clean up. Only Target images that match a Library image are shown and can be removed.",
  desktopInstallSubtitleWindows:
    "Install per-user with a Start Menu shortcut and Uninstall entry",
  desktopInstallSubtitleLinux:
    "Copy this AppImage to ~/.local/bin and add an app launcher entry",
  defaultOs: "windows",
  defaultArch: "x64",
  defaultInstallKind: "windows_portable",
  AppMark,
  HeroArt: ScanHeroArt,
};
