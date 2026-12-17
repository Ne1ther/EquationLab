import XCTest
import UniformTypeIdentifiers
@testable import EquationLab

final class ExportGraphicTests: XCTestCase {
    func testFormatCatalogAndExtensions() {
        XCTAssertEqual(ExportGraphicFormat.allCases.count, 6)
        XCTAssertEqual(ExportGraphicFormat.vectorFormats, [.pdf, .svg, .eps])
        XCTAssertEqual(ExportGraphicFormat.rasterFormats, [.png, .tiff, .jpeg])

        XCTAssertEqual(ExportGraphicFormat.pdf.defaultFileExtension, "pdf")
        XCTAssertEqual(ExportGraphicFormat.svg.defaultFileExtension, "svg")
        XCTAssertEqual(ExportGraphicFormat.eps.defaultFileExtension, "eps")
        XCTAssertEqual(ExportGraphicFormat.png.defaultFileExtension, "png")
        XCTAssertEqual(ExportGraphicFormat.tiff.defaultFileExtension, "tiff")
        XCTAssertEqual(ExportGraphicFormat.jpeg.defaultFileExtension, "jpg")

        XCTAssertEqual(ExportGraphicFormat.normalizedExtension(for: "JPG"), "jpg")
        XCTAssertEqual(ExportGraphicFormat.normalizedExtension(for: "tif"), "tiff")
        XCTAssertEqual(ExportGraphicFormat.normalizedExtension(for: "eps"), "eps")
        XCTAssertNil(ExportGraphicFormat.normalizedExtension(for: "bmp"))

        XCTAssertEqual(ExportGraphicFormat.contentType(forFileExtension: "pdf"), .pdf)
        XCTAssertEqual(ExportGraphicFormat.contentType(forFileExtension: "tiff"), .tiff)
        XCTAssertEqual(ExportGraphicFormat.contentType(forFileExtension: "jpg"), .jpeg)
    }

    func testJpegForcesOpaqueWhiteBackground() {
        XCTAssertEqual(ExportGraphicFormat.png.effectiveBackground(.transparent), .transparent)
        XCTAssertEqual(ExportGraphicFormat.tiff.effectiveBackground(.transparent), .transparent)
        XCTAssertEqual(ExportGraphicFormat.eps.effectiveBackground(.transparent), .transparent)
        XCTAssertEqual(ExportGraphicFormat.jpeg.effectiveBackground(.transparent), .white)
        XCTAssertEqual(ExportGraphicFormat.jpeg.effectiveBackground(.white), .white)
    }

    func testPixelDimensionsMatchEngineFormulaAndCap() {
        let normal = ExportGraphicFormat.pixelDimensions(widthPt: 101, heightPt: 38, dpi: 600)
        XCTAssertEqual(normal?.width, 842)
        XCTAssertEqual(normal?.height, 317)
        XCTAssertEqual(normal?.actualDPI, 600)

        let huge = ExportGraphicFormat.pixelDimensions(widthPt: 4000, heightPt: 4000, dpi: 1200)
        XCTAssertNotNil(huge)
        if let huge {
            XCTAssertLessThanOrEqual(huge.width * huge.height, 32_000_000)
        }
        XCTAssertNil(ExportGraphicFormat.pixelDimensions(widthPt: 0, heightPt: 20, dpi: 600))
    }

    func testSettingsPersistenceAndRPCPayload() {
        let suite = "ExportGraphicTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }

        var settings = ExportGraphicSettings.load(from: defaults)
        XCTAssertEqual(settings.format, .pdf)
        XCTAssertEqual(settings.dpi, 600)
        XCTAssertEqual(settings.background, .transparent)
        XCTAssertEqual(settings.compactBounds, false)

        settings.format = .jpeg
        settings.dpi = 1200
        settings.background = .transparent
        settings.jpegQuality = 0.9
        settings.compactBounds = true
        settings.save(to: defaults)

        let reloaded = ExportGraphicSettings.load(from: defaults)
        XCTAssertEqual(reloaded, settings)

        let jpegPayload = reloaded.rpcPayload()
        XCTAssertEqual(jpegPayload["format"] as? String, "jpeg")
        XCTAssertEqual(jpegPayload["fileExtension"] as? String, "jpg")
        XCTAssertEqual(jpegPayload["background"] as? String, "white")
        XCTAssertEqual(jpegPayload["dpi"] as? Int, 1200)
        XCTAssertEqual(jpegPayload["quality"] as? Double, 0.9)
        XCTAssertEqual(jpegPayload["compactInline"] as? Bool, true)

        var epsSettings = reloaded
        epsSettings.format = .eps
        let epsPayload = epsSettings.rpcPayload()
        XCTAssertEqual(epsPayload["format"] as? String, "eps")
        XCTAssertEqual(epsPayload["background"] as? String, "transparent")
        XCTAssertNil(epsPayload["dpi"])
        XCTAssertNil(epsPayload["quality"])
    }

    @MainActor
    func testExportStateRejectsStalePreviewAndRecordsOutcome() {
        let state = ExportGraphicState()
        let first = state.beginPreview()
        let second = state.beginPreview()
        XCTAssertTrue(state.isLoadingPreview)

        // Stale response for `first` must be ignored.
        state.applyPreviewResult(requestID: first, result: ["ok": false, "error": "stale"])
        XCTAssertTrue(state.isLoadingPreview)
        XCTAssertNil(state.previewError)

        // Active response for `second` updates state.
        state.applyPreviewResult(requestID: second, result: ["ok": false, "error": "preview failed"])
        XCTAssertFalse(state.isLoadingPreview)
        XCTAssertEqual(state.previewError, "preview failed")

        state.beginExport()
        XCTAssertTrue(state.isExporting)
        state.finishExportCancelled()
        XCTAssertFalse(state.isExporting)
        XCTAssertNil(state.lastOutcome)

        state.beginExport()
        state.finishExport(result: [
            "ok": true,
            "data": ["path": "/tmp/Equation Lab.tiff", "format": "tiff", "bytes": 27096, "pixelWidth": 842, "pixelHeight": 317, "dpi": 600]
        ])
        XCTAssertFalse(state.isExporting)
        XCTAssertEqual(state.lastOutcome?.format, .tiff)
        XCTAssertEqual(state.lastOutcome?.bytes, 27096)
        XCTAssertEqual(state.lastOutcome?.dpi, 600)
    }
}
