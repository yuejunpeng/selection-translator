#!/usr/bin/env bash
set -euo pipefail

SERVICE_NAME="selection-translator.service"
UNIT_FILE="$HOME/.config/systemd/user/$SERVICE_NAME"

systemctl --user disable --now "$SERVICE_NAME" 2>/dev/null || true
rm -f "$UNIT_FILE"
systemctl --user daemon-reload 2>/dev/null || true

echo "Stopped and removed $SERVICE_NAME"
