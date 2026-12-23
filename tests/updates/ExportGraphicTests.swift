import XCTest
import WebKit
import AppKit
import Combine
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

    @MainActor
    func testExportPreflightFalseAndRejectedPromiseBothAllowRetry() async throws {
        let bridge = DesktopBridge()
        let state = bridge.exportGraphicState
        bridge.requestExportGraphic(["format": "png"])
        XCTAssertFalse(state.isExporting)
        XCTAssertNotNil(state.exportError)

        let web = WKWebView()
        bridge.webView = web
        for outcome in ["false", "Promise.reject(new Error('rejected'))"] {
            _ = try await web.evaluateJavaScript("window.workbenchAction = () => \(outcome); true")
            let finished = expectation(description: "Sheet released after \(outcome)")
            let subscription = state.$isExporting.dropFirst().first(where: { !$0 }).sink { _ in finished.fulfill() }
            bridge.requestExportGraphic(["format": "png"])
            XCTAssertTrue(state.isExporting)
            await fulfillment(of: [finished], timeout: 3)
            subscription.cancel()
            XCTAssertFalse(state.isExporting)
            XCTAssertNotNil(state.exportError)
            XCTAssertNil(state.lastOutcome)
        }
    }

    @MainActor
    func testOldImageAndSuccessNeverSurviveNewFailuresOrClosure() throws {
        let state = ExportGraphicState()
        let png = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 2, pixelsHigh: 1,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
            bytesPerRow: 0, bitsPerPixel: 0)?.representation(using: .png, properties: [:]))
        let preview: [String: Any] = ["ok": true, "data": ["width": 2.0, "height": 1.0, "png": png.base64EncodedString()]]
        state.applyPreviewResult(requestID: state.beginPreview(), result: preview)
        XCTAssertNotNil(state.previewImage)
        XCTAssertEqual(state.widthPt, 2)
        XCTAssertEqual(state.heightPt, 1)
        let next = state.beginPreview()
        XCTAssertNil(state.previewImage)
        XCTAssertNil(state.widthPt)
        XCTAssertNil(state.heightPt)
        state.applyPreviewResult(requestID: next, result: ["ok": false, "error": "bad formula"])
        state.applyPreviewResult(requestID: next, result: preview)
        XCTAssertNil(state.previewImage)
        XCTAssertEqual(state.previewError, "bad formula")
        let exported: [String: Any] = ["ok": true, "data": ["path": "/tmp/old.png"]]
        state.finishExport(requestID: state.beginExport(), result: exported)
        XCTAssertNotNil(state.lastOutcome)
        let current = state.beginExport()
        XCTAssertNil(state.lastOutcome)
        state.finishExport(requestID: current, result: ["ok": false, "error": "preflight"])
        XCTAssertEqual(state.exportError, "preflight")
        XCTAssertFalse(state.isExporting)
        let stale = state.beginExport()
        state.close()
        XCTAssertFalse(state.isExporting)
        let retry = state.beginExport()
        state.finishExport(requestID: stale, result: exported)
        XCTAssertTrue(state.isExporting)
        state.finishExport(requestID: retry, result: ["cancelled": true])
        XCTAssertFalse(state.isExporting)
        XCTAssertNil(state.exportError)
        XCTAssertNil(state.lastOutcome)
        let reply = DesktopBridge.graphicPreviewReply(preview)
        XCTAssertEqual(reply as? [String: Bool], ["ok": true])
        XCTAssertEqual(DesktopBridge.graphicPreviewReply(["ok": false, "error": "missing"])["error"] as? String, "missing")
    }
}
