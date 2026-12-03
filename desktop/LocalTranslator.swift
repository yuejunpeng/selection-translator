import AppKit
import ApplicationServices
import Carbon
import Foundation

// MARK: - Settings

final class AppSettings {
    static let shared = AppSettings()
    private let defaults = UserDefaults.standard

    var serverUrl: String {
        get { defaults.string(forKey: "serverUrl") ?? "http://127.0.0.1:18765" }
        set { defaults.set(newValue, forKey: "serverUrl") }
    }
    var model: String {
        get { defaults.string(forKey: "model") ?? "gpt-6-luna" }
        set { defaults.set(newValue, forKey: "model") }
    }
    var effort: String {
        get { defaults.string(forKey: "effort") ?? "none" }
        set { defaults.set(newValue, forKey: "effort") }
    }
    var targetLang: String {
        get { defaults.string(forKey: "targetLang") ?? "auto" }
        set { defaults.set(newValue, forKey: "targetLang") }
    }
    var selectionIconEnabled: Bool {
        get { defaults.object(forKey: "selectionIconEnabled") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "selectionIconEnabled") }
    }
    var hideInChrome: Bool {
        get { defaults.object(forKey: "hideInChrome") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "hideInChrome") }
    }
    var cleanPdf: Bool {
        get { defaults.object(forKey: "cleanPdf") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "cleanPdf") }
    }
    var popupWidth: CGFloat {
        get {
            let v = defaults.double(forKey: "popupWidth")
            return v >= 260 ? CGFloat(v) : 390
        }
        set { defaults.set(Double(newValue), forKey: "popupWidth") }
    }
    var popupHeight: CGFloat {
        get {
            let v = defaults.double(forKey: "popupHeight")
            return v >= 180 ? CGFloat(v) : 250
        }
        set { defaults.set(Double(newValue), forKey: "popupHeight") }
    }
}

// MARK: - SSE Translator Client

final class SSETranslator: NSObject, URLSessionDataDelegate {
    private var session: URLSession?
    private var task: URLSessionDataTask?
    private var buffer = Data()

    var onStart: ((String, String) -> Void)?
    var onDelta: ((String) -> Void)?
    var onDone: ((String, Int, Bool) -> Void)?
    var onError: ((String) -> Void)?

    func start(text: String, targetLang: String, noCache: Bool = false) {
        cancel()
        buffer.removeAll()

        let base = AppSettings.shared.serverUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: "\(base)/api/translate") else {
            onError?("无效的本地服务地址")
            return
        }

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = 45

        let payload: [String: Any] = [
            "text": text,
            "targetLang": targetLang,
            "model": AppSettings.shared.model,
            "effort": AppSettings.shared.effort,
            "cleanPdf": AppSettings.shared.cleanPdf,
            "stream": true,
            "noCache": noCache,
        ]
        req.httpBody = try? JSONSerialization.data(withJSONObject: payload)

        let config = URLSessionConfiguration.ephemeral
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: config, delegate: self, delegateQueue: .main)
        task = session?.dataTask(with: req)
        task?.resume()
    }

    func cancel() {
        task?.cancel()
        task = nil
        session?.invalidateAndCancel()
        session = nil
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        buffer.append(data)
        let separator = Data([0x0A, 0x0A]) // \n\n
        while let range = buffer.range(of: separator) {
            let chunk = buffer.subdata(in: 0..<range.lowerBound)
            buffer.removeSubrange(0..<range.upperBound)
            guard let block = String(data: chunk, encoding: .utf8) else { continue }
            for line in block.components(separatedBy: "\n") {
                if line.hasPrefix("data:") {
                    let jsonStr = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
                    handleEvent(jsonStr)
                }
            }
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let err = error as NSError?, err.code == NSURLErrorCancelled {
            return
        }
        if let err = error {
            onError?("无法连接本地翻译服务 (127.0.0.1:18765)：\(err.localizedDescription)")
        }
    }

    private func handleEvent(_ jsonStr: String) {
        guard let data = jsonStr.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = obj["type"] as? String else { return }

        switch type {
        case "start":
            let model = obj["model"] as? String ?? AppSettings.shared.model
            let effort = obj["effort"] as? String ?? AppSettings.shared.effort
            onStart?(model, effort)
        case "delta":
            if let delta = obj["delta"] as? String {
                onDelta?(delta)
            }
        case "done":
            let text = obj["text"] as? String ?? ""
            let durationMs = obj["durationMs"] as? Int ?? 0
            let cached = obj["cached"] as? Bool ?? false
            onDone?(text, durationMs, cached)
        case "error":
            let msg = obj["error"] as? String ?? "翻译失败"
            onError?(msg)
        default:
            break
        }
    }
}

// MARK: - Selection Reader (Accessibility + Safe Clipboard Fallback)

enum SelectionReader {
    static func isTrusted(prompt: Bool = false) -> Bool {
        let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: prompt] as CFDictionary
        return AXIsProcessTrustedWithOptions(opts)
    }

    static func readSelectedTextViaAX() -> String? {
        guard isTrusted(prompt: false) else { return nil }
        let systemWide = AXUIElementCreateSystemWide()
        var focusedRef: CFTypeRef?
        let err = AXUIElementCopyAttributeValue(systemWide, kAXFocusedUIElementAttribute as CFString, &focusedRef)
        guard err == .success, let focusedEl = focusedRef else { return nil }

        var selectedRef: CFTypeRef?
        let textErr = AXUIElementCopyAttributeValue(
            focusedEl as! AXUIElement,
            kAXSelectedTextAttribute as CFString,
            &selectedRef
        )
        if textErr == .success, let str = selectedRef as? String {
            let trimmed = str.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { return trimmed }
        }
        return nil
    }

    /// Reads selected text via AX first; if the app doesn't expose AXSelectedText (e.g. WPS/Chrome PDF/Electron),
    /// saves the clipboard, triggers Cmd+C, reads the copied string, and restores the original clipboard.
    static func readSelectedTextWithFallback(completion: @escaping (String?) -> Void) {
        if let ax = readSelectedTextViaAX() {
            completion(ax)
            return
        }

        let pb = NSPasteboard.general
        let prevChangeCount = pb.changeCount
        let savedItems: [[NSPasteboard.PasteboardType: Data]] = (pb.pasteboardItems ?? []).map { item in
            var dict: [NSPasteboard.PasteboardType: Data] = [:]
            for type in item.types {
                if let d = item.data(forType: type) {
                    dict[type] = d
                }
            }
            return dict
        }

        sendCommandC()

        DispatchQueue.main.asyncAfter(deadline: .now() + 0.14) {
            let copied: String?
            if pb.changeCount != prevChangeCount {
                copied = pb.string(forType: .string)?.trimmingCharacters(in: .whitespacesAndNewlines)
            } else {
                copied = nil
            }

            // Restore previous clipboard contents
            if pb.changeCount != prevChangeCount {
                pb.clearContents()
                if !savedItems.isEmpty {
                    let restored: [NSPasteboardItem] = savedItems.map { dict in
                        let item = NSPasteboardItem()
                        for (t, d) in dict {
                            item.setData(d, forType: t)
                        }
                        return item
                    }
                    pb.writeObjects(restored)
                }
            }

            completion((copied?.isEmpty == false) ? copied : nil)
        }
    }

    private static func sendCommandC() {
        let src = CGEventSource(stateID: .combinedSessionState)
        let keyDown = CGEvent(keyboardEventSource: src, virtualKey: CGKeyCode(kVK_ANSI_C), keyDown: true)
        keyDown?.flags = .maskCommand
        let keyUp = CGEvent(keyboardEventSource: src, virtualKey: CGKeyCode(kVK_ANSI_C), keyDown: false)
        keyUp?.flags = .maskCommand
        keyDown?.post(tap: .cghidEventTap)
        keyUp?.post(tap: .cghidEventTap)
    }
}

// MARK: - Floating Trigger Icon Panel

final class TriggerIconPanel: NSPanel {
    var onClicked: (() -> Void)?
    private let button = NSButton()

    init() {
        super.init(
            contentRect: NSRect(x: 0, y: 0, width: 32, height: 32),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        isFloatingPanel = true
        level = .popUpMenu
        backgroundColor = .clear
        isOpaque = false
        hasShadow = true
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
        ignoresMouseEvents = false

        let container = NSView(frame: NSRect(x: 0, y: 0, width: 32, height: 32))
        container.wantsLayer = true
        container.layer?.cornerRadius = 9
        container.layer?.backgroundColor = NSColor.systemBlue.cgColor
        container.layer?.borderWidth = 1
        container.layer?.borderColor = NSColor.white.withAlphaComponent(0.28).cgColor

        button.frame = container.bounds
        button.isBordered = false
        button.title = "译"
        button.font = NSFont.systemFont(ofSize: 15, weight: .semibold)
        button.contentTintColor = .white
        button.target = self
        button.action = #selector(handleClick)
        button.toolTip = "点击翻译 (Local Codex)"

        container.addSubview(button)
        contentView = container
    }

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    @objc private func handleClick() {
        orderOut(nil)
        onClicked?()
    }

    func showNear(point: NSPoint) {
        let screen = NSScreen.screens.first { NSMouseInRect(point, $0.frame, false) } ?? NSScreen.main
        let vf = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        // Top-right of mouse release / selection
        var x = point.x + 8
        var y = point.y + 8
        x = min(max(x, vf.minX + 8), vf.maxX - 40)
        y = min(max(y, vf.minY + 8), vf.maxY - 40)
        setFrameOrigin(NSPoint(x: x, y: y))
        orderFrontRegardless()
    }
}

// MARK: - Resizable Translation Popup Panel

final class TranslationPopupPanel: NSPanel, NSWindowDelegate {
    private let translator = SSETranslator()
    private let sourceLabel = NSTextField(wrappingLabelWithString: "")
    private let resultTextView = NSTextView()
    private let statusLabel = NSTextField(labelWithString: "准备就绪")
    private let badgeLabel = NSTextField(labelWithString: "gpt-6-luna · low")
    private let langPopup = NSPopUpButton(frame: .zero, pullsDown: false)
    private let pinButton = NSButton()
    private let copyButton = NSButton()

    private var currentSourceText = ""
    private var currentTranslation = ""
    private var isPinned = false

    init() {
        let w = AppSettings.shared.popupWidth
        let h = AppSettings.shared.popupHeight
        super.init(
            contentRect: NSRect(x: 0, y: 0, width: w, height: h),
            styleMask: [.titled, .closable, .resizable, .fullSizeContentView, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        delegate = self
        isFloatingPanel = true
        level = .floating
        titleVisibility = .hidden
        titlebarAppearsTransparent = true
        isMovableByWindowBackground = true
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        minSize = NSSize(width: 280, height: 180)
        maxSize = NSSize(width: 1000, height: 860)

        standardWindowButton(.closeButton)?.isHidden = true
        standardWindowButton(.miniaturizeButton)?.isHidden = true
        standardWindowButton(.zoomButton)?.isHidden = true

        setupUI()
        wireTranslator()
    }

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    override func cancelOperation(_ sender: Any?) {
        closePopup(force: true)
    }

    func windowDidResize(_ notification: Notification) {
        AppSettings.shared.popupWidth = frame.width
        AppSettings.shared.popupHeight = frame.height
    }

    var pinned: Bool { isPinned }

    private func setupUI() {
        let root = NSView()
        root.translatesAutoresizingMaskIntoConstraints = false
        contentView = root

        // Header bar
        let header = NSView()
        header.translatesAutoresizingMaskIntoConstraints = false
        header.wantsLayer = true
        header.layer?.backgroundColor = NSColor.controlBackgroundColor.cgColor

        let logo = NSTextField(labelWithString: "译")
        logo.translatesAutoresizingMaskIntoConstraints = false
        logo.alignment = .center
        logo.font = .systemFont(ofSize: 11, weight: .bold)
        logo.textColor = .white
        logo.wantsLayer = true
        logo.layer?.backgroundColor = NSColor.systemBlue.cgColor
        logo.layer?.cornerRadius = 5

        let title = NSTextField(labelWithString: "翻译")
        title.translatesAutoresizingMaskIntoConstraints = false
        title.font = .systemFont(ofSize: 13, weight: .semibold)
        title.textColor = .labelColor

        badgeLabel.translatesAutoresizingMaskIntoConstraints = false
        badgeLabel.font = .systemFont(ofSize: 10.5, weight: .medium)
        badgeLabel.textColor = .secondaryLabelColor

        langPopup.translatesAutoresizingMaskIntoConstraints = false
        langPopup.controlSize = .small
        langPopup.addItems(withTitles: ["自动", "译为中文", "译为英文"])
        langPopup.target = self
        langPopup.action = #selector(langChanged)

        let retryBtn = makeIconButton(symbol: "arrow.clockwise", tooltip: "重新翻译", action: #selector(retryClicked))
        pinButton.translatesAutoresizingMaskIntoConstraints = false
        pinButton.bezelStyle = .recessed
        pinButton.setButtonType(.pushOnPushOff)
        pinButton.isBordered = false
        pinButton.image = NSImage(systemSymbolName: "pin", accessibilityDescription: "固定窗口")
        pinButton.toolTip = "固定窗口"
        pinButton.target = self
        pinButton.action = #selector(pinClicked)

        let closeBtn = makeIconButton(symbol: "xmark", tooltip: "关闭 (Esc)", action: #selector(closeClicked))

        header.addSubview(logo)
        header.addSubview(title)
        header.addSubview(badgeLabel)
        header.addSubview(langPopup)
        header.addSubview(retryBtn)
        header.addSubview(pinButton)
        header.addSubview(closeBtn)

        let sep1 = NSBox()
        sep1.boxType = .separator
        sep1.translatesAutoresizingMaskIntoConstraints = false

        // Source text preview (2 lines max)
        sourceLabel.translatesAutoresizingMaskIntoConstraints = false
        sourceLabel.font = .systemFont(ofSize: 12)
        sourceLabel.textColor = .secondaryLabelColor
        sourceLabel.maximumNumberOfLines = 2
        sourceLabel.lineBreakMode = .byTruncatingTail

        let sep2 = NSBox()
        sep2.boxType = .separator
        sep2.translatesAutoresizingMaskIntoConstraints = false

        // Scrollable translation body
        let scrollView = NSScrollView()
        scrollView.translatesAutoresizingMaskIntoConstraints = false
        scrollView.hasVerticalScroller = true
        scrollView.drawsBackground = false
        scrollView.borderType = .noBorder

        resultTextView.isEditable = false
        resultTextView.isSelectable = true
        resultTextView.drawsBackground = false
        resultTextView.font = .systemFont(ofSize: 14.5)
        resultTextView.textColor = .labelColor
        resultTextView.textContainerInset = NSSize(width: 10, height: 10)
        resultTextView.isVerticallyResizable = true
        resultTextView.isHorizontallyResizable = false
        resultTextView.autoresizingMask = [.width]
        resultTextView.textContainer?.widthTracksTextView = true
        scrollView.documentView = resultTextView

        let sep3 = NSBox()
        sep3.boxType = .separator
        sep3.translatesAutoresizingMaskIntoConstraints = false

        // Footer bar
        let footer = NSView()
        footer.translatesAutoresizingMaskIntoConstraints = false
        footer.wantsLayer = true
        footer.layer?.backgroundColor = NSColor.controlBackgroundColor.cgColor

        statusLabel.translatesAutoresizingMaskIntoConstraints = false
        statusLabel.font = .systemFont(ofSize: 11.5)
        statusLabel.textColor = .secondaryLabelColor

        copyButton.translatesAutoresizingMaskIntoConstraints = false
        copyButton.title = "复制译文"
        copyButton.bezelStyle = .rounded
        copyButton.controlSize = .small
        copyButton.isEnabled = false
        copyButton.target = self
        copyButton.action = #selector(copyClicked)

        footer.addSubview(statusLabel)
        footer.addSubview(copyButton)

        root.addSubview(header)
        root.addSubview(sep1)
        root.addSubview(sourceLabel)
        root.addSubview(sep2)
        root.addSubview(scrollView)
        root.addSubview(sep3)
        root.addSubview(footer)

        NSLayoutConstraint.activate([
            header.topAnchor.constraint(equalTo: root.topAnchor),
            header.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            header.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            header.heightAnchor.constraint(equalToConstant: 38),

            logo.leadingAnchor.constraint(equalTo: header.leadingAnchor, constant: 12),
            logo.centerYAnchor.constraint(equalTo: header.centerYAnchor),
            logo.widthAnchor.constraint(equalToConstant: 20),
            logo.heightAnchor.constraint(equalToConstant: 20),

            title.leadingAnchor.constraint(equalTo: logo.trailingAnchor, constant: 7),
            title.centerYAnchor.constraint(equalTo: header.centerYAnchor),

            badgeLabel.leadingAnchor.constraint(equalTo: title.trailingAnchor, constant: 8),
            badgeLabel.centerYAnchor.constraint(equalTo: header.centerYAnchor),

            closeBtn.trailingAnchor.constraint(equalTo: header.trailingAnchor, constant: -8),
            closeBtn.centerYAnchor.constraint(equalTo: header.centerYAnchor),
            closeBtn.widthAnchor.constraint(equalToConstant: 24),
            closeBtn.heightAnchor.constraint(equalToConstant: 24),

            pinButton.trailingAnchor.constraint(equalTo: closeBtn.leadingAnchor, constant: -2),
            pinButton.centerYAnchor.constraint(equalTo: header.centerYAnchor),
            pinButton.widthAnchor.constraint(equalToConstant: 24),
            pinButton.heightAnchor.constraint(equalToConstant: 24),

            retryBtn.trailingAnchor.constraint(equalTo: pinButton.leadingAnchor, constant: -2),
            retryBtn.centerYAnchor.constraint(equalTo: header.centerYAnchor),
            retryBtn.widthAnchor.constraint(equalToConstant: 24),
            retryBtn.heightAnchor.constraint(equalToConstant: 24),

            langPopup.trailingAnchor.constraint(equalTo: retryBtn.leadingAnchor, constant: -6),
            langPopup.centerYAnchor.constraint(equalTo: header.centerYAnchor),

            sep1.topAnchor.constraint(equalTo: header.bottomAnchor),
            sep1.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            sep1.trailingAnchor.constraint(equalTo: root.trailingAnchor),

            sourceLabel.topAnchor.constraint(equalTo: sep1.bottomAnchor, constant: 7),
            sourceLabel.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 12),
            sourceLabel.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -12),

            sep2.topAnchor.constraint(equalTo: sourceLabel.bottomAnchor, constant: 7),
            sep2.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            sep2.trailingAnchor.constraint(equalTo: root.trailingAnchor),

            scrollView.topAnchor.constraint(equalTo: sep2.bottomAnchor),
            scrollView.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            scrollView.bottomAnchor.constraint(equalTo: sep3.topAnchor),

            sep3.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            sep3.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            sep3.bottomAnchor.constraint(equalTo: footer.topAnchor),

            footer.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            footer.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            footer.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            footer.heightAnchor.constraint(equalToConstant: 36),

            statusLabel.leadingAnchor.constraint(equalTo: footer.leadingAnchor, constant: 12),
            statusLabel.centerYAnchor.constraint(equalTo: footer.centerYAnchor),

            copyButton.trailingAnchor.constraint(equalTo: footer.trailingAnchor, constant: -10),
            copyButton.centerYAnchor.constraint(equalTo: footer.centerYAnchor),
        ])
    }

    private func makeIconButton(symbol: String, tooltip: String, action: Selector) -> NSButton {
        let btn = NSButton()
        btn.translatesAutoresizingMaskIntoConstraints = false
        btn.isBordered = false
        btn.image = NSImage(systemSymbolName: symbol, accessibilityDescription: tooltip)
        btn.toolTip = tooltip
        btn.target = self
        btn.action = action
        return btn
    }

    private func wireTranslator() {
        translator.onStart = { [weak self] model, effort in
            self?.badgeLabel.stringValue = "\(model) · \(effort)"
            self?.statusLabel.stringValue = "翻译中..."
        }
        translator.onDelta = { [weak self] delta in
            guard let self else { return }
            if self.currentTranslation.isEmpty {
                self.resultTextView.textColor = .labelColor
                self.resultTextView.string = ""
            }
            self.currentTranslation += delta
            self.resultTextView.string = self.currentTranslation
            self.copyButton.isEnabled = !self.currentTranslation.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        translator.onDone = { [weak self] text, durationMs, cached in
            guard let self else { return }
            if !text.isEmpty {
                self.currentTranslation = text
                self.resultTextView.textColor = .labelColor
                self.resultTextView.string = text
            }
            self.copyButton.isEnabled = !self.currentTranslation.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            if cached {
                self.statusLabel.stringValue = "缓存命中 · \(durationMs)ms"
            } else {
                let sec = String(format: "%.1fs", Double(durationMs) / 1000.0)
                self.statusLabel.stringValue = "完成 · \(sec)"
            }
        }
        translator.onError = { [weak self] err in
            guard let self else { return }
            self.resultTextView.textColor = .systemRed
            self.resultTextView.string = err
            self.statusLabel.stringValue = "出错"
        }
    }

    func showAndTranslate(text: String, near point: NSPoint) {
        currentSourceText = text
        sourceLabel.stringValue = text.replacingOccurrences(of: "\n", with: " ")

        let lang = AppSettings.shared.targetLang
        langPopup.selectItem(at: lang == "zh" ? 1 : (lang == "en" ? 2 : 0))
        badgeLabel.stringValue = "\(AppSettings.shared.model) · \(AppSettings.shared.effort)"

        let screen = NSScreen.screens.first { NSMouseInRect(point, $0.frame, false) } ?? NSScreen.main
        let vf = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let w = min(AppSettings.shared.popupWidth, vf.width - 24)
        let h = min(AppSettings.shared.popupHeight, vf.height - 24)

        var x = point.x - 20
        var y = point.y - h - 14
        if y < vf.minY + 12 {
            y = min(point.y + 18, vf.maxY - h - 12)
        }
        x = min(max(x, vf.minX + 12), vf.maxX - w - 12)
        y = min(max(y, vf.minY + 12), vf.maxY - h - 12)

        setFrame(NSRect(x: x, y: y, width: w, height: h), display: true)
        orderFrontRegardless()
        startTranslate(noCache: false)
    }

    func closePopup(force: Bool) {
        if isPinned && !force { return }
        translator.cancel()
        orderOut(nil)
        if force {
            isPinned = false
            pinButton.state = .off
            pinButton.contentTintColor = nil
        }
    }

    private func selectedTargetLang() -> String {
        switch langPopup.indexOfSelectedItem {
        case 1: return "zh"
        case 2: return "en"
        default: return "auto"
        }
    }

    private func startTranslate(noCache: Bool) {
        guard !currentSourceText.isEmpty else { return }
        currentTranslation = ""
        copyButton.isEnabled = false
        copyButton.title = "复制译文"
        resultTextView.textColor = .secondaryLabelColor
        resultTextView.string = "正在用本地 Codex 翻译..."
        statusLabel.stringValue = "连接本地 Codex..."
        translator.start(text: currentSourceText, targetLang: selectedTargetLang(), noCache: noCache)
    }

    @objc private func langChanged() {
        startTranslate(noCache: false)
    }

    @objc private func retryClicked() {
        startTranslate(noCache: true)
    }

    @objc private func pinClicked() {
        isPinned = (pinButton.state == .on)
        pinButton.contentTintColor = isPinned ? .systemBlue : nil
    }

    @objc private func closeClicked() {
        closePopup(force: true)
    }

    @objc private func copyClicked() {
        guard !currentTranslation.isEmpty else { return }
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString(currentTranslation, forType: .string)
        copyButton.title = "✓ 已复制"
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.4) { [weak self] in
            self?.copyButton.title = "复制译文"
        }
    }
}

// MARK: - Global Hotkey Manager (Option+T & Option+Shift+T)

final class HotkeyManager {
    static let shared = HotkeyManager()
    private var hotKeyRefs: [EventHotKeyRef?] = []
    private var handlerRef: EventHandlerRef?
    var onTranslateSelection: (() -> Void)?
    var onTranslateClipboard: (() -> Void)?

    func register() {
        var eventType = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let selfPtr = Unmanaged.passUnretained(self).toOpaque()
        InstallEventHandler(
            GetApplicationEventTarget(),
            { _, event, userData -> OSStatus in
                guard let userData, let event else { return noErr }
                var hotKeyID = EventHotKeyID()
                let status = GetEventParameter(
                    event,
                    EventParamName(kEventParamDirectObject),
                    EventParamType(typeEventHotKeyID),
                    nil,
                    MemoryLayout<EventHotKeyID>.size,
                    nil,
                    &hotKeyID
                )
                if status == noErr {
                    let mgr = Unmanaged<HotkeyManager>.fromOpaque(userData).takeUnretainedValue()
                    DispatchQueue.main.async {
                        if hotKeyID.id == 1 {
                            mgr.onTranslateSelection?()
                        } else if hotKeyID.id == 2 {
                            mgr.onTranslateClipboard?()
                        }
                    }
                }
                return noErr
            },
            1,
            &eventType,
            selfPtr,
            &handlerRef
        )

        let sig: OSType = 0x4C435452 // 'LCTR'
        var ref1: EventHotKeyRef?
        RegisterEventHotKey(
            UInt32(kVK_ANSI_T),
            UInt32(optionKey),
            EventHotKeyID(signature: sig, id: 1),
            GetApplicationEventTarget(),
            0,
            &ref1
        )
        hotKeyRefs.append(ref1)

        var ref2: EventHotKeyRef?
        RegisterEventHotKey(
            UInt32(kVK_ANSI_T),
            UInt32(optionKey | shiftKey),
            EventHotKeyID(signature: sig, id: 2),
            GetApplicationEventTarget(),
            0,
            &ref2
        )
        hotKeyRefs.append(ref2)
    }
}

// MARK: - App Delegate

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var statusItem: NSStatusItem!
    private let triggerPanel = TriggerIconPanel()
    private let popupPanel = TranslationPopupPanel()

    private var statusMenuItem: NSMenuItem!
    private var axMenuItem: NSMenuItem!
    private var enableIconItem: NSMenuItem!
    private var hideChromeItem: NSMenuItem!
    private var cleanPdfItem: NSMenuItem!

    private var mouseDownPoint: NSPoint?
    private var mouseDownTime: TimeInterval = 0
    private var pendingSelectedText: String = ""
    private var pendingAnchorPoint: NSPoint = .zero

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMenuBar()
        setupPanels()
        setupGlobalMonitors()
        setupHotkeys()
        refreshHealth()
        refreshAccessibilityState()
    }

    private func setupMenuBar() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let btn = statusItem.button {
            btn.title = "译"
            btn.font = .systemFont(ofSize: 13, weight: .semibold)
        }

        let menu = NSMenu()
        statusMenuItem = NSMenuItem(title: "本地服务：检查中...", action: #selector(refreshHealthAction), keyEquivalent: "")
        statusMenuItem.target = self
        menu.addItem(statusMenuItem)

        axMenuItem = NSMenuItem(title: "辅助功能权限：检查中...", action: #selector(requestAccessibility), keyEquivalent: "")
        axMenuItem.target = self
        menu.addItem(axMenuItem)

        menu.addItem(.separator())

        let transSel = NSMenuItem(title: "翻译当前选中文本 (⌥T)", action: #selector(translateSelectionNow), keyEquivalent: "")
        transSel.target = self
        menu.addItem(transSel)

        let transClip = NSMenuItem(title: "翻译剪贴板文本 (⌥⇧T)", action: #selector(translateClipboardNow), keyEquivalent: "")
        transClip.target = self
        menu.addItem(transClip)

        menu.addItem(.separator())

        enableIconItem = NSMenuItem(title: "启用桌面划词右上角小图标", action: #selector(toggleSelectionIcon), keyEquivalent: "")
        enableIconItem.target = self
        enableIconItem.state = AppSettings.shared.selectionIconEnabled ? .on : .off
        menu.addItem(enableIconItem)

        hideChromeItem = NSMenuItem(title: "Chrome 中隐藏桌面小图标（避免重复）", action: #selector(toggleHideChrome), keyEquivalent: "")
        hideChromeItem.target = self
        hideChromeItem.state = AppSettings.shared.hideInChrome ? .on : .off
        menu.addItem(hideChromeItem)

        cleanPdfItem = NSMenuItem(title: "PDF 自动合并断行与连字符", action: #selector(toggleCleanPdf), keyEquivalent: "")
        cleanPdfItem.target = self
        cleanPdfItem.state = AppSettings.shared.cleanPdf ? .on : .off
        menu.addItem(cleanPdfItem)

        menu.addItem(.separator())

        let quitItem = NSMenuItem(title: "退出桌面划词翻译", action: #selector(quitApp), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        statusItem.menu = menu
    }

    private func setupPanels() {
        triggerPanel.onClicked = { [weak self] in
            guard let self else { return }
            if !self.pendingSelectedText.isEmpty {
                self.popupPanel.showAndTranslate(text: self.pendingSelectedText, near: self.pendingAnchorPoint)
            }
        }
    }

    private func setupHotkeys() {
        HotkeyManager.shared.onTranslateSelection = { [weak self] in
            self?.translateSelectionNow()
        }
        HotkeyManager.shared.onTranslateClipboard = { [weak self] in
            self?.translateClipboardNow()
        }
        HotkeyManager.shared.register()
    }

    private func setupGlobalMonitors() {
        NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown]) { [weak self] _ in
            guard let self else { return }
            let loc = NSEvent.mouseLocation
            // Hide trigger & unpinned popup when clicking elsewhere
            if !self.triggerPanel.frame.contains(loc) {
                self.triggerPanel.orderOut(nil)
            }
            if self.popupPanel.isVisible && !self.popupPanel.frame.contains(loc) {
                self.popupPanel.closePopup(force: false)
            }
            self.mouseDownPoint = loc
            self.mouseDownTime = Date().timeIntervalSince1970
        }

        NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseUp]) { [weak self] event in
            guard let self else { return }
            guard AppSettings.shared.selectionIconEnabled else { return }
            guard SelectionReader.isTrusted(prompt: false) else { return }

            let upLoc = NSEvent.mouseLocation
            if self.triggerPanel.frame.contains(upLoc) || (self.popupPanel.isVisible && self.popupPanel.frame.contains(upLoc)) {
                return
            }

            if AppSettings.shared.hideInChrome,
               NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "com.google.Chrome" {
                return
            }

            let isDrag: Bool
            if let down = self.mouseDownPoint {
                isDrag = hypot(upLoc.x - down.x, upLoc.y - down.y) >= 6
            } else {
                isDrag = false
            }
            let isMultiClick = event.clickCount >= 2

            guard isDrag || isMultiClick else { return }

            DispatchQueue.main.asyncAfter(deadline: .now() + 0.07) { [weak self] in
                guard let self else { return }
                guard let text = SelectionReader.readSelectedTextViaAX(), !text.isEmpty else { return }
                self.pendingSelectedText = text
                // Place icon near the top-right corner of the selection/drag region
                let topRightX = max(self.mouseDownPoint?.x ?? upLoc.x, upLoc.x)
                let topRightY = max(self.mouseDownPoint?.y ?? upLoc.y, upLoc.y)
                self.pendingAnchorPoint = NSPoint(x: topRightX, y: topRightY)
                self.triggerPanel.showNear(point: self.pendingAnchorPoint)
            }
        }

        NSEvent.addGlobalMonitorForEvents(matching: [.scrollWheel]) { [weak self] _ in
            self?.triggerPanel.orderOut(nil)
        }
    }

    @objc private func translateSelectionNow() {
        let loc = NSEvent.mouseLocation
        triggerPanel.orderOut(nil)
        if !SelectionReader.isTrusted(prompt: false) {
            _ = SelectionReader.isTrusted(prompt: true)
            refreshAccessibilityState()
            return
        }
        SelectionReader.readSelectedTextWithFallback { [weak self] text in
            guard let self, let text, !text.isEmpty else { return }
            self.popupPanel.showAndTranslate(text: text, near: loc)
        }
    }

    @objc private func translateClipboardNow() {
        let loc = NSEvent.mouseLocation
        triggerPanel.orderOut(nil)
        guard let text = NSPasteboard.general.string(forType: .string)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !text.isEmpty else { return }
        popupPanel.showAndTranslate(text: text, near: loc)
    }

    @objc private func refreshHealthAction() {
        refreshHealth()
        refreshAccessibilityState()
    }

    private func refreshHealth() {
        let base = AppSettings.shared.serverUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: "\(base)/api/health") else { return }
        URLSession.shared.dataTask(with: url) { [weak self] data, _, _ in
            DispatchQueue.main.async {
                guard let self else { return }
                if let data,
                   let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                   (obj["ok"] as? Bool) == true {
                    let warm = (obj["warmReady"] as? Bool) == true ? "已预热·极速" : "预热中"
                    self.statusMenuItem.title = "本地服务：已连接 (\(warm))"
                } else {
                    self.statusMenuItem.title = "本地服务：未连接 (点击刷新)"
                }
            }
        }.resume()
    }

    private func refreshAccessibilityState() {
        let trusted = SelectionReader.isTrusted(prompt: false)
        axMenuItem.title = trusted
            ? "辅助功能权限：已授权 ✓"
            : "辅助功能权限：未授权（点击前往开启）"
    }

    @objc private func requestAccessibility() {
        _ = SelectionReader.isTrusted(prompt: true)
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
            NSWorkspace.shared.open(url)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { [weak self] in
            self?.refreshAccessibilityState()
        }
    }

    @objc private func toggleSelectionIcon() {
        AppSettings.shared.selectionIconEnabled.toggle()
        enableIconItem.state = AppSettings.shared.selectionIconEnabled ? .on : .off
    }

    @objc private func toggleHideChrome() {
        AppSettings.shared.hideInChrome.toggle()
        hideChromeItem.state = AppSettings.shared.hideInChrome ? .on : .off
    }

    @objc private func toggleCleanPdf() {
        AppSettings.shared.cleanPdf.toggle()
        cleanPdfItem.state = AppSettings.shared.cleanPdf ? .on : .off
    }

    @objc private func quitApp() {
        NSApplication.shared.terminate(nil)
    }
}

// MARK: - Main

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = AppDelegate()
app.delegate = delegate
app.run()
