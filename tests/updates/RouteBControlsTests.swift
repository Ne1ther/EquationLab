import AppKit
import WebKit
import XCTest
@testable import EquationLab

@MainActor
final class InspectorAndPluginTests: XCTestCase {
    func testColorPickerCommitsOnlyLastColorEvenWhenReturningToOriginal() async {
        let dragPaused = expectation(description: "Mouse is still down")
        dragPaused.assertForOverFulfill = false
        let committed = expectation(description: "Last selection received")
        var dragging = true
        let colors = SelectionColorCommitter {
            if dragging { dragPaused.fulfill() }
            return dragging
        }
        let original = "#123456"
        var sent = [String]()
        let send: @MainActor (String) -> Void = { sent.append($0); committed.fulfill() }
        colors.select(original, commit: send)
        for i in 1...64 {
            colors.select(String(format: "#ab89%02x", i), commit: send)
        }
        await fulfillment(of: [dragPaused], timeout: 2)
        XCTAssertTrue(sent.isEmpty)
        colors.select(original, commit: send)
        colors.select(original, commit: send)
        XCTAssertEqual(colors.pendingSelectionColor, original)
        dragging = false
        await fulfillment(of: [committed], timeout: 2)
        XCTAssertEqual(sent, [original])
        XCTAssertNil(colors.pendingSelectionColor)
    }

    func testColorPickerIgnoresStaleEchoAndCancelsBeforeNewSelection() async {
        let colors = SelectionColorCommitter(isDragging: { false })
        let first = expectation(description: "First commit sent")
        let second = expectation(description: "Original color restored")
        var sent = [String]()
        colors.select("#222222") { sent.append($0); first.fulfill() }
        await fulfillment(of: [first], timeout: 2)
        // WebKit still reports the original #111111 at this point.
        colors.select("#111111") { sent.append($0); second.fulfill() }
        await fulfillment(of: [second], timeout: 2)
        XCTAssertEqual(sent, ["#222222", "#111111"])
        colors.select("#333333") { _ in XCTFail("Color applied to another selection") }
        colors.cancel()
        XCTAssertNil(colors.pendingSelectionColor)
    }

    func testPowerPointDirectoryGrantChecksOnlyPowerPointAndPreservesWordState() {
        let bridge = DesktopBridge()
        var verified: [String] = []
        bridge.wordPluginVerifyOverride = { _ in verified.append("word") }
        bridge.powerPointPluginVerifyOverride = { show in
            XCTAssertTrue(show)
            verified.append("powerpoint")
        }
        bridge.updatePowerPointOfficeAccess(from: ["ok": false, "error": ["code": "PPT_STARTUP_ACCESS_DENIED"]])
        XCTAssertTrue(bridge.powerPointOfficeAccessRequired)
        XCTAssertFalse(bridge.wordOfficeAccessRequired)
        bridge.wordOfficeAccessRequired = true
        bridge.didGrantOfficeAccess(for: .powerpoint)
        XCTAssertEqual(verified, ["powerpoint"])
        XCTAssertFalse(bridge.powerPointOfficeAccessRequired)
        XCTAssertTrue(bridge.wordOfficeAccessRequired)
        bridge.updatePowerPointOfficeAccess(from: ["ok": false, "error": ["code": "EPERM"]])
        bridge.didGrantOfficeAccess(for: .word)
        XCTAssertEqual(verified, ["powerpoint", "word"])
        XCTAssertTrue(bridge.powerPointOfficeAccessRequired)
        XCTAssertFalse(bridge.wordOfficeAccessRequired)
        bridge.updatePowerPointOfficeAccess(from: ["ok": true])
        XCTAssertFalse(bridge.powerPointOfficeAccessRequired)
    }

    func testOnlyInspectorFieldsOwnInspectorFocus() throws {
        _ = NSApplication.shared
        let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 900, height: 600),
                              styleMask: .borderless, backing: .buffered, defer: true)
        let root = try XCTUnwrap(window.contentView)
        let anchor = NSView(frame: CGRect(x: 600, y: 0, width: 300, height: 600))
        let field = NSTextView(frame: CGRect(x: 622, y: 500, width: 200, height: 22))
        field.isFieldEditor = true
        root.addSubview(anchor)
        root.addSubview(field)
        let bridge = DesktopBridge()
        bridge.editorWindow = window
        bridge.inspectorFocusAnchor = anchor
        XCTAssertTrue(window.makeFirstResponder(field))
        XCTAssertTrue(InspectorFieldFocus.owns(field, anchor: anchor))
        bridge.toggleInspector()
        XCTAssertFalse(bridge.showInspector)
        XCTAssertFalse(window.firstResponder === field)
        bridge.toggleInspector()
        field.setFrameOrigin(CGPoint(x: 15, y: 510))
        XCTAssertTrue(window.makeFirstResponder(field))
        XCTAssertFalse(InspectorFieldFocus.owns(field, anchor: anchor), "Keep sidebar search focused")
        bridge.toggleInspector()
        XCTAssertTrue(window.firstResponder === field)
        XCTAssertFalse(InspectorFieldFocus.owns(root, anchor: anchor))
    }

    func testASelectionCanRejectFontChangesButStillAllowColorAndWrapping() async throws {
        let bridge = DesktopBridge()
        let web = WKWebView()
        bridge.webView = web
        _ = try await web.evaluateJavaScript("""
            window.actions = [];
            window.workbenchAction = name => { actions.push(name); return true; };
            true;
            """)
        try bridge.applyWorkbenchStatePayload([
            "hasSelection": true, "selectionRevision": 7, "canStyleFont": false,
            "canStyleColor": true, "canWrapSelection": true
        ])
        let snapshot = bridge.selectionStyleStore.snapshot
        XCTAssertFalse(snapshot.canStyleFont)
        XCTAssertTrue(snapshot.canStyleColor)
        XCTAssertTrue(snapshot.canWrapSelection)
        XCTAssertEqual(snapshot.selectionRevision, 7)
        bridge.applySelectionStyle(.mathbf)
        bridge.applySelectionFont(family: "Helvetica", bits: 1)
        bridge.applySelectionSlot(.variable)
        bridge.applySelectionColor("#123456")
        bridge.wrapSelection(.boxed)
        try bridge.applyWorkbenchStatePayload(["canStyleColor": false, "canWrapSelection": false])
        bridge.applySelectionColor(nil)
        bridge.wrapSelection(.cancel)
        let commands = try await web.evaluateJavaScript("window.actions")
        XCTAssertEqual(commands as? [String], ["applySelectionColor", "wrapSelection"])
    }

    func testHorizontalStripDoesNotPublishIntermediateMiddleOffsets() {
        func indicators(_ offset: CGFloat, _ width: CGFloat = 500) -> HorizontalStripIndicators {
            HorizontalStripIndicators(content: CGRect(x: -offset, y: 0, width: 2000, height: 50),
                                      availableWidth: width)
        }
        let middle = indicators(50)
        XCTAssertTrue(middle.overflow)
        for step in 101...3000 {
            XCTAssertEqual(indicators(CGFloat(step) / 2), middle)
        }
        XCTAssertEqual(indicators(0).edgeFade.leadingWidth, 0)
        XCTAssertEqual(indicators(1558).edgeFade.trailingWidth, 0)
        XCTAssertFalse(indicators(50, 2100).overflow)
    }
}
