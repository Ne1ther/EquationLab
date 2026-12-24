import SwiftUI

/// Bespoke 16×16 duotone vector icons for the Equation Lab workbench.
/// Drawn natively via SwiftUI Canvas for resolution-independent crispness
/// at 1×/2×/3×, instant light/dark and selected-pill tinting, and zero
/// runtime timers or bitmap overhead.
enum WorkbenchIconKind: Hashable {
    case commonStructures
    case integralsAndSums
    case matrices
    case greekLetters
    case operatorsAndRelations
    case accentsAndFunctions
    case favorite
    case featureCatalog
    case letterCatalog
    case ruler
    case formulaMenu
    case customMatrix
    case presetPaper
    case presetCompactPaper
    case presetTwoColumn
    case presetSlide

    static func forCategory(_ category: String) -> WorkbenchIconKind {
        switch category {
        case "常用结构": .commonStructures
        case "积分与求和": .integralsAndSums
        case "矩阵": .matrices
        case "希腊字母": .greekLetters
        case "运算与关系": .operatorsAndRelations
        default: .accentsAndFunctions
        }
    }
}

struct WorkbenchIconColorSpec: Equatable {
    let red: Double
    let green: Double
    let blue: Double
    let secondaryOpacity: Double

    var color: Color {
        Color(red: red, green: green, blue: blue)
    }
}

/// Harmonious light/dark jewel-tone palette for workbench 16×16 duotone icons.
/// Light mode uses calm, high-contrast jewel pigments (secondary fill ~0.17);
/// dark mode lifts luminance for soft translucency (secondary fill ~0.24).
enum WorkbenchIconPalette {
    static let lightSecondaryOpacity: Double = 0.17
    static let darkSecondaryOpacity: Double = 0.24
    static let invertedSecondaryOpacity: Double = 0.30

    static func spec(for kind: WorkbenchIconKind, colorScheme: ColorScheme) -> WorkbenchIconColorSpec {
        let isDark = colorScheme == .dark
        let secondary = isDark ? darkSecondaryOpacity : lightSecondaryOpacity
        let rgb: (Double, Double, Double) = switch kind {
        case .commonStructures, .presetPaper:
            // Cobalt Blue
            isDark ? (0.42, 0.68, 0.99) : (0.13, 0.41, 0.86)
        case .integralsAndSums, .formulaMenu, .presetTwoColumn:
            // Indigo
            isDark ? (0.56, 0.58, 0.99) : (0.31, 0.30, 0.80)
        case .matrices, .customMatrix, .presetCompactPaper:
            // Teal
            isDark ? (0.28, 0.80, 0.78) : (0.05, 0.53, 0.56)
        case .greekLetters, .featureCatalog, .letterCatalog:
            // Violet
            isDark ? (0.74, 0.56, 0.99) : (0.50, 0.28, 0.82)
        case .operatorsAndRelations:
            // Sky
            isDark ? (0.31, 0.76, 0.98) : (0.05, 0.49, 0.77)
        case .accentsAndFunctions:
            // Rose
            isDark ? (0.98, 0.50, 0.65) : (0.79, 0.22, 0.43)
        case .favorite:
            // Amber
            isDark ? (0.99, 0.72, 0.28) : (0.82, 0.48, 0.04)
        case .ruler:
            // Blue
            isDark ? (0.43, 0.71, 0.99) : (0.13, 0.46, 0.86)
        case .presetSlide:
            // Coral-Orange (harmonizes with PowerPoint host accents)
            isDark ? (0.99, 0.57, 0.38) : (0.84, 0.34, 0.14)
        }
        return WorkbenchIconColorSpec(red: rgb.0, green: rgb.1, blue: rgb.2, secondaryOpacity: secondary)
    }

    static func color(for kind: WorkbenchIconKind, colorScheme: ColorScheme) -> Color {
        spec(for: kind, colorScheme: colorScheme).color
    }

    static func secondaryOpacity(for colorScheme: ColorScheme, inverted: Bool, muted: Bool) -> Double {
        if inverted { return invertedSecondaryOpacity }
        if muted { return colorScheme == .dark ? 0.20 : 0.13 }
        return colorScheme == .dark ? darkSecondaryOpacity : lightSecondaryOpacity
    }
}

struct WorkbenchIconHoverPose: Equatable {
    let offsetY: CGFloat
    let rotationDegrees: Double
    let scale: CGFloat

    static let resting = WorkbenchIconHoverPose(offsetY: 0, rotationDegrees: 0, scale: 1)

    static func pose(for kind: WorkbenchIconKind, hovering: Bool, reduceMotion: Bool) -> WorkbenchIconHoverPose {
        guard hovering, !reduceMotion else { return .resting }
        switch kind {
        case .favorite:
            return WorkbenchIconHoverPose(offsetY: -0.5, rotationDegrees: 9.0, scale: 1.07)
        case .commonStructures, .accentsAndFunctions:
            return WorkbenchIconHoverPose(offsetY: -1.1, rotationDegrees: 0, scale: 1.04)
        case .matrices, .customMatrix, .featureCatalog:
            return WorkbenchIconHoverPose(offsetY: 0, rotationDegrees: 0, scale: 1.08)
        case .integralsAndSums, .greekLetters, .operatorsAndRelations:
            return WorkbenchIconHoverPose(offsetY: -0.75, rotationDegrees: 0, scale: 1.04)
        case .letterCatalog, .ruler, .formulaMenu:
            return WorkbenchIconHoverPose(offsetY: 0, rotationDegrees: -4.0, scale: 1.05)
        case .presetPaper, .presetCompactPaper, .presetTwoColumn, .presetSlide:
            return WorkbenchIconHoverPose(offsetY: -0.75, rotationDegrees: 0, scale: 1.05)
        }
    }
}

private struct WorkbenchControlHoveringKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    var workbenchControlHovering: Bool {
        get { self[WorkbenchControlHoveringKey.self] }
        set { self[WorkbenchControlHoveringKey.self] = newValue }
    }
}

struct WorkbenchIcon: View {
    let kind: WorkbenchIconKind
    var tint: Color? = nil
    var size: CGFloat = 14
    var inverted = false
    var muted = false
    var hovering = false
    var filled = false

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.workbenchControlHovering) private var controlHovering

    private var resolvedTint: Color {
        tint ?? WorkbenchIconPalette.color(for: kind, colorScheme: colorScheme)
    }

    private var primaryColor: Color {
        if inverted { return .white }
        if muted { return Color.primary.opacity(colorScheme == .dark ? 0.64 : 0.56) }
        return resolvedTint
    }

    private var secondaryColor: Color {
        let opacity = WorkbenchIconPalette.secondaryOpacity(for: colorScheme, inverted: inverted, muted: muted)
        if inverted { return Color.white.opacity(opacity) }
        if muted { return Color.primary.opacity(opacity) }
        return resolvedTint.opacity(opacity)
    }

    private var isHovering: Bool { hovering || controlHovering }

    private var hoverPose: WorkbenchIconHoverPose {
        WorkbenchIconHoverPose.pose(for: kind, hovering: isHovering, reduceMotion: reduceMotion)
    }

    var body: some View {
        Canvas(opaque: false, rendersAsynchronously: false) { context, canvasSize in
            let side = min(canvasSize.width, canvasSize.height)
            guard side > 0 else { return }
            let scale = side / 16.0
            let dx = (canvasSize.width - side) * 0.5
            let dy = (canvasSize.height - side) * 0.5
            context.translateBy(x: dx, y: dy)
            context.scaleBy(x: scale, y: scale)
            draw(kind, in: &context)
        }
        .frame(width: size, height: size)
        .scaleEffect(hoverPose.scale)
        .rotationEffect(.degrees(hoverPose.rotationDegrees))
        .offset(y: hoverPose.offsetY)
        .animation(reduceMotion ? nil : .spring(response: 0.24, dampingFraction: 0.72), value: isHovering)
        .accessibilityHidden(true)
    }

    private func draw(_ kind: WorkbenchIconKind, in context: inout GraphicsContext) {
        let primary = GraphicsContext.Shading.color(primaryColor)
        let secondary = GraphicsContext.Shading.color(secondaryColor)

        switch kind {
        case .commonStructures:
            // Rounded backing card + fraction bar with numerator/exponent & denominator blocks
            context.fill(roundedRect(1.5, 1.5, 13.0, 13.0, r: 3.0), with: secondary)
            context.fill(roundedRect(4.5, 3.5, 3.6, 2.5, r: 0.8), with: primary)
            context.fill(roundedRect(9.3, 2.75, 2.1, 2.1, r: 0.65), with: primary)
            context.fill(roundedRect(3.4, 7.35, 9.2, 1.3, r: 0.65), with: primary)
            context.fill(roundedRect(5.2, 10.0, 5.6, 2.4, r: 0.8), with: primary)

        case .integralsAndSums:
            // Circular badge + crisp mathematical Sigma
            context.fill(Path(ellipseIn: CGRect(x: 1.25, y: 1.25, width: 13.5, height: 13.5)), with: secondary)
            var sigma = Path()
            sigma.move(to: CGPoint(x: 11.2, y: 4.35))
            sigma.addLine(to: CGPoint(x: 4.75, y: 4.35))
            sigma.addLine(to: CGPoint(x: 8.55, y: 8.0))
            sigma.addLine(to: CGPoint(x: 4.75, y: 11.65))
            sigma.addLine(to: CGPoint(x: 11.2, y: 11.65))
            context.stroke(sigma, with: primary, style: StrokeStyle(lineWidth: 1.65, lineCap: .round, lineJoin: .round))

        case .matrices:
            // Open bracketed [ 2×2 ] grid with highlighted leading cell
            let brackets = bracketPath(leftX: 2.15, rightX: 13.85, topY: 2.2, bottomY: 13.8, serif: 1.8)
            context.stroke(brackets, with: primary, style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round))
            context.fill(roundedRect(4.75, 4.75, 2.65, 2.65, r: 0.85), with: primary)
            context.fill(roundedRect(8.6, 4.75, 2.65, 2.65, r: 0.85), with: secondary)
            context.fill(roundedRect(4.75, 8.6, 2.65, 2.65, r: 0.85), with: secondary)
            context.fill(roundedRect(8.6, 8.6, 2.65, 2.65, r: 0.85), with: secondary)

        case .greekLetters:
            // Portrait glyph tile + hand-crafted lowercase alpha
            context.fill(roundedRect(2.0, 1.5, 12.0, 13.0, r: 3.0), with: secondary)
            var alpha = Path()
            alpha.move(to: CGPoint(x: 11.1, y: 5.25))
            alpha.addCurve(
                to: CGPoint(x: 6.5, y: 11.05),
                control1: CGPoint(x: 9.6, y: 7.6),
                control2: CGPoint(x: 8.25, y: 11.05)
            )
            alpha.addCurve(
                to: CGPoint(x: 4.65, y: 8.15),
                control1: CGPoint(x: 5.2, y: 11.05),
                control2: CGPoint(x: 4.65, y: 9.75)
            )
            alpha.addCurve(
                to: CGPoint(x: 7.05, y: 5.05),
                control1: CGPoint(x: 4.65, y: 6.4),
                control2: CGPoint(x: 5.55, y: 5.05)
            )
            alpha.addCurve(
                to: CGPoint(x: 9.6, y: 9.25),
                control1: CGPoint(x: 8.65, y: 5.05),
                control2: CGPoint(x: 9.1, y: 7.15)
            )
            alpha.addCurve(
                to: CGPoint(x: 11.35, y: 10.85),
                control1: CGPoint(x: 10.0, y: 10.65),
                control2: CGPoint(x: 10.6, y: 11.2)
            )
            context.stroke(alpha, with: primary, style: StrokeStyle(lineWidth: 1.55, lineCap: .round, lineJoin: .round))

        case .operatorsAndRelations:
            // Landscape operator pill + crisp ± geometry
            context.fill(roundedRect(1.25, 2.25, 13.5, 11.5, r: 3.2), with: secondary)
            var pm = Path()
            pm.move(to: CGPoint(x: 4.9, y: 6.4))
            pm.addLine(to: CGPoint(x: 11.1, y: 6.4))
            pm.move(to: CGPoint(x: 8.0, y: 3.85))
            pm.addLine(to: CGPoint(x: 8.0, y: 8.95))
            pm.move(to: CGPoint(x: 4.9, y: 11.4))
            pm.addLine(to: CGPoint(x: 11.1, y: 11.4))
            context.stroke(pm, with: primary, style: StrokeStyle(lineWidth: 1.6, lineCap: .round))

        case .accentsAndFunctions:
            // Math circumflex hat above tinted base glyph plate with geometric x
            var hat = Path()
            hat.move(to: CGPoint(x: 4.3, y: 4.85))
            hat.addLine(to: CGPoint(x: 8.0, y: 2.0))
            hat.addLine(to: CGPoint(x: 11.7, y: 4.85))
            context.stroke(hat, with: primary, style: StrokeStyle(lineWidth: 1.65, lineCap: .round, lineJoin: .round))

            context.fill(roundedRect(2.3, 6.45, 11.4, 8.05, r: 2.5), with: secondary)
            var baseX = Path()
            baseX.move(to: CGPoint(x: 5.95, y: 8.65))
            baseX.addLine(to: CGPoint(x: 10.05, y: 12.35))
            baseX.move(to: CGPoint(x: 10.05, y: 8.65))
            baseX.addLine(to: CGPoint(x: 5.95, y: 12.35))
            context.stroke(baseX, with: primary, style: StrokeStyle(lineWidth: 1.5, lineCap: .round))

        case .favorite:
            let star = starPath(center: CGPoint(x: 8, y: 8.5), outerRadius: 7.5, innerRadius: 3.9)
            if filled { context.fill(star, with: primary) }
            context.stroke(star, with: primary, style: StrokeStyle(lineWidth: 1.5, lineJoin: .round))

        case .featureCatalog:
            // 2×2 bento catalog grid with hero primary tile & insert-plus detail
            context.fill(roundedRect(1.6, 1.6, 5.5, 5.5, r: 1.6), with: primary)
            context.fill(roundedRect(8.9, 1.6, 5.5, 5.5, r: 1.6), with: secondary)
            context.fill(roundedRect(1.6, 8.9, 5.5, 5.5, r: 1.6), with: secondary)
            context.fill(roundedRect(8.9, 8.9, 5.5, 5.5, r: 1.6), with: secondary)
            var plus = Path()
            plus.move(to: CGPoint(x: 10.35, y: 11.65))
            plus.addLine(to: CGPoint(x: 12.95, y: 11.65))
            plus.move(to: CGPoint(x: 11.65, y: 10.35))
            plus.addLine(to: CGPoint(x: 11.65, y: 12.95))
            context.stroke(plus, with: primary, style: StrokeStyle(lineWidth: 1.35, lineCap: .round))

        case .letterCatalog:
            // Open glyph book: two rounded pages + letter glyph & catalog lines
            context.fill(
                Path(roundedRect: CGRect(x: 1.3, y: 2.3, width: 6.1, height: 11.4),
                     cornerRadii: RectangleCornerRadii(topLeading: 2.0, bottomLeading: 2.0, bottomTrailing: 1.0, topTrailing: 1.0),
                     style: .continuous),
                with: secondary
            )
            context.fill(
                Path(roundedRect: CGRect(x: 8.6, y: 2.3, width: 6.1, height: 11.4),
                     cornerRadii: RectangleCornerRadii(topLeading: 1.0, bottomLeading: 1.0, bottomTrailing: 2.0, topTrailing: 2.0),
                     style: .continuous),
                with: secondary
            )
            var letter = Path()
            letter.move(to: CGPoint(x: 2.95, y: 10.2))
            letter.addLine(to: CGPoint(x: 4.35, y: 5.75))
            letter.addLine(to: CGPoint(x: 5.75, y: 10.2))
            letter.move(to: CGPoint(x: 3.45, y: 8.85))
            letter.addLine(to: CGPoint(x: 5.25, y: 8.85))
            context.stroke(letter, with: primary, style: StrokeStyle(lineWidth: 1.25, lineCap: .round, lineJoin: .round))

            var lines = Path()
            lines.move(to: CGPoint(x: 10.1, y: 6.3))
            lines.addLine(to: CGPoint(x: 13.15, y: 6.3))
            lines.move(to: CGPoint(x: 10.1, y: 9.45))
            lines.addLine(to: CGPoint(x: 12.35, y: 9.45))
            context.stroke(lines, with: primary, style: StrokeStyle(lineWidth: 1.35, lineCap: .round))

        case .ruler:
            // Graduated drafting ruler with major & minor tick marks
            context.fill(roundedRect(1.25, 4.2, 13.5, 7.6, r: 2.0), with: secondary)
            var ticks = Path()
            for (x, depth) in [(3.5, 4.0), (5.75, 2.55), (8.0, 4.0), (10.25, 2.55), (12.5, 4.0)] {
                ticks.move(to: CGPoint(x: x, y: 4.45))
                ticks.addLine(to: CGPoint(x: x, y: 4.45 + depth))
            }
            context.stroke(ticks, with: primary, style: StrokeStyle(lineWidth: 1.35, lineCap: .round))

        case .formulaMenu:
            // Rounded control badge + three crisp staggered menu pills
            context.fill(roundedRect(1.5, 1.5, 13.0, 13.0, r: 3.2), with: secondary)
            var bars = Path()
            bars.move(to: CGPoint(x: 4.3, y: 5.1))
            bars.addLine(to: CGPoint(x: 11.7, y: 5.1))
            bars.move(to: CGPoint(x: 4.3, y: 8.0))
            bars.addLine(to: CGPoint(x: 11.7, y: 8.0))
            bars.move(to: CGPoint(x: 4.3, y: 10.9))
            bars.addLine(to: CGPoint(x: 9.2, y: 10.9))
            context.stroke(bars, with: primary, style: StrokeStyle(lineWidth: 1.55, lineCap: .round))

        case .customMatrix:
            // Bracketed matrix with bottom-right add (+) mark
            var brackets = Path()
            brackets.move(to: CGPoint(x: 3.8, y: 2.1))
            brackets.addLine(to: CGPoint(x: 2.0, y: 2.1))
            brackets.addLine(to: CGPoint(x: 2.0, y: 13.9))
            brackets.addLine(to: CGPoint(x: 3.8, y: 13.9))
            brackets.move(to: CGPoint(x: 12.2, y: 2.1))
            brackets.addLine(to: CGPoint(x: 14.0, y: 2.1))
            brackets.addLine(to: CGPoint(x: 14.0, y: 7.4))
            context.stroke(brackets, with: primary, style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round))

            context.fill(roundedRect(4.65, 4.5, 2.6, 2.6, r: 0.8), with: secondary)
            context.fill(roundedRect(8.45, 4.5, 2.6, 2.6, r: 0.8), with: secondary)
            context.fill(roundedRect(4.65, 8.3, 2.6, 2.6, r: 0.8), with: secondary)

            var plus = Path()
            plus.move(to: CGPoint(x: 9.45, y: 11.75))
            plus.addLine(to: CGPoint(x: 13.85, y: 11.75))
            plus.move(to: CGPoint(x: 11.65, y: 9.55))
            plus.addLine(to: CGPoint(x: 11.65, y: 13.95))
            context.stroke(plus, with: primary, style: StrokeStyle(lineWidth: 1.65, lineCap: .round))

        case .presetPaper:
            // Classic academic paper page with title rule and formula line
            context.fill(roundedRect(2.4, 1.4, 11.2, 13.2, r: 2.5), with: secondary)
            var lines = Path()
            lines.move(to: CGPoint(x: 4.8, y: 4.8))
            lines.addLine(to: CGPoint(x: 11.2, y: 4.8))
            lines.move(to: CGPoint(x: 4.8, y: 8.0))
            lines.addLine(to: CGPoint(x: 11.2, y: 8.0))
            lines.move(to: CGPoint(x: 4.8, y: 11.2))
            lines.addLine(to: CGPoint(x: 8.8, y: 11.2))
            context.stroke(lines, with: primary, style: StrokeStyle(lineWidth: 1.5, lineCap: .round))

        case .presetCompactPaper:
            // Compact manuscript page with dense type lines
            context.fill(roundedRect(2.4, 1.4, 11.2, 13.2, r: 2.5), with: secondary)
            var lines = Path()
            for y in [4.2, 6.8, 9.4, 12.0] {
                lines.move(to: CGPoint(x: 4.7, y: y))
                lines.addLine(to: CGPoint(x: y == 12.0 ? 9.2 : 11.3, y: y))
            }
            context.stroke(lines, with: primary, style: StrokeStyle(lineWidth: 1.35, lineCap: .round))

        case .presetTwoColumn:
            // Two-column IEEE journal sheet
            context.fill(roundedRect(1.5, 1.8, 13.0, 12.4, r: 2.5), with: secondary)
            var cols = Path()
            for y in [4.9, 7.9, 10.9] {
                cols.move(to: CGPoint(x: 3.6, y: y))
                cols.addLine(to: CGPoint(x: 6.9, y: y))
                cols.move(to: CGPoint(x: 9.1, y: y))
                cols.addLine(to: CGPoint(x: 12.4, y: y))
            }
            context.stroke(cols, with: primary, style: StrokeStyle(lineWidth: 1.4, lineCap: .round))

        case .presetSlide:
            // Widescreen presentation slide with stand & bold formula emphasis
            context.fill(roundedRect(1.4, 2.2, 13.2, 9.0, r: 2.3), with: secondary)
            var slide = Path()
            slide.move(to: CGPoint(x: 4.4, y: 6.7))
            slide.addLine(to: CGPoint(x: 11.6, y: 6.7))
            slide.move(to: CGPoint(x: 8.0, y: 11.3))
            slide.addLine(to: CGPoint(x: 8.0, y: 13.8))
            slide.move(to: CGPoint(x: 5.5, y: 13.8))
            slide.addLine(to: CGPoint(x: 10.5, y: 13.8))
            context.stroke(slide, with: primary, style: StrokeStyle(lineWidth: 1.55, lineCap: .round))
        }
    }

    private func roundedRect(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, r: CGFloat) -> Path {
        Path(roundedRect: CGRect(x: x, y: y, width: w, height: h), cornerRadius: r, style: .continuous)
    }

    private func bracketPath(leftX: CGFloat, rightX: CGFloat, topY: CGFloat, bottomY: CGFloat, serif: CGFloat) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: leftX + serif, y: topY))
        path.addLine(to: CGPoint(x: leftX, y: topY))
        path.addLine(to: CGPoint(x: leftX, y: bottomY))
        path.addLine(to: CGPoint(x: leftX + serif, y: bottomY))

        path.move(to: CGPoint(x: rightX - serif, y: topY))
        path.addLine(to: CGPoint(x: rightX, y: topY))
        path.addLine(to: CGPoint(x: rightX, y: bottomY))
        path.addLine(to: CGPoint(x: rightX - serif, y: bottomY))
        return path
    }

    private func starPath(center: CGPoint, outerRadius: CGFloat, innerRadius: CGFloat) -> Path {
        var points: [CGPoint] = []
        points.reserveCapacity(10)
        for index in 0..<10 {
            let angle = (CGFloat(index) * .pi / 5.0) - (.pi / 2.0)
            let radius = index.isMultiple(of: 2) ? outerRadius : innerRadius
            points.append(CGPoint(x: center.x + cos(angle) * radius, y: center.y + sin(angle) * radius))
        }
        var path = Path()
        for index in 0..<points.count {
            let prev = points[(index + points.count - 1) % points.count]
            let curr = points[index]
            let next = points[(index + 1) % points.count]
            let blend: CGFloat = index.isMultiple(of: 2) ? 0.22 : 0.16
            let start = CGPoint(x: curr.x + (prev.x - curr.x) * blend, y: curr.y + (prev.y - curr.y) * blend)
            let end = CGPoint(x: curr.x + (next.x - curr.x) * blend, y: curr.y + (next.y - curr.y) * blend)
            if index == 0 {
                path.move(to: start)
            } else {
                path.addLine(to: start)
            }
            path.addQuadCurve(to: end, control: curr)
        }
        path.closeSubpath()
        return path
    }
}

/// Delicate mathematical bracketed 3×3 matrix glyph for the "Custom Matrix" tile,
/// proportioned to harmonize with neighboring serif matrix formula previews.
struct CustomMatrixTileGlyph: View {
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        Canvas(opaque: false, rendersAsynchronously: false) { context, size in
            let inkColor = Color.primary.opacity(colorScheme == .dark ? 0.88 : 0.84)
            let cellFill = Color.primary.opacity(colorScheme == .dark ? 0.14 : 0.08)
            let cellStroke = Color.primary.opacity(colorScheme == .dark ? 0.36 : 0.28)
            let accent = Color.accentColor

            let cx = size.width * 0.5
            let cy = size.height * 0.5
            let matrixW: CGFloat = 33.0
            let matrixH: CGFloat = 28.0
            let leftX = cx - matrixW * 0.5
            let rightX = cx + matrixW * 0.5
            let topY = cy - matrixH * 0.5
            let bottomY = cy + matrixH * 0.5
            let serif: CGFloat = 4.0

            let badgeCenter = CGPoint(x: rightX + 2.2, y: bottomY - 1.2)
            let badgeRadius: CGFloat = 5.8
            let cutoutRadius: CGFloat = 7.4

            context.drawLayer { layer in
                // Serif-proportioned square brackets
                var brackets = Path()
                brackets.move(to: CGPoint(x: leftX + serif, y: topY))
                brackets.addLine(to: CGPoint(x: leftX, y: topY))
                brackets.addLine(to: CGPoint(x: leftX, y: bottomY))
                brackets.addLine(to: CGPoint(x: leftX + serif, y: bottomY))

                brackets.move(to: CGPoint(x: rightX - serif, y: topY))
                brackets.addLine(to: CGPoint(x: rightX, y: topY))
                brackets.addLine(to: CGPoint(x: rightX, y: bottomY))
                brackets.addLine(to: CGPoint(x: rightX - serif, y: bottomY))

                layer.stroke(
                    brackets,
                    with: .color(inkColor),
                    style: StrokeStyle(lineWidth: 1.3, lineCap: .round, lineJoin: .round)
                )

                // 3×3 editable math cells inside the brackets
                let cellSize: CGFloat = 5.0
                let gap: CGFloat = 2.8
                let gridSpan = cellSize * 3 + gap * 2
                let startX = cx - gridSpan * 0.5
                let startY = cy - gridSpan * 0.5
                for row in 0..<3 {
                    for col in 0..<3 {
                        let rect = CGRect(
                            x: startX + CGFloat(col) * (cellSize + gap),
                            y: startY + CGFloat(row) * (cellSize + gap),
                            width: cellSize,
                            height: cellSize
                        )
                        let cellPath = Path(roundedRect: rect, cornerRadius: 1.35, style: .continuous)
                        layer.fill(cellPath, with: .color(cellFill))
                        layer.stroke(cellPath, with: .color(cellStroke), lineWidth: 0.75)
                    }
                }

                // Clean cutout behind the corner + badge so it stays crisp over any card fill
                layer.blendMode = .destinationOut
                layer.fill(
                    Path(ellipseIn: CGRect(
                        x: badgeCenter.x - cutoutRadius,
                        y: badgeCenter.y - cutoutRadius,
                        width: cutoutRadius * 2,
                        height: cutoutRadius * 2
                    )),
                    with: .color(.black)
                )
            }

            // Crisp accent + badge
            let badgeRect = CGRect(
                x: badgeCenter.x - badgeRadius,
                y: badgeCenter.y - badgeRadius,
                width: badgeRadius * 2,
                height: badgeRadius * 2
            )
            context.fill(Path(ellipseIn: badgeRect), with: .color(accent))

            var plus = Path()
            let arm: CGFloat = 2.75
            plus.move(to: CGPoint(x: badgeCenter.x - arm, y: badgeCenter.y))
            plus.addLine(to: CGPoint(x: badgeCenter.x + arm, y: badgeCenter.y))
            plus.move(to: CGPoint(x: badgeCenter.x, y: badgeCenter.y - arm))
            plus.addLine(to: CGPoint(x: badgeCenter.x, y: badgeCenter.y + arm))
            context.stroke(plus, with: .color(.white), style: StrokeStyle(lineWidth: 1.5, lineCap: .round))
        }
        .frame(width: 58, height: 37)
        .accessibilityHidden(true)
    }
}

/// Resolution-independent vector badge for the "MathType 7.8 Match" preset card.
/// Drawn natively via SwiftUI Canvas (classic cobalt radical framing a crimson sigma)
/// so it stays razor-sharp at 1×/2×/3× Retina in both light and dark appearances.
struct MathTypeBadgeIcon: View {
    var size: CGFloat = 24
    var selected = false
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let isDark = colorScheme == .dark
        let tileShape = RoundedRectangle(cornerRadius: size * 0.25, style: .continuous)
        let radicalColor = isDark
            ? Color(red: 0.38, green: 0.68, blue: 1.0)
            : Color(red: 0.10, green: 0.42, blue: 0.88)
        let sigmaColor = isDark
            ? Color(red: 1.0, green: 0.40, blue: 0.36)
            : Color(red: 0.85, green: 0.18, blue: 0.14)
        let tileFill = isDark
            ? Color.white.opacity(selected ? 0.12 : 0.08)
            : Color.white.opacity(selected ? 0.92 : 0.86)
        let tileBorder = isDark
            ? Color.white.opacity(selected ? 0.22 : 0.14)
            : Color.black.opacity(selected ? 0.12 : 0.09)

        ZStack {
            tileShape.fill(tileFill)
            tileShape.strokeBorder(tileBorder, lineWidth: 0.75)

            Canvas(opaque: false, rendersAsynchronously: false) { context, canvasSize in
                let side = min(canvasSize.width, canvasSize.height)
                guard side > 0 else { return }
                let s = side / 16.0
                let dx = (canvasSize.width - side) * 0.5
                let dy = (canvasSize.height - side) * 0.5
                func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
                    CGPoint(x: dx + x * s, y: dy + y * s)
                }

                // Cobalt radical √ framing the top and left
                var radical = Path()
                radical.move(to: pt(1.9, 9.2))
                radical.addLine(to: pt(3.2, 8.8))
                radical.addLine(to: pt(4.8, 12.9))
                radical.addLine(to: pt(7.2, 3.0))
                radical.addLine(to: pt(14.1, 3.0))
                context.stroke(
                    radical,
                    with: .color(radicalColor),
                    style: StrokeStyle(lineWidth: 1.45 * s, lineCap: .round, lineJoin: .round)
                )

                // Crimson sigma Σ nestled cleanly beneath the radical bar
                var sigma = Path()
                sigma.move(to: pt(13.4, 6.7))
                sigma.addLine(to: pt(13.4, 5.7))
                sigma.addLine(to: pt(8.6, 5.7))
                sigma.addLine(to: pt(11.3, 9.1))
                sigma.addLine(to: pt(8.5, 12.6))
                sigma.addLine(to: pt(13.5, 12.6))
                sigma.addLine(to: pt(13.5, 11.6))
                context.stroke(
                    sigma,
                    with: .color(sigmaColor),
                    style: StrokeStyle(lineWidth: 1.3 * s, lineCap: .round, lineJoin: .round)
                )
            }
            .padding(size * 0.11)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// One-shot spring bounce for custom vector icons (zero timers, omitted under Reduce Motion).
private struct WorkbenchIconBounce: ViewModifier {
    let trigger: Int
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        if reduceMotion {
            content
        } else {
            content.keyframeAnimator(initialValue: CGFloat(1.0), trigger: trigger) { view, scale in
                view.scaleEffect(scale)
            } keyframes: { _ in
                MoveKeyframe(1.0)
                SpringKeyframe(1.22, duration: 0.14, spring: .snappy(duration: 0.14, extraBounce: 0.25))
                SpringKeyframe(1.0, duration: 0.22, spring: .smooth(duration: 0.22))
            }
        }
    }
}

extension View {
    func workbenchIconBounce(trigger: Int) -> some View {
        modifier(WorkbenchIconBounce(trigger: trigger))
    }
}
