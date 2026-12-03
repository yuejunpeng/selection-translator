#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
AUTOSTART_DIR="$HOME/.config/autostart"
DESKTOP_FILE="$AUTOSTART_DIR/local-translator.desktop"

if ! python3 -c "import gi; gi.require_version('Gtk', '3.0'); from gi.repository import Gtk" 2>/dev/null; then
  echo "⚠ 缺少 GTK3 Python 绑定，请先在 Ubuntu 上安装："
  echo "  sudo apt update && sudo apt install -y python3-gi gir1.2-gtk-3.0 xclip xdotool wl-clipboard"
  exit 1
fi

mkdir -p "$AUTOSTART_DIR"
cat > "$DESKTOP_FILE" <<EOF
[Desktop Entry]
Type=Application
Name=划词翻译 (Local Codex)
Comment=Ubuntu 桌面与本地 PDF 划词翻译
Exec=python3 $PROJECT_DIR/desktop-linux/local_translator_linux.py
Terminal=false
X-GNOME-Autostart-enabled=true
EOF

echo "✓ 已写入开机自启：$DESKTOP_FILE"

if [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; then
  pkill -f "local_translator_linux.py" 2>/dev/null || true
  nohup python3 "$PROJECT_DIR/desktop-linux/local_translator_linux.py" >/dev/null 2>&1 &
  echo "✓ Ubuntu 桌面划词监听已启动"
fi
