import Foundation
import CoreText
import CoreGraphics
import ImageIO

// Register the shipped OFL font in this helper only. No user/system font
// installation. A URL-backed descriptor also avoids choosing an older system
// font with the same family name when the bundled face is available.
func bundledMathDescriptor() -> CTFontDescriptor? {
    let executable = URL(fileURLWithPath: CommandLine.arguments[0]).standardizedFileURL.resolvingSymlinksInPath()
    var candidates = [executable.deletingLastPathComponent().appendingPathComponent("../fonts/STIXTwoMath-Regular.otf").standardizedFileURL]
    var parent = executable.deletingLastPathComponent()
    for _ in 0..<8 { candidates.append(parent.appendingPathComponent("assets/fonts/STIXTwoMath-Regular.otf")); parent.deleteLastPathComponent() }
    candidates.append(URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent("assets/fonts/STIXTwoMath-Regular.otf"))
    for url in candidates where FileManager.default.fileExists(atPath: url.path) {
        var error: Unmanaged<CFError>?
        _ = CTFontManagerRegisterFontsForURL(url as CFURL, .process, &error)
        if let descriptors = CTFontManagerCreateFontDescriptorsFromURL(url as CFURL) as? [CTFontDescriptor], let descriptor = descriptors.first { return descriptor }
    }
    return nil
}
let shippedMathDescriptor = bundledMathDescriptor()

// Match the storage checks in user-fonts.mjs, including macOS temporary paths.
private func isFontDirectory(_ url: URL) -> Bool {
    var current = url
    while current.path != "/" {
        if current.path == "/tmp" || current.path == "/var" { return true }
        guard (try? FileManager.default.attributesOfItem(atPath: current.path)[.type] as? FileAttributeType) == .typeDirectory else { return false }
        current.deleteLastPathComponent()
    }
    return true
}

private struct UserFontsConfig: Decodable {
    let schema: String
    let enabled: Bool

    static func isEnabled(_ environment: [String: String], folder: URL, isolated: Bool) -> Bool {
        if let flag = environment["EQUATIONLAB_USER_FONTS_ENABLED"], !flag.isEmpty {
            return !["0", "false"].contains(flag.lowercased())
        }
        let base = isolated ? folder : folder.deletingLastPathComponent()
        let config = environment["EQUATIONLAB_USER_FONTS_CONFIG"].flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0) }
            ?? base.appendingPathComponent("user-fonts.json")
        guard let info = try? FileManager.default.attributesOfItem(atPath: config.path),
              info[.type] as? FileAttributeType == .typeRegular,
              isFontDirectory(config.deletingLastPathComponent()),
              let size = info[.size] as? NSNumber, size.intValue <= 4096,
              let data = try? Data(contentsOf: config),
              let value = try? JSONDecoder().decode(Self.self, from: data),
              value.schema == "equationlab.user-fonts.v1" else { return true }
        return value.enabled
    }
}

private func isFontFile(_ url: URL) -> Bool {
    let name = url.lastPathComponent
    guard name.utf8.count <= 255, !name.hasPrefix("."), !name.contains("\\"), !name.contains(":"),
          name.rangeOfCharacter(from: .controlCharacters) == nil,
          ["ttf", "otf", "ttc"].contains(url.pathExtension.lowercased()),
          let info = try? FileManager.default.attributesOfItem(atPath: url.path),
          info[.type] as? FileAttributeType == .typeRegular,
          let size = info[.size] as? NSNumber else { return false }
    return (1...32 * 1024 * 1024).contains(size.intValue)
}

private func hasSymbolSlots(_ font: CTFont) -> Bool {
    glyphForText("\u{f061}", font) != nil && glyphForText("\u{f0f2}", font) != nil
}

// Read descriptors without registration, even when rendering is disabled.
// Report only the supplied files, never matching system or fallback faces.
private struct FontFileInfo: Encodable {
    var families: [String] = []
    var windowsSymbol = false

    init(path: String) {
        let url = URL(fileURLWithPath: path)
        guard isFontFile(url),
              let descriptors = CTFontManagerCreateFontDescriptorsFromURL(url as CFURL) as? [CTFontDescriptor] else { return }
        for descriptor in descriptors {
            let font = CTFontCreateWithFontDescriptor(descriptor, 1000, nil)
            let name = CTFontCopyFamilyName(font) as String
            guard !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  name.utf8.count <= 128, name.rangeOfCharacter(from: .controlCharacters) == nil else { continue }
            if !families.contains(name) { families.append(name) }
            if name.lowercased() == "symbol" && hasSymbolSlots(font) { windowsSymbol = true }
        }
    }
}

// Keep the faces created from the file descriptors. Registration alone may
// lose to a system face with the same PostScript name (notably Symbol).
private struct UserFonts {
    var families: [String: [CTFont]] = [:]
    var postscript: [String: CTFont] = [:]

    init() {
        let manager = FileManager.default
        let environment = ProcessInfo.processInfo.environment
        let override = environment["EQUATIONLAB_USER_FONTS_DIR"]
        let folder = override.flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0, isDirectory: true) }
            ?? manager.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/Equation Lab/UserFonts", isDirectory: true)
        guard UserFontsConfig.isEnabled(environment, folder: folder, isolated: override?.isEmpty == false),
              isFontDirectory(folder),
              let files = try? manager.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) else { return }
        var count = 0
        for url in files.sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) {
            guard count < 64 else { break }
            guard isFontFile(url) else { continue }
            count += 1
            _ = CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
            guard let descriptors = CTFontManagerCreateFontDescriptorsFromURL(url as CFURL) as? [CTFontDescriptor] else { continue }
            for descriptor in descriptors {
                let font = CTFontCreateWithFontDescriptor(descriptor, 1000, nil)
                let family = (CTFontCopyFamilyName(font) as String).lowercased()
                families[family, default: []].append(font)
                let name = CTFontCopyPostScriptName(font) as String
                if postscript[name] == nil { postscript[name] = font }
            }
        }
    }

    func face(_ family: String, traits: CTFontSymbolicTraits = []) -> CTFont? {
        guard let fonts = families[family.lowercased()] else { return nil }
        // Prefer an exact face, then synthesize missing traits on a private
        // face without asking CoreText to re-match a system family.
        let mask: CTFontSymbolicTraits = [.traitBold, .traitItalic]
        for wanted in [traits, traits.intersection(.traitBold), traits.intersection(.traitItalic), []] {
            if let font = fonts.first(where: { CTFontGetSymbolicTraits($0).intersection(mask) == wanted }) { return font }
        }
        return fonts.first
    }
}
private let userFonts = UserFonts()

// Native spacing reserves a fifth of the glyph height for the italic
// shoulder (symbolShoulder in native-layout.mjs). The Windows Symbol
// ink has a steeper shear: fitting the WMF alpha and beta gives 1/3.
private let layoutItalicShear = 0.2
private func italicInkShear(_ postscript: String) -> Double {
    postscript == "SymbolMT" ? 1.0 / 3.0 : layoutItalicShear
}

// The stdio loop processes one request at a time. Bound both the number of
// retained CoreText objects and the variable-size strings kept between calls.
private struct Cache<Key: Hashable, Value> {
    let limit: Int
    let budget: Int
    private var entries: [Key: (value: Value, cost: Int)] = [:]
    private var order: [Key?]
    private var head = 0
    private var bytes = 0

    init(limit: Int, budget: Int = .max) {
        self.limit = limit
        self.budget = budget
        self.order = Array(repeating: nil, count: limit)
    }

    subscript(key: Key) -> Value? { entries[key]?.value }

    mutating func insert(_ value: Value, for key: Key, cost: Int = 0) {
        guard cost <= budget, entries[key] == nil else { return }
        while entries.count >= limit || bytes + cost > budget {
            bytes -= entries.removeValue(forKey: order[head]!)!.cost
            order[head] = nil
            head = (head + 1) % limit
        }
        order[(head + entries.count) % limit] = key
        entries[key] = (value, cost)
        bytes += cost
    }
}

private let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!
private let black = CGColor(colorSpace: colorSpace, components: [0, 0, 0, 1])
private let white = CGColor(colorSpace: colorSpace, components: [1, 1, 1, 1])
private let decoder = JSONDecoder()
private let encoder = JSONEncoder()

// Process-local CoreText glyph extraction. No font installation, system writes,
// or browser font substitution. Geometry is returned in a 1000-unit em square.
struct Face: Decodable {
    let font: String
    let style: Int
    let characters: [Int]
    let fallbackFonts: [String]?
    // A MathType ANSI position is only meaningful in the source family.
    // The dictionary key remains the semantic Unicode scalar for fallback.
    let fontPositions: [String: Int]?
}
struct OutlineCommand: Decodable { let op: String; let values: [Double] }
struct VectorClip: Decodable { let matrix: [Double]; let rect: [Double] }
struct VectorGlyph: Decodable { let postscript: String; let glyphId: Int; let code: Int; let syntheticItalic: Bool? }
struct VectorOutline: Decodable { let matrix: [Double]; let commands: [OutlineCommand]?; let commandIndex: Int?; let fill: String; let stroke: String; let strokeWidth: Double; let clips: [VectorClip]?; let lineCap: String?; let lineJoin: String?; let glyph: VectorGlyph? }
struct Thumbnail: Decodable { let width: Double; let height: Double; let viewBox: [Double]; let scale: Double }
struct Request: Decodable { let inspectFontFiles: [String]?; let availableFonts: Bool?; let faces: [Face]?; let probeMathFonts: Bool?; let vector: [VectorOutline]?; let packedCommands: PackedCommands?; let viewBox: [Double]?; let png: String?; let width: Double?; let height: Double?; let format: String?; let scale: Double?; let dpi: Double?; let background: String?; let quality: Double?; let storedPreview: String?; let compactStoredPreview: Bool?; let thumbnail: Thumbnail? }

// Each base64 entry contains little-endian Float64 values: an ASCII opcode
// followed by exactly 0, 2, 4 or 6 coordinates. Paths are local to the request
// and can be shared by repeated symbols and by the optional PDF thumbnail.
struct PackedCommands: Decodable {
    var paths: [(path: CGPath, count: Int)] = []

    init(from decoder: Decoder) throws {
        func invalid() -> NSError { NSError(domain: "EquationFont", code: 9, userInfo: [NSLocalizedDescriptionKey: "Invalid packed vector path"]) }
        var items = try decoder.unkeyedContainer()
        guard let count = items.count, count <= 50_000 else { throw invalid() }
        paths.reserveCapacity(count)
        while !items.isAtEnd {
            let data = try items.decode(Data.self)
            guard data.count.isMultiple(of: 8) else { throw invalid() }
            let path = CGMutablePath()
            var commands = 0
            try data.withUnsafeBytes { bytes in
                var offset = 0
                func next() throws -> Double {
                    guard offset < bytes.count else { throw invalid() }
                    let bits = bytes.loadUnaligned(fromByteOffset: offset, as: UInt64.self)
                    offset += 8
                    let value = Double(bitPattern: UInt64(littleEndian: bits))
                    guard value.isFinite else { throw invalid() }
                    return value
                }
                func point() throws -> CGPoint { try CGPoint(x: next(), y: next()) }
                while offset < bytes.count {
                    commands += 1
                    guard commands <= 200_000 else { throw invalid() }
                    switch try next() {
                    case 77: path.move(to: try point()) // M
                    case 76: path.addLine(to: try point()) // L
                    case 81: // Q
                        let control = try point()
                        path.addQuadCurve(to: try point(), control: control)
                    case 67: // C
                        let first = try point(), second = try point()
                        path.addCurve(to: try point(), control1: first, control2: second)
                    case 90: path.closeSubpath() // Z
                    default: throw invalid()
                    }
                }
            }
            paths.append((path, commands))
        }
    }
}
private func isTrueTypeFont(_ font: CTFont) -> Bool {
    guard CTFontCopyTable(font, CTFontTableTag(kCTFontTableGlyf), []) != nil else { return false }
    if CTFontCopyTable(font, CTFontTableTag(kCTFontTableCFF), []) != nil { return false }
    if CTFontCopyTable(font, CTFontTableTag(kCTFontTableCFF2), []) != nil { return false }
    if CTFontCopyTable(font, CTFontTableTag(kCTFontTableFvar), []) != nil { return false }
    if CTFontGetSymbolicTraits(font).contains(.traitColorGlyphs) { return false }
    return true
}
private struct SizedFontKey: Hashable {
    let postscript: String
    let size: CGFloat
}
private var trueTypeFonts = Cache<String, CTFont?>(limit: 32)
private var sizedFonts = Cache<SizedFontKey, CTFont>(limit: 64)

private func resolveTrueTypeFont(_ postscript: String) -> CTFont? {
    // Check the actual bytes first. Swift String keys compare canonically
    // equivalent Unicode sequences, but font identifiers must stay ASCII.
    guard !postscript.isEmpty, postscript.utf8.count <= 128, !postscript.hasPrefix("."),
          postscript.utf8.allSatisfy({ $0 >= 0x21 && $0 <= 0x7E && $0 != 0x2F && $0 != 0x5C && $0 != 0x3A }) else { return nil }
    if let cached = trueTypeFonts[postscript] { return cached }
    let lower = postscript.lowercased()
    guard !lower.contains("lastresort"), lower != "stixtwomath-regular" else { return nil }
    let symbol = windowsSymbol.flatMap { (CTFontCopyPostScriptName($0) as String) == postscript ? $0 : nil }
    let font = symbol ?? userFonts.postscript[postscript] ?? CTFontCreateWithName(postscript as CFString, 1000, nil)
    let matched = (CTFontCopyPostScriptName(font) as String) == postscript && isTrueTypeFont(font)
    let resolved: CTFont? = matched ? font : nil
    trueTypeFonts.insert(resolved, for: postscript)
    return resolved
}
// Text in a PDF must round-trip through the semantic scalar. An ANSI slot
// such as F0F2 may only exist in the private cmap. In that case transmit
// the original outline alone, never a misleading Unicode text run.
private func validatedTextFont(_ postscript: String, _ glyph: CGGlyph, _ scalar: UnicodeScalar) -> CTFont? {
    guard let font = resolveTrueTypeFont(postscript), Int(glyph) < CTFontGetGlyphCount(font),
          glyphForText(String(scalar), font) == glyph else { return nil }
    return font
}
private func sizedFont(_ base: CTFont, _ postscript: String, _ size: CGFloat) -> CTFont {
    let key = SizedFontKey(postscript: postscript, size: size)
    if let cached = sizedFonts[key] { return cached }
    let copy = CTFontCreateCopyWithAttributes(base, size, nil, nil)
    sizedFonts.insert(copy, for: key)
    return copy
}
private func parseBackgroundColor(_ value: String?) throws -> CGColor? {
    guard let value, !value.isEmpty, value != "transparent" else { return nil }
    if value == "white" { return white }
    guard value.count == 7, value.first == "#", let rgb = UInt32(value.dropFirst(), radix: 16) else {
        throw NSError(domain: "EquationFont", code: 9, userInfo: [NSLocalizedDescriptionKey: "Invalid background color"])
    }
    return CGColor(colorSpace: colorSpace, components: [
        CGFloat((rgb >> 16) & 255) / 255,
        CGFloat((rgb >> 8) & 255) / 255,
        CGFloat(rgb & 255) / 255,
        1
    ])
}
func vectorPDF(_ request: Request) throws -> Data {
    func invalid() -> NSError { NSError(domain: "EquationFont", code: 9, userInfo: [NSLocalizedDescriptionKey: "Invalid vector PDF geometry"]) }
    guard request.faces == nil, request.png == nil, let vector = request.vector, !vector.isEmpty, vector.count <= 50000,
          let v = request.viewBox, v.count == 4, v.allSatisfy(\.isFinite), v[2] > 0, v[3] > 0,
          let width = request.width, let height = request.height, width.isFinite, height.isFinite, width > 0, height > 0, width <= 10000, height <= 10000 else { throw invalid() }
    let bg = try parseBackgroundColor(request.background)
    let pdf = NSMutableData(); var box = CGRect(x: 0, y: 0, width: width, height: height)
    let info = [kCGPDFContextCreator: "Equation Lab Vector Preview v1"] as CFDictionary
    guard let consumer = CGDataConsumer(data: pdf as CFMutableData), let context = CGContext(consumer: consumer, mediaBox: &box, info) else { throw invalid() }
    context.beginPDFPage(nil)
    if let bg {
        context.saveGState()
        context.setFillColor(bg)
        context.fill(box)
        context.restoreGState()
    }
    let sx = width / v[2], sy = -height / v[3]
    let viewTransform = CGAffineTransform(a: sx, b: 0, c: 0, d: sy, tx: -v[0] * sx, ty: height - v[1] * sy)
    try drawVectors(vector, request.packedCommands, context, viewTransform: viewTransform, allowTextGlyphs: true)
    context.endPDFPage(); context.closePDF(); return pdf as Data
}
func drawVectors(_ vector: [VectorOutline], _ packed: PackedCommands?, _ context: CGContext, viewTransform: CGAffineTransform, allowTextGlyphs: Bool, validatedPDF: Bool = false) throws {
    func invalid() -> NSError { NSError(domain: "EquationFont", code: 9, userInfo: [NSLocalizedDescriptionKey: "Invalid vector geometry"]) }
    func color(_ value: String) throws -> CGColor? {
        if value == "none" { return nil }
        if value == "#000000" { return black }
        if value == "#ffffff" { return white }
        guard value.count == 7, value.first == "#", let rgb = UInt32(value.dropFirst(), radix: 16) else { throw invalid() }
        return CGColor(colorSpace: colorSpace, components: [CGFloat((rgb >> 16) & 255) / 255, CGFloat((rgb >> 8) & 255) / 255, CGFloat(rgb & 255) / 255, 1])
    }
    // A reference must never amplify a small message into unbounded work.
    // The 24 MB legacy wire limit allows fewer than 1.1M shortest commands.
    var remaining = 1_100_000
    for outline in vector {
        let m = outline.matrix
        guard m.count == 6, m.allSatisfy(\.isFinite), outline.strokeWidth.isFinite, outline.strokeWidth >= 0 else { throw invalid() }
        let sharedPath: CGPath?
        if let index = outline.commandIndex {
            guard outline.commands == nil, let packed, packed.paths.indices.contains(index) else { throw invalid() }
            let entry = packed.paths[index]
            sharedPath = entry.path
            remaining -= entry.count
        } else {
            guard let commands = outline.commands, commands.count <= 200_000 else { throw invalid() }
            sharedPath = nil
            remaining -= commands.count
        }
        guard remaining >= 0 else { throw invalid() }
        let fill = try color(outline.fill), stroke = try color(outline.stroke)
        var resolvedGlyph: (CTFont, CGGlyph, CGAffineTransform)?
        if !validatedPDF, let glyphInfo = outline.glyph {
            guard let scalar = UnicodeScalar(glyphInfo.code), glyphInfo.code > 0,
                  glyphInfo.glyphId >= 1, glyphInfo.glyphId <= Int(UInt16.max),
                  fill != nil, stroke == nil || outline.strokeWidth == 0,
                  let baseFont = validatedTextFont(glyphInfo.postscript, CGGlyph(glyphInfo.glyphId), scalar) else { throw invalid() }
            let sx = Double(viewTransform.a), sy = Double(viewTransform.d)
            let a0 = sx * m[0], b0 = sy * m[1], c0 = sx * m[2], d0 = sy * m[3]
            let det = a0 * d0 - b0 * c0
            let fontSize = 1000.0 * hypot(c0, d0)
            guard det > 0, fontSize.isFinite, fontSize >= 0.5, fontSize <= 2000 else { throw invalid() }
            if allowTextGlyphs {
                let shear = glyphInfo.syntheticItalic == true ? italicInkShear(glyphInfo.postscript) : 0.0
                let a = sx * m[0], b = sy * m[1]
                let c = sx * (m[0] * shear + m[2]), d = sy * (m[1] * shear + m[3])
                let tx = sx * m[4] + Double(viewTransform.tx), ty = sy * m[5] + Double(viewTransform.ty)
                let invScale = 1000.0 / fontSize
                let textCTM = CGAffineTransform(a: a * invScale, b: b * invScale, c: c * invScale, d: d * invScale, tx: tx, ty: ty)
                let font = sizedFont(baseFont, glyphInfo.postscript, CGFloat(fontSize))
                resolvedGlyph = (font, CGGlyph(glyphInfo.glyphId), textCTM)
            }
        }
        context.saveGState()
        guard (outline.clips?.count ?? 0) <= 64 else { throw invalid() }
        for clip in outline.clips ?? [] {
            let c = clip.matrix, r = clip.rect
            guard c.count == 6, r.count == 4, c.allSatisfy(\.isFinite), r.allSatisfy(\.isFinite), r[2] > 0, r[3] > 0 else { throw invalid() }
            var transform = CGAffineTransform(a: c[0], b: c[1], c: c[2], d: c[3], tx: c[4], ty: c[5]).concatenating(viewTransform)
            context.addPath(CGPath(rect: CGRect(x: r[0], y: r[1], width: r[2], height: r[3]), transform: &transform)); context.clip()
        }
        if let (sizedFont, glyphId, textCTM) = resolvedGlyph, let fill {
            context.concatenate(textCTM)
            context.textMatrix = .identity
            context.setFillColor(fill)
            var glyph = glyphId
            var origin = CGPoint.zero
            CTFontDrawGlyphs(sizedFont, &glyph, &origin, 1, context)
        } else {
            let path: CGPath
            if let sharedPath {
                path = sharedPath
            } else {
                let legacyPath = CGMutablePath()
                for command in outline.commands ?? [] {
                    let p = command.values
                    guard p.allSatisfy(\.isFinite) else { throw invalid() }
                    switch (command.op, p.count) {
                    case ("M", 2): legacyPath.move(to: CGPoint(x: p[0], y: p[1]))
                    case ("L", 2): legacyPath.addLine(to: CGPoint(x: p[0], y: p[1]))
                    case ("Q", 4): legacyPath.addQuadCurve(to: CGPoint(x: p[2], y: p[3]), control: CGPoint(x: p[0], y: p[1]))
                    case ("C", 6): legacyPath.addCurve(to: CGPoint(x: p[4], y: p[5]), control1: CGPoint(x: p[0], y: p[1]), control2: CGPoint(x: p[2], y: p[3]))
                    case ("Z", 0): legacyPath.closeSubpath()
                    default: throw invalid()
                    }
                }
                path = legacyPath
            }
            context.concatenate(viewTransform)
            context.concatenate(CGAffineTransform(a: m[0], b: m[1], c: m[2], d: m[3], tx: m[4], ty: m[5])); context.addPath(path)
            if let fill { context.setFillColor(fill) }
            if let stroke { context.setStrokeColor(stroke); context.setLineWidth(outline.strokeWidth)
                switch outline.lineCap ?? "butt" { case "butt": context.setLineCap(.butt); case "round": context.setLineCap(.round); case "square": context.setLineCap(.square); default: throw invalid() }
                switch outline.lineJoin ?? "miter" { case "miter": context.setLineJoin(.miter); case "round": context.setLineJoin(.round); case "bevel": context.setLineJoin(.bevel); default: throw invalid() }
            }
            if fill != nil { context.drawPath(using: stroke != nil && outline.strokeWidth > 0 ? .fillStroke : .fill) }
            else if stroke != nil && outline.strokeWidth > 0 { context.strokePath() }
        }
        context.restoreGState()
    }
}
func vectorRaster(_ request: Request, format: String, thumbnail: Thumbnail? = nil) throws -> Data {
    guard ["png", "tiff", "jpeg"].contains(format) else { throw NSError(domain: "EquationFont", code: 10) }
    guard request.faces == nil, request.png == nil, let vector = request.vector, !vector.isEmpty, vector.count <= 50000,
          let v = thumbnail?.viewBox ?? request.viewBox, v.count == 4, v.allSatisfy(\.isFinite), v[2] > 0, v[3] > 0,
          let width = thumbnail?.width ?? request.width, let height = thumbnail?.height ?? request.height, width.isFinite, height.isFinite, width > 0, height > 0, width <= 10000, height <= 10000,
          let scale = thumbnail?.scale ?? request.scale, scale.isFinite, scale > 0, scale <= 17 else { throw NSError(domain: "EquationFont", code: 10) }
    let w = Int(ceil(width * scale)), h = Int(ceil(height * scale))
    guard w > 0, h > 0, w <= 32000000 / h else { throw NSError(domain: "EquationFont", code: 11) }
    let opaque = format == "jpeg"
    let requestedBg = thumbnail == nil ? try parseBackgroundColor(request.background) : nil
    let fillBg: CGColor? = opaque ? (requestedBg ?? white) : requestedBg
    let alphaInfo: CGImageAlphaInfo = opaque ? .noneSkipLast : .premultipliedLast
    guard let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: colorSpace, bitmapInfo: alphaInfo.rawValue) else { throw NSError(domain: "EquationFont", code: 11) }
    context.setAllowsAntialiasing(true); context.setShouldAntialias(true)
    if let fillBg {
        context.saveGState()
        context.setFillColor(fillBg)
        context.fill(CGRect(x: 0, y: 0, width: w, height: h))
        context.restoreGState()
    }
    let sx = width * scale / v[2], sy = -height * scale / v[3]
    let viewTransform = CGAffineTransform(a: sx, b: 0, c: 0, d: sy, tx: -v[0] * sx, ty: Double(h) - v[1] * sy)
    try drawVectors(vector, request.packedCommands, context, viewTransform: viewTransform, allowTextGlyphs: false, validatedPDF: thumbnail != nil)
    guard let image = context.makeImage() else { throw NSError(domain: "EquationFont", code: 12) }
    let effectiveDPI: Double? = thumbnail == nil ? request.dpi : nil
    return try encodeRaster(image, format: format, dpi: effectiveDPI, quality: thumbnail == nil ? request.quality : nil)
}
func vectorPNG(_ request: Request, thumbnail: Thumbnail? = nil) throws -> Data {
    try vectorRaster(request, format: "png", thumbnail: thumbnail)
}
func encodeRaster(_ image: CGImage, format: String, dpi: Double? = nil, quality: Double? = nil) throws -> Data {
    let uti: CFString
    switch format {
    case "png": uti = "public.png" as CFString
    case "tiff": uti = "public.tiff" as CFString
    case "jpeg": uti = "public.jpeg" as CFString
    default: throw NSError(domain: "EquationFont", code: 13)
    }
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(data as CFMutableData, uti, 1, nil) else { throw NSError(domain: "EquationFont", code: 13) }
    var props: [CFString: Any] = [:]
    if let dpi {
        guard dpi.isFinite, dpi > 0, dpi <= 2400 else { throw NSError(domain: "EquationFont", code: 10) }
        props[kCGImagePropertyDPIWidth] = dpi
        props[kCGImagePropertyDPIHeight] = dpi
        if format == "tiff" {
            props[kCGImagePropertyTIFFDictionary] = [
                kCGImagePropertyTIFFCompression: 5,
                kCGImagePropertyTIFFXResolution: dpi,
                kCGImagePropertyTIFFYResolution: dpi,
                kCGImagePropertyTIFFResolutionUnit: 2
            ]
        } else if format == "jpeg" {
            let density = max(1, Int(dpi.rounded()))
            props[kCGImagePropertyJFIFDictionary] = [
                kCGImagePropertyJFIFXDensity: density,
                kCGImagePropertyJFIFYDensity: density,
                kCGImagePropertyJFIFDensityUnit: 1
            ]
        }
    } else if format == "tiff" {
        props[kCGImagePropertyTIFFDictionary] = [kCGImagePropertyTIFFCompression: 5]
    }
    if format == "jpeg" {
        let q = quality ?? 0.95
        guard q.isFinite, q >= 0.1, q <= 1.0 else { throw NSError(domain: "EquationFont", code: 10) }
        props[kCGImageDestinationLossyCompressionQuality] = q
    }
    CGImageDestinationAddImage(destination, image, props.isEmpty ? nil : props as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { throw NSError(domain: "EquationFont", code: 14) }
    return data as Data
}
func encodePNG(_ image: CGImage) throws -> Data {
    try encodeRaster(image, format: "png")
}
private func previewBitmap(width: Int, height: Int) -> CGContext? {
    return CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                     bytesPerRow: width * 4, space: colorSpace,
                     bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue)
}
private func orientedPixel(x: Int, y: Int, width: Int, height: Int, orientation: Int) -> (Int, Int) {
    switch orientation {
    case 2: (width - 1 - x, y)
    case 3: (width - 1 - x, height - 1 - y)
    case 4: (x, height - 1 - y)
    case 5: (y, x)
    case 6: (height - 1 - y, x)
    case 7: (height - 1 - y, width - 1 - x)
    case 8: (y, width - 1 - x)
    default: (x, y)
    }
}
private func sparseStoredThumbnail(_ original: CGImage, width: Int, height: Int, orientation: Int) -> CGImage? {
    // ImageIO owns one bounded original decode. Read its original pixels in
    // tiles with at most 1 MiB of RGBA scratch, even for a very wide image.
    let tileWidth = min(4096, original.width), tileHeight = min(64, original.height)
    guard let tile = previewBitmap(width: tileWidth, height: tileHeight), let tileData = tile.data,
          let compact = previewBitmap(width: width, height: height), let compactData = compact.data else { return nil }
    let pixels = tileData.bindMemory(to: UInt32.self, capacity: tileWidth * tileHeight)
    let output = compactData.bindMemory(to: UInt32.self, capacity: width * height)
    compact.clear(CGRect(x: 0, y: 0, width: width, height: height))
    tile.setBlendMode(.copy)
    tile.interpolationQuality = .none
    let alphaMask = UInt32(bigEndian: 0x000000ff)
    let rotated = (5...8).contains(orientation)
    let sourceWidth = rotated ? original.height : original.width
    let sourceHeight = rotated ? original.width : original.height
    var hasInk = false
    for y in stride(from: 0, to: original.height, by: tileHeight) {
        let rows = min(tileHeight, original.height - y)
        for x in stride(from: 0, to: original.width, by: tileWidth) {
            let columns = min(tileWidth, original.width - x)
            guard let crop = original.cropping(to: CGRect(x: x, y: y, width: columns, height: rows)) else { return nil }
            tile.draw(crop, in: CGRect(x: 0, y: tileHeight - rows, width: columns, height: rows))
            for row in 0..<rows {
                for column in 0..<columns {
                    let pixel = pixels[row * tileWidth + column], alpha = pixel & alphaMask
                    if alpha == 0 { continue }
                    hasInk = true
                    let (sx, sy) = orientedPixel(x: x + column, y: y + row, width: original.width, height: original.height, orientation: orientation)
                    let offset = (sy * height / sourceHeight) * width + sx * width / sourceWidth
                    // When averaging erases all the ink, keep the strongest
                    // original pixel in each proportional destination cell.
                    if alpha > (output[offset] & alphaMask) { output[offset] = pixel }
                }
            }
        }
    }
    return hasInk ? compact.makeImage() : nil
}
func readStoredPreview(_ encoded: String, compact: Bool) throws -> [String: Any] {
    let options = [kCGImageSourceShouldCache: false] as CFDictionary
    guard let data = Data(base64Encoded: encoded), data.count <= 16_777_216,
          let source = CGImageSourceCreateWithData(data as CFData, options),
          CGImageSourceGetStatus(source) == .statusComplete,
          let type = CGImageSourceGetType(source) as String?,
          ["public.png", "public.jpeg", "com.compuserve.gif"].contains(type),
          let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = properties[kCGImagePropertyPixelWidth] as? Int,
          let height = properties[kCGImagePropertyPixelHeight] as? Int,
          width > 0, height > 0, width <= 32_000_000 / height,
          CGImageSourceGetCount(source) > 0,
          CGImageSourceGetCount(source) <= 32_000_000 / (width * height) else { return ["displayable": false] }
    let shouldCompact = compact || width * height > 2_000_000
    let orientation = properties[kCGImagePropertyOrientation] as? Int ?? 1
    let image: CGImage?
    if shouldCompact {
        // Use the same bounds as a live equation thumbnail. Preserve the
        // original bytes in the DOCX and keep its aspect ratio on screen.
        let rotated = (5...8).contains(orientation)
        let scale = min(1, 640 / Double(rotated ? height : width), 240 / Double(rotated ? width : height))
        let options = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: max(1, Int((Double(max(width, height)) * scale).rounded(.down)))
        ] as CFDictionary
        image = CGImageSourceCreateThumbnailAtIndex(source, 0, options)
    } else {
        image = CGImageSourceCreateImageAtIndex(source, 0, options)
    }
    guard let image, CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete,
          image.width > 0, image.height > 0, image.width <= 32_000_000 / image.height,
          let bitmap = previewBitmap(width: image.width, height: image.height),
          let memory = bitmap.data else { return ["displayable": false] }
    bitmap.setBlendMode(.copy)
    bitmap.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    let count = image.width * image.height
    let pixels = memory.bindMemory(to: UInt32.self, capacity: count)
    // Any nonzero alpha can be genuine ink, including a one-pixel point
    // or a tightly cropped bar. Premultiplied transparent pixels are zero.
    if !(0..<count).contains(where: { pixels[$0] != 0 }) {
        let decode = [kCGImageSourceShouldCacheImmediately: true] as CFDictionary
        guard shouldCompact, let original = CGImageSourceCreateImageAtIndex(source, 0, decode),
              original.width == width, original.height == height,
              let sparse = sparseStoredThumbnail(original, width: image.width, height: image.height, orientation: orientation) else {
            return ["displayable": false]
        }
        return ["displayable": true, "png": try encodePNG(sparse).base64EncodedString()]
    }
    if shouldCompact { return ["displayable": true, "png": try encodePNG(image).base64EncodedString()] }
    return ["displayable": true]
}
func pathData(_ path: CGPath) -> String {
    var result = ""
    result.reserveCapacity(512)
    path.applyWithBlock { element in
        let e = element.pointee, p = e.points
        // Preserve the existing three-decimal rounding with a single formatter
        // invocation per command, including negative zero and control points.
        switch e.type {
        case .moveToPoint: result += String(format: "M%.3f %.3f", p[0].x, p[0].y)
        case .addLineToPoint: result += String(format: "L%.3f %.3f", p[0].x, p[0].y)
        case .addQuadCurveToPoint: result += String(format: "Q%.3f %.3f %.3f %.3f", p[0].x, p[0].y, p[1].x, p[1].y)
        case .addCurveToPoint: result += String(format: "C%.3f %.3f %.3f %.3f %.3f %.3f", p[0].x, p[0].y, p[1].x, p[1].y, p[2].x, p[2].y)
        case .closeSubpath: result += "Z"
        @unknown default: break
        }
    }
    return result
}
private struct FaceKey: Hashable {
    let font: String
    let style: Int
    // A nil list disables fallback. An empty list still enables the cascade.
    let fallbackFonts: [String]?

    init(_ face: Face) {
        font = face.font
        style = face.style
        fallbackFonts = face.fallbackFonts.map { Array($0.prefix(4)) }
    }

    var cost: Int { font.utf8.count + (fallbackFonts ?? []).reduce(0) { $0 + $1.utf8.count } }

    func styled(_ font: CTFont) -> CTFont {
        var traits: CTFontSymbolicTraits = []
        if style & 1 != 0 { traits.insert(.traitBold) }
        if style & 2 != 0 { traits.insert(.traitItalic) }
        let family = CTFontCopyFamilyName(font) as String
        if family.caseInsensitiveCompare("Symbol") == .orderedSame {
            if let windowsSymbol { return windowsSymbol }
        } else if let face = userFonts.face(family, traits: traits) { return face }
        return CTFontCreateCopyWithSymbolicTraits(font, 1000, nil, traits, [.traitBold, .traitItalic]) ?? font
    }
}

private struct GlyphKey: Hashable {
    let face: FaceKey
    let code: Int
    let position: Int?
}

private struct GlyphResult: Encodable {
    let advance, height, depth, bottom, left, right: CGFloat
    let path, postscript: String
    let glyphId: Int
    let trueType, syntheticItalic, syntheticBold: Bool
    let missingOutline: Bool?
}

private struct FaceResult: Encodable {
    let font: String
    let style: Int
    let postscript: String
    let syntheticItalic, syntheticBold: Bool
    let metrics: [String: CGFloat]
    var glyphs: [String: GlyphResult] = [:]
}

private struct IntegralOverlay: Encodable {
    let path: String
    let bounds: [CGFloat]
    let advance, axis: CGFloat
}

private struct MetricsResponse: Encodable {
    let faces: [FaceResult]
    let packedCommands = true
    let mathFonts: [String]?
    let integralOverlays: [String: IntegralOverlay]?
}

private struct ResolvedFace {
    let candidates: [CTFont]
    let metricsFont: CTFont
    let metadata: FaceResult

    init(_ key: FaceKey) throws {
        let base = namedFont(key.font)
        let actual = CTFontCopyFamilyName(base) as String
        let preferred = actual.caseInsensitiveCompare(key.font) == .orderedSame ? [key.styled(base)] : []
        let fallbacks = (key.fallbackFonts ?? []).compactMap { family -> CTFont? in
            let font = namedFont(family)
            return (CTFontCopyFamilyName(font) as String).caseInsensitiveCompare(family) == .orderedSame ? key.styled(font) : nil
        }
        candidates = preferred + fallbacks
        guard !candidates.isEmpty || key.fallbackFonts != nil else {
            throw NSError(domain: "EquationFont", code: 3, userInfo: [NSLocalizedDescriptionKey: "Font unavailable: \(key.font) (system resolved \(actual))"])
        }
        let primary = candidates.first ?? key.styled(base)
        metricsFont = primary
        let traits = CTFontGetSymbolicTraits(primary)
        metadata = FaceResult(
            font: key.font, style: key.style, postscript: CTFontCopyPostScriptName(primary) as String,
            syntheticItalic: key.style & 2 != 0 && !traits.contains(.traitItalic),
            syntheticBold: key.style & 1 != 0 && !traits.contains(.traitBold),
            metrics: ["ascent": CTFontGetAscent(primary), "descent": CTFontGetDescent(primary),
                      "xHeight": CTFontGetXHeight(primary), "capHeight": CTFontGetCapHeight(primary)]
        )
    }
}

private var facesCache = Cache<FaceKey, ResolvedFace>(limit: 32, budget: 64 * 1024)
private var glyphCache = Cache<GlyphKey, GlyphResult>(limit: 1024, budget: 2 * 1024 * 1024)

func process(_ bytes: Data) throws -> Data {
    guard bytes.count <= 24_000_000 else { throw NSError(domain: "EquationFont", code: 1, userInfo: [NSLocalizedDescriptionKey: "Font request too large"]) }
    let request = try decoder.decode(Request.self, from: bytes)
    if let paths = request.inspectFontFiles {
        guard paths.count <= 64 else { throw NSError(domain: "EquationFont", code: 1) }
        return try encoder.encode(paths.map { FontFileInfo(path: $0) })
    }
    if request.availableFonts == true {
        let families = CTFontManagerCopyAvailableFontFamilyNames() as? [String] ?? []
        let local = userFonts.families.values.compactMap { $0.first.map { CTFontCopyFamilyName($0) as String } }
        let names = Set((families + local).filter {
            !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
            $0.utf8.count <= 128 && $0.rangeOfCharacter(from: .controlCharacters) == nil
        })
        return try encoder.encode(["fonts": names.sorted()])
    }
    if let storedPreview = request.storedPreview {
        return try JSONSerialization.data(withJSONObject: readStoredPreview(storedPreview, compact: request.compactStoredPreview == true))
    }
    if request.vector != nil {
        if let format = request.format, ["png", "tiff", "jpeg"].contains(format) {
            return try encoder.encode([format: vectorRaster(request, format: format)])
        }
        var result = ["pdf": try vectorPDF(request)]
        if let thumbnail = request.thumbnail {
            result["png"] = try? vectorPNG(request, thumbnail: thumbnail)
        }
        return try encoder.encode(result)
    }
    if let png = request.png {
        guard request.faces == nil, let width = request.width, let height = request.height, width.isFinite, height.isFinite, width > 0, height > 0, width <= 10000, height <= 10000,
              let data = Data(base64Encoded: png), data.count <= 16_777_216,
              let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) == 1,
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil), image.width * image.height <= 32_000_000 else { throw NSError(domain: "EquationFont", code: 7, userInfo: [NSLocalizedDescriptionKey: "Invalid PDF preview request"]) }
        let pdf = NSMutableData(); var box = CGRect(x: 0, y: 0, width: width, height: height)
        guard let consumer = CGDataConsumer(data: pdf as CFMutableData), let context = CGContext(consumer: consumer, mediaBox: &box, nil) else { throw NSError(domain: "EquationFont", code: 8) }
        context.beginPDFPage(nil); context.draw(image, in: box); context.endPDFPage(); context.closePDF()
        return try encoder.encode(["pdf": pdf as Data])
    }
    guard let faces = request.faces, faces.count <= 64, bytes.count <= 500_000 else { throw NSError(domain: "EquationFont", code: 2) }
    var result: [FaceResult] = []
    result.reserveCapacity(faces.count)
    for face in faces {
        let key = FaceKey(face)
        let keyBytes = key.cost
        let resolved: ResolvedFace
        if let cached = facesCache[key] {
            resolved = cached
        } else {
            resolved = try ResolvedFace(key)
            facesCache.insert(resolved, for: key, cost: keyBytes + 512)
        }
        let candidates = resolved.candidates, metricsFont = resolved.metricsFont
        var output = resolved.metadata
        var extraMonochromeFallbacks: [CTFont]?
        func monochromeFallbackList() -> [CTFont] {
            if let cached = extraMonochromeFallbacks { return cached }
            var seen = Set<String>(candidates.map { CTFontCopyPostScriptName($0) as String })
            var list: [CTFont] = []
            func appendIfMonochrome(_ font: CTFont) {
                let styledFont = key.styled(font)
                let ps = CTFontCopyPostScriptName(styledFont) as String
                if seen.contains(ps) || ps.lowercased().contains("lastresort") || isColorFont(styledFont) { return }
                seen.insert(ps)
                list.append(styledFont)
            }
            if let cascade = CTFontCopyDefaultCascadeListForLanguages(metricsFont, nil) as? [CTFontDescriptor] {
                for descriptor in cascade {
                    appendIfMonochrome(CTFontCreateWithFontDescriptor(descriptor, 1000, nil))
                }
            }
            for family in ["Apple Symbols", "Zapf Dingbats", "STIX Two Math", "Arial Unicode MS", "Menlo", "Hiragino Sans", "PingFang SC", "Songti SC", "Symbol", "Lucida Grande"] {
                let font = namedFont(family)
                if (CTFontCopyFamilyName(font) as String).caseInsensitiveCompare(family) == .orderedSame {
                    appendIfMonochrome(font)
                }
            }
            extraMonochromeFallbacks = list
            return list
        }
        for code in Set(face.characters).sorted() {
            guard code > 0, let scalar = UnicodeScalar(code) else { throw NSError(domain: "EquationFont", code: 5) }
            // Function/Symbol probes and generated primes are requested
            // separately from CHAR nodes and have no explicit wire slot.
            var position = face.fontPositions?[String(code)]
            if position == nil, face.font.caseInsensitiveCompare("Euclid Symbol") == .orderedSame ||
                (face.font.caseInsensitiveCompare("Symbol") == .orderedSame && windowsSymbol != nil) {
                switch code {
                case 0x20, 0x3d: position = code
                case 0x2032: position = 0xa2
                default: break
                }
            }
            if let position, !(0x20...0xff).contains(position) {
                throw NSError(domain: "EquationFont", code: 5, userInfo: [NSLocalizedDescriptionKey: "Invalid font position"])
            }
            let glyphKey = GlyphKey(face: key, code: code, position: position)
            if keyBytes <= 2048, let cached = glyphCache[glyphKey] {
                output.glyphs[String(code)] = cached
                continue
            }
            let text = String(scalar)
            let requireOutline = !isWhitespaceScalar(scalar)
            var match: (CTFont, CGGlyph, CGPath?)?
            var nonOutlineMatch: (CTFont, CGGlyph)?
            func tryCandidate(_ font: CTFont) -> Bool {
                let encoded = position.flatMap { glyphForPosition($0, family: face.font, font: font) }
                guard let glyph = encoded ?? glyphForText(text, font) else { return false }
                if !requireOutline || !isColorFont(font) {
                    let italic = face.style & 2 != 0 && !CTFontGetSymbolicTraits(font).contains(.traitItalic)
                    var transform = CGAffineTransform(a: 1, b: 0, c: italic ? layoutItalicShear : 0, d: 1, tx: 0, ty: 0)
                    let raw = CTFontCreatePathForGlyph(font, glyph, &transform)
                    if !requireOutline || raw?.isEmpty == false {
                        match = (font, glyph, raw)
                        return true
                    }
                }
                if nonOutlineMatch == nil { nonOutlineMatch = (font, glyph) }
                return false
            }
            for font in candidates {
                if tryCandidate(font) { break }
            }
            if match == nil, face.fallbackFonts != nil {
                let fallback = CTFontCreateForString(metricsFont, text as CFString, CFRange(location: 0, length: text.utf16.count))
                let font = key.styled(fallback)
                if !tryCandidate(font) {
                    for monoFont in monochromeFallbackList() {
                        if tryCandidate(monoFont) { break }
                    }
                }
            }
            let value: GlyphResult
            if let (font, position, raw) = match {
                let actualTraits = CTFontGetSymbolicTraits(font)
                let syntheticItalic = face.style & 2 != 0 && !actualTraits.contains(.traitItalic)
                let syntheticBold = face.style & 1 != 0 && !actualTraits.contains(.traitBold)
                var glyph = position
                var advance = CGSize.zero
                CTFontGetAdvancesForGlyphs(font, .horizontal, &glyph, &advance, 1)
                var outline = raw
                if syntheticBold, let raw = raw {
                    let combined = CGMutablePath(); combined.addPath(raw)
                    combined.addPath(raw.copy(strokingWithWidth: 20, lineCap: .round, lineJoin: .round, miterLimit: 4))
                    outline = combined
                }
                // Retain the logical bearings for layout. The renderer
                // unions the finished paths into the actual picture box.
                let rect = outline?.boundingBoxOfPath ?? .zero
                let glyphPostscript = CTFontCopyPostScriptName(font) as String
                if syntheticItalic, let path = outline {
                    let correction = italicInkShear(glyphPostscript) - layoutItalicShear
                    if correction != 0 {
                        var transform = CGAffineTransform(a: 1, b: 0, c: correction, d: 1, tx: 0, ty: 0)
                        outline = path.copy(using: &transform) ?? path
                    }
                }
                let pathString = outline.map(pathData) ?? ""
                let trueType = !syntheticBold && !pathString.isEmpty && glyph > 0 &&
                    validatedTextFont(glyphPostscript, glyph, scalar) != nil
                value = GlyphResult(advance: advance.width, height: max(0, rect.maxY), depth: max(0, -rect.minY),
                                    bottom: rect.minY, left: rect.minX, right: rect.maxX, path: pathString,
                                    postscript: glyphPostscript, glyphId: Int(glyph), trueType: trueType,
                                    syntheticItalic: syntheticItalic, syntheticBold: syntheticBold, missingOutline: nil)
            } else if requireOutline, let (fallbackFont, _) = nonOutlineMatch {
                // Non-whitespace character only resolved to a color bitmap or
                // empty-outline glyph. Emit a visible placeholder outline and
                // flag missingOutline so callers surface a codepoint warning.
                let placeholder = missingOutlinePlaceholder()
                let rect = placeholder.rect
                value = GlyphResult(advance: placeholder.advance, height: max(0, rect.maxY), depth: max(0, -rect.minY),
                                    bottom: rect.minY, left: rect.minX, right: rect.maxX, path: placeholder.path,
                                    postscript: CTFontCopyPostScriptName(fallbackFont) as String, glyphId: 0, trueType: false,
                                    syntheticItalic: false, syntheticBold: false, missingOutline: true)
            } else {
                throw NSError(domain: "EquationFont", code: 6, userInfo: [NSLocalizedDescriptionKey: "Missing glyph U+\(String(code, radix: 16)) in \(face.font)"])
            }
            if keyBytes <= 2048 {
                glyphCache.insert(value, for: glyphKey, cost: keyBytes + 384 + value.path.utf8.count + value.postscript.utf8.count)
            }
            output.glyphs[String(code)] = value
        }
        result.append(output)
    }
    let probe = request.probeMathFonts == true
    return try encoder.encode(MetricsResponse(faces: result, mathFonts: probe ? installedMathFonts : nil,
                                              integralOverlays: probe ? installedOverlays : nil))
}
private func isWhitespaceScalar(_ scalar: UnicodeScalar) -> Bool {
    scalar.properties.isWhitespace || scalar.properties.isDefaultIgnorableCodePoint
}
private func isColorFont(_ font: CTFont) -> Bool {
    CTFontGetSymbolicTraits(font).contains(.traitColorGlyphs)
}
private let cachedPlaceholderOutline: (path: String, advance: Double, rect: CGRect) = {
    if let descriptor = shippedMathDescriptor {
        let font = CTFontCreateWithFontDescriptor(descriptor, 1000, nil)
        if var glyph = glyphForText("\u{25A1}", font),
           let path = CTFontCreatePathForGlyph(font, glyph, nil), !path.isEmpty {
            var advance = CGSize.zero
            CTFontGetAdvancesForGlyphs(font, .horizontal, &glyph, &advance, 1)
            return (pathData(path), Double(advance.width), path.boundingBoxOfPath)
        }
    }
    return ("M80.000 0.000L80.000 700.000L620.000 700.000L620.000 0.000ZM140.000 60.000L560.000 60.000L560.000 640.000L140.000 640.000Z", 700, CGRect(x: 80, y: 0, width: 540, height: 700))
}()
private func missingOutlinePlaceholder() -> (path: String, advance: Double, rect: CGRect) {
    cachedPlaceholderOutline
}
// Prefer a user-installed byte-encoded Symbol if CoreText exposes it beside
// Apple's Unicode face. Require real Symbol slots instead of trusting a name
// that CTFontCreateWithName might silently substitute.
private let windowsSymbol: CTFont? = {
    if let font = userFonts.families["symbol"]?.first(where: hasSymbolSlots) { return font }
    let descriptor = CTFontDescriptorCreateWithAttributes([kCTFontFamilyNameAttribute: "Symbol"] as CFDictionary)
    let matches = CTFontDescriptorCreateMatchingFontDescriptors(descriptor, nil) as? [CTFontDescriptor] ?? []
    for match in matches {
        let font = CTFontCreateWithFontDescriptor(match, 1000, nil)
        if (CTFontCopyFamilyName(font) as String).caseInsensitiveCompare("Symbol") == .orderedSame,
           hasSymbolSlots(font) { return font }
    }
    return nil
}()
private let installedMathFonts: [String] = {
    var names = ["Euclid", "Euclid Symbol", "Euclid Extra", "Euclid Math One", "Euclid Math Two", "MT Extra", "Times New Roman"].filter {
        (CTFontCopyFamilyName(namedFont($0)) as String).caseInsensitiveCompare($0) == .orderedSame
    }
    if windowsSymbol != nil { names.append("Symbol") }
    return names
}()
private func glyphForPosition(_ position: Int, family: String, font: CTFont) -> CGGlyph? {
    guard (CTFontCopyFamilyName(font) as String).caseInsensitiveCompare(family) == .orderedSame else { return nil }
    switch family.lowercased() {
    case "symbol":
        guard windowsSymbol != nil else { return nil }
    case "euclid symbol", "euclid extra", "euclid math one", "euclid math two", "mt extra": break
    default: return nil
    }
    // Microsoft symbol cmaps use F000 + byte. Older fonts can expose raw
    // byte slots instead. Never use an ANSI byte as a CGGlyph index or let
    // it reach a fallback font (MT Extra 4C must not become a Latin L).
    return glyphForText(String(UnicodeScalar(0xf000 + position)!), font)
        ?? glyphForText(String(UnicodeScalar(position)!), font)
}
// These marks are drawn independently of the integral strokes. Only
// use verified MT Extra slots, never a fallback font for a private code.
private let installedOverlays: [String: IntegralOverlay] = {
    guard installedMathFonts.contains("MT Extra") else { return [:] }
    let font = namedFont("MT Extra")
    var marks: [String: IntegralOverlay] = [:]
    for (code, slot) in [(0xee00, 0x69), (0xee01, 0x6a), (0xee11, 0xd1), (0xee12, 0xd2), (0xee13, 0xd3)] {
        guard var glyph = glyphForPosition(slot, family: "MT Extra", font: font),
              let path = CTFontCreatePathForGlyph(font, glyph, nil), !path.isEmpty else { continue }
        var advance = CGSize.zero
        CTFontGetAdvancesForGlyphs(font, .horizontal, &glyph, &advance, 1)
        let rect = path.boundingBoxOfPath
        marks[String(code)] = IntegralOverlay(path: pathData(path),
            bounds: [rect.minX, rect.minY, rect.maxX, rect.maxY], advance: advance.width, axis: rect.midY)
    }
    return marks
}()
private func namedFont(_ family: String) -> CTFont {
    if family.caseInsensitiveCompare("Symbol") == .orderedSame {
        if let windowsSymbol { return windowsSymbol }
    } else if let privateFont = userFonts.face(family) { return privateFont }
    if family.caseInsensitiveCompare("STIX Two Math") == .orderedSame, let descriptor = shippedMathDescriptor {
        return CTFontCreateWithFontDescriptor(descriptor, 1000, nil)
    }
    return CTFontCreateWithName(family as CFString, 1000, nil)
}
private func glyphForText(_ text: String, _ font: CTFont) -> CGGlyph? {
    let postscript = (CTFontCopyPostScriptName(font) as String).lowercased()
    guard !postscript.contains("lastresort") else { return nil }
    if text.utf16.count == 1, var character = text.utf16.first {
        var glyph: CGGlyph = 0
        return CTFontGetGlyphsForCharacters(font, &character, &glyph, 1) && glyph != 0 ? glyph : nil
    }
    var characters = Array(text.utf16), mapped = [CGGlyph](repeating: 0, count: characters.count)
    let found = CTFontGetGlyphsForCharacters(font, &characters, &mapped, characters.count)
    return found && mapped[0] != 0 ? mapped[0] : nil
}
func response(_ bytes: Data) -> Data {
    do { return try process(bytes) }
    catch { return try! JSONSerialization.data(withJSONObject: ["error": error.localizedDescription]) }
}
if CommandLine.arguments.contains("--stdio") {
    // Newline framing keeps one CoreText process warm without a listener.
    while let line = readLine() {
        autoreleasepool {
            var output = response(Data(line.utf8))
            output.append(10)
            FileHandle.standardOutput.write(output)
        }
    }
} else { FileHandle.standardOutput.write(response(FileHandle.standardInput.readDataToEndOfFile())) }

