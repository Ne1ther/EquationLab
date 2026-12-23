import SwiftUI
import AppKit

// List creates rows for layout and accessibility before they become visible.
// NSView's clip chain is the authority; creating a row alone must not rasterize it.
struct FormulaThumbnailVisibility: NSViewRepresentable {
    let key: String
    let enabled: Bool
    let onVisible: () -> Void
    let onHidden: () -> Void

    func makeNSView(context: Context) -> FormulaThumbnailVisibilityView { FormulaThumbnailVisibilityView() }
    func updateNSView(_ view: FormulaThumbnailVisibilityView, context: Context) {
        if view.key != key { view.release(); view.key = key }
        view.enabled = enabled
        view.onVisible = onVisible
        view.onHidden = onHidden
        view.scheduleCheck()
    }
    static func dismantleNSView(_ view: FormulaThumbnailVisibilityView, coordinator: ()) { view.enabled = false }
}

final class FormulaThumbnailVisibilityView: NSView {
    var key = ""
    var enabled = false {
        didSet {
            if !enabled {
                release()
                stopObserving()
            }
        }
    }
    var requested = false
    var onVisible: (() -> Void)?
    var onHidden: (() -> Void)?
    private weak var clip: NSClipView?
    private var observation: NSObjectProtocol?
    private var scheduled = false

    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func viewDidMoveToWindow() { super.viewDidMoveToWindow(); scheduleCheck() }
    override func viewDidMoveToSuperview() { super.viewDidMoveToSuperview(); scheduleCheck() }
    override func layout() { super.layout(); scheduleCheck() }

    func scheduleCheck() {
        guard enabled, !scheduled else { return }
        scheduled = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.scheduled = false
            guard self.enabled else { return }
            self.observeClip()
            self.checkVisibility()
        }
    }
    private func stopObserving() {
        if let observation { NotificationCenter.default.removeObserver(observation) }
        observation = nil
        clip = nil
    }
    private func observeClip() {
        let current = enclosingScrollView?.contentView
        guard current !== clip else { return }
        stopObserving()
        clip = current
        if let current {
            current.postsBoundsChangedNotifications = true
            observation = NotificationCenter.default.addObserver(forName: NSView.boundsDidChangeNotification, object: current, queue: .main) { [weak self] _ in self?.checkVisibility() }
        }
    }
    private func checkVisibility() {
        guard enabled, window?.isVisible == true, !isHiddenOrHasHiddenAncestor,
              bounds.width > 0, bounds.height > 0, !visibleRect.isEmpty else { release(); return }
        guard !requested else { return }
        requested = true
        onVisible?()
    }
    func release() { if requested { requested = false; onHidden?() } }
    deinit { if let observation { NotificationCenter.default.removeObserver(observation) } }
}
