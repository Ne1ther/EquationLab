import Foundation
import Combine
import AppKit
import CryptoKit
import ImageIO

enum FormulaThumbnailBackdrop: Equatable {
    case light, dark, neutral
}

enum FormulaThumbnailInkClassification: Equatable {
    case opaque
    case monochromeDark
    case chromaticDark
    case light
    case mixed
}

enum SidebarThumbnailSurface: String, CaseIterable, Identifiable {
    case soft
    case paper

    static let defaultsKey = "sidebarThumbnailSurface"
    var id: String { rawValue }

    static func load(from defaults: UserDefaults = .standard) -> SidebarThumbnailSurface {
        guard let raw = defaults.string(forKey: defaultsKey),
              let value = SidebarThumbnailSurface(rawValue: raw) else {
            return .soft
        }
        return value
    }

    func save(to defaults: UserDefaults = .standard) {
        defaults.set(rawValue, forKey: Self.defaultsKey)
    }

    func toggled() -> SidebarThumbnailSurface {
        self == .soft ? .paper : .soft
    }
}

enum FormulaThumbnailCardBackdrop: Equatable {
    case lightPaper
    case darkPaper
    case softDark
    case softChromaticGray
    case neutralMixed
}

struct FormulaThumbnailCardStyle: Equatable {
    let cardBackdrop: FormulaThumbnailCardBackdrop
    let invertInk: Bool

    static func resolve(
        backdrop: FormulaThumbnailBackdrop,
        inkClassification: FormulaThumbnailInkClassification,
        darkMode: Bool,
        surfacePreference: SidebarThumbnailSurface
    ) -> FormulaThumbnailCardStyle {
        switch backdrop {
        case .dark:
            return FormulaThumbnailCardStyle(cardBackdrop: .softDark, invertInk: false)
        case .neutral:
            return FormulaThumbnailCardStyle(cardBackdrop: .neutralMixed, invertInk: false)
        case .light:
            guard darkMode else {
                return FormulaThumbnailCardStyle(cardBackdrop: .lightPaper, invertInk: false)
            }
            guard surfacePreference == .soft else {
                return FormulaThumbnailCardStyle(cardBackdrop: .darkPaper, invertInk: false)
            }
            switch inkClassification {
            case .monochromeDark:
                return FormulaThumbnailCardStyle(cardBackdrop: .softDark, invertInk: true)
            case .chromaticDark:
                return FormulaThumbnailCardStyle(cardBackdrop: .softChromaticGray, invertInk: false)
            case .opaque:
                return FormulaThumbnailCardStyle(cardBackdrop: .darkPaper, invertInk: false)
            case .light:
                return FormulaThumbnailCardStyle(cardBackdrop: .softDark, invertInk: false)
            case .mixed:
                return FormulaThumbnailCardStyle(cardBackdrop: .neutralMixed, invertInk: false)
            }
        }
    }
}

enum InspectorTab: String, CaseIterable, Identifiable {
    case style = "样式", spacing = "排版", document = "文档"
    var id: String { rawValue }
}

enum UserPresetKind: String, Decodable {
    case style, layout

    var menuTitle: String { self == .style ? "自定义样式预设" : "自定义排版预设" }
}

struct UserPresetReference: Decodable, Hashable, Identifiable {
    let kind: UserPresetKind
    let name: String
    var id: Self { self }
    var payload: [String: Any] { ["kind": kind.rawValue, "name": name] }
}

// Only names cross the workbench state boundary. Typography stays in the engine.
struct UserPresetCatalog: Decodable, Equatable {
    private struct Entry: Decodable { let name: String }
    let style, layout: [UserPresetReference]
    private enum CodingKeys: CodingKey { case style, layout }

    init() { style = []; layout = [] }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        style = try values.decode([Entry].self, forKey: .style).map { UserPresetReference(kind: .style, name: $0.name) }
        layout = try values.decode([Entry].self, forKey: .layout).map { UserPresetReference(kind: .layout, name: $0.name) }
    }

    subscript(kind: UserPresetKind) -> [UserPresetReference] { kind == .style ? style : layout }
    var isEmpty: Bool { style.isEmpty && layout.isEmpty }
}

enum EquationSelectionStyle: String, Decodable {
    case mathrm, mathbf, mathit, boldsymbol, mathsf, mathtt, `default`, mixed

    // The first four faces are ordered by MTEF's bold (1) / italic (2) bits.
    static let faces: [Self] = [.mathrm, .mathbf, .mathit, .boldsymbol]
    static let choices: [Self] = faces + [.default]

    var titleKey: String {
        switch self {
        case .mathrm: "正体"
        case .mathbf: "粗体"
        case .mathit: "斜体"
        case .boldsymbol: "粗斜体"
        case .mathsf: "无衬线"
        case .mathtt: "等宽"
        case .default: "默认"
        case .mixed: "混合样式"
        }
    }
}

enum EquationSelectionSlot: Int, CaseIterable {
    case vector = 7, text = 1, function = 2, variable = 3, user1 = 10, user2 = 11

    var titleKey: String {
        switch self {
        case .vector: "向量-矩阵"
        case .text: "文本"
        case .function: "函数"
        case .variable: "变量"
        case .user1: "用户 1"
        case .user2: "用户 2"
        }
    }
}

enum EquationSelectionAnnotation: String, CaseIterable {
    case boxed, cancel, vec, overline, underline

    var titleKey: String {
        switch self {
        case .boxed: "方框高亮"
        case .cancel: "斜删除线"
        case .vec: "向量箭头"
        case .overline: "上划线"
        case .underline: "下划线"
        }
    }
}

enum EquationSelectionColor: String, CaseIterable {
    case black = "#000000", blue = "#17468f", red = "#cf2a30", green = "#168348"
    case orange = "#e57512", purple = "#8045bf", white = "#ffffff"

    var titleKey: String {
        switch self {
        case .black: "黑色"
        case .blue: "深蓝"
        case .red: "红色"
        case .green: "绿色"
        case .orange: "橙色"
        case .purple: "紫色"
        case .white: "白色"
        }
    }

    static func rgb(_ hex: String) -> UInt32? {
        guard hex.utf8.count == 7, hex.first == "#", hex.dropFirst().allSatisfy(\.isHexDigit) else { return nil }
        return UInt32(hex.dropFirst(), radix: 16)
    }
}

enum WordDocumentReadState: String, Decodable, Equatable {
    case loading, failed, empty
}

enum WordSyncState: String, Decodable, Equatable {
    case idle, syncing, synced, paused

    func label(automatic: Bool) -> String? {
        switch self {
        case .idle: nil
        case .syncing: automatic ? "自动同步中…" : "同步中…"
        case .synced: "已同步"
        case .paused: "同步已暂停"
        }
    }
}

struct DraftRecoveryState: Decodable, Equatable {
    var available = false
    var restored: Bool? = nil
    var updatedAt: Double? = nil
    var outcomeUnknown: Bool? = nil
    var error: String? = nil
}

// Images can change without replacing the metadata array shared by search and List.
final class SidebarThumbnailStore: ObservableObject {
    struct Asset {
        let image: String?
        let key: NSString?
        let deferred: Bool
    }

    @Published private(set) var asset: Asset

    init(_ image: String?, deferred: Bool) {
        asset = Asset(image: image, key: image.map(FormulaImageCache.cacheKey(for:)), deferred: deferred)
    }

    func update(_ next: Asset) {
        guard asset.key != next.key || asset.deferred != next.deferred else { return }
        asset = next
    }
}

struct SidebarFormula: Identifiable, Decodable, Equatable {
    let id: Int
    var title: String? = nil
    var label: String = ""
    var detail: String = ""
    var detailEnglish: String? = nil
    var latex: String = ""
    fileprivate(set) var thumbnailStore: SidebarThumbnailStore
    var image: String? {
        get { thumbnailStore.asset.image }
        set { thumbnailStore = SidebarThumbnailStore(newValue, deferred: imageDeferred) }
    }
    var readOnly: Bool = false
    var imageDeferred: Bool { thumbnailStore.asset.deferred }
    var needsRefresh: Bool = false
    var position: Int? = nil
    var numberText: String? = nil
    var numberStatus: String? = nil
    var slideIndex: Int? = nil
    var slideOrdinal: Int? = nil
    var slideEquationCount: Int? = nil
    var revealToken: String? = nil
    private var imageCacheKey: NSString? { thumbnailStore.asset.key }

    fileprivate enum CodingKeys: String, CodingKey {
        case id, title, label, detail, detailEnglish, latex, image, imageDeferred, retainThumbnail, needsRefresh, readOnly, position, numberText, numberStatus, slideIndex, slideOrdinal, slideEquationCount, revealToken
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        // Only an upsert checked against a live generation may inherit a bitmap.
        guard try values.decodeIfPresent(Bool.self, forKey: .retainThumbnail) != true else {
            throw CocoaError(.coderInvalidValue)
        }
        try self.init(values: values)
    }

    fileprivate init(values: KeyedDecodingContainer<CodingKeys>) throws {
        id = try values.decode(Int.self, forKey: .id)
        title = try values.decodeIfPresent(String.self, forKey: .title)
        label = try values.decodeIfPresent(String.self, forKey: .label) ?? ""
        detail = try values.decodeIfPresent(String.self, forKey: .detail) ?? ""
        detailEnglish = try values.decodeIfPresent(String.self, forKey: .detailEnglish)
        latex = try values.decodeIfPresent(String.self, forKey: .latex) ?? ""
        let decodedImage = try values.decodeIfPresent(String.self, forKey: .image)
        thumbnailStore = SidebarThumbnailStore(decodedImage, deferred: try values.decodeIfPresent(Bool.self, forKey: .imageDeferred) ?? false)
        needsRefresh = try values.decodeIfPresent(Bool.self, forKey: .needsRefresh) ?? false
        readOnly = try values.decodeIfPresent(Bool.self, forKey: .readOnly) ?? false
        position = try values.decodeIfPresent(Int.self, forKey: .position)
        numberText = try values.decodeIfPresent(String.self, forKey: .numberText)
        numberStatus = try values.decodeIfPresent(String.self, forKey: .numberStatus)
        slideIndex = try values.decodeIfPresent(Int.self, forKey: .slideIndex)
        slideOrdinal = try values.decodeIfPresent(Int.self, forKey: .slideOrdinal)
        slideEquationCount = try values.decodeIfPresent(Int.self, forKey: .slideEquationCount)
        revealToken = try values.decodeIfPresent(String.self, forKey: .revealToken)
    }

    static func searchTerms(in query: String) -> [String] {
        query.split(whereSeparator: \.isWhitespace).map(String.init)
    }

    func matchesSearch(_ query: String) -> Bool {
        matchesSearch(terms: Self.searchTerms(in: query))
    }

    func matchesSearch(terms: [String]) -> Bool {
        let slideTerm = slideIndex.map { "幻灯片 \($0) Slide \($0)" } ?? ""
        let content = "\(position ?? id + 1) \(numberText ?? "") \(slideTerm) \(latex) \(title ?? "") \(label) \(detail)"
        return terms.allSatisfy { content.localizedCaseInsensitiveContains($0) }
    }
    var thumbnail: NSImage? {
        thumbnailPresentation?.image
    }
    var thumbnailPresentation: FormulaThumbnail? {
        guard let image else { return nil }
        return FormulaImageCache.shared.thumbnail(for: image, cacheKey: imageCacheKey)
    }
    var cachedThumbnailPresentation: FormulaThumbnail? {
        guard let image else { return nil }
        return FormulaImageCache.shared.cachedThumbnail(for: image, cacheKey: imageCacheKey)
    }
    var resolvedImageCacheKey: NSString? {
        guard let image else { return nil }
        return imageCacheKey ?? FormulaImageCache.cacheKey(for: image)
    }
    static func == (lhs: SidebarFormula, rhs: SidebarFormula) -> Bool {
        (lhs.thumbnailStore === rhs.thumbnailStore ||
            (lhs.imageCacheKey == rhs.imageCacheKey && lhs.imageDeferred == rhs.imageDeferred)) &&
            sameMetadata(lhs, rhs)
    }

    static func sameMetadata(_ lhs: SidebarFormula, _ rhs: SidebarFormula) -> Bool {
        lhs.id == rhs.id &&
        lhs.title == rhs.title &&
        lhs.label == rhs.label &&
        lhs.detail == rhs.detail &&
        lhs.detailEnglish == rhs.detailEnglish &&
        lhs.latex == rhs.latex &&
        lhs.readOnly == rhs.readOnly &&
        lhs.needsRefresh == rhs.needsRefresh &&
        lhs.position == rhs.position &&
        lhs.numberText == rhs.numberText &&
        lhs.numberStatus == rhs.numberStatus &&
        lhs.slideIndex == rhs.slideIndex &&
        lhs.slideOrdinal == rhs.slideOrdinal &&
        lhs.slideEquationCount == rhs.slideEquationCount &&
        lhs.revealToken == rhs.revealToken
    }
}

private enum SidebarNumberFreshness: String, Decodable {
    case snapshot, loading, stale

    func numberStatus(for row: SidebarFormula) -> String {
        switch self {
        case .snapshot: "snapshot"
        case .loading: row.numberText == nil ? "pending" : "snapshot"
        case .stale: "stale"
        }
    }
}

// Build the lookup while decoding, before the rows reach SwiftUI. Most
// documents have contiguous ids and don't need a lookup table at all.
private struct SidebarReset: Decodable {
    let rows: [SidebarFormula]
    let offsets: [Int: Int]
    let hasStaleNumbers: Bool

    init(from decoder: Decoder) throws {
        let rows = try decoder.singleValueContainer().decode([SidebarFormula].self)
        var offsets = [Int: Int]()
        for (index, row) in rows.enumerated() where row.id != index {
            guard !(rows.indices.contains(row.id) && rows[row.id].id == row.id),
                  offsets.updateValue(index, forKey: row.id) == nil else {
                throw CocoaError(.coderInvalidValue)
            }
        }
        self.rows = rows
        self.offsets = offsets
        hasStaleNumbers = rows.contains { $0.numberStatus == "stale" }
    }
}

private struct SidebarUpsert: Decodable {
    let row: SidebarFormula
    let retainThumbnail: Bool

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: SidebarFormula.CodingKeys.self)
        retainThumbnail = try values.decodeIfPresent(Bool.self, forKey: .retainThumbnail) ?? false
        guard !retainThumbnail || !values.contains(.image) else { throw CocoaError(.coderInvalidValue) }
        row = try SidebarFormula(values: values)
    }
}

private struct SidebarDelta: Decodable {
    let generation: String
    let baseRevision: Int
    let revision: Int
    let reset: SidebarReset?
    let upserts: [SidebarUpsert]?
    let numberFreshness: SidebarNumberFreshness?
    let revealSnapshot: String?
}

private struct FavoriteDelta: Decodable {
    let baseRevision: Int
    let revision: Int
    let count: Int
    let upserts: [SidebarFormula]
}

// Decode only new values here. In particular, never read the currently
// displayed stores or publish an @Published asset from a worker queue.
// Revision checks and the final transaction stay with WorkbenchState.apply.
struct WorkbenchCollections {
    fileprivate var values: [String: Any] = [:]

    static func decode(_ payload: [String: Any]) throws -> Self {
        let encoded = payload["collectionJSON"] as? [String: String]
        let decoder = JSONDecoder()
        var result = Self()
        func read<T: Decodable>(_ key: String, _ type: T.Type) throws {
            let data: Data
            if let json = encoded?[key] {
                data = Data(json.utf8)
            } else if let raw = payload[key] {
                data = try JSONSerialization.data(withJSONObject: raw, options: [.fragmentsAllowed])
            } else { return }
            result.values[key] = try decoder.decode(type, from: data)
        }
        try read("objectsDelta", SidebarDelta.self)
        try read("objects", [SidebarFormula].self)
        try read("favorites", [SidebarFormula].self)
        try read("favoritesDelta", FavoriteDelta.self)
        try read("templates", [FormulaTemplate].self)
        try read("categories", [String].self)
        for key in ["fonts", "sizes", "extraSizes", "spaces", "layout"] {
            try read(key, [EditorField].self)
        }
        return result
    }
}

final class FormulaThumbnail {
    let image: NSImage
    let pixelSize: CGSize
    let backdrop: FormulaThumbnailBackdrop
    let inkClassification: FormulaThumbnailInkClassification

    init(image: NSImage, decodedBitmap: CGImage? = nil) {
        self.image = image
        guard let cg = decodedBitmap ?? image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
            pixelSize = image.size
            backdrop = .light
            inkClassification = .opaque
            return
        }
        pixelSize = CGSize(width: cg.width, height: cg.height)
        let analysis = Self.analyze(image: cg)
        backdrop = analysis.backdrop
        inkClassification = analysis.inkClassification
    }

    private static func analyze(image: CGImage) -> (backdrop: FormulaThumbnailBackdrop, inkClassification: FormulaThumbnailInkClassification) {
        let width = min(96, image.width), height = min(48, image.height)
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let bitmap = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                     bytesPerRow: width * 4, space: space,
                                     bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue),
              let data = bitmap.data else { return (.light, .opaque) }
        bitmap.setBlendMode(.copy)
        bitmap.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        let pixels = data.assumingMemoryBound(to: UInt8.self)
        var covered = 0, light = 0, dark = 0, chromatic = 0, weightedLuminance = 0, transparent = false
        for offset in stride(from: 0, to: width * height * 4, by: 4) {
            let alpha = Int(pixels[offset + 3])
            if alpha < 249 { transparent = true }
            if alpha < 8 { continue }
            let r = Int(pixels[offset])
            let g = Int(pixels[offset + 1])
            let b = Int(pixels[offset + 2])
            let value = (2126 * r + 7152 * g + 722 * b) / 10_000
            covered += alpha
            weightedLuminance += value
            if value * 255 >= alpha * 170 { light += alpha }
            if value * 255 <= alpha * 80 { dark += alpha }
            let spread = max(r, max(g, b)) - min(r, min(g, b))
            if spread * 255 > alpha * 38 { chromatic += alpha }
        }
        let supportsInkSwap = transparent || image.width * image.height <= 16
        guard supportsInkSwap else {
            return (.light, .opaque)
        }
        if light * 8 > covered {
            if dark * 8 > covered {
                return (.neutral, .mixed)
            }
            return (.dark, .light)
        }
        let isChromatic = covered > 0 && chromatic * 20 > covered
        let isDarkInk = covered > 0 && weightedLuminance * 100 < covered * 45
        if !isChromatic && isDarkInk {
            return (.light, .monochromeDark)
        }
        return (.light, .chromaticDark)
    }
}

final class FormulaImageCache {
    static let shared = FormulaImageCache()
    static let maxPrewarmBatch = 32
    static let maxPendingPrewarms = 64
    static let maxPixelSize = 768
    static let byteBudget = 16 * 1024 * 1024
    private let cache: NSCache<NSString, FormulaThumbnail> = {
        let result = NSCache<NSString, FormulaThumbnail>()
        result.totalCostLimit = byteBudget
        result.countLimit = 128
        return result
    }()
    enum DecodeResult {
        case ready(FormulaThumbnail), busy, invalid, cancelled
    }

    private final class DecodeJob {
        let dataURI: String
        var started = false
        var listeners: [UUID: (DecodeResult) -> Void] = [:]
        init(_ dataURI: String) { self.dataURI = dataURI }
    }

    private let decodeQueue = OperationQueue()
    private let lock = NSLock()
    private var pendingKeys = [String: DecodeJob]()

    init(decodeQueue: DispatchQueue? = nil) {
        self.decodeQueue.name = "app.equationlab.formula-image-cache"
        self.decodeQueue.qualityOfService = .userInitiated
        self.decodeQueue.maxConcurrentOperationCount = 2
        self.decodeQueue.underlyingQueue = decodeQueue
    }

    // Cryptographic SHA-256 over the full data URI ensures compact cache keys
    // never cross-contaminate thumbnails that share headers or byte lengths.
    static func cacheKey(for dataURI: String) -> NSString {
        let digest = dataURI.utf8.withContiguousStorageIfAvailable { bytes -> SHA256.Digest in
            var hash = SHA256()
            hash.update(bufferPointer: UnsafeRawBufferPointer(bytes))
            return hash.finalize()
        } ?? SHA256.hash(data: Data(dataURI.utf8))
        return Data(digest).base64EncodedString() as NSString
    }

    private static func decodeImage(from dataURI: String) -> (thumbnail: FormulaThumbnail, bytes: Int)? {
        guard let comma = dataURI.firstIndex(of: ",") else { return nil }
        let payload = dataURI[dataURI.index(after: comma)...]
        guard let data = Data(base64Encoded: Data(payload.utf8)),
              let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = info[kCGImagePropertyPixelWidth] as? Int, width > 0,
              let height = info[kCGImagePropertyPixelHeight] as? Int, height > 0,
              width <= 32_000_000 / height else { return nil }
        // Only the sidebar needs this raster. Keep the original URI for export.
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceThumbnailMaxPixelSize: min(maxPixelSize, max(width, height)),
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true
        ]
        guard let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        let image = NSImage(cgImage: cg, size: NSSize(width: cg.width, height: cg.height))
        return (FormulaThumbnail(image: image, decodedBitmap: cg), cg.bytesPerRow * cg.height + data.count)
    }

    func image(key: String) -> NSImage? {
        image(for: key, cacheKey: nil)
    }

    func image(for dataURI: String, cacheKey: NSString? = nil) -> NSImage? {
        thumbnail(for: dataURI, cacheKey: cacheKey)?.image
    }

    func thumbnail(for dataURI: String, cacheKey: NSString? = nil) -> FormulaThumbnail? {
        let resolvedKey = cacheKey ?? Self.cacheKey(for: dataURI)
        if let found = cache.object(forKey: resolvedKey) { return found }
        guard let decoded = Self.decodeImage(from: dataURI) else { return nil }
        cache.setObject(decoded.thumbnail, forKey: resolvedKey, cost: decoded.bytes)
        return decoded.thumbnail
    }

    func cachedThumbnail(for dataURI: String, cacheKey: NSString? = nil) -> FormulaThumbnail? {
        cache.object(forKey: cacheKey ?? Self.cacheKey(for: dataURI))
    }

    func cachedImage(for dataURI: String, cacheKey: NSString? = nil) -> NSImage? {
        cachedThumbnail(for: dataURI, cacheKey: cacheKey)?.image
    }

    // Join an existing decode even at capacity. Do not let a busy queue
    // masquerade as a permanently undecodable image.
    func requestThumbnail(_ dataURI: String, key: String, listener: UUID,
                          completion: @escaping (DecodeResult) -> Void) {
        lock.lock()
        if let hit = cache.object(forKey: key as NSString) {
            lock.unlock()
            completion(.ready(hit))
            return
        }
        if let job = pendingKeys[key] {
            job.listeners[listener] = completion
            lock.unlock()
            return
        }
        guard pendingKeys.count < Self.maxPendingPrewarms else {
            lock.unlock()
            completion(.busy)
            return
        }
        let job = DecodeJob(dataURI)
        job.listeners[listener] = completion
        pendingKeys[key] = job
        lock.unlock()
        // Dropping the last off-screen listener releases the URI immediately.
        decodeQueue.addOperation { [self, weak job] in
            guard let job, lock.withLock({
                guard pendingKeys[key] === job else { return false }
                job.started = true
                return true
            }) else { return }
            let decoded = autoreleasepool { thumbnail(for: job.dataURI, cacheKey: key as NSString) }
            let result = decoded.map(DecodeResult.ready) ?? .invalid
            let listeners = lock.withLock { pendingKeys.removeValue(forKey: key)?.listeners ?? [:] }
            for receive in listeners.values { receive(result) }
        }
    }

    func cancelThumbnail(key: String, listener: UUID) {
        let receive = lock.withLock { () -> ((DecodeResult) -> Void)? in
            guard let job = pendingKeys[key] else { return nil }
            let receive = job.listeners.removeValue(forKey: listener)
            if !job.started && job.listeners.isEmpty { pendingKeys.removeValue(forKey: key) }
            return receive
        }
        receive?(.cancelled)
    }

    func visibleThumbnail(for dataURI: String, key: String) async -> DecodeResult {
        for delay in [0, 50, 100, 200, 400] {
            if delay > 0 { try? await Task.sleep(for: .milliseconds(delay)) }
            guard !Task.isCancelled else { return .cancelled }
            let listener = UUID()
            let result: DecodeResult = await withTaskCancellationHandler {
                await withCheckedContinuation { continuation in
                    requestThumbnail(dataURI, key: key, listener: listener) { continuation.resume(returning: $0) }
                    // Cancellation may have raced registration.
                    if Task.isCancelled { cancelThumbnail(key: key, listener: listener) }
                }
            } onCancel: {
                self.cancelThumbnail(key: key, listener: listener)
            }
            if case .busy = result { continue }
            return result
        }
        return .busy
    }

    func prewarm(_ items: [(dataURI: String, cacheKey: NSString)], limit: Int = maxPrewarmBatch, completion: (() -> Void)? = nil) {
        guard limit > 0, !items.isEmpty else { completion?(); return }
        let batch = DispatchGroup()
        for item in items.prefix(min(limit, Self.maxPrewarmBatch)) {
            batch.enter()
            requestThumbnail(item.dataURI, key: item.cacheKey as String, listener: UUID()) { _ in batch.leave() }
        }
        if let completion { batch.notify(queue: .global(qos: .utility), execute: completion) }
    }

    func removeAllObjects() {
        cache.removeAllObjects()
    }
}

struct RulerTab: Identifiable, Codable, Equatable {
    var position: Int
    var type: Int
    var id: Int { position }
}
struct MatrixContext: Decodable, Equatable { let rows: Int; let columns: Int }

struct OpenWordDocument: Decodable, Identifiable, Equatable {
    let identity: String
    let name: String
    let readOnly: Bool
    var id: String { identity }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        identity = try values.decode(String.self, forKey: .identity)
        name = try values.decodeIfPresent(String.self, forKey: .name) ?? "Word 文档"
        readOnly = try values.decodeIfPresent(Bool.self, forKey: .readOnly) ?? false
    }
    private enum CodingKeys: String, CodingKey { case identity, name, readOnly }
}

struct OpenPowerPointPresentation: Decodable, Identifiable, Equatable {
    let identity: String
    let name: String
    let readOnly: Bool
    let slideCount: Int
    var id: String { identity }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        identity = try values.decode(String.self, forKey: .identity)
        name = try values.decodeIfPresent(String.self, forKey: .name) ?? "PowerPoint 演示文稿"
        readOnly = try values.decodeIfPresent(Bool.self, forKey: .readOnly) ?? false
        slideCount = try values.decodeIfPresent(Int.self, forKey: .slideCount) ?? 0
    }
    private enum CodingKeys: String, CodingKey { case identity, name, readOnly, slideCount }
}

struct EditorOption: Identifiable, Decodable, Equatable {
    let value: String
    let label: String
    var id: String { value }
}

struct EditorField: Identifiable, Decodable, Equatable {
    let id: String
    let label: String
    var value: String
    var options: [EditorOption] = []
    var disabled: Bool = false
    var unit: String = ""
    var units: [String] = []
    var style: String = "0"
}

struct FormulaTemplate: Identifiable, Decodable, Equatable {
    let id: String
    let label: String
    let hint: String
    let category: String
    let latex: String
}

struct DocumentNumbering: Decodable, Equatable {
    var hasDocumentContext: Bool
    var actualNumber: String?
    var chapter: Int?
    var section: Int?
    var equation: Int?
    var bookmark: String?
    var referenceCount: Int?
    var position: Int
    var total: Int
    var format: String?
    var mode: String
}

extension CharacterSet {
    // Match String.trim() in the editor for blank LaTeX and favorite titles.
    static let equationEditorWhitespace = CharacterSet.whitespacesAndNewlines
        .union(CharacterSet(charactersIn: "\u{feff}"))
        .subtracting(CharacterSet(charactersIn: "\u{0085}"))
}

struct WorkbenchState: Decodable {
    var activeHost = "standalone"
    var documentName = "新建公式"
    var otherWordDocumentName: String? = nil
    var openWordDocuments: [OpenWordDocument] = []
    var wordWorkspaceConnected = false
    var wordAppInsertionSupported = false
    var wordDocumentIdentity: String? = nil
    var openPowerPointPresentations: [OpenPowerPointPresentation] = []
    var powerPointWorkspaceConnected = false
    var powerPointSnapshotRevision: Int? = nil
    var powerPointSnapshotSource: String? = nil
    var powerPointRefreshFailed = false
    var powerPointDocumentIdentity: String? = nil
    var documentPath = ""
    var fileCopyGeneration: Int? = nil
    var latex = ""
    var hasSelection = false
    var selectionStyle: EquationSelectionStyle = .default
    // Older editors publish only hasSelection.
    private var fontAllowed = true
    private var colorAllowed = true
    private var wrapAllowed = true
    var canInsertStructure: Bool { !readOnly && !busy && !selectedCharactersOnly && mode == "rebuild" }
    private var editableSelection: Bool { hasSelection && canInsertStructure }
    var canStyleFont: Bool { editableSelection && fontAllowed }
    var canStyleColor: Bool { editableSelection && colorAllowed }
    var canWrapSelection: Bool { editableSelection && wrapAllowed }
    var canStyleSelection: Bool { canStyleFont || canStyleColor || canWrapSelection }
    var selected: Int? = nil
    var selectedCharactersOnly = false
    var selectedFormulaMessages: [String: String]?
    var canRebuildSelectedFormula: Bool { selected != nil && !selectedCharactersOnly }
    var wordInsertionEquation: Int? = nil
    // Whole-list operations know the answer before publishing. Direct row
    // edits still need the fallback, including edits through objects[index].
    private var incomingStaleness: Bool?
    var objects: [SidebarFormula] = [] {
        didSet {
            hasStaleNumbers = incomingStaleness ?? objects.contains(where: { $0.numberStatus == "stale" })
            incomingStaleness = nil
        }
    }
    var hasStaleNumbers = false
    private var sidebarOffsets: [Int: Int] = [:]
    private var sidebarGeneration = ""
    private var sidebarRevision = 0
    var favorites: [SidebarFormula] = []
    private var favoriteRevision = 0
    var currentEquationFavorited = false
    var canToggleFavorite = false
    var categories: [String] = []
    var templates: [FormulaTemplate] = []
    var activeCategory = "常用结构"
    var editorFieldsBusy = false
    var userPresets = UserPresetCatalog()
    var activeCustomPreset: UserPresetReference?
    var fonts: [EditorField] = []
    var sizes: [EditorField] = []
    var extraSizes: [EditorField] = []
    var spaces: [EditorField] = []
    var layout: [EditorField] = []
    var numbering: DocumentNumbering? = nil
    var documentNumberFormat: String? = nil
    var wordNumberingRestarts = false
    var wordNumberingMayMigrate = false
    var draftRecovery = DraftRecoveryState()
    var statusTitle = "正在载入公式引擎…"
    var statusDetail = ""
    var statusError = false
    var statusWarning = false
    var message = ""
    var messageError = false
    var valid = false
    var canExport = false
    var wordOutcomeUnknown = false
    var canUpdateWordKeepingEditor = false
    var canUndoWordUpdate = false
    var wordLiveUpdating = false
    var wordSyncState: WordSyncState = .idle
    var wordDocumentUnavailable = false
    var wordDocumentLoading = false
    var wordDocumentLoadFailed = false
    var wordDocumentContextMissing = false
    var wordDocumentRebinding = false
    var wordDocumentRebindFailed = false
    var wordDocumentRebindFailureReason: String?
    var wordDocumentReadState: WordDocumentReadState? = nil
    var wordCatalogAvailable = false
    var wordDocumentTotal = 0
    var ommlCount = 0
    var busy = false
    var mode = "rebuild"
    var readOnly = false
    var canSaveEdit = false
    var canArrange = false
    var canFactoryReset = false
    var matchesMathTypeFactory = false
    var arrangeAll = false
    var compactInlineBox = true
    var zoom = 0
    var effectiveZoom = 100
    var keyboardVisible = false
    var ruler: [RulerTab] = []
    var rulerChanged = false
    var canUndo = false
    var canRedo = false
    var matrix: MatrixContext? = nil

    mutating func apply(_ payload: [String: Any], prepared: WorkbenchCollections? = nil) throws {
        // WKScriptMessage already bridges scalar values. NSNumber can cast both
        // 0 and 1 to Bool, so retain the wire format's strict type checks.
        let encoded = payload["collectionJSON"] as? [String: String]
        func value<T: Decodable>(_ key: String, _ type: T.Type) throws -> T? {
            if let json = encoded?[key] {
                if let decoded = prepared?.values[key] as? T { return decoded }
                return try JSONDecoder().decode(type, from: Data(json.utf8))
            }
            guard let raw = payload[key] else { return nil }
            if let decoded = prepared?.values[key] as? T { return decoded }
            if type == String.self, let string = raw as? T { return string }
            if (type == Bool.self || type == Int.self), let number = raw as? NSNumber,
               (CFGetTypeID(number) == CFBooleanGetTypeID()) == (type == Bool.self),
               let scalar = number as? T { return scalar }
            return try JSONDecoder().decode(type, from: JSONSerialization.data(withJSONObject: raw, options: [.fragmentsAllowed]))
        }
        let previousIdentity = wordDocumentIdentity, previousPath = documentPath
        if let v = try value("activeHost", String.self) { activeHost = v }
        if let v = try value("documentName", String.self) { documentName = v }
        if payload["otherWordDocumentName"] is NSNull { otherWordDocumentName = nil } else if let v = try value("otherWordDocumentName", String.self) { otherWordDocumentName = v }
        if payload["openWordDocuments"] is NSNull { openWordDocuments = [] } else if let v = try value("openWordDocuments", [OpenWordDocument].self) { openWordDocuments = v }
        if payload["wordWorkspaceConnected"] is NSNull { wordWorkspaceConnected = false } else if let v = try value("wordWorkspaceConnected", Bool.self) { wordWorkspaceConnected = v }
        if let v = try value("wordAppInsertionSupported", Bool.self) { wordAppInsertionSupported = v }
        if payload["wordDocumentIdentity"] is NSNull { wordDocumentIdentity = nil } else if let v = try value("wordDocumentIdentity", String.self) { wordDocumentIdentity = v }
        if payload["openPowerPointPresentations"] is NSNull { openPowerPointPresentations = [] } else if let v = try value("openPowerPointPresentations", [OpenPowerPointPresentation].self) { openPowerPointPresentations = v }
        if payload["powerPointWorkspaceConnected"] is NSNull { powerPointWorkspaceConnected = false } else if let v = try value("powerPointWorkspaceConnected", Bool.self) { powerPointWorkspaceConnected = v }
        if payload["powerPointSnapshotRevision"] is NSNull { powerPointSnapshotRevision = nil } else if let v = try value("powerPointSnapshotRevision", Int.self) { powerPointSnapshotRevision = v }
        if payload["powerPointSnapshotSource"] is NSNull { powerPointSnapshotSource = nil } else if let v = try value("powerPointSnapshotSource", String.self) { powerPointSnapshotSource = v }
        if let v = try value("powerPointRefreshFailed", Bool.self) { powerPointRefreshFailed = v }
        if payload["powerPointDocumentIdentity"] is NSNull { powerPointDocumentIdentity = nil } else if let v = try value("powerPointDocumentIdentity", String.self) { powerPointDocumentIdentity = v }
        if let v = try value("documentPath", String.self) { documentPath = v }
        if payload["fileCopyGeneration"] is NSNull { fileCopyGeneration = nil } else if let v = try value("fileCopyGeneration", Int.self) { fileCopyGeneration = v }
        if let v = try value("latex", String.self) { latex = v }
        if let v = try value("hasSelection", Bool.self) { hasSelection = v }
        if let v = try value("canStyleFont", Bool.self) { fontAllowed = v }
        if let v = try value("canStyleColor", Bool.self) { colorAllowed = v }
        if let v = try value("canWrapSelection", Bool.self) { wrapAllowed = v }
        if let v = try value("selectionStyle", String.self) {
            guard let style = EquationSelectionStyle(rawValue: v) else { throw CocoaError(.coderInvalidValue) }
            selectionStyle = style
        }
        if payload["selected"] is NSNull { selected = nil } else if let v = try value("selected", Int.self) { selected = v }
        if let v = try value("selectedCharactersOnly", Bool.self) { selectedCharactersOnly = v }
        if selected == nil { selectedCharactersOnly = false }
        if !selectedCharactersOnly || payload["selectedFormulaMessages"] is NSNull { selectedFormulaMessages = nil }
        else if let v = try value("selectedFormulaMessages", [String: String].self) { selectedFormulaMessages = v }
        if payload["wordInsertionEquation"] is NSNull { wordInsertionEquation = nil } else if let v = try value("wordInsertionEquation", Int.self) { wordInsertionEquation = v }
        var thumbnailUpdates: [(SidebarThumbnailStore, SidebarThumbnailStore.Asset)] = []
        if let v = try value("objects", [SidebarFormula].self) {
            sidebarOffsets = [:]
            objects = v
            sidebarGeneration = ""
            sidebarRevision = 0
        }
        if let change = try value("objectsDelta", SidebarDelta.self) {
            if let reset = change.reset {
                if change.generation != sidebarGeneration || change.revision > sidebarRevision {
                    guard change.baseRevision == 0, change.revision > 0, change.upserts == nil,
                          change.revealSnapshot == nil else { throw CocoaError(.coderInvalidValue) }
                    sidebarOffsets = reset.offsets
                    incomingStaleness = reset.hasStaleNumbers
                    objects = reset.rows
                    sidebarGeneration = change.generation
                    sidebarRevision = change.revision
                }
            } else if change.generation == sidebarGeneration && change.revision > sidebarRevision {
                guard change.baseRevision == sidebarRevision, change.revision == sidebarRevision + 1 else { throw CocoaError(.coderInvalidValue) }
                let upserts = change.upserts ?? []
                // Stage image changes until the entire patch has passed validation.
                var rows = objects
                var metadataChanged = false
                // A verified new Word snapshot can leave every equation in
                // place. Re-bind old menu targets before applying new rows.
                if let snapshot = change.revealSnapshot {
                    guard !snapshot.isEmpty, !snapshot.contains(":") else { throw CocoaError(.coderInvalidValue) }
                    for index in rows.indices {
                        guard let token = rows[index].revealToken, !token.isEmpty else { continue }
                        guard let colon = token.firstIndex(of: ":") else { throw CocoaError(.coderInvalidValue) }
                        if token[..<colon] != snapshot {
                            rows[index].revealToken = snapshot + token[colon...]
                            metadataChanged = true
                        }
                    }
                }
                for upsert in upserts {
                    var row = upsert.row
                    let index = sidebarOffsets[row.id] ?? row.id
                    guard rows.indices.contains(index), rows[index].id == row.id else { throw CocoaError(.coderInvalidValue) }
                    if upsert.retainThumbnail {
                        guard rows[index].image?.isEmpty == false,
                              rows[index].imageDeferred == row.imageDeferred else { throw CocoaError(.coderInvalidValue) }
                        row.thumbnailStore = rows[index].thumbnailStore
                    }
                    if SidebarFormula.sameMetadata(rows[index], row) {
                        if !upsert.retainThumbnail {
                            thumbnailUpdates.append((rows[index].thumbnailStore, row.thumbnailStore.asset))
                        }
                    } else {
                        rows[index] = row
                        metadataChanged = true
                    }
                }
                if let freshness = change.numberFreshness {
                    for index in rows.indices {
                        let status = freshness.numberStatus(for: rows[index])
                        if rows[index].numberStatus != status {
                            rows[index].numberStatus = status
                            metadataChanged = true
                        }
                    }
                }
                if metadataChanged {
                    if let freshness = change.numberFreshness {
                        incomingStaleness = freshness == .stale && !rows.isEmpty
                    }
                    objects = rows
                }
                sidebarRevision = change.revision
            }
        }
        if let v = try value("wordDocumentLoading", Bool.self) { wordDocumentLoading = v }
        if let v = try value("wordDocumentLoadFailed", Bool.self) { wordDocumentLoadFailed = v }
        if let v = try value("wordDocumentContextMissing", Bool.self) { wordDocumentContextMissing = v }
        if let v = try value("wordDocumentRebinding", Bool.self) { wordDocumentRebinding = v }
        if let v = try value("wordDocumentRebindFailed", Bool.self) { wordDocumentRebindFailed = v }
        if payload["wordDocumentRebindFailureReason"] is NSNull { wordDocumentRebindFailureReason = nil }
        else if let v = try value("wordDocumentRebindFailureReason", String.self) { wordDocumentRebindFailureReason = v }
        if payload["wordDocumentReadState"] is NSNull { wordDocumentReadState = nil }
        else if let v = try value("wordDocumentReadState", WordDocumentReadState.self) { wordDocumentReadState = v }
        if let v = try value("wordCatalogAvailable", Bool.self) { wordCatalogAvailable = v }
        if let v = try value("wordDocumentTotal", Int.self) { wordDocumentTotal = v }
        if payload["ommlCount"] is NSNull { ommlCount = 0 }
        else if let v = try value("ommlCount", Int.self) { ommlCount = max(0, v) }
        else if previousIdentity != wordDocumentIdentity || previousPath != documentPath ||
                    payload["wordDocumentTotal"] != nil || payload["objects"] != nil { ommlCount = 0 }
        if let v = try value("favorites", [SidebarFormula].self) {
            favorites = v
            favoriteRevision = 0
        }
        if let change = try value("favoritesDelta", FavoriteDelta.self), change.revision > favoriteRevision {
            guard change.baseRevision == favoriteRevision, change.revision == favoriteRevision + 1,
                  change.count == favorites.count else { throw CocoaError(.coderInvalidValue) }
            for row in change.upserts {
                guard favorites.indices.contains(row.id), favorites[row.id].id == row.id,
                      favorites[row.id].latex == row.latex else { throw CocoaError(.coderInvalidValue) }
            }
            for row in change.upserts { favorites[row.id] = row }
            favoriteRevision = change.revision
        }
        if let v = try value("currentEquationFavorited", Bool.self) { currentEquationFavorited = v }
        if let v = try value("canToggleFavorite", Bool.self) { canToggleFavorite = v }
        if let v = try value("categories", [String].self) { categories = v }
        if let v = try value("templates", [FormulaTemplate].self) { templates = v }
        if let v = try value("activeCategory", String.self) { activeCategory = v }
        if let v = try value("editorFieldsBusy", Bool.self) { editorFieldsBusy = v }
        if let v = try value("userPresets", UserPresetCatalog.self) { userPresets = v }
        if payload["activeCustomPreset"] is NSNull { activeCustomPreset = nil }
        else if let v = try value("activeCustomPreset", UserPresetReference.self) { activeCustomPreset = v }
        if let v = try value("fonts", [EditorField].self) { fonts = v }
        if let v = try value("sizes", [EditorField].self) { sizes = v }
        if let v = try value("extraSizes", [EditorField].self) { extraSizes = v }
        if let v = try value("spaces", [EditorField].self) { spaces = v }
        if let v = try value("layout", [EditorField].self) { layout = v }
        if let v = try value("wordNumberingRestarts", Bool.self) { wordNumberingRestarts = v }
        if let v = try value("wordNumberingMayMigrate", Bool.self) { wordNumberingMayMigrate = v }
        if let v = try value("draftRecovery", DraftRecoveryState.self) { draftRecovery = v }
        if payload["documentNumberFormat"] is NSNull { documentNumberFormat = nil } else if let v = try value("documentNumberFormat", String.self) { documentNumberFormat = v }
        if payload["numbering"] is NSNull { numbering = nil } else if let v = try value("numbering", DocumentNumbering.self) { numbering = v }
        if let v = try value("statusTitle", String.self) { statusTitle = v }
        if let v = try value("statusDetail", String.self) { statusDetail = v }
        if let v = try value("statusError", Bool.self) { statusError = v }
        if let v = try value("statusWarning", Bool.self) { statusWarning = v }
        if let v = try value("message", String.self) { message = v }
        if let v = try value("messageError", Bool.self) { messageError = v }
        if let v = try value("valid", Bool.self) { valid = v }
        if let v = try value("canExport", Bool.self) { canExport = v }
        if let v = try value("wordOutcomeUnknown", Bool.self) { wordOutcomeUnknown = v }
        if let v = try value("canUpdateWordKeepingEditor", Bool.self) { canUpdateWordKeepingEditor = v }
        if let v = try value("canUndoWordUpdate", Bool.self) { canUndoWordUpdate = v }
        if let v = try value("wordLiveUpdating", Bool.self) { wordLiveUpdating = v }
        if let v = try value("wordSyncState", WordSyncState.self) { wordSyncState = v }
        if let v = try value("wordDocumentUnavailable", Bool.self) { wordDocumentUnavailable = v }
        if let v = try value("busy", Bool.self) { busy = v }
        if let v = try value("mode", String.self) { mode = v }
        if let v = try value("readOnly", Bool.self) { readOnly = v }
        if let v = try value("canSaveEdit", Bool.self) { canSaveEdit = v }
        if let v = try value("canArrange", Bool.self) { canArrange = v }
        if let v = try value("canFactoryReset", Bool.self) { canFactoryReset = v }
        if let v = try value("matchesMathTypeFactory", Bool.self) { matchesMathTypeFactory = v }
        if let v = try value("arrangeAll", Bool.self) { arrangeAll = v }
        if let v = try value("compactInlineBox", Bool.self) { compactInlineBox = v }
        if let v = try value("zoom", Int.self) { zoom = v }
        if let v = try value("effectiveZoom", Int.self) { effectiveZoom = v }
        if let v = try value("keyboardVisible", Bool.self) { keyboardVisible = v }
        if let v = try value("ruler", [RulerTab].self) { ruler = v }
        if let v = try value("rulerChanged", Bool.self) { rulerChanged = v }
        if let v = try value("canUndo", Bool.self) { canUndo = v }
        if let v = try value("canRedo", Bool.self) { canRedo = v }
        if payload["matrix"] is NSNull { matrix = nil } else if let v = try value("matrix", MatrixContext.self) { matrix = v }
        for (store, asset) in thumbnailUpdates { store.update(asset) }
    }
}
