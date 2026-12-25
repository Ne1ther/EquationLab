import SwiftUI
import AppKit
import UniformTypeIdentifiers

enum ExportGraphicFormat: String, CaseIterable, Identifiable, Sendable {
    case pdf
    case svg
    case eps
    case png
    case tiff
    case jpeg

    var id: String { rawValue }

    static let vectorFormats: [ExportGraphicFormat] = [.pdf, .svg, .eps]
    static let rasterFormats: [ExportGraphicFormat] = [.png, .tiff, .jpeg]

    var isVector: Bool {
        switch self {
        case .pdf, .svg, .eps: true
        case .png, .tiff, .jpeg: false
        }
    }

    var isRaster: Bool { !isVector }

    var supportsTransparency: Bool { self != .jpeg }

    var displayName: String {
        switch self {
        case .pdf: "PDF"
        case .svg: "SVG"
        case .eps: "EPS"
        case .png: "PNG"
        case .tiff: "TIFF"
        case .jpeg: "JPEG"
        }
    }

    var defaultFileExtension: String {
        switch self {
        case .jpeg: "jpg"
        default: rawValue
        }
    }

    var rpcFormat: String { rawValue }

    var symbolName: String {
        switch self {
        case .pdf: "doc.richtext"
        case .svg: "scribble.variable"
        case .eps: "wand.and.rays"
        case .png: "photo"
        case .tiff: "square.stack.3d.up"
        case .jpeg: "photo.fill"
        }
    }

    var tint: Color {
        switch self {
        case .pdf: .red
        case .svg: .blue
        case .eps: .indigo
        case .png: .teal
        case .tiff: .purple
        case .jpeg: .orange
        }
    }

    func subtitle(english: Bool) -> String {
        switch self {
        case .pdf: english ? "Papers, Keynote & print" : "论文 / Keynote / 矢量稿"
        case .svg: english ? "Web, Figma & vector edit" : "网页 / Figma / 矢量编辑"
        case .eps: english ? "LaTeX, Illustrator & journals" : "LaTeX / Illustrator / 期刊"
        case .png: english ? "Lossless transparent image" : "透明无损 / 通用插图"
        case .tiff: english ? "Journal print · LZW lossless" : "期刊投稿 / LZW 无损"
        case .jpeg: english ? "White backdrop · compact" : "纯白底色 / 轻量分享"
        }
    }

    func effectiveBackground(_ requested: ExportGraphicBackground) -> ExportGraphicBackground {
        supportsTransparency ? requested : .white
    }

    /// Mirrors `rasterScale` in `src/font-renderer.mjs` (max 17x / 32M px cap)
    /// so the live pixel readout matches the exported image dimensions exactly.
    static func pixelDimensions(widthPt: Double, heightPt: Double, dpi: Int) -> (width: Int, height: Int, actualDPI: Int)? {
        guard widthPt.isFinite, heightPt.isFinite, widthPt > 0, heightPt > 0, dpi >= 1, dpi <= 1200 else { return nil }
        var scale = min(Double(dpi) / 72.0, 17.0)
        if ceil(widthPt * scale) * ceil(heightPt * scale) > 32_000_000 {
            scale = min(scale, sqrt(31_000_000.0 / (widthPt * heightPt)))
        }
        let w = Int(ceil(widthPt * scale))
        let h = Int(ceil(heightPt * scale))
        guard w > 0, h > 0 else { return nil }
        return (w, h, max(1, Int((scale * 72.0).rounded())))
    }

    static func normalizedExtension(for rawFormat: String) -> String? {
        let lower = rawFormat.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        switch lower {
        case "pdf", "svg", "eps", "png", "tiff", "jpeg": return lower
        case "tif": return "tiff"
        case "jpg": return "jpg"
        default: return nil
        }
    }

    static func contentType(forFileExtension ext: String) -> UTType {
        switch ext.lowercased() {
        case "pdf": .pdf
        case "svg": .svg
        case "png": .png
        case "tiff", "tif": .tiff
        case "jpg", "jpeg": .jpeg
        default: UTType(filenameExtension: ext) ?? .data
        }
    }
}

enum ExportGraphicBackground: String, CaseIterable, Identifiable, Sendable {
    case transparent
    case white

    var id: String { rawValue }
}

struct ExportGraphicSettings: Equatable, Sendable {
    static let dpiPresets = [150, 300, 600, 1200]

    private static let formatKey = "exportGraphic.format"
    private static let dpiKey = "exportGraphic.dpi"
    private static let backgroundKey = "exportGraphic.background"
    private static let jpegQualityKey = "exportGraphic.jpegQuality"
    private static let compactBoundsKey = "exportGraphic.compactBounds"

    var format: ExportGraphicFormat = .pdf
    var dpi: Int = 600
    var background: ExportGraphicBackground = .transparent
    var jpegQuality: Double = 0.95
    var compactBounds: Bool = false

    static func load(from defaults: UserDefaults = .standard) -> ExportGraphicSettings {
        var settings = ExportGraphicSettings()
        if let raw = defaults.string(forKey: formatKey), let format = ExportGraphicFormat(rawValue: raw) {
            settings.format = format
        }
        let savedDPI = defaults.integer(forKey: dpiKey)
        if dpiPresets.contains(savedDPI) {
            settings.dpi = savedDPI
        }
        if let raw = defaults.string(forKey: backgroundKey), let bg = ExportGraphicBackground(rawValue: raw) {
            settings.background = bg
        }
        if defaults.object(forKey: jpegQualityKey) != nil {
            let q = defaults.double(forKey: jpegQualityKey)
            if q.isFinite, q >= 0.7, q <= 1.0 {
                settings.jpegQuality = q
            }
        }
        if defaults.object(forKey: compactBoundsKey) != nil {
            settings.compactBounds = defaults.bool(forKey: compactBoundsKey)
        }
        return settings
    }

    func save(to defaults: UserDefaults = .standard) {
        defaults.set(format.rawValue, forKey: Self.formatKey)
        defaults.set(dpi, forKey: Self.dpiKey)
        defaults.set(background.rawValue, forKey: Self.backgroundKey)
        defaults.set(jpegQuality, forKey: Self.jpegQualityKey)
        defaults.set(compactBounds, forKey: Self.compactBoundsKey)
    }

    var effectiveBackground: ExportGraphicBackground {
        format.effectiveBackground(background)
    }

    static func quickExportPayload(for format: ExportGraphicFormat, from defaults: UserDefaults = .standard) -> [String: Any] {
        var settings = load(from: defaults)
        settings.format = format
        return settings.rpcPayload()
    }

    func rpcPayload() -> [String: Any] {
        var payload: [String: Any] = [
            "format": format.rpcFormat,
            "fileExtension": format.defaultFileExtension,
            "background": effectiveBackground.rawValue,
            "compactInline": compactBounds
        ]
        if format.isRaster {
            payload["dpi"] = dpi
        }
        if format == .jpeg {
            payload["quality"] = (jpegQuality * 100).rounded() / 100
        }
        return payload
    }
}

struct ExportGraphicOutcome: Equatable {
    let url: URL
    let format: ExportGraphicFormat
    let bytes: Int
    let pixelWidth: Int?
    let pixelHeight: Int?
    let dpi: Int?
}

@MainActor
final class ExportGraphicState: ObservableObject {
    @Published var previewImage: NSImage?
    @Published var widthPt: Double?
    @Published var heightPt: Double?
    @Published var isLoadingPreview = false
    @Published var previewError: String?
    @Published var isExporting = false
    @Published var lastOutcome: ExportGraphicOutcome?
    @Published var exportError: String?

    private var activePreviewRequestID: String?

    private(set) var activeExportRequestID: String?

    private func clearPreview() {
        activePreviewRequestID = nil
        isLoadingPreview = false
        previewImage = nil
        widthPt = nil
        heightPt = nil
        previewError = nil
    }

    func close() {
        clearPreview()
        finishExportCancelled()
        resetTransientFeedback()
    }

    func beginPreview() -> String {
        clearPreview()
        resetTransientFeedback()
        let id = UUID().uuidString
        activePreviewRequestID = id
        isLoadingPreview = true
        previewError = nil
        return id
    }

    func applyPreviewResult(requestID: String?, result: [String: Any]) {
        guard let requestID, requestID == activePreviewRequestID else { return }
        activePreviewRequestID = nil
        isLoadingPreview = false
        guard result["ok"] as? Bool == true,
              let data = result["data"] as? [String: Any],
              let width = data["width"] as? Double,
              let height = data["height"] as? Double,
              let pngBase64 = data["png"] as? String,
              let pngData = Data(base64Encoded: pngBase64),
              let image = NSImage(data: pngData) else {
            previewError = result["error"] as? String ?? "预览失败"
            return
        }
        widthPt = width
        heightPt = height
        previewImage = image
        previewError = nil
    }

    @discardableResult
    func beginExport() -> String {
        clearPreview()
        resetTransientFeedback()
        let id = UUID().uuidString
        activeExportRequestID = id
        isExporting = true
        return id
    }

    func finishExportCancelled() {
        activeExportRequestID = nil
        isExporting = false
    }

    func finishExport(requestID: String? = nil, result: [String: Any]) {
        guard isExporting, requestID == nil || requestID == activeExportRequestID else { return }
        finishExportCancelled()
        if result["cancelled"] as? Bool == true { return }
        guard result["ok"] as? Bool == true,
              let data = result["data"] as? [String: Any],
              let path = data["path"] as? String else {
            exportError = result["error"] as? String ?? "导出失败"
            return
        }
        let rawFormat = (data["format"] as? String) ?? URL(fileURLWithPath: path).pathExtension.lowercased()
        let format = ExportGraphicFormat(rawValue: rawFormat == "jpg" ? "jpeg" : rawFormat == "tif" ? "tiff" : rawFormat) ?? .png
        let bytes = data["bytes"] as? Int ?? 0
        lastOutcome = ExportGraphicOutcome(
            url: URL(fileURLWithPath: path),
            format: format,
            bytes: bytes,
            pixelWidth: data["pixelWidth"] as? Int,
            pixelHeight: data["pixelHeight"] as? Int,
            dpi: data["dpi"] as? Int
        )
        exportError = nil
    }

    func resetTransientFeedback() {
        lastOutcome = nil
        exportError = nil
    }
}

private struct TransparencyCheckerboard: View {
    var tileSize: CGFloat = 8
    var darkAppearance: Bool = false

    var body: some View {
        Canvas { context, size in
            let light = darkAppearance
                ? Color(red: 0.945, green: 0.950, blue: 0.958)
                : Color(red: 0.980, green: 0.983, blue: 0.989)
            let dark = darkAppearance
                ? Color(red: 0.892, green: 0.900, blue: 0.914)
                : Color(red: 0.930, green: 0.938, blue: 0.952)
            context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(light))
            let cols = Int(ceil(size.width / tileSize))
            let rows = Int(ceil(size.height / tileSize))
            var path = Path()
            for row in 0..<rows {
                for col in 0..<cols where (row + col).isMultiple(of: 2) {
                    path.addRect(CGRect(
                        x: CGFloat(col) * tileSize,
                        y: CGFloat(row) * tileSize,
                        width: tileSize,
                        height: tileSize
                    ))
                }
            }
            context.fill(path, with: .color(dark))
        }
        .accessibilityHidden(true)
    }
}

private struct ExportFormatCard: View {
    let format: ExportGraphicFormat
    let selected: Bool
    let english: Bool
    let action: () -> Void

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var hovering = false

    private var shape: RoundedRectangle {
        RoundedRectangle(cornerRadius: WorkbenchMetrics.cardCornerRadius, style: .continuous)
    }

    private var iconTileShape: RoundedRectangle {
        RoundedRectangle(cornerRadius: 6, style: .continuous)
    }

    private var fillColor: Color {
        if selected {
            return format.tint.opacity(colorScheme == .dark ? 0.18 : 0.105)
        }
        if hovering {
            return WorkbenchSurface.hoverFill(colorScheme)
        }
        return WorkbenchSurface.cardFill(colorScheme)
    }

    private var borderColor: Color {
        if selected {
            return format.tint.opacity(colorScheme == .dark ? 0.68 : 0.56)
        }
        if hovering {
            return format.tint.opacity(colorScheme == .dark ? 0.34 : 0.24)
        }
        return WorkbenchSurface.hairlineBorder(colorScheme)
    }

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 7) {
                    ZStack {
                        iconTileShape
                            .fill(format.tint.opacity(selected ? (colorScheme == .dark ? 0.26 : 0.16) : (colorScheme == .dark ? 0.15 : 0.095)))
                        Image(systemName: format.symbolName)
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(format.tint)
                    }
                    .frame(width: 24, height: 24)
                    .accessibilityHidden(true)

                    Text(format.displayName)
                        .font(.system(size: 13, weight: .semibold, design: .rounded))
                        .foregroundStyle(.primary)

                    Spacer(minLength: 4)

                    ZStack(alignment: .trailing) {
                        if selected {
                            Image(systemName: "checkmark.circle.fill")
                                .font(.system(size: 13.5, weight: .semibold))
                                .foregroundStyle(format.tint)
                        } else {
                            Text("." + format.defaultFileExtension)
                                .font(.system(size: 10, weight: .medium, design: .monospaced))
                                .foregroundStyle(.tertiary)
                        }
                    }
                    .frame(minWidth: 26, alignment: .trailing)
                }

                Text(format.subtitle(english: english))
                    .font(.system(size: 10.5))
                    .foregroundStyle(selected ? Color.primary.opacity(0.78) : Color.secondary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.86)
                    .allowsTightening(true)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 9)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(fillColor, in: shape)
            .overlay {
                shape.strokeBorder(borderColor, lineWidth: selected ? 1.2 : 0.6)
            }
            .overlay {
                shape.strokeBorder(
                    LinearGradient(
                        colors: [WorkbenchSurface.topSpecular(colorScheme, emphasized: selected || hovering), .clear],
                        startPoint: .top,
                        endPoint: .center
                    ),
                    lineWidth: 0.5
                )
            }
            .shadow(
                color: selected || hovering ? WorkbenchSurface.cardShadow(colorScheme) : .clear,
                radius: selected ? 2.5 : 1.5,
                y: 0.8
            )
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: hovering)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.14), value: selected)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

struct ExportGraphicSheet: View {
    @ObservedObject var bridge: DesktopBridge
    @ObservedObject var exportState: ExportGraphicState
    @ObservedObject private var actions: EditorActionStore
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var settings = ExportGraphicSettings.load()
    @State private var darkPreview = false
    @State private var copyFlash = 0

    init(bridge: DesktopBridge) {
        self.bridge = bridge
        _exportState = ObservedObject(wrappedValue: bridge.exportGraphicState)
        _actions = ObservedObject(wrappedValue: bridge.editorActionStore)
    }

    private var english: Bool { bridge.language.usesEnglish }
    private func label(_ zh: String, _ en: String) -> String { english ? en : zh }

    private var effectiveBackground: ExportGraphicBackground {
        settings.effectiveBackground
    }

    private var computedPixels: (width: Int, height: Int, actualDPI: Int)? {
        guard settings.format.isRaster,
              let w = exportState.widthPt,
              let h = exportState.heightPt else { return nil }
        return ExportGraphicFormat.pixelDimensions(widthPt: w, heightPt: h, dpi: settings.dpi)
    }

    private var sizeSummaryText: String? {
        guard let w = exportState.widthPt, let h = exportState.heightPt else { return nil }
        let pt = "\(formatPt(w)) × \(formatPt(h)) pt"
        if let px = computedPixels {
            return "\(settings.format.displayName) · \(px.width) × \(px.height) px · \(px.actualDPI) DPI"
        }
        return "\(settings.format.displayName) · \(pt)"
    }

    private func formatPt(_ value: Double) -> String {
        let rounded = (value * 10).rounded() / 10
        return rounded.truncatingRemainder(dividingBy: 1) == 0 ? String(format: "%.0f", rounded) : String(format: "%.1f", rounded)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            headerView
            previewStage
            formatSection
            optionsCard
            feedbackBanner
            Rectangle()
                .fill(WorkbenchSurface.subtleSeparator(colorScheme))
                .frame(height: 0.5)
            footerBar
        }
        .padding(20)
        .frame(width: 564)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: settings.format)
        .onAppear {
            bridge.requestExportGraphicPreview(compactInline: settings.compactBounds)
        }
        .onDisappear { exportState.close() }
        .onReceive(bridge.$state.map(DesktopBridge.ExportSource.init).removeDuplicates().dropFirst()) { _ in
            exportState.close()
            bridge.requestExportGraphicPreview(compactInline: settings.compactBounds)
        }
        .onChange(of: settings) { oldValue, newValue in
            newValue.save()
            if !exportState.isExporting && oldValue.compactBounds != newValue.compactBounds {
                bridge.requestExportGraphicPreview(compactInline: newValue.compactBounds)
            }
        }
    }

    private var headerView: some View {
        let badgeShape = RoundedRectangle(cornerRadius: 10.5, style: .continuous)
        return HStack(spacing: 12) {
            ZStack {
                badgeShape
                    .fill(
                        LinearGradient(
                            colors: [
                                Color.accentColor.opacity(colorScheme == .dark ? 0.28 : 0.16),
                                Color.indigo.opacity(colorScheme == .dark ? 0.20 : 0.09)
                            ],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        )
                    )
                    .overlay {
                        badgeShape.strokeBorder(Color.accentColor.opacity(colorScheme == .dark ? 0.34 : 0.22), lineWidth: 0.7)
                    }
                    .overlay {
                        badgeShape.strokeBorder(
                            LinearGradient(
                                colors: [Color.white.opacity(colorScheme == .dark ? 0.18 : 0.55), .clear],
                                startPoint: .top,
                                endPoint: .center
                            ),
                            lineWidth: 0.5
                        )
                    }
                Image(systemName: "photo.on.rectangle.angled")
                    .font(.system(size: 16.5, weight: .semibold))
                    .foregroundStyle(Color.accentColor)
            }
            .frame(width: 40, height: 40)
            .shadow(color: WorkbenchSurface.cardShadow(colorScheme), radius: 2.5, y: 1)
            .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 2.5) {
                Text(label("导出公式图像", "Export Equation Image"))
                    .font(.system(size: 16.5, weight: .semibold))
                Text(label("选择矢量或高分辨率位图格式，按当前字体与排版样式输出", "Export lossless vector artwork or high-DPI raster using current typography."))
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.9)
            }
            Spacer(minLength: 8)
            if let w = exportState.widthPt, let h = exportState.heightPt {
                HStack(spacing: 4.5) {
                    Image(systemName: "ruler")
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundStyle(.tertiary)
                    Text("\(formatPt(w)) × \(formatPt(h)) pt")
                        .font(.system(size: 11, weight: .medium, design: .rounded))
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 8.5)
                .padding(.vertical, 4)
                .background(WorkbenchSurface.cardFill(colorScheme), in: Capsule(style: .continuous))
                .overlay {
                    Capsule(style: .continuous)
                        .strokeBorder(WorkbenchSurface.hairlineBorder(colorScheme), lineWidth: 0.55)
                }
            }
        }
    }

    private var previewStage: some View {
        let outerShape = RoundedRectangle(cornerRadius: WorkbenchMetrics.panelCornerRadius, style: .continuous)
        let innerShape = RoundedRectangle(cornerRadius: 8, style: .continuous)
        let matFill = colorScheme == .dark
            ? Color(red: 0.105, green: 0.112, blue: 0.128)
            : Color(red: 0.942, green: 0.948, blue: 0.960)
        let paperFill = colorScheme == .dark ? Color(white: 0.972) : Color.white

        return ZStack {
            outerShape.fill(matFill)

            ZStack {
                if darkPreview {
                    Color(red: 0.115, green: 0.13, blue: 0.17)
                } else if effectiveBackground == .transparent {
                    TransparencyCheckerboard(tileSize: 8, darkAppearance: colorScheme == .dark)
                } else {
                    paperFill
                }

                if let previewError = exportState.previewError {
                    Label(previewError, systemImage: "exclamationmark.triangle")
                        .font(.caption)
                        .foregroundStyle(.orange)
                        .padding(.horizontal, 16)
                } else if let image = exportState.previewImage {
                    Image(nsImage: image)
                        .resizable()
                        .interpolation(.high)
                        .aspectRatio(contentMode: .fit)
                        .padding(.horizontal, 24)
                        .padding(.top, 14)
                        .padding(.bottom, 30)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if exportState.isLoadingPreview || exportState.isExporting {
                    ProgressView().controlSize(.small)
                } else {
                    Button(label("刷新预览", "Refresh Preview")) {
                        bridge.requestExportGraphicPreview(compactInline: settings.compactBounds)
                    }
                }

                VStack {
                    Spacer()
                    HStack(spacing: 6) {
                        previewBackdropBadge
                        Button { darkPreview.toggle() } label: {
                            Image(systemName: darkPreview ? "sun.max.fill" : "moon.fill")
                                .frame(width: 18, height: 15)
                        }
                        .controlSize(.small)
                        .accessibilityLabel(bridge.t(darkPreview ? "切换到浅色衬底" : "切换到深色衬底"))
                        .help(bridge.t("明暗衬底仅影响预览"))
                        Spacer(minLength: 6)
                        if let summary = sizeSummaryText {
                            previewBadge(text: summary, monospaced: true)
                        }
                    }
                    .padding(.horizontal, 9)
                    .padding(.bottom, 7)
                }
            }
            .environment(\.colorScheme, darkPreview ? .dark : .light)
            .clipShape(innerShape)
            .overlay {
                innerShape.strokeBorder(
                    Color.black.opacity(colorScheme == .dark ? 0.28 : 0.085),
                    lineWidth: 0.6
                )
            }
            .shadow(
                color: Color.black.opacity(colorScheme == .dark ? 0.28 : 0.055),
                radius: 4,
                y: 1.5
            )
            .padding(8)
        }
        .frame(height: 148)
        .clipShape(outerShape)
        .overlay {
            outerShape.strokeBorder(WorkbenchSurface.hairlineBorder(colorScheme), lineWidth: 0.7)
        }
    }

    private var previewBackdropBadge: some View {
        let isTransparent = effectiveBackground == .transparent
        return HStack(spacing: 5) {
            ZStack {
                if isTransparent {
                    TransparencyCheckerboard(tileSize: 3.5, darkAppearance: false)
                } else {
                    Color.white
                }
            }
            .frame(width: 9, height: 9)
            .clipShape(Circle())
            .overlay {
                Circle().strokeBorder(Color.black.opacity(0.22), lineWidth: 0.5)
            }
            .accessibilityHidden(true)

            Text(isTransparent ? label("透明背景", "Transparent") : label("纯白背景", "White backdrop"))
                .font(.system(size: 10.5, weight: .medium))
                .foregroundStyle(Color(red: 0.16, green: 0.18, blue: 0.23))
        }
        .padding(.horizontal, 7.5)
        .padding(.vertical, 3)
        .background(Color.white.opacity(0.90), in: Capsule(style: .continuous))
        .overlay {
            Capsule(style: .continuous).strokeBorder(Color.black.opacity(0.09), lineWidth: 0.5)
        }
        .shadow(color: Color.black.opacity(0.04), radius: 1.5, y: 0.5)
    }

    private func previewBadge(text: String, monospaced: Bool = false) -> some View {
        Text(text)
            .font(.system(size: 10.5, weight: .medium, design: monospaced ? .rounded : .default))
            .monospacedDigit()
            .foregroundStyle(Color(red: 0.16, green: 0.18, blue: 0.23))
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(Color.white.opacity(0.90), in: Capsule(style: .continuous))
            .overlay {
                Capsule(style: .continuous).strokeBorder(Color.black.opacity(0.09), lineWidth: 0.5)
            }
            .shadow(color: Color.black.opacity(0.04), radius: 1.5, y: 0.5)
    }

    private var formatSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Image(systemName: "beziercurve")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .accessibilityHidden(true)
                    Text(label("矢量格式", "Vector Formats"))
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(.primary.opacity(0.86))
                    Text(label("· 无损缩放，不依赖外部字体", "· Lossless scaling, outlined paths"))
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                }
                HStack(spacing: 8) {
                    ForEach(ExportGraphicFormat.vectorFormats) { fmt in
                        ExportFormatCard(
                            format: fmt,
                            selected: settings.format == fmt,
                            english: english
                        ) {
                            settings.format = fmt
                        }
                    }
                }
            }

            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Image(systemName: "squareshape.split.3x3")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .accessibilityHidden(true)
                    Text(label("位图格式", "Raster Formats"))
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(.primary.opacity(0.86))
                    Text(label("· 嵌入真实 DPI 元数据", "· Embedded physical DPI metadata"))
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                }
                HStack(spacing: 8) {
                    ForEach(ExportGraphicFormat.rasterFormats) { fmt in
                        ExportFormatCard(
                            format: fmt,
                            selected: settings.format == fmt,
                            english: english
                        ) {
                            settings.format = fmt
                        }
                    }
                }
            }
        }
    }

    private func optionRowIcon(_ systemName: String) -> some View {
        Image(systemName: systemName)
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(.secondary)
            .frame(width: 16, alignment: .center)
            .accessibilityHidden(true)
    }

    private var optionsCard: some View {
        VStack(spacing: 0) {
            // Row 1: Background
            HStack(spacing: 10) {
                optionRowIcon("circle.grid.2x2")
                Text(label("背景", "Background"))
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(.primary)
                Spacer()
                if settings.format.supportsTransparency {
                    Picker("", selection: $settings.background) {
                        Text(label("透明", "Transparent")).tag(ExportGraphicBackground.transparent)
                        Text(label("纯白", "White")).tag(ExportGraphicBackground.white)
                    }
                    .labelsHidden()
                    .pickerStyle(.segmented)
                    .controlSize(.small)
                    .frame(width: 176)
                } else {
                    HStack(spacing: 5) {
                        Image(systemName: "lock.fill")
                            .font(.system(size: 10))
                            .foregroundStyle(.orange)
                        Text(label("纯白（JPEG 不支持透明背景）", "White (JPEG has no alpha channel)"))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 38)

            optionDivider

            // Row 2: Resolution / Vector note
            HStack(spacing: 10) {
                optionRowIcon("viewfinder")
                Text(label("分辨率", "Resolution"))
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(.primary)
                Spacer()
                if settings.format.isRaster {
                    Picker("", selection: $settings.dpi) {
                        ForEach(ExportGraphicSettings.dpiPresets, id: \.self) { dpi in
                            Text("\(dpi)").tag(dpi)
                        }
                    }
                    .labelsHidden()
                    .pickerStyle(.segmented)
                    .controlSize(.small)
                    .frame(width: 224)
                    Text("DPI")
                        .font(.system(size: 11, weight: .medium, design: .rounded))
                        .foregroundStyle(.secondary)
                } else {
                    HStack(spacing: 5) {
                        Image(systemName: "sparkles")
                            .font(.system(size: 11))
                            .foregroundStyle(settings.format.tint)
                        Text(label("纯矢量输出 · 任意放大不失真", "Resolution-independent vector paths"))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 38)

            // Row 3: Format-specific detail (JPEG quality / TIFF compression)
            if settings.format == .jpeg {
                optionDivider
                HStack(spacing: 10) {
                    optionRowIcon("slider.horizontal.3")
                    Text(label("画质", "Quality"))
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(.primary)
                    Spacer()
                    Slider(value: $settings.jpegQuality, in: 0.70...1.0, step: 0.05)
                        .controlSize(.small)
                        .frame(width: 168)
                    Text("\(Int((settings.jpegQuality * 100).rounded()))%")
                        .font(.system(size: 11.5, weight: .semibold, design: .rounded))
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                        .frame(width: 38, alignment: .trailing)
                }
                .padding(.horizontal, 12)
                .frame(minHeight: 38)
            } else if settings.format == .tiff {
                optionDivider
                HStack(spacing: 10) {
                    optionRowIcon("archivebox")
                    Text(label("压缩与规范", "Compression"))
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(.primary)
                    Spacer()
                    Text(label("LZW 无损压缩 · 适合期刊投稿", "Lossless LZW · journal-ready"))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 2.5)
                        .background(WorkbenchSurface.recessedFill(colorScheme), in: Capsule(style: .continuous))
                }
                .padding(.horizontal, 12)
                .frame(minHeight: 38)
            }

            optionDivider

            // Row 4: Compact bounds
            HStack(spacing: 10) {
                optionRowIcon("arrow.down.right.and.arrow.up.left")
                VStack(alignment: .leading, spacing: 1.5) {
                    Text(label("紧凑边框", "Compact bounds"))
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(.primary)
                    Text(label("收紧上下透明留白，贴合公式实际墨水范围", "Tighten vertical padding around actual glyph ink."))
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Toggle("", isOn: $settings.compactBounds)
                    .labelsHidden()
                    .toggleStyle(.switch)
                    .controlSize(.small)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
        }
        .workbenchCard(cornerRadius: WorkbenchMetrics.cardCornerRadius)
    }

    private var optionDivider: some View {
        Rectangle()
            .fill(WorkbenchSurface.subtleSeparator(colorScheme))
            .frame(height: 0.5)
            .padding(.leading, 38)
    }

    @ViewBuilder
    private var feedbackBanner: some View {
        let bannerShape = RoundedRectangle(cornerRadius: WorkbenchMetrics.cardCornerRadius, style: .continuous)
        if exportState.exportError == nil, exportState.previewError == nil, let outcome = exportState.lastOutcome {
            let byteText = ByteCountFormatStyle(style: .file, spellsOutZero: false)
                .locale(bridge.language.locale)
                .format(Int64(outcome.bytes))
            let pixelDetail: String = {
                if let pw = outcome.pixelWidth, let ph = outcome.pixelHeight {
                    return " · \(pw)×\(ph)"
                }
                return ""
            }()

            HStack(spacing: 9) {
                ZStack {
                    Circle()
                        .fill(Color.green.opacity(colorScheme == .dark ? 0.22 : 0.14))
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(.green)
                }
                .frame(width: 24, height: 24)
                .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 1) {
                    Text(outcome.url.lastPathComponent)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Text(label("已成功导出", "Exported") + " · " + byteText + pixelDetail)
                        .font(.system(size: 10.5))
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }

                Spacer(minLength: 8)

                Button {
                    NSWorkspace.shared.activateFileViewerSelecting([outcome.url])
                } label: {
                    HStack(spacing: 4.5) {
                        Image(systemName: "folder")
                            .font(.system(size: 11, weight: .medium))
                        Text(label("在访达中显示", "Reveal in Finder"))
                            .font(.system(size: 11.5, weight: .medium))
                    }
                }
                .buttonStyle(WorkbenchButtonStyle(tint: .green, surface: true, horizontalPadding: 9))
                .fixedSize()
            }
            .padding(.horizontal, 11)
            .padding(.vertical, 8)
            .background(WorkbenchSurface.bannerFill(tint: .green, colorScheme), in: bannerShape)
            .overlay {
                bannerShape.strokeBorder(WorkbenchSurface.bannerBorder(tint: .green, colorScheme), lineWidth: 0.7)
            }
        } else if let error = exportState.exportError {
            HStack(spacing: 8) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 13))
                    .foregroundStyle(.orange)
                Text(error)
                    .font(.caption)
                    .foregroundStyle(.primary)
                    .lineLimit(2)
                Spacer(minLength: 4)
            }
            .padding(.horizontal, 11)
            .padding(.vertical, 8)
            .background(WorkbenchSurface.bannerFill(tint: .orange, colorScheme), in: bannerShape)
            .overlay {
                bannerShape.strokeBorder(WorkbenchSurface.bannerBorder(tint: .orange, colorScheme), lineWidth: 0.7)
            }
        }
    }

    private var footerBar: some View {
        HStack(spacing: 10) {
            Button {
                bridge.action("click", ["id": "copy-png"])
                copyFlash += 1
            } label: {
                Label(label("复制 PNG", "Copy PNG"), systemImage: "doc.on.clipboard")
                    .font(.system(size: 12, weight: .medium))
            }
            .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 10))
            .workbenchConfirmationFlash(trigger: copyFlash, tint: .green)
            .disabled(exportState.isExporting || actions.snapshot.busy || !actions.snapshot.canExport)

            Spacer()

            Button(exportState.lastOutcome == nil ? label("取消", "Cancel") : label("完成", "Done")) {
                dismiss()
            }
            .keyboardShortcut(.cancelAction)

            Button {
                bridge.requestExportGraphic(settings.rpcPayload())
            } label: {
                HStack(spacing: 6) {
                    if exportState.isExporting {
                        ProgressView()
                            .controlSize(.small)
                            .scaleEffect(0.75)
                    } else {
                        Image(systemName: "square.and.arrow.up")
                            .font(.system(size: 11.5, weight: .semibold))
                    }
                    Text(label("导出 \(settings.format.displayName)…", "Export \(settings.format.displayName)…"))
                }
            }
            .buttonStyle(.borderedProminent)
            .keyboardShortcut(.defaultAction)
            .disabled(exportState.isExporting || actions.snapshot.busy || !actions.snapshot.canExport)
        }
    }
}
