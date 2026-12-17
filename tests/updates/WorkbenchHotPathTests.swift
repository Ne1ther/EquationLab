import Foundation
import AppKit
import WebKit
import Combine
import XCTest
@testable import EquationLab

@MainActor
final class WorkbenchHotPathTests: XCTestCase {
    func testWebKitNegotiatesVersionBeforeFirstStateMessage() async throws {
        let bridge = DesktopBridge()
        let configuration = WKWebViewConfiguration()
        let controller = configuration.userContentController
        controller.add(bridge, name: "native")
        defer { controller.removeScriptMessageHandler(forName: "native") }
        let web = WKWebView(frame: .zero, configuration: configuration)
        bridge.webView = web
        let received = expectation(description: "First script sees collection support")
        let subscription = bridge.sidebarStore.$snapshot.first { $0.objects.first?.latex == "x" }
            .sink { _ in received.fulfill() }
        defer { subscription.cancel() }
        web.loadHTMLString("""
            <script>
            const change = {generation:'doc',baseRevision:0,revision:1,reset:[{id:0,latex:'x'}]};
            webkit.messageHandlers.native.postMessage({action:'workbenchState',payload:{
                selected:0, valid:true, latex:String(window.equationLabWorkbenchVersion),
                collectionJSON:{objectsDelta:JSON.stringify(change)}
            }});
            </script>
            """, baseURL: nil)
        await fulfillment(of: [received], timeout: 8)
        XCTAssertEqual(bridge.state.latex, "2")
        XCTAssertEqual(bridge.state.selected, 0)
        XCTAssertTrue(bridge.state.valid)
    }

    func testEncodedCollectionsAndFavoritePatchesAreAtomic() throws {
        let bridge = DesktopBridge()
        let initial = #"[{"id":0,"latex":"a","image":"data:image/png;base64,AAAA"},{"id":1,"latex":"b"}]"#
        try bridge.applyWorkbenchStatePayload(["collectionJSON": [
            "favorites": initial,
            "objectsDelta": #"{"generation":"a","baseRevision":0,"revision":1,"reset":[{"id":99,"latex":"a"}]}"#,
            "templates": #"[{"id":"x","category":"X","hint":"hint","latex":"x","label":"x"}]"#,
            "fonts": #"[{"id":"font-4","label":"Greek","value":"Symbol","style":"0","options":[],"unit":"","units":[],"disabled":false}]"#
        ]])
        let original = bridge.state.favorites[0].resolvedImageCacheKey
        let update = #"{"baseRevision":0,"revision":1,"count":2,"upserts":[{"id":1,"latex":"b","image":"new"}]}"#
        try bridge.applyWorkbenchStatePayload(["collectionJSON": [
            "favoritesDelta": update,
            "objectsDelta": #"{"generation":"a","baseRevision":1,"revision":2,"upserts":[{"id":99,"latex":"c"}]}"#
        ]])
        XCTAssertEqual(bridge.templateShelfStore.snapshot.templates.first?.id, "x")
        XCTAssertEqual(bridge.inspectorStore.snapshot.fonts.first?.value, "Symbol")
        try bridge.applyWorkbenchStatePayload(["editorFieldsBusy": true, "busy": true])
        XCTAssertTrue(bridge.inspectorStore.snapshot.fonts[0].disabled)
        XCTAssertFalse(bridge.state.fonts[0].disabled)
        try bridge.applyWorkbenchStatePayload(["editorFieldsBusy": false, "busy": false])
        XCTAssertFalse(bridge.inspectorStore.snapshot.fonts[0].disabled)
        XCTAssertEqual(bridge.sidebarStore.snapshot.objects.first?.latex, "c")
        XCTAssertEqual(bridge.favoriteListStore.favorites[1].image, "new")
        XCTAssertTrue(original === bridge.favoriteListStore.favorites[0].resolvedImageCacheKey)
        for invalid in [
            #"{"baseRevision":2,"revision":3,"count":2,"upserts":[]}"#,
            #"{"baseRevision":1,"revision":2,"count":2,"upserts":[{"id":1,"latex":"different"}]}"#,
            #"{"baseRevision":1,"revision":2,"count":2,"upserts":[{"id":-1,"latex":"a"}]}"#
        ] {
            XCTAssertThrowsError(try bridge.applyWorkbenchStatePayload([
                "latex": "must not commit", "collectionJSON": ["favoritesDelta": invalid]
            ]))
            XCTAssertEqual(bridge.state.latex, "")
            XCTAssertEqual(bridge.state.favorites[1].image, "new")
        }
        try bridge.applyWorkbenchStatePayload(["favorites": [["id": 0, "latex": "a"], ["id": 1, "latex": "b"]]])
        try bridge.applyWorkbenchStatePayload(["collectionJSON": ["favoritesDelta": update]])
        XCTAssertEqual(bridge.state.favorites[1].image, "new")
        XCTAssertThrowsError(try bridge.applyWorkbenchStatePayload(["valid": 1]))
        XCTAssertThrowsError(try bridge.applyWorkbenchStatePayload(["selected": false]))
        try bridge.applyWorkbenchStatePayload(["selected": 0, "valid": true])
        XCTAssertEqual(bridge.state.selected, 0)
        XCTAssertTrue(bridge.state.valid)
    }

    func testLargeThumbnailIsDecodedAtDisplaySizeOnlyOnDemand() throws {
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 4096, pixelsHigh: 256,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        let data = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        let uri = "data:image/png;base64," + data.base64EncodedString()
        FormulaImageCache.shared.removeAllObjects()
        var state = WorkbenchState()
        try state.apply(["objects": [["id": 0, "image": uri] as [String: Any]]])
        XCTAssertNil(state.objects[0].cachedThumbnailPresentation)
        let thumbnail = try XCTUnwrap(state.objects[0].thumbnailPresentation)
        XCTAssertEqual(thumbnail.pixelSize, CGSize(width: 768, height: 48))
        XCTAssertEqual(state.objects[0].image, uri)
        XCTAssertEqual(FormulaImageCache.byteBudget, 16 * 1024 * 1024)
    }

    func testTypingRetainsDocumentStorageAndBatchedFreshness() throws {
        let bridge = DesktopBridge()
        let rows = (0..<2000).map { ["id": $0, "latex": "x_\($0)", "numberStatus": "snapshot"] as [String: Any] }
        try bridge.applyWorkbenchStatePayload(["objectsDelta": [
            "generation": "large", "baseRevision": 0, "revision": 1, "reset": rows
        ]])
        let original = bridge.state.objects
        let start = DispatchTime.now().uptimeNanoseconds
        for step in 0..<1000 {
            try bridge.applyWorkbenchStatePayload([
                "latex": "x_\(step)", "statusTitle": "Checking", "statusDetail": "",
                "valid": step.isMultiple(of: 2), "canExport": step.isMultiple(of: 2)
            ])
        }
        let typed = DispatchTime.now().uptimeNanoseconds
        original.withUnsafeBufferPointer { previous in
            bridge.state.objects.withUnsafeBufferPointer { XCTAssertEqual(previous.baseAddress, $0.baseAddress) }
        }
        XCTAssertEqual(bridge.state.latex, "x_999")
        XCTAssertFalse(bridge.editorActionStore.snapshot.valid)
        try bridge.applyWorkbenchStatePayload(["objectsDelta": [
            "generation": "large", "baseRevision": 1, "revision": 2,
            "numberFreshness": "loading", "upserts": [["id": 1999, "latex": "changed", "numberText": "(1)"]]
        ] as [String: Any]])
        let refreshed = DispatchTime.now().uptimeNanoseconds
        print("Workbench: 1000 typing frames \((typed - start) / 1000) us, 2000-row freshness \((refreshed - typed) / 1000) us")
        XCTAssertEqual(bridge.state.objects.last?.latex, "changed")
        XCTAssertEqual(bridge.state.objects.last?.numberStatus, "snapshot")
        XCTAssertEqual(bridge.state.objects.first?.numberStatus, "pending")
        XCTAssertFalse(bridge.state.hasStaleNumbers)
        XCTAssertEqual(original.first?.numberStatus, "snapshot")
    }
}
