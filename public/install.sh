#!/bin/sh
set -eu

REPO="honneground/duplicate-image-cleaner"
PAGES_URL="https://honneground.github.io/duplicate-image-cleaner"
METHOD="${DIC_METHOD:-auto}"
VERSION="${DIC_VERSION:-}"

die() {
  printf 'Error: %s\n' "$1" >&2
  exit 1
}

have_cmd() {
  command -v "$1" >/dev/null 2>&1
}

fetch() {
  url="$1"
  out="$2"
  if have_cmd curl; then
    curl -fsSL -H "User-Agent: duplicate-image-cleaner-installer" "$url" -o "$out"
  elif have_cmd wget; then
    wget -qO "$out" --header="User-Agent: duplicate-image-cleaner-installer" "$url"
  else
    die "Neither curl nor wget is available."
  fi
}

fetch_stdout() {
  url="$1"
  if have_cmd curl; then
    curl -fsSL -H "User-Agent: duplicate-image-cleaner-installer" "$url"
  elif have_cmd wget; then
    wget -qO- --header="User-Agent: duplicate-image-cleaner-installer" "$url"
  else
    die "Neither curl nor wget is available."
  fi
}

OS="$(uname -s)"
if [ "$OS" != "Linux" ]; then
  die "This installer only supports Linux (detected: $OS)."
fi

RAW_ARCH="$(uname -m)"
case "$RAW_ARCH" in
  x86_64|amd64) ARCH="x64" ;;
  aarch64|arm64) ARCH="arm64" ;;
  *) die "Unsupported Linux architecture: $RAW_ARCH" ;;
esac

if [ -z "$VERSION" ]; then
  API_URL="https://api.github.com/repos/${REPO}/releases/latest"
  VERSION="$(fetch_stdout "$API_URL" | tr -d '\r\n' | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"
  if [ -z "$VERSION" ]; then
    die "Could not determine the latest release version from GitHub."
  fi
fi

case "$METHOD" in
  auto)
    if have_cmd apt-get && have_cmd dpkg; then
      METHOD="deb"
    else
      METHOD="appimage"
    fi
    ;;
  deb|appimage) ;;
  *) die "Invalid DIC_METHOD '$METHOD' (expected auto, deb, or appimage)." ;;
esac

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

BASE_URL="https://github.com/${REPO}/releases/download/${VERSION}"

if [ "$METHOD" = "deb" ]; then
  ASSET="duplicate-image-cleaner-${VERSION}-linux-${ARCH}.deb"
  DEB_PATH="${TMP_DIR}/${ASSET}"
  printf 'Downloading %s...\n' "$ASSET"
  fetch "${BASE_URL}/${ASSET}" "$DEB_PATH"

  if [ "$(id -u)" -eq 0 ]; then
    apt-get install -y "$DEB_PATH"
  elif have_cmd sudo; then
    if ! sudo apt-get install -y "$DEB_PATH"; then
      die "Failed to install .deb with sudo. You can retry without root using: curl -fsSL ${PAGES_URL}/install.sh | DIC_METHOD=appimage sh"
    fi
  else
    die "sudo is required to install a .deb package. Retry using: curl -fsSL ${PAGES_URL}/install.sh | DIC_METHOD=appimage sh"
  fi
  printf 'Installed Duplicate Image Cleaner %s (%s) via .deb.\n' "$VERSION" "$ARCH"
else
  if [ -z "${HOME:-}" ]; then
    die "HOME environment variable is not set."
  fi
  ASSET="duplicate-image-cleaner-${VERSION}-linux-${ARCH}.AppImage"
  TARGET_BIN="${HOME}/.local/bin/duplicate-image-cleaner.AppImage"
  ICON_PATH="${HOME}/.local/share/icons/hicolor/192x192/apps/duplicate-image-cleaner.png"
  DESKTOP_PATH="${HOME}/.local/share/applications/duplicate-image-cleaner.desktop"

  mkdir -p "$(dirname "$TARGET_BIN")" "$(dirname "$ICON_PATH")" "$(dirname "$DESKTOP_PATH")"
  printf 'Downloading %s...\n' "$ASSET"
  fetch "${BASE_URL}/${ASSET}" "${TMP_DIR}/${ASSET}"
  mv -f "${TMP_DIR}/${ASSET}" "$TARGET_BIN"
  chmod 0755 "$TARGET_BIN"

  fetch "${PAGES_URL}/icons/icon-192.png" "$ICON_PATH" 2>/dev/null || true

  cat > "$DESKTOP_PATH" <<EOF
[Desktop Entry]
Type=Application
Name=Duplicate Image Cleaner
Comment=Find and safely remove exact duplicate images
Exec="${TARGET_BIN}"
Icon=duplicate-image-cleaner
Categories=Utility;Graphics;
Terminal=false
EOF

  if have_cmd update-desktop-database; then
    update-desktop-database "$(dirname "$DESKTOP_PATH")" >/dev/null 2>&1 || true
  fi

  printf 'Installed Duplicate Image Cleaner %s (%s) to %s\n' "$VERSION" "$ARCH" "$TARGET_BIN"
fi
