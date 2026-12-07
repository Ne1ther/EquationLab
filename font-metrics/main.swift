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

// Process-local CoreText glyph extraction. No font installation, system writes,
// or browser font substitution. Geometry is returned in a 1000-unit em square.
struct Face: Decodable { let font: String; let style: Int; let characters: [Int]; let fallbackFonts: [String]? }
struct OutlineCommand: Decodable { let op: String; let values: [Double] }
struct VectorClip: Decodable { let matrix: [Double]; let rect: [Double] }
struct VectorGlyph: Decodable { let postscript: String; let glyphId: Int; let code: Int; let syntheticItalic: Bool? }
struct VectorOutline: Decodable { let matrix: [Double]; let commands: [OutlineCommand]; let fill: String; let stroke: String; let strokeWidth: Double; let clips: [VectorClip]?; let lineCap: String?; let lineJoin: String?; let glyph: VectorGlyph? }
struct Thumbnail: Decodable { let width: Double; let height: Double; let viewBox: [Double]; let scale: Double }
struct Request: Decodable { let faces: [Face]?; let vector: [VectorOutline]?; let viewBox: [Double]?; let png: String?; let width: Double?; let height: Double?; let format: String?; let scale: Double?; let storedPreview: String?; let compactStoredPreview: Bool?; let thumbnail: Thumbnail? }
private func isTrueTypeFont(_ font: CTFont) -> Bool {
    guard CTFontCopyTable(font, CTFontTableTag(kCTFontTableGlyf), []) != nil else { return false }
    if CTFontCopyTable(font, CTFontTableTag(kCTFontTableCFF), []) != nil { return false }
    if CTFontCopyTable(font, CTFontTableTag(kCTFontTableCFF2), []) != nil { return false }
    if CTFontCopyTable(font, CTFontTableTag(kCTFontTableFvar), []) != nil { return false }
    if CTFontGetSymbolicTraits(font).contains(.traitColorGlyphs) { return false }
    return true
}
private func validGlyphPostscript(_ name: String) -> Bool {
    guard !name.isEmpty, name.count <= 128, !name.hasPrefix(".") else { return false }
    guard name.utf8.allSatisfy({ $0 >= 0x21 && $0 <= 0x7E && $0 != 0x2F && $0 != 0x5C && $0 != 0x3A }) else { return false }
    let lower = name.lowercased()
    guard !lower.contains("lastresort"), lower != "stixtwomath-regular" else { return false }
    return true
}
private func resolveTrueTypeFont(_ postscript: String, cache: inout [String: CTFont?]) -> CTFont? {
    if let cached = cache[postscript] { return cached }
    guard validGlyphPostscript(postscript) else { cache[postscript] = nil; return nil }
    let font = CTFontCreateWithName(postscript as CFString, 1000, nil)
    let matched = (CTFontCopyPostScriptName(font) as String) == postscript && isTrueTypeFont(font)
    let resolved: CTFont? = matched ? font : nil
    cache[postscript] = resolved
    return resolved
}
func vectorPDF(_ request: Request) throws -> Data {
    func invalid() -> NSError { NSError(domain: "EquationFont", code: 9, userInfo: [NSLocalizedDescriptionKey: "Invalid vector PDF geometry"]) }
    guard request.faces == nil, request.png == nil, let vector = request.vector, !vector.isEmpty, vector.count <= 50000,
          let v = request.viewBox, v.count == 4, v.allSatisfy(\.isFinite), v[2] > 0, v[3] > 0,
          let width = request.width, let height = request.height, width.isFinite, height.isFinite, width > 0, height > 0, width <= 10000, height <= 10000 else { throw invalid() }
    let pdf = NSMutableData(); var box = CGRect(x: 0, y: 0, width: width, height: height)
    let info = [kCGPDFContextCreator: "Equation Lab Vector Preview v1"] as CFDictionary
    guard let consumer = CGDataConsumer(data: pdf as CFMutableData), let context = CGContext(consumer: consumer, mediaBox: &box, info) else { throw invalid() }
    context.beginPDFPage(nil)
    let sx = width / v[2], sy = -height / v[3]
    let viewTransform = CGAffineTransform(a: sx, b: 0, c: 0, d: sy, tx: -v[0] * sx, ty: height - v[1] * sy)
    try drawVectors(vector, context, viewTransform: viewTransform, allowTextGlyphs: true)
    context.endPDFPage(); context.closePDF(); return pdf as Data
}
func drawVectors(_ vector: [VectorOutline], _ context: CGContext, viewTransform: CGAffineTransform, allowTextGlyphs: Bool, validatedPDF: Bool = false) throws {
    func invalid() -> NSError { NSError(domain: "EquationFont", code: 9, userInfo: [NSLocalizedDescriptionKey: "Invalid vector geometry"]) }
    func color(_ value: String) throws -> CGColor? {
        if value == "none" { return nil }
        guard value.count == 7, value.first == "#", let rgb = UInt32(value.dropFirst(), radix: 16) else { throw invalid() }
        return CGColor(colorSpace: CGColorSpace(name: CGColorSpace.sRGB)!, components: [CGFloat((rgb >> 16) & 255) / 255, CGFloat((rgb >> 8) & 255) / 255, CGFloat(rgb & 255) / 255, 1])
    }
    var fontCache: [String: CTFont?] = [:]
    for outline in vector {
        let m = outline.matrix
        guard m.count == 6, m.allSatisfy(\.isFinite), outline.commands.count <= 200000, outline.strokeWidth.isFinite, outline.strokeWidth >= 0 else { throw invalid() }
        let fill = try color(outline.fill), stroke = try color(outline.stroke)
        var resolvedGlyph: (CTFont, CGGlyph, CGAffineTransform)?
        if !validatedPDF, let glyphInfo = outline.glyph {
            guard let scalar = UnicodeScalar(glyphInfo.code), glyphInfo.code > 0,
                  glyphInfo.glyphId >= 1, glyphInfo.glyphId <= Int(UInt16.max),
                  fill != nil, stroke == nil || outline.strokeWidth == 0,
                  let baseFont = resolveTrueTypeFont(glyphInfo.postscript, cache: &fontCache),
                  glyphInfo.glyphId < CTFontGetGlyphCount(baseFont),
                  glyphForText(String(scalar), baseFont) == CGGlyph(glyphInfo.glyphId) else { throw invalid() }
            let sx = Double(viewTransform.a), sy = Double(viewTransform.d)
            let a0 = sx * m[0], b0 = sy * m[1], c0 = sx * m[2], d0 = sy * m[3]
            let det = a0 * d0 - b0 * c0
            let fontSize = 1000.0 * hypot(c0, d0)
            guard det > 0, fontSize.isFinite, fontSize >= 0.5, fontSize <= 2000 else { throw invalid() }
            if allowTextGlyphs {
                let shear = glyphInfo.syntheticItalic == true ? 0.2 : 0.0
                let a = sx * m[0], b = sy * m[1]
                let c = sx * (m[0] * shear + m[2]), d = sy * (m[1] * shear + m[3])
                let tx = sx * m[4] + Double(viewTransform.tx), ty = sy * m[5] + Double(viewTransform.ty)
                let invScale = 1000.0 / fontSize
                let textCTM = CGAffineTransform(a: a * invScale, b: b * invScale, c: c * invScale, d: d * invScale, tx: tx, ty: ty)
                let sizedFont = CTFontCreateCopyWithAttributes(baseFont, CGFloat(fontSize), nil, nil)
                resolvedGlyph = (sizedFont, CGGlyph(glyphInfo.glyphId), textCTM)
            }
        }
        context.saveGState()
        guard (outline.clips?.count ?? 0) <= 64 else { throw invalid() }
        for clip in outline.clips ?? [] {
            let c = clip.matrix, r = clip.rect
            guard c.count == 6, r.count == 4, (c + r).allSatisfy(\.isFinite), r[2] > 0, r[3] > 0 else { throw invalid() }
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
            let path = CGMutablePath()
            for command in outline.commands {
                let p = command.values
                guard p.allSatisfy(\.isFinite) else { throw invalid() }
                switch (command.op, p.count) {
                case ("M", 2): path.move(to: CGPoint(x: p[0], y: p[1]))
                case ("L", 2): path.addLine(to: CGPoint(x: p[0], y: p[1]))
                case ("Q", 4): path.addQuadCurve(to: CGPoint(x: p[2], y: p[3]), control: CGPoint(x: p[0], y: p[1]))
                case ("C", 6): path.addCurve(to: CGPoint(x: p[4], y: p[5]), control1: CGPoint(x: p[0], y: p[1]), control2: CGPoint(x: p[2], y: p[3]))
                case ("Z", 0): path.closeSubpath()
                default: throw invalid()
                }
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
func vectorPNG(_ request: Request, thumbnail: Thumbnail? = nil) throws -> Data {
    guard request.faces == nil, request.png == nil, let vector = request.vector, !vector.isEmpty, vector.count <= 50000,
          let v = thumbnail?.viewBox ?? request.viewBox, v.count == 4, v.allSatisfy(\.isFinite), v[2] > 0, v[3] > 0,
          let width = thumbnail?.width ?? request.width, let height = thumbnail?.height ?? request.height, width.isFinite, height.isFinite, width > 0, height > 0, width <= 10000, height <= 10000,
          let scale = thumbnail?.scale ?? request.scale, scale.isFinite, scale > 0, scale <= 8 else { throw NSError(domain: "EquationFont", code: 10) }
    let w = Int(ceil(width * scale)), h = Int(ceil(height * scale))
    guard w > 0, h > 0, w <= 32000000 / h,
          let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
          let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: colorSpace, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { throw NSError(domain: "EquationFont", code: 11) }
    context.setAllowsAntialiasing(true); context.setShouldAntialias(true)
    let sx = width * scale / v[2], sy = -height * scale / v[3]
    let viewTransform = CGAffineTransform(a: sx, b: 0, c: 0, d: sy, tx: -v[0] * sx, ty: Double(h) - v[1] * sy)
    try drawVectors(vector, context, viewTransform: viewTransform, allowTextGlyphs: false, validatedPDF: thumbnail != nil)
    guard let image = context.makeImage() else { throw NSError(domain: "EquationFont", code: 12) }
    return try encodePNG(image)
}
func encodePNG(_ image: CGImage) throws -> Data {
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(data as CFMutableData, "public.png" as CFString, 1, nil) else { throw NSError(domain: "EquationFont", code: 13) }
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination) else { throw NSError(domain: "EquationFont", code: 14) }
    return data as Data
}
private func previewBitmap(width: Int, height: Int) -> CGContext? {
    guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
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
func number(_ x: CGFloat) -> String { String(format: "%.3f", Double(x)) }
func pathData(_ path: CGPath) -> String {
    var parts: [String] = []
    path.applyWithBlock { element in
        let e = element.pointee, p = e.points
        func point(_ i: Int) -> String { "\(number(p[i].x)) \(number(p[i].y))" }
        switch e.type {
        case .moveToPoint: parts.append("M" + point(0))
        case .addLineToPoint: parts.append("L" + point(0))
        case .addQuadCurveToPoint: parts.append("Q" + point(0) + " " + point(1))
        case .addCurveToPoint: parts.append("C" + point(0) + " " + point(1) + " " + point(2))
        case .closeSubpath: parts.append("Z")
        @unknown default: break
        }
    }
    return parts.joined()
}
func process(_ bytes: Data) throws -> [String: Any] {
    guard bytes.count <= 24_000_000 else { throw NSError(domain: "EquationFont", code: 1, userInfo: [NSLocalizedDescriptionKey: "Font request too large"]) }
    let request = try JSONDecoder().decode(Request.self, from: bytes)
    if let storedPreview = request.storedPreview {
        return try readStoredPreview(storedPreview, compact: request.compactStoredPreview == true)
    }
    if request.vector != nil {
        if request.format == "png" { return ["png": try vectorPNG(request).base64EncodedString()] }
        var result = ["pdf": try vectorPDF(request).base64EncodedString()]
        if let thumbnail = request.thumbnail {
            result["png"] = try? vectorPNG(request, thumbnail: thumbnail).base64EncodedString()
        }
        return result
    }
    if let png = request.png {
        guard request.faces == nil, let width = request.width, let height = request.height, width.isFinite, height.isFinite, width > 0, height > 0, width <= 10000, height <= 10000,
              let data = Data(base64Encoded: png), data.count <= 16_777_216,
              let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) == 1,
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil), image.width * image.height <= 32_000_000 else { throw NSError(domain: "EquationFont", code: 7, userInfo: [NSLocalizedDescriptionKey: "Invalid PDF preview request"]) }
        let pdf = NSMutableData(); var box = CGRect(x: 0, y: 0, width: width, height: height)
        guard let consumer = CGDataConsumer(data: pdf as CFMutableData), let context = CGContext(consumer: consumer, mediaBox: &box, nil) else { throw NSError(domain: "EquationFont", code: 8) }
        context.beginPDFPage(nil); context.draw(image, in: box); context.endPDFPage(); context.closePDF()
        return ["pdf": (pdf as Data).base64EncodedString()]
    }
    guard let faces = request.faces, faces.count <= 64, bytes.count <= 500_000 else { throw NSError(domain: "EquationFont", code: 2) }
    var trueTypeCache: [String: CTFont?] = [:]
    var result: [[String: Any]] = []
    for face in faces {
        let base = namedFont(face.font)
        let actual = CTFontCopyFamilyName(base) as String
        let traits = CTFontSymbolicTraits(rawValue: (face.style & 1 != 0 ? CTFontSymbolicTraits.traitBold.rawValue : 0) | (face.style & 2 != 0 ? CTFontSymbolicTraits.traitItalic.rawValue : 0))
        func styled(_ font: CTFont) -> CTFont {
            CTFontCreateCopyWithSymbolicTraits(font, 1000, nil, traits, [.traitBold, .traitItalic]) ?? font
        }
        let preferred = actual.caseInsensitiveCompare(face.font) == .orderedSame ? [styled(base)] : []
        let namedFallbacks = (face.fallbackFonts ?? []).prefix(4).compactMap { family -> CTFont? in
            let font = namedFont(family)
            return (CTFontCopyFamilyName(font) as String).caseInsensitiveCompare(family) == .orderedSame ? styled(font) : nil
        }
        let candidates = preferred + namedFallbacks
        guard !candidates.isEmpty || face.fallbackFonts != nil else {
            throw NSError(domain: "EquationFont", code: 3, userInfo: [NSLocalizedDescriptionKey: "Font unavailable: \(face.font) (system resolved \(actual))"])
        }
        let metricsFont = candidates.first ?? styled(base)
        let primaryFont = preferred.first ?? metricsFont
        let primaryTraits = CTFontGetSymbolicTraits(primaryFont)
        let primarySyntheticItalic = face.style & 2 != 0 && !primaryTraits.contains(.traitItalic)
        let primarySyntheticBold = face.style & 1 != 0 && !primaryTraits.contains(.traitBold)
        var extraMonochromeFallbacks: [CTFont]?
        func monochromeFallbackList() -> [CTFont] {
            if let cached = extraMonochromeFallbacks { return cached }
            var seen = Set<String>(candidates.map { CTFontCopyPostScriptName($0) as String })
            var list: [CTFont] = []
            func appendIfMonochrome(_ font: CTFont) {
                let styledFont = styled(font)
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
        var glyphs: [String: Any] = [:]
        for code in Set(face.characters).sorted() {
            guard code > 0, let scalar = UnicodeScalar(code) else { throw NSError(domain: "EquationFont", code: 5) }
            let text = String(scalar)
            let requireOutline = !isWhitespaceScalar(scalar)
            var match: (CTFont, CGGlyph)?
            var nonOutlineMatch: (CTFont, CGGlyph)?
            func tryCandidate(_ font: CTFont) -> Bool {
                guard let glyph = glyphForText(text, font) else { return false }
                if !requireOutline {
                    match = (font, glyph)
                    return true
                }
                if !isColorFont(font), glyphHasOutline(glyph, in: font) {
                    match = (font, glyph)
                    return true
                }
                if nonOutlineMatch == nil { nonOutlineMatch = (font, glyph) }
                return false
            }
            for font in candidates {
                if tryCandidate(font) { break }
            }
            if match == nil, face.fallbackFonts != nil {
                let fallback = CTFontCreateForString(metricsFont, text as CFString, CFRange(location: 0, length: text.utf16.count))
                let font = styled(fallback)
                if !tryCandidate(font) {
                    for monoFont in monochromeFallbackList() {
                        if tryCandidate(monoFont) { break }
                    }
                }
            }
            if let (font, position) = match {
                let actualTraits = CTFontGetSymbolicTraits(font)
                let syntheticItalic = face.style & 2 != 0 && !actualTraits.contains(.traitItalic)
                let syntheticBold = face.style & 1 != 0 && !actualTraits.contains(.traitBold)
                var glyph = position
                var advance = CGSize.zero
                CTFontGetAdvancesForGlyphs(font, .horizontal, &glyph, &advance, 1)
                var transform = CGAffineTransform(a: 1, b: 0, c: syntheticItalic ? 0.2 : 0, d: 1, tx: 0, ty: 0)
                let raw = CTFontCreatePathForGlyph(font, glyph, &transform)
                var outline = raw
                if syntheticBold, let raw = raw {
                    let combined = CGMutablePath(); combined.addPath(raw)
                    combined.addPath(raw.copy(strokingWithWidth: 20, lineCap: .round, lineJoin: .round, miterLimit: 4))
                    outline = combined
                }
                let rect = outline?.boundingBoxOfPath ?? .zero
                let pathString = outline.map(pathData) ?? ""
                let glyphPostscript = CTFontCopyPostScriptName(font) as String
                let trueType: Bool
                if !syntheticBold, !pathString.isEmpty, glyph > 0,
                   let resolved = resolveTrueTypeFont(glyphPostscript, cache: &trueTypeCache),
                   Int(glyph) < CTFontGetGlyphCount(resolved),
                   glyphForText(text, resolved) == glyph {
                    trueType = true
                } else {
                    trueType = false
                }
                glyphs[String(code)] = [
                    "advance": advance.width,
                    "height": max(0, rect.maxY),
                    "depth": max(0, -rect.minY),
                    "bottom": rect.minY,
                    "left": rect.minX,
                    "right": rect.maxX,
                    "path": pathString,
                    "postscript": glyphPostscript,
                    "glyphId": Int(glyph),
                    "trueType": trueType,
                    "syntheticItalic": syntheticItalic,
                    "syntheticBold": syntheticBold
                ]
            } else if requireOutline, let (fallbackFont, _) = nonOutlineMatch {
                // Non-whitespace character only resolved to a color bitmap or
                // empty-outline glyph. Emit a visible placeholder outline and
                // flag missingOutline so callers surface a codepoint warning.
                let placeholder = missingOutlinePlaceholder()
                glyphs[String(code)] = [
                    "advance": placeholder.advance,
                    "height": max(0, placeholder.rect.maxY),
                    "depth": max(0, -placeholder.rect.minY),
                    "bottom": placeholder.rect.minY,
                    "left": placeholder.rect.minX,
                    "right": placeholder.rect.maxX,
                    "path": placeholder.path,
                    "postscript": CTFontCopyPostScriptName(fallbackFont) as String,
                    "glyphId": 0,
                    "trueType": false,
                    "syntheticItalic": false,
                    "syntheticBold": false,
                    "missingOutline": true
                ]
            } else {
                throw NSError(domain: "EquationFont", code: 6, userInfo: [NSLocalizedDescriptionKey: "Missing glyph U+\(String(code, radix: 16)) in \(face.font)"])
            }
        }
        result.append(["font": face.font, "style": face.style, "postscript": CTFontCopyPostScriptName(primaryFont) as String, "syntheticItalic": primarySyntheticItalic, "syntheticBold": primarySyntheticBold, "glyphs": glyphs, "metrics": ["ascent": CTFontGetAscent(primaryFont), "descent": CTFontGetDescent(primaryFont), "xHeight": CTFontGetXHeight(primaryFont), "capHeight": CTFontGetCapHeight(primaryFont)]])
    }
    return ["faces": result]
}
private func isWhitespaceScalar(_ scalar: UnicodeScalar) -> Bool {
    scalar.properties.isWhitespace || scalar.properties.isDefaultIgnorableCodePoint
}
private func isColorFont(_ font: CTFont) -> Bool {
    CTFontGetSymbolicTraits(font).contains(.traitColorGlyphs)
}
private func glyphHasOutline(_ glyph: CGGlyph, in font: CTFont) -> Bool {
    guard let path = CTFontCreatePathForGlyph(font, glyph, nil) else { return false }
    return !path.isEmpty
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
private func namedFont(_ family: String) -> CTFont {
    if family.caseInsensitiveCompare("STIX Two Math") == .orderedSame, let descriptor = shippedMathDescriptor {
        return CTFontCreateWithFontDescriptor(descriptor, 1000, nil)
    }
    return CTFontCreateWithName(family as CFString, 1000, nil)
}
private func glyphForText(_ text: String, _ font: CTFont) -> CGGlyph? {
    let postscript = (CTFontCopyPostScriptName(font) as String).lowercased()
    guard !postscript.contains("lastresort") else { return nil }
    var characters = Array(text.utf16), mapped = [CGGlyph](repeating: 0, count: characters.count)
    let found = CTFontGetGlyphsForCharacters(font, &characters, &mapped, characters.count)
    return found && mapped[0] != 0 ? mapped[0] : nil
}
func response(_ bytes: Data) -> Data {
    do { return try JSONSerialization.data(withJSONObject: process(bytes), options: [.sortedKeys]) }
    catch { return try! JSONSerialization.data(withJSONObject: ["error": error.localizedDescription]) }
}
if CommandLine.arguments.contains("--stdio") {
    // Newline framing keeps one CoreText process warm without a listener.
    while let line = readLine() { FileHandle.standardOutput.write(response(Data(line.utf8))); FileHandle.standardOutput.write(Data([10])) }
} else { FileHandle.standardOutput.write(response(FileHandle.standardInput.readDataToEndOfFile())) }

