#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${SCRIPT_DIR}"

python3 -m pip install --upgrade pyinstaller
python3 -m PyInstaller --onefile --console --clean --name marf_host marf_host.py

echo "Built: ${SCRIPT_DIR}/dist/marf_host"
echo "Run ./native-host/install.sh to register it with Firefox."
