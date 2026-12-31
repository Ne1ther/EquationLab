import SwiftUI
import WebKit
import AppKit
import OSLog

enum EditorLifecycleLog {
    static let logger = Logger(subsystem: "app.equationlab.mac", category: "EditorLifecycle")
}

enum RevealRefreshReason: Equatable {
    case occlusionChanged
    case becameKey
    case becameActive
    case explicitReveal
}

enum RevealRefreshDecision: Equatable {
    case skip
    case refreshSurface(dispatchResize: Bool)
}

struct RevealRefreshGate {
    let throttleInterval: TimeInterval
    private(set) var wasHiddenOrOccluded: Bool = true
    private(set) var lastRefreshTimestamp: TimeInterval? = nil
    private(set) var lastRefreshedBounds: CGSize? = nil

    init(throttleInterval: TimeInterval = 0.12) {
        self.throttleInterval = throttleInterval
    }

    mutating func markHidden() {
        wasHiddenOrOccluded = true
    }

    mutating func evaluate(
        windowVisible: Bool,
        appActive: Bool,
        windowOccluded: Bool,
        boundsSize: CGSize,
        now: TimeInterval
    ) -> RevealRefreshDecision {
        if !windowVisible || windowOccluded {
            wasHiddenOrOccluded = true
            return .skip
        }
        guard appActive else { return .skip }

        let boundsChanged: Bool
        if let previous = lastRefreshedBounds {
            boundsChanged = abs(previous.width - boundsSize.width) > 0.5 || abs(previous.height - boundsSize.height) > 0.5
        } else {
            boundsChanged = false
        }

        let revealedFromHidden = wasHiddenOrOccluded
        if let last = lastRefreshTimestamp, now - last < throttleInterval, !boundsChanged {
            if revealedFromHidden { wasHiddenOrOccluded = false }
            return .skip
        }

        guard revealedFromHidden || boundsChanged else {
            return .skip
        }

        wasHiddenOrOccluded = false
        lastRefreshTimestamp = now
        lastRefreshedBounds = boundsSize
        return .refreshSurface(dispatchResize: boundsChanged)
    }
}

final class EquationWKWebView: WKWebView {
    let lifecycleID = UUID().uuidString
    private var revealRefreshScheduled = false
    private var revealGate = RevealRefreshGate()
    private var lastCaretActivity: Bool?

    func recordLifecycle(_ event: String) {
        EditorLifecycleLog.logger.info("\(event, privacy: .public) editor=\(self.lifecycleID, privacy: .public)")
    }

    func markHidden() {
        revealGate.markHidden()
        setCaretActivity(false)
    }

    // A retained WebKit document can keep its DOM focus after the window
    // resigns key. Stop only the animation, leaving IME and selection intact.
    func syncCaretActivity(force: Bool = false) {
        let active = window.map {
            $0.isKeyWindow && $0.isVisible && !$0.isMiniaturized &&
                $0.occlusionState.contains(.visible) && NSApp.isActive
        } ?? false
        setCaretActivity(active, force: force)
    }

    private func setCaretActivity(_ active: Bool, force: Bool = false) {
        guard force || lastCaretActivity != active else { return }
        lastCaretActivity = active
        evaluateJavaScript("window.nativeSetEditorActive?.(\(active))", completionHandler: nil)
    }

    override func selectAll(_ sender: Any?) {
        evaluateJavaScript("window.nativeSelectAllForKeyboard?.() === true") { [weak self] result, _ in
            DispatchQueue.main.async {
                guard let self else { return }
                guard (result as? Bool) != true else { return }
                self.performDefaultSelectAll(sender)
            }
        }
    }

    private func performDefaultSelectAll(_ sender: Any?) {
        super.selectAll(sender)
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        NotificationCenter.default.removeObserver(self, name: NSWindow.didChangeOcclusionStateNotification, object: nil)
        NotificationCenter.default.removeObserver(self, name: NSWindow.didBecomeKeyNotification, object: nil)
        NotificationCenter.default.removeObserver(self, name: NSWindow.didResignKeyNotification, object: nil)
        NotificationCenter.default.removeObserver(self, name: NSApplication.didBecomeActiveNotification, object: nil)
        NotificationCenter.default.removeObserver(self, name: NSApplication.didResignActiveNotification, object: nil)

        guard let window else {
            markHidden()
            return
        }
        if !window.isVisible || !window.occlusionState.contains(.visible) {
            revealGate.markHidden()
        }
        NotificationCenter.default.addObserver(self, selector: #selector(windowWasRevealed(_:)), name: NSWindow.didChangeOcclusionStateNotification, object: window)
        NotificationCenter.default.addObserver(self, selector: #selector(windowBecameKey(_:)), name: NSWindow.didBecomeKeyNotification, object: window)
        NotificationCenter.default.addObserver(self, selector: #selector(editorResignedFocus(_:)), name: NSWindow.didResignKeyNotification, object: window)
        NotificationCenter.default.addObserver(self, selector: #selector(applicationBecameActive(_:)), name: NSApplication.didBecomeActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(editorResignedFocus(_:)), name: NSApplication.didResignActiveNotification, object: nil)
        syncCaretActivity()
    }

    deinit { NotificationCenter.default.removeObserver(self) }

    /// Refresh the retained editor surface after its window transitions back from
    /// hidden or occluded state, deduplicating back-to-back activation events so
    /// already-visible windows do not flash or reflow needlessly.
    func refreshAfterReveal() {
        syncCaretActivity()
        if let window, !window.isVisible || !window.occlusionState.contains(.visible) {
            revealGate.markHidden()
            return
        }
        guard window?.isVisible == true, NSApp.isActive, !revealRefreshScheduled else { return }
        revealRefreshScheduled = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.revealRefreshScheduled = false
            guard let window = self.window else {
                self.revealGate.markHidden()
                return
            }
            let occluded = !window.occlusionState.contains(.visible)
            let decision = self.revealGate.evaluate(
                windowVisible: window.isVisible,
                appActive: NSApp.isActive,
                windowOccluded: occluded,
                boundsSize: self.bounds.size,
                now: CFAbsoluteTimeGetCurrent()
            )
            guard case .refreshSurface(let dispatchResize) = decision else { return }

            // A retained surface of the same size only needs a repaint.
            // Forcing layout on every activation blocks the first frame.
            if dispatchResize {
                self.needsLayout = true
                self.layoutSubtreeIfNeeded()
            }
            self.setNeedsDisplay(self.bounds)
            self.layer?.setNeedsDisplay()
            let script = dispatchResize
                ? "window.dispatchEvent(new Event('resize')); window.nativeRefreshEditorSurface?.()"
                : "window.nativeRefreshEditorSurface?.()"
            self.evaluateJavaScript(script, completionHandler: nil)
            self.recordLifecycle("reveal_refresh")
        }
    }

    @objc private func windowWasRevealed(_ notification: Notification) { refreshAfterReveal() }
    @objc private func windowBecameKey(_ notification: Notification) { refreshAfterReveal() }
    @objc private func applicationBecameActive(_ notification: Notification) { refreshAfterReveal() }
    @objc private func editorResignedFocus(_ notification: Notification) { setCaretActivity(false) }

    func prepareSurface(appearance target: NSAppearance?) {
        appearance = target
        // Keep WKWebView's opaque drawsBackground default. Use the same
        // palette before first paint and on subsequent appearance changes.
        configuration.userContentController.addUserScript(WKUserScript(
            source: updateSurface(for: target ?? effectiveAppearance),
            injectionTime: .atDocumentStart, forMainFrameOnly: true
        ))
    }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        syncAppearance()
    }

    func syncAppearance(override appearanceOverride: NSAppearance? = nil) {
        evaluateJavaScript(updateSurface(for: appearanceOverride ?? effectiveAppearance), completionHandler: nil)
    }

    private func updateSurface(for resolved: NSAppearance) -> String {
        var colors: [String: String] = [:]
        resolved.performAsCurrentDrawingAppearance {
            // WebKit stores the resolved color, not the dynamic AppKit color.
            underPageBackgroundColor = NSColor.windowBackgroundColor.usingColorSpace(.sRGB) ?? .windowBackgroundColor
            for (name, color) in [("surface", NSColor.windowBackgroundColor), ("control", .controlBackgroundColor), ("selected", .controlColor), ("label", .labelColor), ("secondary", .secondaryLabelColor), ("separator", .separatorColor)] {
                guard let rgb = color.usingColorSpace(.sRGB) else { continue }
                let channels = [rgb.redComponent, rgb.greenComponent, rgb.blueComponent].map { Int(($0 * 255).rounded()) }
                colors["--native-" + name] = "rgba(\(channels[0]),\(channels[1]),\(channels[2]),\(rgb.alphaComponent))"
            }
        }
        guard let data = try? JSONSerialization.data(withJSONObject: colors), let json = String(data: data, encoding: .utf8) else { return "" }
        let appearance = resolved.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? "dark" : "light"
        return """
            document.documentElement.dataset.appearance = '\(appearance)';
            for (const [key, value] of Object.entries(\(json))) document.documentElement.style.setProperty(key, value);
            window.syncPreviewBackdropControl?.();
            """
    }
}

struct EquationWebView: NSViewRepresentable {
    let bridge: DesktopBridge
    @ObservedObject private var appearance: InterfaceAppearanceState

    init(bridge: DesktopBridge) {
        self.bridge = bridge
        _appearance = ObservedObject(wrappedValue: bridge.appearanceState)
    }

    func makeNSView(context: Context) -> WKWebView {
        // Loading the local WebKit editor and starting its private engine are
        // independent; overlap them without submitting an editor request.
        bridge.prewarmEngine()
        let configuration = WKWebViewConfiguration(); configuration.userContentController.add(bridge, name: "native")
        let web = EquationWKWebView(frame: .zero, configuration: configuration)
        web.prepareSurface(appearance: appearance.selection.nsAppearance)
        web.recordLifecycle("created")
        web.navigationDelegate = bridge
        bridge.webView = web
        if let root = Bundle.main.resourceURL?.appendingPathComponent("web"), let file = Bundle.main.resourceURL?.appendingPathComponent("web/index.html") {
            web.loadFileURL(file, allowingReadAccessTo: root)
        }
        return web
    }
    func updateNSView(_ nsView: WKWebView, context: Context) {
        let target = appearance.selection.nsAppearance
        if nsView.appearance?.name != target?.name {
            nsView.appearance = target
            (nsView as? EquationWKWebView)?.syncAppearance(override: target)
        }
    }
}
