import Combine
import WebKit
import XCTest
@testable import EquationLab

@MainActor
final class WordLiveUpdateTests: XCTestCase {
    private let first = String(repeating: "a", count: 64)
    private let next = String(repeating: "b", count: 64)

    private func editor() throws -> DesktopBridge {
        let bridge = DesktopBridge()
        _ = bridge.updateWordSessionState(["wordSession": true, "wordTicket": first])
        try bridge.applyWorkbenchStatePayload([
            "activeHost": "word", "wordDocumentIdentity": "doc", "selected": 0,
            "latex": "a", "valid": true, "canExport": true, "canUndo": true,
            "canUpdateWordKeepingEditor": true
        ])
        return bridge
    }

    private func finish(_ ticket: String, keepEditing: Bool) -> [String: Any] {
        ["wordSession": false, "wordSessionEnded": true,
         "endedWordTicket": ticket, "keepEditing": keepEditing]
    }

    func testKeepEditingConsumesEachTicketWithoutHandingOffFocusOrRevealingAReopen() throws {
        let bridge = try editor()
        XCTAssertTrue(bridge.shouldRevealWordDelivery(first, accepted: true))
        XCTAssertFalse(bridge.updateWordSessionState(finish(first, keepEditing: true)))
        XCTAssertNil(bridge.wordTicket)
        XCTAssertFalse(bridge.wordSessionActive)
        XCTAssertTrue(bridge.editorActionStore.snapshot.canUpdateWordKeepingEditor)
        XCTAssertTrue(bridge.menuAvailability.snapshot.undo)
        XCTAssertFalse(bridge.updateWordSessionState([
            "wordSession": true, "wordTicket": next, "keepEditing": true
        ]))
        XCTAssertFalse(bridge.shouldRevealWordDelivery(next, accepted: true))
        // Repeated sidebar state and a late end of the old ticket cannot
        // convert the silent binding into a window activation.
        _ = bridge.updateWordSessionState(["wordSession": true, "wordTicket": next])
        XCTAssertFalse(bridge.updateWordSessionState(finish(first, keepEditing: true)))
        XCTAssertEqual(bridge.wordTicket, next)
        XCTAssertFalse(bridge.shouldRevealWordDelivery(next, accepted: true))
        XCTAssertTrue(bridge.updateWordSessionState(finish(next, keepEditing: false)))
        XCTAssertNil(bridge.wordTicket)
    }

    func testBackgroundDeliveryBeforeActiveStateDoesNotRevealAndUnrelatedOpenStillDoes() throws {
        for bound in [true, false] {
            let bridge = DesktopBridge()
            _ = bridge.updateWordSessionState([
                "wordSession": false, "wordDocumentRequestPending": true, "keepEditing": true
            ])
            let request = bound ? "?request=\(first)" : ""
            bridge.openWordURL(try XCTUnwrap(URL(string: "equationlab://word-edit/\(next)\(request)")))
            XCTAssertEqual(bridge.beginWordTicketDelivery()?.ticket, next)
            bridge.finishWordTicketDelivery(next)
            _ = bridge.updateWordSessionState(["wordSession": true, "wordTicket": next, "wordDocumentRequestPending": false])
            XCTAssertEqual(bridge.shouldRevealWordDelivery(next, accepted: true), !bound)
        }
    }

    func testSaveAndFinishAreDistinctInWebKitEvenWithoutActiveTicket() async throws {
        let bridge = try editor()
        let web = WKWebView()
        bridge.webView = web
        _ = try await web.evaluateJavaScript("""
            window.calls = [];
            window.nativeUpdateWordKeepingEditor = () => calls.push('continue');
            window.nativeCommitWordSession = () => calls.push('finish');
            window.nativeUndoLastWordUpdate = () => calls.push('rollback');
            window.nativeExport = () => calls.push('export');
            window.workbenchAction = (_, payload) => calls.push(payload.id);
            true
            """)
        XCTAssertEqual(bridge.saveCommandLabel, "更新到 Word（继续编辑）")
        try bridge.applyWorkbenchStatePayload(["valid": false, "canExport": false])
        bridge.runWorkbenchCommand("save")
        XCTAssertFalse(bridge.canRunWorkbenchCommand("word-commit"))
        try bridge.applyWorkbenchStatePayload(["valid": true, "canExport": true])
        _ = bridge.updateWordSessionState(finish(first, keepEditing: true))
        try bridge.applyWorkbenchStatePayload(["canUndoWordUpdate": true, "wordSyncState": "synced"])
        bridge.runWorkbenchCommand("save")
        bridge.runWorkbenchCommand("undo-word-update")
        bridge.runWorkbenchCommand("word-commit")
        XCTAssertNil(bridge.wordTicket)
        XCTAssertTrue(bridge.menuAvailability.snapshot.undo)

        // Existing non-Word and insertion save routes keep their original behavior.
        bridge.wordSessionActive = true
        bridge.wordSessionIsInsertion = true
        XCTAssertEqual(bridge.saveCommandLabel, "完成并插入")
        XCTAssertFalse(bridge.canRunWorkbenchCommand("undo-word-update"))
        bridge.runWorkbenchCommand("save")
        bridge.wordSessionIsInsertion = false
        bridge.activeNativeHost = "powerpoint"
        XCTAssertFalse(bridge.canRunWorkbenchCommand("undo-word-update"))
        bridge.runWorkbenchCommand("save")
        bridge.wordSessionActive = false
        try bridge.applyWorkbenchStatePayload(["activeHost": "standalone", "canSaveEdit": true])
        bridge.runWorkbenchCommand("save")
        try bridge.applyWorkbenchStatePayload(["canSaveEdit": false])
        bridge.runWorkbenchCommand("save")
        let calls = try await web.evaluateJavaScript("window.calls")
        XCTAssertEqual(calls as? [String], ["continue", "continue", "rollback", "finish",
                                            "finish", "finish", "save-edit", "export"])
    }

    func testUnconfirmedAndPendingWritesBlockConflictingActionsAndPreserveCanvasUndo() async throws {
        let bridge = try editor()
        _ = bridge.updateWordSessionState(finish(first, keepEditing: true))
        try bridge.applyWorkbenchStatePayload(["canUndoWordUpdate": true, "wordLiveUpdating": true,
                                               "wordSyncState": "syncing"])
        XCTAssertTrue(bridge.hasWordSessionOrRequest)
        XCTAssertFalse(bridge.state.busy)
        XCTAssertTrue(bridge.menuAvailability.snapshot.undo)
        XCTAssertTrue(bridge.canRunWorkbenchCommand("save"))
        for id in ["new", "open", "undo-word-update", "word-commit"] {
            XCTAssertFalse(bridge.canRunWorkbenchCommand(id), id)
        }
        let closed: Bool = await withCheckedContinuation { continuation in
            bridge.prepareWindowClose { continuation.resume(returning: $0) }
        }
        XCTAssertFalse(closed)
        try bridge.applyWorkbenchStatePayload(["wordLiveUpdating": false, "wordSyncState": "paused",
                                               "wordOutcomeUnknown": true])
        for id in ["new", "save", "undo-word-update", "word-commit"] {
            XCTAssertFalse(bridge.canRunWorkbenchCommand(id), id)
        }
        XCTAssertEqual(bridge.state.latex, "a")
        XCTAssertTrue(bridge.menuAvailability.snapshot.undo)
    }

    func testWordAutoSyncRequiresExplicitOptInAndSendsABooleanToWebKit() async throws {
        let name = "WordLiveUpdateTests." + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        XCTAssertFalse(DesktopBridge.defaultWordAutoSyncEnabled(from: defaults))
        XCTAssertFalse(DesktopBridge.defaultDraftPromptsEnabled(from: defaults))
        defaults.set(1, forKey: DesktopBridge.wordAutoSyncEnabledDefaultsKey)
        XCTAssertFalse(DesktopBridge.defaultWordAutoSyncEnabled(from: defaults))
        let bridge = DesktopBridge()
        let web = WKWebView()
        bridge.webView = web
        _ = try await web.evaluateJavaScript("""
            window.flags = [];
            window.nativeSetWordAutoSync = enabled => flags.push(typeof enabled + '-' + enabled);
            true
            """)
        bridge.setWordAutoSyncEnabled(true, in: defaults)
        XCTAssertTrue(DesktopBridge.defaultWordAutoSyncEnabled(from: defaults))
        XCTAssertTrue(bridge.inspectorStore.snapshot.wordAutoSyncEnabled)
        bridge.syncWordAutoSync()
        bridge.setWordAutoSyncEnabled(false, in: defaults)
        XCTAssertFalse(DesktopBridge.defaultWordAutoSyncEnabled(from: defaults))
        XCTAssertFalse(bridge.inspectorStore.snapshot.wordAutoSyncEnabled)
        XCTAssertNil(defaults.object(forKey: DesktopBridge.draftPromptsEnabledDefaultsKey))
        let flags = try await web.evaluateJavaScript("window.flags")
        XCTAssertEqual(flags as? [String], ["boolean-true", "boolean-true", "boolean-false"])
    }

    func testSyncBadgeAndTypingAvoidBroadRepaints() throws {
        let bridge = try editor()
        var broadChanges = 0
        let subscriptions = [
            bridge.objectWillChange.sink { _ in broadChanges += 1 },
            bridge.sidebarStore.objectWillChange.sink { _ in broadChanges += 1 },
            bridge.inspectorStore.objectWillChange.sink { _ in broadChanges += 1 },
            bridge.templateShelfStore.objectWillChange.sink { _ in broadChanges += 1 }
        ]
        defer { subscriptions.forEach { $0.cancel() } }
        try bridge.applyWorkbenchStatePayload(["wordSyncState": "syncing", "wordLiveUpdating": true])
        for index in 0..<32 { try bridge.applyWorkbenchStatePayload(["latex": "x_\(index)"]) }
        try bridge.applyWorkbenchStatePayload(["wordSyncState": "synced", "wordLiveUpdating": false,
                                               "canUndoWordUpdate": true])
        XCTAssertEqual(bridge.statusStore.snapshot.wordSyncState, .synced)
        XCTAssertEqual(broadChanges, 0)
        XCTAssertThrowsError(try bridge.applyWorkbenchStatePayload(["wordSyncState": "invalid", "canUndoWordUpdate": false]))
        XCTAssertTrue(bridge.editorActionStore.snapshot.canUndoWordUpdate)
        XCTAssertNil(WordSyncState.badgeAnimation(reduceMotion: true))
        XCTAssertNotNil(WordSyncState.badgeAnimation(reduceMotion: false))
        XCTAssertNil(WordSyncState.idle.label(automatic: true))
        XCTAssertEqual(WordSyncState.syncing.label(automatic: true), "自动同步中…")
        XCTAssertEqual(WordSyncState.syncing.label(automatic: false), "同步中…")
        XCTAssertEqual(InterfaceLanguage.english.text("已同步"), "Synced")
        XCTAssertEqual(InterfaceLanguage.english.text("撤销上次更新"), "Undo Last Update")
    }
}
