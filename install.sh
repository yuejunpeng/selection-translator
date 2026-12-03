#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "=== 划词翻译 · Local Codex 一键安装 ==="

# 1. Check Node.js
NODE_BIN="$(command -v node || true)"
for candidate in "$HOME/.local/bin/node" "/opt/homebrew/bin/node" "/usr/local/bin/node"; do
  if [ -z "$NODE_BIN" ] && [ -x "$candidate" ]; then
    NODE_BIN="$candidate"
  fi
done
if [ -z "$NODE_BIN" ]; then
  echo "❌ 未找到 Node.js，请先安装 Node.js 18+（例如：brew install node）"
  exit 1
fi
echo "✓ Node.js: $NODE_BIN ($("$NODE_BIN" -v))"

# 2. Check Codex CLI
CODEX_BIN=""
for candidate in "/Applications/ChatGPT.app/Contents/Resources/codex" "$HOME/.local/bin/codex" "/opt/homebrew/bin/codex" "/usr/local/bin/codex" "$(command -v codex || true)"; do
  if [ -n "$candidate" ] && [ -x "$candidate" ]; then
    CODEX_BIN="$candidate"
    break
  fi
done
if [ -z "$CODEX_BIN" ]; then
  echo "❌ 未找到官方 Codex CLI，请先安装 ChatGPT 桌面端或运行：npm i -g @openai/codex && codex login"
  exit 1
fi
echo "✓ Codex CLI: $CODEX_BIN ($("$CODEX_BIN" --version))"

# 3. Install & start background translation service
if [ "$(uname -s)" = "Darwin" ]; then
  echo ""
  echo "[1/2] 安装并启动本地后台翻译服务（开机自启）..."
  bash "$PROJECT_DIR/scripts/install-service.sh"

  echo ""
  echo "[2/2] 编译并启动 macOS 桌面/PDF 菜单栏应用..."
  if command -v swiftc >/dev/null 2>&1; then
    bash "$PROJECT_DIR/desktop/build-app.sh"
    pkill -x LocalTranslator 2>/dev/null || true
    open "$PROJECT_DIR/desktop/LocalTranslator.app"
    echo "✓ 桌面菜单栏程序已启动（顶部菜单栏会出现「译」图标）"
  else
    echo "⚠ 未检测到 Xcode Command Line Tools (swiftc)，跳过桌面 App 编译（可执行 xcode-select --install 后再运行 desktop/build-app.sh）"
  fi
else
  echo ""
  echo "非 macOS 系统，请直接运行以下命令启动本地翻译服务："
  echo "  node \"$PROJECT_DIR/server/server.mjs\""
fi

echo ""
echo "=== 最后一步：加载 Chrome 插件 ==="
echo "1. 打开 Chrome 地址栏输入：chrome://extensions/"
echo "2. 打开右上角「开发者模式」"
echo "3. 点击「加载已解压的扩展程序」，选择目录："
echo "   $PROJECT_DIR/extension"
echo ""
echo "检查后台服务状态：curl -s http://127.0.0.1:18765/api/health"
