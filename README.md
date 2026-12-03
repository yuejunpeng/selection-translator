# 划词翻译 · Local Codex（Chrome 插件 + macOS 桌面/PDF 版）

一个零第三方 API、零反向代理的划词翻译工具，同时支持 **Google Chrome 网页** 和 **浏览器外任意软件（如 macOS 预览 PDF、WPS、VS Code、微信、飞书等）**。

## 在新电脑上安装（macOS 一键部署）

### 前置条件
1. **Node.js 18+**（如未安装：`brew install node`）
2. **官方 Codex CLI 并已登录 ChatGPT 订阅**：
   - 方式 A：安装最新版 **ChatGPT macOS 桌面端** 并登录账号（推荐，内置最新 `codex`）
   - 方式 B：终端安装 `npm i -g @openai/codex`，然后运行 `codex login` 登录

### 1. 复制项目文件夹
将整个 `selection-translator` 文件夹复制到新电脑的任意目录（例如 `~/selection-translator`）。

### 2. 运行一键安装脚本（macOS）
在终端进入该目录并运行：
```bash
cd ~/selection-translator
bash install.sh
```
脚本会自动完成：
- 安装并启动本地后台翻译服务（监听 `127.0.0.1:18765`，开机自启，默认 `gpt-6-luna` + `none` 极速档位）
- 编译并启动原生 macOS 菜单栏桌面/PDF 翻译程序 `desktop/LocalTranslator.app`

> **如果是 Windows / Linux 电脑**：
> 仅需安装 Node.js 18+ 和 `npm i -g @openai/codex && codex login`，运行 `node server/server.mjs` 启动本地服务，再按下面第 3 步加载 Chrome 插件即可（`desktop/LocalTranslator.app` 仅支持 macOS）。

### 3. 在 Chrome 加载插件
1. 打开 Chrome，地址栏输入 `chrome://extensions/`
2. 开启右上角 **开发者模式**
3. 点击 **加载已解压的扩展程序**，选择本目录下的 `extension` 文件夹即可

### 4. macOS 桌面/PDF 划词首次授权（可选）
如需在浏览器外（如本地 PDF）使用划词小图标和 `⌥ + T` 快捷键：
1. 点击屏幕右上角菜单栏的 **`译`** 图标
2. 点击 **辅助功能权限：未授权（点击前往开启）**
3. 在「系统设置 → 隐私与安全性 → 辅助功能」中勾选 **`LocalTranslator`** 即可。

## 常用维护命令

- 检查后台服务状态：`curl -s http://127.0.0.1:18765/api/health`
- 重启后台服务：`bash scripts/install-service.sh`
- 卸载开机自启：`bash scripts/uninstall-service.sh`
- 重新编译桌面 App：`bash desktop/build-app.sh`
