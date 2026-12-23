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

    func recordLifecycle(_ event: String) {
        EditorLifecycleLog.logger.info("\(event, privacy: .public) editor=\(self.lifecycleID, privacy: .public)")
    }

    func markHidden() {
        revealGate.markHidden()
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
        NotificationCenter.default.removeObserver(self, name: NSApplication.didBecomeActiveNotification, object: nil)

        guard let window else {
            revealGate.markHidden()
            return
        }
        if !window.isVisible || !window.occlusionState.contains(.visible) {
            revealGate.markHidden()
        }
        NotificationCenter.default.addObserver(self, selector: #selector(windowWasRevealed(_:)), name: NSWindow.didChangeOcclusionStateNotification, object: window)
        NotificationCenter.default.addObserver(self, selector: #selector(windowBecameKey(_:)), name: NSWindow.didBecomeKeyNotification, object: window)
        NotificationCenter.default.addObserver(self, selector: #selector(applicationBecameActive(_:)), name: NSApplication.didBecomeActiveNotification, object: nil)
    }

    deinit { NotificationCenter.default.removeObserver(self) }

    /// Refresh the retained editor surface after its window transitions back from
    /// hidden or occluded state, deduplicating back-to-back activation events so
    /// already-visible windows do not flash or reflow needlessly.
    func refreshAfterReveal() {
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

            self.needsLayout = true
            self.layoutSubtreeIfNeeded()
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

    override func viewDidChangeEffectiveAppearance() { super.viewDidChangeEffectiveAppearance(); syncAppearance() }
    func syncAppearance(override appearanceOverride: NSAppearance? = nil) {
        if appearanceOverride == nil, appearance != nil {
            appearance = nil
        }
        let resolved: NSAppearance
        if let appearanceOverride {
            resolved = appearanceOverride
        } else if let app = NSApp, app.appearance == nil {
            resolved = app.effectiveAppearance
        } else {
            resolved = effectiveAppearance
        }
        var colors: [String: String] = [:]
        resolved.performAsCurrentDrawingAppearance {
            for (name, color) in [("surface", NSColor.windowBackgroundColor), ("control", .controlBackgroundColor), ("selected", .controlColor), ("label", .labelColor), ("secondary", .secondaryLabelColor), ("separator", .separatorColor)] {
                guard let rgb = color.usingColorSpace(.sRGB) else { continue }
                colors["--native-" + name] = "rgba(\(Int(rgb.redComponent * 255)),\(Int(rgb.greenComponent * 255)),\(Int(rgb.blueComponent * 255)),\(rgb.alphaComponent))"
            }
        }
        guard let data = try? JSONSerialization.data(withJSONObject: colors), let json = String(data: data, encoding: .utf8) else { return }
        let appearance = resolved.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? "dark" : "light"
        evaluateJavaScript("""
            document.documentElement.dataset.appearance = '\(appearance)';
            for (const [key, value] of Object.entries(\(json))) document.documentElement.style.setProperty(key, value);
            window.syncPreviewBackdropControl?.();
            """, completionHandler: nil)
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
        web.appearance = appearance.selection.nsAppearance
        web.recordLifecycle("created")
        web.navigationDelegate = bridge; web.setValue(false, forKey: "drawsBackground"); bridge.webView = web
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
