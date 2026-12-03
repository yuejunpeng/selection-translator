#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
APP_PATH="$PROJECT_DIR/desktop/LocalTranslator.app"

if [ ! -d "$APP_PATH" ]; then
  bash "$PROJECT_DIR/desktop/build-app.sh"
fi

open "$APP_PATH"
echo "Launched: $APP_PATH"
