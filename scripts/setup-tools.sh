#!/usr/bin/env bash
# Installs yt-dlp and ffmpeg into .tools/ when they are not already available.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOOLS="$ROOT/.tools"
mkdir -p "$TOOLS"

OS="$(uname -s)"
ARCH="$(uname -m)"

if [ -x "$TOOLS/yt-dlp" ]; then
  echo "yt-dlp: already in .tools/"
elif command -v yt-dlp >/dev/null 2>&1; then
  echo "yt-dlp: using the system install"
else
  case "$OS:$ARCH" in
    Linux:x86_64)   ASSET="yt-dlp_linux" ;;
    Linux:aarch64)  ASSET="yt-dlp_linux_aarch64" ;;
    Darwin:*)       ASSET="yt-dlp_macos" ;;
    *) echo "Install yt-dlp yourself, then run npm run setup again." >&2; exit 1 ;;
  esac
  echo "Downloading yt-dlp ($ASSET)..."
  curl -fL --retry 2 -o "$TOOLS/yt-dlp" "https://github.com/yt-dlp/yt-dlp/releases/latest/download/$ASSET"
  chmod +x "$TOOLS/yt-dlp"
fi

if [ -x "$TOOLS/ffmpeg" ]; then
  echo "ffmpeg: already in .tools/"
elif command -v ffmpeg >/dev/null 2>&1; then
  echo "ffmpeg: using the system install"
elif [ "$OS" = "Linux" ] && [ "$ARCH" = "x86_64" ]; then
  echo "Downloading ffmpeg..."
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  curl -fL --retry 2 -o "$TMP/ffmpeg.tar.xz" "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz"
  mkdir -p "$TMP/unpack"
  tar -xJf "$TMP/ffmpeg.tar.xz" -C "$TMP/unpack" --wildcards '*/bin/ffmpeg' '*/bin/ffprobe' --strip-components=2
  mv "$TMP/unpack/ffmpeg" "$TOOLS/ffmpeg"
  mv "$TMP/unpack/ffprobe" "$TOOLS/ffprobe"
  chmod +x "$TOOLS/ffmpeg" "$TOOLS/ffprobe"
else
  echo "Install ffmpeg with your package manager (for example: brew install ffmpeg), then run npm run setup again." >&2
  exit 1
fi

echo "Tools are ready."
