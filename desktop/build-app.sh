#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="$SCRIPT_DIR/LocalTranslator.app"
BIN_DIR="$APP_DIR/Contents/MacOS"
RES_DIR="$APP_DIR/Contents/Resources"

mkdir -p "$BIN_DIR" "$RES_DIR"

cat > "$APP_DIR/Contents/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleExecutable</key>
  <string>LocalTranslator</string>
  <key>CFBundleIdentifier</key>
  <string>com.local.selection-translator-app</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>LocalTranslator</string>
  <key>CFBundleDisplayName</key>
  <string>划词翻译</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
EOF

echo "Compiling LocalTranslator.swift..."
SDK_PATH="/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk"
SDK_ARGS=()
if [ -d "$SDK_PATH" ]; then
  SDK_ARGS=(-sdk "$SDK_PATH")
fi

swiftc -O "${SDK_ARGS[@]}" \
  "$SCRIPT_DIR/LocalTranslator.swift" \
  -framework AppKit \
  -framework ApplicationServices \
  -framework Carbon \
  -o "$BIN_DIR/LocalTranslator"

codesign --force --deep --sign - "$APP_DIR" 2>/dev/null || true
echo "Built: $APP_DIR"
