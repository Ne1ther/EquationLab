import SwiftUI

enum WorkbenchMetrics {
    static let footerHeight: CGFloat = 44
    static let controlHeight: CGFloat = 28
    static let panelCornerRadius: CGFloat = 12
    static let cardCornerRadius: CGFloat = 9
    static let cornerRadius: CGFloat = 7
    static let compactCornerRadius: CGFloat = 5
}

enum WorkbenchSurface {
    static func elevatedCardFill(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.white.opacity(0.062) : Color(nsColor: .controlBackgroundColor).opacity(0.94)
    }

    static func cardFill(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.white.opacity(0.048) : Color(nsColor: .controlBackgroundColor).opacity(0.86)
    }

    static func recessedFill(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.black.opacity(0.24) : Color.primary.opacity(0.038)
    }

    static func hoverFill(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.white.opacity(0.088) : Color(nsColor: .controlBackgroundColor).opacity(0.98)
    }

    static func hairlineBorder(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.white.opacity(0.095) : Color.primary.opacity(0.085)
    }

    static func strongBorder(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.white.opacity(0.15) : Color.primary.opacity(0.13)
    }

    static func subtleSeparator(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.white.opacity(0.095) : Color.primary.opacity(0.08)
    }

    static func topSpecular(_ scheme: ColorScheme, emphasized: Bool = false) -> Color {
        if scheme == .dark {
            return Color.white.opacity(emphasized ? 0.14 : 0.075)
        }
        return Color.white.opacity(emphasized ? 0.68 : 0.50)
    }

    static func cardShadow(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.black.opacity(0.24) : Color.black.opacity(0.05)
    }

    static func bannerFill(tint: Color, _ scheme: ColorScheme) -> Color {
        tint.opacity(scheme == .dark ? 0.14 : 0.085)
    }

    static func bannerBorder(tint: Color, _ scheme: ColorScheme) -> Color {
        tint.opacity(scheme == .dark ? 0.32 : 0.22)
    }
}

struct WorkbenchCardSurface: ViewModifier {
    var cornerRadius: CGFloat = WorkbenchMetrics.cardCornerRadius
    var elevated = false
    var shadow = false
    @Environment(\.colorScheme) private var colorScheme

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        content
            .background(
                elevated ? WorkbenchSurface.elevatedCardFill(colorScheme) : WorkbenchSurface.cardFill(colorScheme),
                in: shape
            )
            .overlay {
                shape
                    .strokeBorder(WorkbenchSurface.hairlineBorder(colorScheme), lineWidth: 0.6)
                    .allowsHitTesting(false)
            }
            .overlay {
                shape
                    .strokeBorder(
                        LinearGradient(
                            colors: [WorkbenchSurface.topSpecular(colorScheme, emphasized: elevated), .clear],
                            startPoint: .top,
                            endPoint: .center
                        ),
                        lineWidth: 0.5
                    )
                    .allowsHitTesting(false)
            }
            .shadow(
                color: shadow ? WorkbenchSurface.cardShadow(colorScheme) : .clear,
                radius: elevated ? 3 : 2,
                y: 1
            )
    }
}

struct WorkbenchShortcutBadge: View {
    let keys: String
    @Environment(\.colorScheme) private var colorScheme

    init(_ keys: String) {
        self.keys = keys
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: WorkbenchMetrics.compactCornerRadius, style: .continuous)
        Text(keys)
            .font(.system(size: 10, weight: .medium, design: .rounded))
            .monospacedDigit()
            .foregroundStyle(.secondary)
            .padding(.horizontal, 5)
            .padding(.vertical, 1.5)
            .background(
                colorScheme == .dark ? Color.white.opacity(0.07) : Color.primary.opacity(0.048),
                in: shape
            )
            .overlay {
                shape.strokeBorder(
                    colorScheme == .dark ? Color.white.opacity(0.11) : Color.primary.opacity(0.09),
                    lineWidth: 0.5
                )
            }
            .fixedSize()
            .accessibilityHidden(true)
    }
}

struct WorkbenchSectionBadgeIcon: View {
    let systemName: String
    var tint: Color = .accentColor
    var size: CGFloat = 20
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 5.5, style: .continuous)
        ZStack {
            shape
                .fill(tint.opacity(colorScheme == .dark ? 0.18 : 0.11))
                .overlay {
                    shape.strokeBorder(tint.opacity(colorScheme == .dark ? 0.28 : 0.18), lineWidth: 0.5)
                }
            Image(systemName: systemName)
                .font(.system(size: round(size * 0.55), weight: .semibold))
                .symbolRenderingMode(.hierarchical)
                .foregroundStyle(tint)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

struct WorkbenchEmptyStateCard<Actions: View>: View {
    let icon: String
    let tint: Color
    let title: String
    let subtitle: String
    var compact: Bool
    @ViewBuilder let actions: () -> Actions
    @Environment(\.colorScheme) private var colorScheme

    init(
        icon: String,
        tint: Color = .accentColor,
        title: String,
        subtitle: String,
        compact: Bool = false,
        @ViewBuilder actions: @escaping () -> Actions = { EmptyView() }
    ) {
        self.icon = icon
        self.tint = tint
        self.title = title
        self.subtitle = subtitle
        self.compact = compact
        self.actions = actions
    }

    var body: some View {
        let tileSize: CGFloat = compact ? 36 : 44
        let iconRadius: CGFloat = compact ? 9 : 11
        let iconShape = RoundedRectangle(cornerRadius: iconRadius, style: .continuous)
        VStack(spacing: compact ? 9 : 12) {
            ZStack {
                iconShape
                    .fill(
                        LinearGradient(
                            colors: [
                                tint.opacity(colorScheme == .dark ? 0.22 : 0.14),
                                tint.opacity(colorScheme == .dark ? 0.10 : 0.055)
                            ],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        )
                    )
                    .overlay {
                        iconShape.strokeBorder(tint.opacity(colorScheme == .dark ? 0.30 : 0.20), lineWidth: 0.7)
                    }
                    .overlay {
                        iconShape.strokeBorder(
                            LinearGradient(
                                colors: [Color.white.opacity(colorScheme == .dark ? 0.14 : 0.45), .clear],
                                startPoint: .top,
                                endPoint: .center
                            ),
                            lineWidth: 0.5
                        )
                    }
                Image(systemName: icon)
                    .font(.system(size: compact ? 15.5 : 18.5, weight: .medium))
                    .symbolRenderingMode(.hierarchical)
                    .foregroundStyle(tint)
            }
            .frame(width: tileSize, height: tileSize)
            .shadow(color: WorkbenchSurface.cardShadow(colorScheme), radius: 2.5, y: 1)
            .accessibilityHidden(true)

            VStack(spacing: 4) {
                Text(title)
                    .font(.system(size: compact ? 12 : 12.5, weight: .semibold))
                    .foregroundStyle(.primary)
                    .multilineTextAlignment(.center)
                if !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .lineSpacing(1.6)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            actions()
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, compact ? 14 : 18)
        .padding(.vertical, compact ? 16 : 24)
    }
}

enum WorkbenchMotion {
    static let sheenDuration: TimeInterval = 0.42
    static let confirmationInDuration: TimeInterval = 0.10
    static let confirmationHoldDuration: TimeInterval = 0.26
    static let confirmationOutDuration: TimeInterval = 0.26
}

/// State changes are local to the hovered/pressed control. No timer, drawing
/// loop, blur or shadow is needed for the native highlight and short rebound.
struct WorkbenchButtonStyle: ButtonStyle {
    var tint: Color = .accentColor
    var selected = false
    var surface = false
    var filledSelection = false
    var horizontalPadding: CGFloat = 6
    var cornerRadius: CGFloat = WorkbenchMetrics.cornerRadius

    func makeBody(configuration: Configuration) -> some View {
        Feedback(configuration: configuration, style: self)
    }

    private struct Feedback: View {
        let configuration: ButtonStyle.Configuration
        let style: WorkbenchButtonStyle
        @Environment(\.isEnabled) private var enabled
        @Environment(\.accessibilityReduceMotion) private var reduceMotion
        @Environment(\.colorScheme) private var colorScheme
        @State private var hovering = false

        private var emphasized: Bool { enabled && (hovering || configuration.isPressed) }
        private var shape: RoundedRectangle { RoundedRectangle(cornerRadius: style.cornerRadius, style: .continuous) }

        private var baseFill: Color {
            if style.selected && style.filledSelection {
                return style.tint.opacity(configuration.isPressed ? 0.84 : 1.0)
            }
            if style.surface {
                if colorScheme == .dark {
                    if configuration.isPressed { return Color.white.opacity(0.045) }
                    return Color.white.opacity(emphasized ? 0.088 : 0.055)
                }
                if configuration.isPressed { return Color(nsColor: .controlBackgroundColor).opacity(0.76) }
                return Color(nsColor: .controlBackgroundColor).opacity(emphasized ? 0.96 : 0.86)
            }
            if style.selected || emphasized {
                return style.tint.opacity(configuration.isPressed ? 0.20 : style.selected ? 0.14 : 0.09)
            }
            return .clear
        }

        private var tintWash: Color {
            guard style.surface, !(style.selected && style.filledSelection), style.selected || emphasized else {
                return .clear
            }
            if configuration.isPressed {
                return style.tint.opacity(colorScheme == .dark ? 0.22 : 0.14)
            }
            if style.selected {
                return style.tint.opacity(colorScheme == .dark ? 0.16 : 0.11)
            }
            return style.tint.opacity(colorScheme == .dark ? 0.085 : 0.055)
        }

        private var borderColor: Color {
            if style.selected && style.filledSelection {
                return Color.white.opacity(colorScheme == .dark ? 0.16 : 0.12)
            }
            if style.selected {
                return style.tint.opacity(colorScheme == .dark ? 0.48 : 0.38)
            }
            if emphasized {
                return style.tint.opacity(colorScheme == .dark ? 0.34 : 0.24)
            }
            if style.surface {
                return WorkbenchSurface.hairlineBorder(colorScheme)
            }
            return .clear
        }

        private var topSpecularOpacity: Double {
            guard !configuration.isPressed else { return 0 }
            if style.selected && style.filledSelection {
                return colorScheme == .dark ? 0.24 : 0.30
            }
            if colorScheme == .dark {
                if emphasized { return 0.15 }
                return style.surface ? 0.085 : 0
            }
            if emphasized { return 0.62 }
            return style.surface ? 0.48 : 0
        }

        var body: some View {
            configuration.label
                .environment(\.workbenchControlHovering, enabled && hovering)
                .padding(.horizontal, style.horizontalPadding)
                .frame(minHeight: WorkbenchMetrics.controlHeight)
                .background {
                    ZStack {
                        shape.fill(baseFill)
                        if tintWash != .clear {
                            shape.fill(tintWash)
                        }
                    }
                }
                .overlay {
                    shape.strokeBorder(borderColor, lineWidth: emphasized || style.selected ? 0.65 : 0.55)
                }
                .overlay {
                    if topSpecularOpacity > 0 {
                        shape.strokeBorder(
                            LinearGradient(
                                colors: [Color.white.opacity(topSpecularOpacity), .clear],
                                startPoint: .top,
                                endPoint: .center
                            ),
                            lineWidth: 0.5
                        )
                    }
                }
                .shadow(
                    color: (style.surface || (style.selected && style.filledSelection)) && enabled && !configuration.isPressed
                        ? WorkbenchSurface.cardShadow(colorScheme)
                        : .clear,
                    radius: style.selected && style.filledSelection ? 2.5 : 1.5,
                    y: 0.75
                )
                .contentShape(shape)
                .scaleEffect(enabled && configuration.isPressed && !reduceMotion ? 0.972 : 1)
                .opacity(enabled ? 1 : 0.42)
                .animation(reduceMotion ? nil : .spring(response: 0.17, dampingFraction: 0.80), value: configuration.isPressed)
                .animation(reduceMotion ? nil : .easeOut(duration: 0.11), value: hovering)
                .onHover { hovering = $0 }
        }
    }
}

struct WorkbenchFooter: ViewModifier {
    @Environment(\.colorScheme) private var colorScheme
    func body(content: Content) -> some View {
        content
            .frame(height: WorkbenchMetrics.footerHeight)
            .background(.bar)
            .overlay(alignment: .top) {
                Rectangle()
                    .fill(WorkbenchSurface.subtleSeparator(colorScheme))
                    .frame(height: 0.5)
            }
    }
}

struct WorkbenchMenuSurface: ViewModifier {
    var tint: Color = .accentColor
    var horizontalPadding: CGFloat = 8
    var borderless: Bool = false
    @Environment(\.isEnabled) private var enabled
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var hovering = false

    private var activeHover: Bool { enabled && hovering }

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: WorkbenchMetrics.cornerRadius, style: .continuous)
        let baseFill: Color = if borderless {
            activeHover
                ? (colorScheme == .dark ? Color.white.opacity(0.09) : Color.primary.opacity(0.06))
                : .clear
        } else {
            colorScheme == .dark
                ? Color.white.opacity(activeHover ? 0.088 : 0.055)
                : Color(nsColor: .controlBackgroundColor).opacity(activeHover ? 0.96 : 0.86)
        }
        let tintOverlay: Color = !borderless && activeHover
            ? tint.opacity(colorScheme == .dark ? 0.09 : 0.055)
            : .clear
        let border: Color = if borderless {
            .clear
        } else {
            activeHover
                ? tint.opacity(colorScheme == .dark ? 0.34 : 0.24)
                : WorkbenchSurface.hairlineBorder(colorScheme)
        }

        content
            .padding(.horizontal, horizontalPadding)
            .frame(height: WorkbenchMetrics.controlHeight)
            .background {
                ZStack {
                    shape.fill(baseFill)
                    if tintOverlay != .clear {
                        shape.fill(tintOverlay)
                    }
                }
            }
            .overlay {
                if border != .clear {
                    shape.strokeBorder(border, lineWidth: activeHover ? 0.65 : 0.55)
                }
            }
            .overlay {
                if !borderless {
                    shape.strokeBorder(
                        LinearGradient(
                            colors: [WorkbenchSurface.topSpecular(colorScheme, emphasized: activeHover), .clear],
                            startPoint: .top,
                            endPoint: .center
                        ),
                        lineWidth: 0.5
                    )
                }
            }
            .shadow(
                color: !borderless && enabled ? WorkbenchSurface.cardShadow(colorScheme) : .clear,
                radius: 1.5,
                y: 0.75
            )
            .opacity(enabled ? 1 : 0.45)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.11), value: hovering)
            .onHover { hovering = $0 }
    }
}

/// One-shot horizontal sheen inspired by the AI entry sweep. Runs only when the
/// caller's event counter increments, uses no timers, and is omitted under
/// Reduce Motion.
private struct WorkbenchOneShotSheen: ViewModifier {
    let trigger: Int
    let tint: Color
    let cornerRadius: CGFloat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content.overlay {
            if !reduceMotion {
                Color.clear
                    .keyframeAnimator(initialValue: -0.5, trigger: trigger) { _, position in
                        LinearGradient(
                            colors: [.clear, tint.opacity(0.24), .clear],
                            startPoint: UnitPoint(x: position - 0.4, y: 0.5),
                            endPoint: UnitPoint(x: position + 0.4, y: 0.5)
                        )
                    } keyframes: { _ in
                        MoveKeyframe(-0.5)
                        CubicKeyframe(1.5, duration: WorkbenchMotion.sheenDuration)
                    }
                    .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
    }
}

/// One-shot opacity confirmation highlight for completed actions (e.g. copy or
/// favorite). Uses keyframeAnimator so it settles back to clear with no timers;
/// under Reduce Motion it remains a calm, non-moving opacity fade.
private struct WorkbenchConfirmationFlash: ViewModifier {
    let trigger: Int
    let tint: Color
    let cornerRadius: CGFloat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        let peakFill = reduceMotion ? 0.13 : 0.17
        let peakStroke = reduceMotion ? 0.34 : 0.46
        return content.overlay {
            Color.clear
                .keyframeAnimator(initialValue: 0.0, trigger: trigger) { _, intensity in
                    shape
                        .fill(tint.opacity(peakFill * intensity))
                        .overlay {
                            shape.strokeBorder(tint.opacity(peakStroke * intensity), lineWidth: 1)
                        }
                } keyframes: { _ in
                    MoveKeyframe(0.0)
                    CubicKeyframe(1.0, duration: WorkbenchMotion.confirmationInDuration)
                    LinearKeyframe(1.0, duration: WorkbenchMotion.confirmationHoldDuration)
                    CubicKeyframe(0.0, duration: WorkbenchMotion.confirmationOutDuration)
                }
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }
}

extension View {
    func workbenchCard(
        cornerRadius: CGFloat = WorkbenchMetrics.cardCornerRadius,
        elevated: Bool = false,
        shadow: Bool = false
    ) -> some View {
        modifier(WorkbenchCardSurface(cornerRadius: cornerRadius, elevated: elevated, shadow: shadow))
    }

    func workbenchOneShotSheen(
        trigger: Int,
        tint: Color = .white,
        cornerRadius: CGFloat = WorkbenchMetrics.cornerRadius
    ) -> some View {
        modifier(WorkbenchOneShotSheen(trigger: trigger, tint: tint, cornerRadius: cornerRadius))
    }

    func workbenchConfirmationFlash(
        trigger: Int,
        tint: Color = .green,
        cornerRadius: CGFloat = WorkbenchMetrics.cornerRadius
    ) -> some View {
        modifier(WorkbenchConfirmationFlash(trigger: trigger, tint: tint, cornerRadius: cornerRadius))
    }
}
