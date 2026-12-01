#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST_SCRIPT="${SCRIPT_DIR}/dlv_host.py"
TARGET_DIR="${HOME}/.mozilla/native-messaging-hosts"
TARGET_FILE="${TARGET_DIR}/dlv_host.json"

chmod +x "${HOST_SCRIPT}"
mkdir -p "${TARGET_DIR}"

cat > "${TARGET_FILE}" <<EOF
{
  "name": "dlv_host",
  "description": "DLV Firefox extension native messaging host for yt-dlp",
  "path": "${HOST_SCRIPT}",
  "type": "stdio",
  "allowed_extensions": [
    "dlv@local.extension"
  ]
}
EOF

echo "Installed native host manifest: ${TARGET_FILE}"
echo "Host script: ${HOST_SCRIPT}"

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
