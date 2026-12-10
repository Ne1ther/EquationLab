import SwiftUI

enum WorkbenchMetrics {
    static let footerHeight: CGFloat = 44
    static let controlHeight: CGFloat = 28
    static let panelCornerRadius: CGFloat = 12
    static let cardCornerRadius: CGFloat = 9
    static let cornerRadius: CGFloat = 7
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
                return style.tint.opacity(configuration.isPressed ? 0.82 : 1.0)
            }
            if style.surface {
                if colorScheme == .dark {
                    return Color.white.opacity(emphasized ? 0.085 : 0.055)
                }
                return Color(nsColor: .controlBackgroundColor).opacity(emphasized ? 0.94 : 0.82)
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
                return style.tint.opacity(colorScheme == .dark ? 0.22 : 0.15)
            }
            if style.selected {
                return style.tint.opacity(colorScheme == .dark ? 0.16 : 0.12)
            }
            return style.tint.opacity(colorScheme == .dark ? 0.10 : 0.065)
        }

        private var borderColor: Color {
            if style.selected && style.filledSelection {
                return Color.white.opacity(colorScheme == .dark ? 0.12 : 0.08)
            }
            if style.selected {
                return style.tint.opacity(colorScheme == .dark ? 0.46 : 0.38)
            }
            if emphasized {
                return style.tint.opacity(colorScheme == .dark ? 0.34 : 0.24)
            }
            if style.surface {
                return colorScheme == .dark ? Color.white.opacity(0.09) : Color.primary.opacity(0.08)
            }
            return .clear
        }

        private var topSpecularOpacity: Double {
            if style.selected && style.filledSelection {
                return colorScheme == .dark ? 0.22 : 0.28
            }
            if colorScheme == .dark {
                if emphasized { return 0.15 }
                return style.surface ? 0.08 : 0
            }
            if emphasized { return 0.52 }
            return style.surface ? 0.42 : 0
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
                    shape.strokeBorder(borderColor, lineWidth: emphasized || style.selected ? 0.6 : 0.5)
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
                .contentShape(shape)
                .scaleEffect(enabled && configuration.isPressed && !reduceMotion ? 0.965 : 1)
                .opacity(enabled ? 1 : 0.42)
                .animation(reduceMotion ? nil : .spring(response: 0.22, dampingFraction: 0.80), value: configuration.isPressed)
                .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: hovering)
                .onHover { hovering = $0 }
        }
    }
}

struct WorkbenchFooter: ViewModifier {
    func body(content: Content) -> some View {
        content.frame(height: WorkbenchMetrics.footerHeight)
            .background(.bar)
            .overlay(alignment: .top) { Divider() }
    }
}

struct WorkbenchMenuSurface: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var hovering = false
    func body(content: Content) -> some View {
        content
            .padding(.horizontal, 8).frame(height: WorkbenchMetrics.controlHeight)
            .background(Color.accentColor.opacity(hovering ? 0.10 : 0.035), in: RoundedRectangle(cornerRadius: WorkbenchMetrics.cornerRadius, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: WorkbenchMetrics.cornerRadius, style: .continuous).strokeBorder(Color.accentColor.opacity(hovering ? 0.22 : 0.08), lineWidth: 0.5) }
            .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: hovering)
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
