import Combine
import SwiftUI
import XCTest
@testable import EquationLab

@MainActor
final class WorkspaceInteractionTests: XCTestCase {
    func testWordRequestKeepsRecheckingThroughFirstFrameWithoutPublishing() throws {
        let bridge = DesktopBridge()
        let ticket = String(repeating: "a", count: 64)
        let requestID = String(repeating: "b", count: 64)
        _ = bridge.updateWordSessionState(["wordDocumentRequestPending": true])
        XCTAssertEqual(bridge.wordWorkspaceSyncOperation(editorIsFrontmost: false), "nativeRecheckWordAutoFollow")
        bridge.openWordURL(URL(string: "equationlab://word-edit/\(ticket)?request=\(requestID)")!)
        // A sidebar acknowledgement can clear pending before WebKit returns.
        _ = bridge.updateWordSessionState(["wordDocumentRequestPending": false])
        XCTAssertEqual(bridge.wordWorkspaceSyncOperation(editorIsFrontmost: true), "nativeRecheckWordAutoFollow")

        var updates = 0
        let observers = [
            bridge.objectWillChange.sink { _ in updates += 1 },
            bridge.sidebarStore.objectWillChange.sink { _ in updates += 1 },
            bridge.inspectorStore.objectWillChange.sink { _ in updates += 1 },
            bridge.templateShelfStore.objectWillChange.sink { _ in updates += 1 }
        ]
        defer { observers.forEach { $0.cancel() } }
        let delivery = try XCTUnwrap(bridge.beginWordTicketDelivery())
        XCTAssertEqual(delivery.ticket, ticket)
        XCTAssertEqual(delivery.requestID, requestID)
        for frontmost in [false, true] {
            XCTAssertEqual(bridge.wordWorkspaceSyncOperation(editorIsFrontmost: frontmost), "nativeRecheckWordAutoFollow")
            XCTAssertNotNil(bridge.workspacePollInterval(editorIsFrontmost: frontmost, windowVisible: false, windowMiniaturized: true))
        }
        bridge.finishWordTicketDelivery(ticket)
        XCTAssertEqual(updates, 0)
        XCTAssertFalse(bridge.hasWordSessionOrRequest)
        XCTAssertNil(bridge.workspacePollInterval(editorIsFrontmost: false, windowVisible: false, windowMiniaturized: true))
        XCTAssertEqual(bridge.wordWorkspaceSyncOperation(editorIsFrontmost: true), "nativeSyncWordWorkspace")
    }

    func testEndingOldDeliveryDoesNotStopRecheckingItsReplacement() throws {
        let bridge = DesktopBridge()
        let first = String(repeating: "a", count: 64)
        let second = String(repeating: "b", count: 64)
        let requestID = String(repeating: "c", count: 64)
        bridge.openWordURL(URL(string: "equationlab://word-edit/\(first)")!)
        XCTAssertEqual(try XCTUnwrap(bridge.beginWordTicketDelivery()).ticket, first)
        XCTAssertNil(bridge.wordWorkspaceSyncOperation(editorIsFrontmost: true))
        bridge.openWordURL(URL(string: "equationlab://word-edit/\(second)?request=\(requestID)")!)
        XCTAssertEqual(bridge.wordWorkspaceSyncOperation(editorIsFrontmost: true), "nativeRecheckWordAutoFollow")
        _ = bridge.updateWordSessionState(["wordSession": false, "wordSessionEnded": true, "endedWordTicket": first])
        bridge.finishWordTicketDelivery(first)
        XCTAssertEqual(try XCTUnwrap(bridge.beginWordTicketDelivery()).requestID, requestID)
        XCTAssertEqual(bridge.wordWorkspaceSyncOperation(editorIsFrontmost: false), "nativeRecheckWordAutoFollow")
        bridge.finishWordTicketDelivery(second)
        XCTAssertEqual(bridge.wordWorkspaceSyncOperation(editorIsFrontmost: false), "nativeRefreshWordDocumentList")
    }

    func testPendingWordOpenOnlyRechecksTheForegroundEvenWithATicketWaiting() {
        let bridge = DesktopBridge()
        let ticket = String(repeating: "a", count: 64)
        bridge.openWordURL(URL(string: "equationlab://word-edit/" + ticket)!)
        XCTAssertNil(bridge.wordWorkspaceSyncOperation(editorIsFrontmost: true))
        _ = bridge.updateWordSessionState(["wordSession": false, "wordDocumentRequestPending": true])
        for frontmost in [false, true] {
            XCTAssertEqual(bridge.wordWorkspaceSyncOperation(editorIsFrontmost: frontmost), "nativeRecheckWordAutoFollow")
        }
        _ = bridge.updateWordSessionState(["wordSession": false, "wordDocumentRequestPending": false])
        XCTAssertNil(bridge.wordWorkspaceSyncOperation(editorIsFrontmost: false))
        _ = bridge.updateWordSessionState(["wordSession": false, "wordSessionEnded": true, "endedWordTicket": ticket])
        XCTAssertEqual(bridge.wordWorkspaceSyncOperation(editorIsFrontmost: true), "nativeSyncWordWorkspace")
        XCTAssertEqual(bridge.wordWorkspaceSyncOperation(editorIsFrontmost: false), "nativeRefreshWordDocumentList")
    }

    func testFileCopyAndSingleOwnerNeverDisableTheCachedWordChoice() throws {
        let bridge = DesktopBridge()
        try bridge.applyWorkbenchStatePayload(["activeHost": "word", "wordDocumentIdentity": "word:A"])
        XCTAssertTrue(bridge.sidebarStore.snapshot.isCurrentWordDocument("word:A"))
        try bridge.applyWorkbenchStatePayload(["fileCopyGeneration": 2, "documentPath": "/B.docx"])
        XCTAssertFalse(bridge.sidebarStore.snapshot.isCurrentWordDocument("word:A"))
        XCTAssertFalse(bridge.sidebarStore.snapshot.canRevealWordFormula)
        try bridge.applyWorkbenchStatePayload(["fileCopyGeneration": NSNull(), "wordDocumentContextMissing": true])
        XCTAssertFalse(bridge.sidebarStore.snapshot.isCurrentWordDocument("word:A"))
        try bridge.applyWorkbenchStatePayload(["wordDocumentContextMissing": false])
        XCTAssertTrue(bridge.sidebarStore.snapshot.isCurrentWordDocument("word:A"))
        XCTAssertFalse(bridge.sidebarStore.snapshot.isCurrentWordDocument("word:B"))
    }

    func testSnapshotSourceDeltaReachesOnlySidebarAndClearsOnExit() throws {
        let bridge = DesktopBridge()
        try bridge.applyWorkbenchStatePayload(["activeHost": "powerpoint", "powerPointSnapshotRevision": 7])
        var sidebar = 0, inspector = 0, shelf = 0
        let observers = [
            bridge.sidebarStore.objectWillChange.sink { _ in sidebar += 1 },
            bridge.inspectorStore.objectWillChange.sink { _ in inspector += 1 },
            bridge.templateShelfStore.objectWillChange.sink { _ in shelf += 1 }
        ]
        defer { observers.forEach { $0.cancel() } }
        try bridge.applyWorkbenchStatePayload(["powerPointSnapshotSource": "disk-fallback"])
        XCTAssertEqual(bridge.sidebarStore.snapshot.powerPointSnapshotSource, "disk-fallback")
        try bridge.applyWorkbenchStatePayload(["powerPointSnapshotSource": "live-capture"])
        XCTAssertEqual(bridge.sidebarStore.snapshot.powerPointSnapshotSource, "live-capture")
        try bridge.applyWorkbenchStatePayload(["powerPointSnapshotSource": NSNull()])
        XCTAssertNil(bridge.sidebarStore.snapshot.powerPointSnapshotSource)
        try bridge.applyWorkbenchStatePayload(["powerPointRefreshFailed": true])
        XCTAssertTrue(bridge.sidebarStore.snapshot.powerPointRefreshFailed)
        try bridge.applyWorkbenchStatePayload(["powerPointRefreshFailed": true])
        XCTAssertEqual(sidebar, 4)
        try bridge.applyWorkbenchStatePayload(["powerPointRefreshFailed": false])
        XCTAssertFalse(bridge.sidebarStore.snapshot.powerPointRefreshFailed)
        XCTAssertEqual(sidebar, 5)
        XCTAssertEqual(inspector, 0)
        XCTAssertEqual(shelf, 0)
    }

    func testSharedFavoriteTitleFieldMatchesStorageCodePointLimit() {
        let prefix = String(repeating: "甲", count: 127)
        XCTAssertEqual(FavoriteTitleField.normalized(" \u{feff}" + prefix + "🧪tail "), prefix + "🧪")
        XCTAssertEqual(FavoriteTitleField.normalized(prefix + " tail"), prefix)
        XCTAssertEqual(FavoriteTitleField.normalized("  \n\t\u{3000}"), "")
        XCTAssertEqual(FavoriteTitleField.normalized(String(repeating: "🌙", count: 129)), String(repeating: "🌙", count: 128))
        XCTAssertEqual(FavoriteTitleField.normalized("  A   B  "), "A   B")
    }

    func testFavoriteTitleIsSearchableAndUpdatesBothIsolatedStores() throws {
        let bridge = DesktopBridge()
        let original: [String: Any] = ["id": 0, "label": "收藏 1", "latex": #"E=mc^2"#]
        try bridge.applyWorkbenchStatePayload(["favorites": [original]])
        let before = try XCTUnwrap(bridge.favoriteListStore.favorites.first)
        XCTAssertNil(before.title)
        var renamed = original
        renamed["title"] = "Energy 质能方程"
        try bridge.applyWorkbenchStatePayload(["favorites": [renamed]])
        let item = try XCTUnwrap(bridge.sidebarStore.snapshot.favorites.first)
        XCTAssertNotEqual(item, before)
        XCTAssertEqual(item, bridge.favoriteListStore.favorites.first)
        XCTAssertTrue(item.matchesSearch("energy 质能 mc^2"))
        XCTAssertFalse(item.matchesSearch("energy velocity"))
        try bridge.applyWorkbenchStatePayload(["favorites": []])
        XCTAssertTrue(bridge.sidebarStore.snapshot.favorites.isEmpty)
        XCTAssertTrue(bridge.favoriteListStore.favorites.isEmpty)
    }

    func testFavoriteToggleUsesLocalizedActionAndConfirmsOnlySuccessfulAdds() throws {
        let bridge = DesktopBridge()
        let row: [String: Any] = ["id": 0, "label": "收藏 1", "latex": "x"]
        var star: FavoriteToggleRenderSnapshot { bridge.favoriteToggleStore.snapshot }
        XCTAssertFalse(star.canToggleFavorite)
        try bridge.applyWorkbenchStatePayload(["latex": "\u{3000}x \n", "currentEquationFavorited": false, "canToggleFavorite": true])
        XCTAssertTrue(star.canToggleFavorite)
        let payload = star.payload(for: bridge.state.latex)
        XCTAssertEqual(payload["expectedLatex"] as? String, "x")
        XCTAssertEqual(payload["expectedFavorited"] as? Bool, false)
        XCTAssertEqual(star.favoriteActionTitle, "收藏当前公式")
        XCTAssertEqual(InterfaceLanguage.english.text(star.favoriteActionTitle), "Save current equation")
        bridge.toggleCurrentFavorite(star)
        try bridge.applyWorkbenchStatePayload([
            "favorites": [row], "currentEquationFavorited": true, "message": "Saved current equation to favorites"
        ])
        XCTAssertTrue(star.currentEquationFavorited)
        XCTAssertEqual(star.payload(for: bridge.state.latex)["expectedFavorited"] as? Bool, true)
        XCTAssertEqual(star.favoriteActionTitle, "取消收藏当前公式")
        XCTAssertEqual(InterfaceLanguage.english.text(star.favoriteActionTitle), "Remove from favorites")
        XCTAssertEqual(star.favoriteSuccessCount, 1)
        bridge.toggleCurrentFavorite(star)
        try bridge.applyWorkbenchStatePayload([
            "favorites": [], "currentEquationFavorited": false, "message": "Removed current equation from favorites"
        ])
        XCTAssertFalse(star.currentEquationFavorited)
        XCTAssertEqual(star.favoriteSuccessCount, 1)
        XCTAssertTrue(bridge.sidebarStore.snapshot.favorites.isEmpty)
        bridge.toggleCurrentFavorite(star)
        try bridge.applyWorkbenchStatePayload(["messageError": true, "message": "Could not save favorites."])
        XCTAssertEqual(star.favoriteSuccessCount, 1)
        XCTAssertFalse(star.currentEquationFavorited)
        bridge.toggleCurrentFavorite(star)
        try bridge.applyWorkbenchStatePayload([
            "favorites": [row], "currentEquationFavorited": true, "message": "已收藏当前公式", "messageError": false
        ])
        XCTAssertEqual(star.favoriteSuccessCount, 2)
        // Context-menu removal need not replace the previous success message.
        try bridge.applyWorkbenchStatePayload(["favorites": [], "currentEquationFavorited": false])
        XCTAssertFalse(star.currentEquationFavorited)
        XCTAssertEqual(star.favoriteSuccessCount, 2)
    }

    func testFavoriteStarRequiresEditorPermissionAndGuardsEmptyErrorAndBusyStates() throws {
        let bridge = DesktopBridge()
        var star: FavoriteToggleRenderSnapshot { bridge.favoriteToggleStore.snapshot }
        try bridge.applyWorkbenchStatePayload(["latex": "x"])
        XCTAssertFalse(star.canToggleFavorite)
        try bridge.applyWorkbenchStatePayload(["latex": " \t\u{3000}\u{FEFF}\n", "canToggleFavorite": true])
        XCTAssertFalse(star.canToggleFavorite)
        try bridge.applyWorkbenchStatePayload(["latex": "x", "statusError": true])
        XCTAssertFalse(star.canToggleFavorite)
        bridge.toggleCurrentFavorite(star)
        try bridge.applyWorkbenchStatePayload(["statusError": false, "busy": true])
        XCTAssertFalse(star.canToggleFavorite)
        try bridge.applyWorkbenchStatePayload(["busy": false, "valid": false, "canExport": false])
        XCTAssertTrue(star.canToggleFavorite)
        let beforeComposition = star
        try bridge.applyWorkbenchStatePayload(["canToggleFavorite": false])
        XCTAssertFalse(star.canToggleFavorite)
        bridge.toggleCurrentFavorite(beforeComposition)
        try bridge.applyWorkbenchStatePayload(["canToggleFavorite": true, "wordOutcomeUnknown": true])
        XCTAssertFalse(star.canToggleFavorite)
        try bridge.applyWorkbenchStatePayload(["wordOutcomeUnknown": false])
        XCTAssertTrue(star.canToggleFavorite)
        try bridge.applyWorkbenchStatePayload(["currentEquationFavorited": true])
        XCTAssertEqual(star.favoriteSuccessCount, 0)
    }

    func testZeroReadyPreflightAllowsOnlyRealDefaultOrPresetChanges() throws {
        let bridge = DesktopBridge()
        let sheet = DocumentToolsSheet(bridge: bridge)
        for (kind, change) in [("typography", "presetChanged"), ("numbering", "documentDefaultChanged")] {
            bridge.documentToolKind = kind
            bridge.documentToolResult = ["summary": ["ready": 0, "skipped": 10, "unchanged": 5]]
            XCTAssertFalse(sheet.canApplyChanges)
            bridge.documentToolResult[change] = true
            XCTAssertTrue(sheet.canApplyChanges)
            bridge.documentToolResult = ["summary": ["ready": 1]]
            XCTAssertTrue(sheet.canApplyChanges)
            try bridge.applyWorkbenchStatePayload(["busy": true])
            XCTAssertFalse(sheet.canApplyChanges)
            try bridge.applyWorkbenchStatePayload(["busy": false, "wordOutcomeUnknown": true])
            XCTAssertFalse(sheet.canApplyChanges)
            try bridge.applyWorkbenchStatePayload(["wordOutcomeUnknown": false])
        }
    }

    func testDocumentToolsRequestsScrollOnFirstAndRepeatedClick() {
        let navigation = InspectorNavigationState()
        for origin in [InspectorTab.style, .spacing, .document] {
            navigation.selectedTab = origin
            let before = navigation.documentToolsRequest
            navigation.showDocumentTools()
            XCTAssertEqual(navigation.selectedTab, .document)
            XCTAssertEqual(navigation.documentToolsRequest, before + 1)
        }
    }
}
