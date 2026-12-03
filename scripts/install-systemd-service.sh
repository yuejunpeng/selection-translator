#!/usr/bin/env bash
set -euo pipefail

SERVICE_NAME="selection-translator.service"
UNIT_DIR="$HOME/.config/systemd/user"
UNIT_FILE="$UNIT_DIR/$SERVICE_NAME"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
for candidate in "$HOME/.local/bin/node" "/usr/local/bin/node" "/usr/bin/node"; do
  if [ -z "$NODE_BIN" ] && [ -x "$candidate" ]; then
    NODE_BIN="$candidate"
  fi
done

if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  echo "Error: Node.js not found. Please install Node.js 18+ first." >&2
  exit 1
fi

NODE_DIR="$(dirname "$NODE_BIN")"
SERVICE_PATH="$NODE_DIR:$HOME/.local/bin:$HOME/.npm-global/bin:/usr/local/bin:/usr/bin:/bin"

mkdir -p "$UNIT_DIR"

PROXY_LINES=""
if [ -n "${HTTPS_PROXY:-}" ]; then
  PROXY_LINES="${PROXY_LINES}Environment=HTTPS_PROXY=${HTTPS_PROXY}
Environment=https_proxy=${HTTPS_PROXY}
"
fi
if [ -n "${HTTP_PROXY:-}" ]; then
  PROXY_LINES="${PROXY_LINES}Environment=HTTP_PROXY=${HTTP_PROXY}
Environment=http_proxy=${HTTP_PROXY}
"
fi
if [ -n "${ALL_PROXY:-}" ]; then
  PROXY_LINES="${PROXY_LINES}Environment=ALL_PROXY=${ALL_PROXY}
Environment=all_proxy=${ALL_PROXY}
"
fi

cat > "$UNIT_FILE" <<EOF
[Unit]
Description=Local Selection Translator (Codex CLI)
After=network-online.target

[Service]
Type=simple
WorkingDirectory=$PROJECT_DIR/server
ExecStart=$NODE_BIN $PROJECT_DIR/server/server.mjs
Restart=always
RestartSec=3
Environment=PATH=$SERVICE_PATH
$PROXY_LINES
[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now "$SERVICE_NAME"

echo "Installed and started systemd user service: $SERVICE_NAME"
echo "Check logs: journalctl --user -u $SERVICE_NAME -f"
