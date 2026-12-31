import AppKit
import WebKit
import XCTest
@testable import EquationLab

@MainActor
final class EditorCompositingTests: XCTestCase, WKNavigationDelegate {
    private let loaded = XCTestExpectation(description: "Canvas HTML loaded")

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded.fulfill()
    }

    private func expectedSurface(_ appearance: NSAppearance) throws -> String {
        var surface: NSColor?
        appearance.performAsCurrentDrawingAppearance {
            surface = NSColor.windowBackgroundColor.usingColorSpace(.sRGB)
        }
        return try cssColor(XCTUnwrap(surface))
    }

    private func cssColor(_ color: NSColor) throws -> String {
        let rgb = try XCTUnwrap(color.usingColorSpace(.sRGB))
        XCTAssertEqual(rgb.alphaComponent, 1)
        let channels = [rgb.redComponent, rgb.greenComponent, rgb.blueComponent]
            .map { String(Int(($0 * 255).rounded())) }.joined(separator: ", ")
        return "rgb(\(channels))"
    }

    func testOpaqueCanvasMatchesAppKitBeforePageScriptsAndAfterThemeChanges() async throws {
        let dark = try XCTUnwrap(NSAppearance(named: .darkAqua))
        let light = try XCTUnwrap(NSAppearance(named: .aqua))
        let web = EquationWKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: WKWebViewConfiguration())
        web.prepareSurface(appearance: dark)
        web.navigationDelegate = self
        XCTAssertTrue(web.isOpaque)
        XCTAssertEqual(try cssColor(web.underPageBackgroundColor), try expectedSurface(dark))
        let desktop = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("desktop")
        let css = try ["style.css", "native.css"].map {
            try String(contentsOf: desktop.appendingPathComponent($0), encoding: .utf8)
        }.joined(separator: "\n")
        web.loadHTMLString("""
            <!doctype html><style>\(css)</style>
            <script>window.firstSurface = getComputedStyle(document.documentElement).backgroundColor;</script>
            <body class="native-layout"><script>
            window.surfaces = () => [document.documentElement, document.body].map(e => getComputedStyle(e).backgroundColor);
            </script></body>
            """, baseURL: nil)
        await fulfillment(of: [loaded], timeout: 10)
        let first = try await web.evaluateJavaScript("window.firstSurface")
        XCTAssertEqual(first as? String, try expectedSurface(dark))
        for appearance in [dark, light, dark] {
            web.appearance = appearance
            web.syncAppearance(override: appearance)
            let values = try await web.evaluateJavaScript("window.surfaces()")
            let expected = try expectedSurface(appearance)
            XCTAssertEqual(try cssColor(web.underPageBackgroundColor), expected)
            XCTAssertEqual(values as? [String], [expected, expected])
            XCTAssertTrue(web.isOpaque)
        }
    }

    func testRetainedHiddenEditorStopsCaretOnceUntilAnotherNavigation() async throws {
        let web = EquationWKWebView(frame: .zero, configuration: WKWebViewConfiguration())
        _ = try await web.evaluateJavaScript("""
            window.activity = [];
            window.nativeSetEditorActive = active => window.activity.push(active);
            true
            """)
        web.syncCaretActivity(force: true)
        web.markHidden()
        web.refreshAfterReveal()
        let changes = try await web.evaluateJavaScript("window.activity")
        XCTAssertEqual(changes as? [Bool], [false])
        web.syncCaretActivity(force: true)
        let replayed = try await web.evaluateJavaScript("window.activity")
        XCTAssertEqual(replayed as? [Bool], [false, false])
    }
}
