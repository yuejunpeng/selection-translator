# 划词翻译 · Local Codex（macOS & Ubuntu 全平台）

一个零第三方 API、零反向代理的划词翻译工具，同时支持 **Google Chrome 网页** 和 **浏览器外任意软件/本地 PDF（macOS & Ubuntu）**：

- **Chrome 插件（跨平台通用）**：网页选中词句 → 选区**右上角**自动弹出小图标 → 鼠标移上去即预加载 → 点击弹出四边/四角可自由拉伸的流式翻译框。
- **macOS 桌面 & PDF 版（`desktop/LocalTranslator.app`）**：菜单栏常驻，支持 macOS「预览」等软件划词弹右上角小图标 + 全局快捷键 `⌥ + T`（兼容 WPS/Chrome PDF/VS Code）+ 自动清理 PDF 断行。
- **Ubuntu 桌面 & PDF 版（`desktop-linux/local_translator_linux.py`）**：基于系统自带 GTK3，X11 下选中即弹右上角 `译` 小图标，X11/Wayland 均可绑定快捷键（如 `Alt + T`）随时翻译 Evince/Okular/WPS/终端中的文字，支持四边/四角自由拉伸与 PDF 自动合并断行。
- **本地 Codex 极速后端（`server/server.mjs`）**：直连本机官方 Codex CLI（`codex app-server`，默认 `gpt-6-luna` + `none` 极速档位 + `serviceTier: fast`），支持自动读取 macOS / Ubuntu GNOME 系统代理、阅读期缓存保活与本地 500 条持久化磁盘缓存，常态 **1.2~1.5 秒**出结果，重复词 **0ms** 秒出。

---

## 一、macOS 安装

### 前置条件
1. **Node.js 18+**（如未安装：`brew install node`）
2. **官方 Codex 登录态**（二选一）：
   - 安装最新版 **ChatGPT macOS 桌面端** 并登录订阅账号（推荐）
   - 或安装官方 CLI：`npm i -g @openai/codex && codex login`

### 一键安装
```bash
git clone <你的私有仓库地址> selection-translator
cd selection-translator
bash install.sh
```
然后：
1. **Chrome 插件**：打开 `chrome://extensions/` → 开启「开发者模式」→ 点「加载已解压的扩展程序」→ 选择 `extension` 目录。
2. **桌面/PDF 权限**：点右上角菜单栏 `译` →「辅助功能权限」→ 在系统设置中勾选 `LocalTranslator`。

---

## 二、Ubuntu 安装（支持 X11 & Wayland）

### 前置条件
1. **Node.js 18+** 与官方 **Codex CLI**（需最新支持 `gpt-6-luna` 的版本，如未支持可在插件弹窗切换到可用模型）：
   ```bash
   sudo apt update && sudo apt install -y nodejs npm python3-gi gir1.2-gtk-3.0 xclip xdotool wl-clipboard
   npm i -g @openai/codex
   codex login
   ```
   > 如果需要走本地代理（如 Clash Verge / Mihomo），登录和安装前先设置 `export HTTPS_PROXY=http://127.0.0.1:7897`；后台服务也会自动读取 Ubuntu GNOME 系统代理设置。

### 一键安装
```bash
git clone <你的私有仓库地址> selection-translator
cd selection-translator
bash install.sh
```
脚本会自动完成：
- 注册并启动 `systemd --user` 后台服务（`selection-translator.service`，开机自启）
- 配置并启动 Ubuntu 桌面/PDF 划词监听（`~/.config/autostart/local-translator.desktop`）

### Ubuntu 使用方式
1. **Chrome 网页**：打开 `chrome://extensions/` → 开启「开发者模式」→ 加载 `extension` 目录。
2. **本地 PDF（Evince / Okular / WPS / 终端等）**：
   - **X11 会话**：直接鼠标划选文字，右上角自动弹出 `译` 小图标，点击即翻译。
   - **Wayland 会话（Ubuntu 22.04/24.04 默认）或任意应用快捷键**：
     打开 **设置 → 键盘 → 查看和自定义快捷键 → 自定义快捷键**，添加一个快捷键（如 `Alt + T`），命令填：
     ```bash
     python3 /你的路径/selection-translator/desktop-linux/local_translator_linux.py --once
     ```
     在 PDF 或任意软件中划选文字后按 `Alt + T` 即可弹出可拉伸的流式翻译框。

---

## 三、常用维护命令

| 操作 | macOS | Ubuntu |
| --- | --- | --- |
| 检查服务健康 | `curl -s http://127.0.0.1:18765/api/health` | `curl -s http://127.0.0.1:18765/api/health` |
| 查看日志 | `tail -f ~/Library/Logs/selection-translator/stdout.log` | `journalctl --user -u selection-translator.service -f` |
| 重启服务 | `bash scripts/install-service.sh` | `systemctl --user restart selection-translator.service` |
| 卸载自启服务 | `bash scripts/uninstall-service.sh` | `bash scripts/uninstall-systemd-service.sh` |
