#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIST_BIN="${SCRIPT_DIR}/dist/dlv_host"
HOST_SCRIPT="${SCRIPT_DIR}/dlv_host.py"

if [[ "$(uname -s)" == "Darwin" ]]; then
  TARGET_DIR="${HOME}/Library/Application Support/Mozilla/NativeMessagingHosts"
else
  TARGET_DIR="${HOME}/.mozilla/native-messaging-hosts"
fi
TARGET_FILE="${TARGET_DIR}/dlv_host.json"

chmod +x "${HOST_SCRIPT}"
if [[ -f "${DIST_BIN}" ]]; then
  chmod +x "${DIST_BIN}"
  HOST_TARGET="${DIST_BIN}"
else
  HOST_TARGET="${HOST_SCRIPT}"
fi

mkdir -p "${TARGET_DIR}"

cat > "${TARGET_FILE}" <<EOF
{
  "name": "dlv_host",
  "description": "Media Archiver (DLV) Firefox extension native messaging host for yt-dlp",
  "path": "${HOST_TARGET}",
  "type": "stdio",
  "allowed_extensions": [
    "media-archiver@vrum.github.io"
  ]
}
EOF

echo "Installed native host manifest: ${TARGET_FILE}"
echo "Host target: ${HOST_TARGET}"

if command -v yt-dlp >/dev/null 2>&1; then
  echo "yt-dlp found: $(yt-dlp --version)"
else
  echo "WARNING: yt-dlp not found in PATH. Install yt-dlp to download pages/streams."
fi

if command -v ffmpeg >/dev/null 2>&1; then
  echo "ffmpeg found: $(command -v ffmpeg)"
else
  echo "NOTE: ffmpeg not found. Some yt-dlp formats need ffmpeg for merging."
fi
