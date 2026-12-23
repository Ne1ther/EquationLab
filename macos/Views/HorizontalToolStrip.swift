import SwiftUI
import AppKit

struct HorizontalStripEdgeFade: Equatable {
    let leadingWidth: CGFloat
    let trailingWidth: CGFloat

    static func resolve(
        contentMinX: CGFloat,
        contentMaxX: CGFloat,
        viewportWidth: CGFloat,
        maxFadeWidth: CGFloat = 26
    ) -> HorizontalStripEdgeFade {
        guard contentMinX.isFinite, contentMaxX.isFinite, viewportWidth.isFinite,
              viewportWidth > 2, maxFadeWidth > 0 else {
            return HorizontalStripEdgeFade(leadingWidth: 0, trailingWidth: 0)
        }
        let cap = min(maxFadeWidth, viewportWidth * 0.25)
        let leadingOverflow = max(0, -contentMinX)
        let trailingOverflow = max(0, contentMaxX - viewportWidth)
        let leadingWidth: CGFloat = leadingOverflow > 1 ? min(cap, max(12, leadingOverflow)) : 0
        let trailingWidth: CGFloat = trailingOverflow > 1 ? min(cap, max(12, trailingOverflow)) : 0
        return HorizontalStripEdgeFade(leadingWidth: leadingWidth, trailingWidth: trailingWidth)
    }
}

struct HorizontalStripIndicators: Equatable {
    static let controlsWidth: CGFloat = 58
    let overflow: Bool
    let edgeFade: HorizontalStripEdgeFade

    init(content: CGRect = .zero, availableWidth: CGFloat = 0) {
        overflow = content.width > availableWidth + 1
        edgeFade = overflow
            ? .resolve(contentMinX: content.minX, contentMaxX: content.maxX,
                       viewportWidth: availableWidth - Self.controlsWidth)
            : HorizontalStripEdgeFade(leadingWidth: 0, trailingWidth: 0)
    }
}

enum HorizontalWheelDecision: Equatable {
    case ignore
    case passThroughToNative
    case scrollBy(CGFloat)

    static func resolve(
        scrollingDeltaX: CGFloat,
        scrollingDeltaY: CGFloat,
        deltaX: CGFloat,
        deltaY: CGFloat,
        hasPreciseDeltas: Bool,
        hasTrackpadPhase: Bool
    ) -> HorizontalWheelDecision {
        let dx = abs(scrollingDeltaX) > 0.001 ? scrollingDeltaX : deltaX
        let dy = abs(scrollingDeltaY) > 0.001 ? scrollingDeltaY : deltaY
        let useHorizontal = abs(dx) >= abs(dy)
        let primary = useHorizontal ? dx : dy
        guard abs(primary) > 0.001 else { return .ignore }
        // Only true macOS trackpad continuous horizontal gestures pass directly
        // to NSScrollView for native 120Hz rubber-band momentum. Mouse thumb/tilt
        // wheels (both discrete and driver-smoothed) and vertical wheel events
        // scroll the clip view directly so every mouse works reliably.
        if useHorizontal && hasPreciseDeltas && hasTrackpadPhase {
            return .passThroughToNative
        }
        let step = hasPreciseDeltas ? primary : primary * 20
        return .scrollBy(-step)
    }
}

/// Bridges the enclosing `NSScrollView` of a horizontal SwiftUI `ScrollView` so
/// mouse horizontal/vertical wheel events scroll smoothly and `<` / `>` page
/// buttons animate without `.scrollPosition` fighting native momentum.
@MainActor
private final class HorizontalScrollHandle {
    weak var scrollView: NSScrollView?

    func scrollBy(deltaX: CGFloat, animated: Bool) {
        guard let scrollView, let documentView = scrollView.documentView else { return }
        let clipView = scrollView.contentView
        let maxX = max(0, documentView.bounds.width - clipView.bounds.width)
        guard maxX > 0.5 else { return }
        let targetX = min(maxX, max(0, clipView.bounds.origin.x + deltaX))
        let targetPoint = NSPoint(x: targetX, y: clipView.bounds.origin.y)
        if animated {
            NSAnimationContext.runAnimationGroup { context in
                context.duration = 0.18
                context.timingFunction = CAMediaTimingFunction(name: .easeOut)
                clipView.animator().setBoundsOrigin(targetPoint)
            } completionHandler: { [weak scrollView] in
                Task { @MainActor in
                    guard let scrollView else { return }
                    scrollView.reflectScrolledClipView(scrollView.contentView)
                }
            }
        } else {
            clipView.scroll(to: targetPoint)
            scrollView.reflectScrolledClipView(clipView)
        }
    }

    func resetToLeading() {
        guard let scrollView else { return }
        let clipView = scrollView.contentView
        let origin = NSPoint(x: 0, y: clipView.bounds.origin.y)
        clipView.scroll(to: origin)
        scrollView.reflectScrolledClipView(clipView)
    }
}

private struct HorizontalWheelBridge: NSViewRepresentable {
    let handle: HorizontalScrollHandle

    final class BridgeView: NSView {
        weak var handle: HorizontalScrollHandle?
        private var wheelMonitor: Any?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            attachEnclosingScrollView()
            if window != nil {
                installMonitorIfNeeded()
            } else {
                removeMonitor()
            }
        }

        override func layout() {
            super.layout()
            attachEnclosingScrollView()
        }

        deinit {
            if let monitor = wheelMonitor {
                NSEvent.removeMonitor(monitor)
            }
        }

        private func attachEnclosingScrollView() {
            guard let scrollView = enclosingScrollView else { return }
            scrollView.horizontalScrollElasticity = .allowed
            scrollView.verticalScrollElasticity = .none
            handle?.scrollView = scrollView
        }

        private func installMonitorIfNeeded() {
            guard wheelMonitor == nil else { return }
            wheelMonitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
                guard let self,
                      let scrollView = self.enclosingScrollView,
                      let window = scrollView.window,
                      event.window === window,
                      !scrollView.isHiddenOrHasHiddenAncestor else {
                    return event
                }
                let localPoint = scrollView.convert(event.locationInWindow, from: nil)
                guard scrollView.bounds.contains(localPoint) else { return event }
                guard let documentView = scrollView.documentView else { return event }
                let clipView = scrollView.contentView
                let maxX = max(0, documentView.bounds.width - clipView.bounds.width)
                guard maxX > 0.5 else { return event }

                let hasTrackpadPhase = !event.phase.isEmpty || !event.momentumPhase.isEmpty
                switch HorizontalWheelDecision.resolve(
                    scrollingDeltaX: event.scrollingDeltaX,
                    scrollingDeltaY: event.scrollingDeltaY,
                    deltaX: event.deltaX,
                    deltaY: event.deltaY,
                    hasPreciseDeltas: event.hasPreciseScrollingDeltas,
                    hasTrackpadPhase: hasTrackpadPhase
                ) {
                case .ignore, .passThroughToNative:
                    return event
                case .scrollBy(let deltaX):
                    let currentX = clipView.bounds.origin.x
                    let nextX = min(maxX, max(0, currentX + deltaX))
                    if abs(nextX - currentX) > 0.05 {
                        clipView.scroll(to: NSPoint(x: nextX, y: clipView.bounds.origin.y))
                        scrollView.reflectScrolledClipView(clipView)
                    }
                    return nil
                }
            }
        }

        func removeMonitor() {
            if let monitor = wheelMonitor {
                NSEvent.removeMonitor(monitor)
                wheelMonitor = nil
            }
        }
    }

    func makeNSView(context: Context) -> BridgeView {
        let view = BridgeView()
        view.handle = handle
        return view
    }

    func updateNSView(_ nsView: BridgeView, context: Context) {
        nsView.handle = handle
    }

    static func dismantleNSView(_ nsView: BridgeView, coordinator: ()) {
        nsView.removeMonitor()
    }
}

/// Native trackpad and mouse-wheel horizontal scrolling remain available.
/// Overflow also exposes ordinary buttons so a wheel or gesture is never required.
struct HorizontalToolStrip<Item: Identifiable, Content: View>: View {
    let title: String
    let items: [Item]
    let height: CGFloat
    let itemWidth: CGFloat
    var spacing: CGFloat = 7
    var revealID: Item.ID? = nil
    let previousLabel: String
    let nextLabel: String
    @ViewBuilder let content: (Item) -> Content
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var scrollHandle = HorizontalScrollHandle()
    @State private var indicators = HorizontalStripIndicators()
    @State private var space = UUID()

    var body: some View {
        GeometryReader { geometry in
            let availableWidth = geometry.size.width
            let overflow = indicators.overflow
            let viewport = availableWidth - (overflow ? HorizontalStripIndicators.controlsWidth : 0)
            let edgeFade = indicators.edgeFade
            ScrollViewReader { proxy in
                HStack(spacing: 5) {
                    if overflow {
                        pageButton(-1, viewport: viewport)
                            .disabled(edgeFade.leadingWidth == 0)
                    }
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: spacing) {
                            ForEach(items) { item in content(item).id(item.id) }
                        }
                        .fixedSize(horizontal: true, vertical: false)
                        .background {
                            ZStack {
                                HorizontalWheelBridge(handle: scrollHandle)
                                GeometryReader { contentGeometry in
                                    let next = HorizontalStripIndicators(
                                        content: contentGeometry.frame(in: .named(space)),
                                        availableWidth: availableWidth
                                    )
                                    Color.clear.onChange(of: next, initial: true) { _, value in
                                        if indicators != value { indicators = value }
                                    }
                                }
                            }
                        }
                    }
                    .coordinateSpace(name: space)
                    .mask {
                        if (edgeFade.leadingWidth > 0 || edgeFade.trailingWidth > 0), viewport > 1 {
                            let leftStop = min(0.25, Double(edgeFade.leadingWidth / viewport))
                            let rightStop = max(0.75, 1.0 - Double(edgeFade.trailingWidth / viewport))
                            LinearGradient(
                                stops: [
                                    .init(color: edgeFade.leadingWidth > 0 ? .clear : .black, location: 0),
                                    .init(color: .black, location: leftStop),
                                    .init(color: .black, location: rightStop),
                                    .init(color: edgeFade.trailingWidth > 0 ? .clear : .black, location: 1)
                                ],
                                startPoint: .leading,
                                endPoint: .trailing
                            )
                        } else {
                            Color.black
                        }
                    }
                    if overflow {
                        pageButton(1, viewport: viewport)
                            .disabled(edgeFade.trailingWidth == 0)
                    }
                }
                .onChange(of: items.map(\.id)) { _, ids in
                    scrollHandle.resetToLeading()
                    if let first = ids.first { proxy.scrollTo(first, anchor: .leading) }
                }
                .onChange(of: revealID) { _, id in
                    // No anchor: reveal only as much as needed. Selecting an
                    // already visible category must not shift the entire row.
                    if let id { proxy.scrollTo(id) }
                }
                .onChange(of: overflow) { _, overflowing in
                    if !overflowing, let first = items.first?.id {
                        scrollHandle.resetToLeading()
                        proxy.scrollTo(first, anchor: .leading)
                    }
                }
            }
        }.frame(height: height)
    }

    private func pageButton(_ direction: Int, viewport: CGFloat) -> some View {
        Button {
            let step = max(itemWidth + spacing, viewport * 0.72)
            scrollHandle.scrollBy(deltaX: CGFloat(direction) * step, animated: !reduceMotion)
        } label: {
            Image(systemName: direction < 0 ? "chevron.left" : "chevron.right")
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(.secondary)
                .frame(width: 24)
        }
        .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 0, cornerRadius: WorkbenchMetrics.cornerRadius))
        .accessibilityLabel(title + " · " + (direction < 0 ? previousLabel : nextLabel))
        .help(direction < 0 ? previousLabel : nextLabel)
    }
}
