import Combine
import WebKit
import XCTest
@testable import EquationLab

@MainActor
final class WorkbenchFrameDeliveryTests: XCTestCase {
    private var reset: [String: Any] {
        ["latex": "first", "collectionJSON": [
            "objectsDelta": #"{"generation":"doc","baseRevision":0,"revision":1,"reset":[{"id":0,"latex":"x"}]}"#
        ]]
    }

    func testQueuedResetDeltaAndTypingCommitInWireOrder() async {
        let bridge = DesktopBridge()
        let finished = expectation(description: "editor update after the list")
        var rows = [String]()
        let list = bridge.sidebarStore.$snapshot.dropFirst().sink { snapshot in
            XCTAssertTrue(Thread.isMainThread)
            rows.append(snapshot.objects.first?.latex ?? "blank")
        }
        let update = bridge.editorActionStore.$snapshot.first { $0.canExport }.sink { _ in finished.fulfill() }
        defer { list.cancel(); update.cancel() }
        bridge.receiveWorkbenchState(reset)
        bridge.receiveWorkbenchState(["collectionJSON": [
            "objectsDelta": #"{"generation":"doc","baseRevision":1,"revision":2,"upserts":[{"id":0,"latex":"y"}]}"#
        ]])
        bridge.receiveWorkbenchState(["latex": "last", "canExport": true])
        XCTAssertTrue(bridge.state.objects.isEmpty, "decoding should not block the caller")
        await fulfillment(of: [finished], timeout: 5)
        XCTAssertEqual(rows, ["x", "y"])
        XCTAssertEqual(bridge.state.latex, "last")
    }

    func testAnOldViewCannotPublishIntoAReplacementEditor() async {
        let bridge = DesktopBridge()
        let view = WKWebView()
        bridge.webView = view
        bridge.receiveWorkbenchState(reset)
        bridge.webView = nil
        let finished = expectation(description: "new editor")
        let update = bridge.editorActionStore.$snapshot.first { $0.valid }.sink { _ in finished.fulfill() }
        defer { update.cancel() }
        bridge.receiveWorkbenchState(["latex": "new", "valid": true])
        await fulfillment(of: [finished], timeout: 5)
        XCTAssertEqual(bridge.state.latex, "new")
        XCTAssertTrue(bridge.state.objects.isEmpty)
    }

    func testTypingFastPathStillChecksTypesAndAppliesAllFieldsAtomically() throws {
        let bridge = DesktopBridge()
        try bridge.applyWorkbenchStatePayload(["latex": "q", "valid": true, "canExport": true])
        XCTAssertThrowsError(try bridge.applyWorkbenchStatePayload(["latex": "bad", "valid": NSNumber(value: 0)]))
        XCTAssertThrowsError(try bridge.applyWorkbenchStatePayload(["latex": NSNull(), "canExport": false]))
        XCTAssertEqual(bridge.state.latex, "q")
        XCTAssertTrue(bridge.state.valid)
        XCTAssertTrue(bridge.state.canExport)
        try bridge.applyWorkbenchStatePayload(["latex": "r", "valid": false, "statusWarning": true,
                                               "currentEquationFavorited": true, "canToggleFavorite": true])
        XCTAssertEqual(bridge.state.latex, "r")
        XCTAssertFalse(bridge.state.valid)
        XCTAssertTrue(bridge.state.statusWarning)
        XCTAssertTrue(bridge.favoriteToggleStore.snapshot.currentEquationFavorited)
    }
}
