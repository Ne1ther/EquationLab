import Combine
import WebKit
import Foundation
import XCTest
@testable import EquationLab

@MainActor
final class WorkbenchTypingIsolationTests: XCTestCase {
    private func sampleRows(count: Int) -> [[String: Any]] {
        (0..<count).map { index in
            [
                "id": index,
                "position": index + 1,
                "label": "公式 \(index + 1)",
                "detail": "原生 MathType · MathType",
                "latex": "x_{\(index)} + \(index)",
                "numberText": "(\(index + 1))",
                "numberStatus": "snapshot",
                "readOnly": false
            ]
        }
    }

    private func sampleFields(prefix: String, count: Int) -> [[String: Any]] {
        (0..<count).map { index in
            [
                "id": "\(prefix)-\(index)",
                "label": "\(prefix) \(index)",
                "value": prefix == "font" ? "Times New Roman" : "12",
                "options": [],
                "unit": prefix == "font" ? "" : "pt",
                "units": prefix == "font" ? [] : ["pt", "%"],
                "style": "0",
                "disabled": false
            ]
        }
    }

    private func populatedBridge(rowCount: Int = 150) throws -> DesktopBridge {
        let bridge = DesktopBridge()
        try bridge.applyWorkbenchStatePayload([
            "activeHost": "word",
            "documentName": "LargeThesis.docx",
            "wordDocumentIdentity": "word:thesis-150",
            "wordWorkspaceConnected": true,
            "wordDocumentTotal": rowCount,
            "selected": 12,
            "latex": "x_{12} + 12",
            "canToggleFavorite": true,
            "valid": true,
            "canExport": true,
            "canUndo": true,
            "canRedo": false,
            "categories": ["常用结构", "希腊字母", "矩阵"],
            "activeCategory": "常用结构",
            "templates": [
                ["id": "常用结构:0", "label": "a/b", "hint": "分式", "category": "常用结构", "latex": "\\frac{#0}{#?}"]
            ],
            "fonts": sampleFields(prefix: "font", count: 12),
            "sizes": sampleFields(prefix: "sizes", count: 5),
            "extraSizes": sampleFields(prefix: "extraSizes", count: 6),
            "spaces": sampleFields(prefix: "spaces", count: 30),
            "layout": [
                ["id": "layout-mode", "label": "公式位置", "value": "numbered-right", "options": [], "unit": "", "units": [], "style": "0", "disabled": false],
                ["id": "layout-format", "label": "编号格式", "value": "(#E1)", "options": [], "unit": "", "units": [], "style": "0", "disabled": false],
                ["id": "layout-chapter", "label": "章", "value": "1", "options": [], "unit": "", "units": [], "style": "0", "disabled": false],
                ["id": "layout-section", "label": "节", "value": "1", "options": [], "unit": "", "units": [], "style": "0", "disabled": false]
            ],
            "objectsDelta": [
                "generation": "doc-150",
                "baseRevision": 0,
                "revision": 1,
                "reset": sampleRows(count: rowCount)
            ]
        ])
        return bridge
    }

    func testTypingKeystrokesDoNotPublishSidebarInspectorOrTemplateShelfUpdates() throws {
        let bridge = try populatedBridge(rowCount: 150)
        try bridge.applyWorkbenchStatePayload(["favorites": sampleRows(count: 50), "latex": "x", "currentEquationFavorited": false])

        var sidebarPublishes = 0
        var inspectorPublishes = 0
        var templateShelfPublishes = 0
        var actionPublishes = 0, starPublishes = 0

        let subs = [
            bridge.sidebarStore.objectWillChange.sink { _ in sidebarPublishes += 1 },
            bridge.inspectorStore.objectWillChange.sink { _ in inspectorPublishes += 1 },
            bridge.templateShelfStore.objectWillChange.sink { _ in templateShelfPublishes += 1 },
            bridge.favoriteToggleStore.objectWillChange.sink { _ in starPublishes += 1 },
            bridge.editorActionStore.objectWillChange.sink { _ in actionPublishes += 1 }
        ]
        defer { subs.forEach { $0.cancel() } }

        let baselineSidebar = bridge.sidebarStore.snapshot
        let baselineInspector = bridge.inspectorStore.snapshot
        let baselineShelf = bridge.templateShelfStore.snapshot

        // Simulate 25 rapid keystrokes + validation completions on a 150-equation document.
        for step in 1...25 {
            try bridge.applyWorkbenchStatePayload([
                "latex": "\\sum_{i=1}^{\(step)} x_i^2",
                "statusTitle": "正在检查原生数据…",
                "statusDetail": "检查通过后即可导出 MathType 对象。",
                "valid": false,
                "canExport": false
            ])
            try bridge.applyWorkbenchStatePayload([
                "statusTitle": "原生 MathType 数据检查通过",
                "statusDetail": "可导出 Equation.DSMT4 对象。",
                "valid": true,
                "canExport": true
            ])
        }

        XCTAssertEqual(sidebarPublishes, 0, "Pure typing must not redraw 150-row FormulaSidebar")
        XCTAssertEqual(inspectorPublishes, 0, "Pure typing must not redraw 12-font/30-space FormatInspector")
        XCTAssertEqual(templateShelfPublishes, 0, "Continuous non-empty typing must not redraw TemplateShelf")
        XCTAssertEqual(starPublishes, 0, "Editing without a membership change does not redraw the star either")
        XCTAssertEqual(bridge.sidebarStore.snapshot, baselineSidebar)
        XCTAssertEqual(bridge.inspectorStore.snapshot, baselineInspector)
        XCTAssertEqual(bridge.templateShelfStore.snapshot, baselineShelf)
        XCTAssertEqual(actionPublishes, 50, "Only lightweight action button store tracks valid/canExport flips")
    }

    func testCustomPresetChangesAreInspectorOnlyAndTypingDoesNotRepublish() throws {
        let bridge = try populatedBridge(rowCount: 150)
        var root = 0, sidebar = 0, inspector = 0, shelf = 0
        let observers = [
            bridge.objectWillChange.sink { root += 1 },
            bridge.sidebarStore.objectWillChange.sink { sidebar += 1 },
            bridge.inspectorStore.objectWillChange.sink { inspector += 1 },
            bridge.templateShelfStore.objectWillChange.sink { shelf += 1 }
        ]
        defer { observers.forEach { $0.cancel() } }
        let catalog = ["style": [["name": "论文"]], "layout": [["name": "论文"]]]
        let active = ["kind": "style", "name": "论文"]
        try bridge.applyWorkbenchStatePayload(["userPresets": catalog])
        XCTAssertEqual([root, sidebar, inspector, shelf], [0, 0, 1, 0])
        try bridge.applyWorkbenchStatePayload(["activeCustomPreset": active])
        let initial = bridge.inspectorStore.snapshot
        XCTAssertEqual(initial.activeCustomPreset, initial.userPresets.style.first)
        XCTAssertNotEqual(initial.activeCustomPreset, initial.userPresets.layout.first)
        XCTAssertEqual([root, sidebar, inspector, shelf], [0, 0, 2, 0])
        inspector = 0
        for i in 1...100 {
            try bridge.applyWorkbenchStatePayload(["latex": "x+\(i)", "selectionRevision": i, "valid": false])
            try bridge.applyWorkbenchStatePayload(["valid": true, "canExport": true])
        }
        try bridge.applyWorkbenchStatePayload(["userPresets": catalog, "activeCustomPreset": active])
        XCTAssertEqual([root, sidebar, inspector, shelf], [0, 0, 0, 0])
        XCTAssertEqual(bridge.inspectorStore.snapshot, initial)
        try bridge.applyWorkbenchStatePayload(["activeCustomPreset": NSNull()])
        XCTAssertEqual([root, sidebar, inspector, shelf], [0, 0, 1, 0])
        XCTAssertNil(bridge.inspectorStore.snapshot.activeCustomPreset)
        XCTAssertEqual(bridge.inspectorStore.snapshot.userPresets, initial.userPresets)
    }

    func testFavoriteMembershipTransitionsOnlyPublishToStarDuringTyping() throws {
        let bridge = try populatedBridge()
        try bridge.applyWorkbenchStatePayload(["favorites": sampleRows(count: 50), "latex": "a"])
        var sidebar = 0, inspector = 0, actions = 0, shelf = 0, list = 0
        var changes: [FavoriteToggleRenderSnapshot] = []
        let observers = [
            bridge.sidebarStore.objectWillChange.sink { _ in sidebar += 1 },
            bridge.inspectorStore.objectWillChange.sink { _ in inspector += 1 },
            bridge.editorActionStore.objectWillChange.sink { _ in actions += 1 },
            bridge.templateShelfStore.objectWillChange.sink { _ in shelf += 1 },
            bridge.favoriteListStore.objectWillChange.sink { _ in list += 1 },
            bridge.favoriteToggleStore.$snapshot.dropFirst().sink { changes.append($0) }
        ]
        defer { observers.forEach { $0.cancel() } }

        try bridge.applyWorkbenchStatePayload(["latex": " x_{49} + 49\n", "currentEquationFavorited": true])
        try bridge.applyWorkbenchStatePayload(["latex": "x_{0} + 0"])
        try bridge.applyWorkbenchStatePayload(["currentEquationFavorited": true])
        try bridge.applyWorkbenchStatePayload(["latex": "x_{0} + 01", "currentEquationFavorited": false])
        try bridge.applyWorkbenchStatePayload(["latex": "x_{0} + 012"])
        XCTAssertEqual(changes.map(\.currentEquationFavorited), [true, false])
        try bridge.applyWorkbenchStatePayload(["canToggleFavorite": false])
        try bridge.applyWorkbenchStatePayload(["canToggleFavorite": false])
        try bridge.applyWorkbenchStatePayload(["canToggleFavorite": true])
        XCTAssertEqual(changes.map(\.canToggleFavorite), [true, true, false, true])
        XCTAssertEqual(bridge.favoriteToggleStore.snapshot.favoriteSuccessCount, 0)
        XCTAssertEqual(shelf, 0)
        XCTAssertEqual(list, 0)
        XCTAssertEqual(sidebar, 0)
        XCTAssertEqual(inspector, 0)
        XCTAssertEqual(actions, 0)
    }

    func testRealSidebarInspectorAndShelfChangesStillPublishToMatchingStoresOnly() throws {
        let bridge = try populatedBridge(rowCount: 120)

        var sidebarPublishes = 0
        var inspectorPublishes = 0
        var templateShelfPublishes = 0

        let subs = [
            bridge.sidebarStore.objectWillChange.sink { _ in sidebarPublishes += 1 },
            bridge.inspectorStore.objectWillChange.sink { _ in inspectorPublishes += 1 },
            bridge.templateShelfStore.objectWillChange.sink { _ in templateShelfPublishes += 1 }
        ]
        defer { subs.forEach { $0.cancel() } }

        // 1. Only the addressed row should be notified. Retain both arrays
        // across the mutation so a hidden copy cannot reuse the address.
        let before = bridge.state.objects
        var changedRows: [Int] = []
        let observers = before.map { row in
            row.thumbnailStore.objectWillChange.sink { _ in changedRows.append(row.id) }
        }
        defer { observers.forEach { $0.cancel() } }
        try bridge.applyWorkbenchStatePayload([
            "objectsDelta": [
                "generation": "doc-150",
                "baseRevision": 1,
                "revision": 2,
                "upserts": [[
                    "id": 42,
                    "position": 43,
                    "label": "公式 43",
                    "detail": "原生 MathType · MathType",
                    "latex": "x_{42} + 42",
                    "image": "data:image/png;base64,iVBORw0KGgo=",
                    "numberText": "(43)",
                    "numberStatus": "snapshot",
                    "readOnly": false
                ]]
            ]
        ])
        XCTAssertEqual(sidebarPublishes, 0)
        XCTAssertEqual(inspectorPublishes, 0)
        XCTAssertEqual(templateShelfPublishes, 0)
        XCTAssertEqual(bridge.sidebarStore.snapshot.objects[42].image, "data:image/png;base64,iVBORw0KGgo=")

        XCTAssertEqual(changedRows, [42])
        before.withUnsafeBufferPointer { original in
            bridge.state.objects.withUnsafeBufferPointer { updated in
                XCTAssertEqual(original.baseAddress, updated.baseAddress)
            }
        }

        // 2. Changing a size field updates only InspectorRenderStore.
        var updatedSizes = sampleFields(prefix: "sizes", count: 5)
        updatedSizes[0]["value"] = "20"
        try bridge.applyWorkbenchStatePayload(["sizes": updatedSizes])
        XCTAssertEqual(sidebarPublishes, 0)
        XCTAssertEqual(inspectorPublishes, 1)
        XCTAssertEqual(templateShelfPublishes, 0)
        XCTAssertEqual(bridge.inspectorStore.snapshot.sizes[0].value, "20")

        // 3. Clearing the formula disables the star without redrawing the shelf.
        try bridge.applyWorkbenchStatePayload(["latex": ""])
        XCTAssertEqual(sidebarPublishes, 0)
        XCTAssertEqual(inspectorPublishes, 1)
        XCTAssertEqual(templateShelfPublishes, 0)
        XCTAssertFalse(bridge.favoriteToggleStore.snapshot.canToggleFavorite)

        // 4. Changing activeCategory and showRuler updates only TemplateShelfRenderStore.
        try bridge.applyWorkbenchStatePayload(["activeCategory": "矩阵"])
        bridge.showRuler.toggle()
        XCTAssertEqual(sidebarPublishes, 0)
        XCTAssertEqual(inspectorPublishes, 1)
        XCTAssertEqual(templateShelfPublishes, 2)
        XCTAssertEqual(bridge.templateShelfStore.snapshot.activeCategory, "矩阵")

        // 5. Requesting favorite add and receiving confirmation increments favoriteSuccessCount cleanly.
        try bridge.applyWorkbenchStatePayload(["latex": "a^2 + b^2 = c^2"])
        bridge.toggleCurrentFavorite(bridge.favoriteToggleStore.snapshot)
        try bridge.applyWorkbenchStatePayload([
            "currentEquationFavorited": true,
            "message": "已收藏当前公式",
            "messageError": false,
            "favorites": [[
                "id": 0,
                "label": "收藏 1",
                "detail": "收藏公式",
                "latex": "a^2 + b^2 = c^2",
                "readOnly": false
            ]]
        ])
        XCTAssertEqual(bridge.favoriteToggleStore.snapshot.favoriteSuccessCount, 1)
        XCTAssertEqual(bridge.favoriteListStore.favorites.count, 1)
        XCTAssertEqual(templateShelfPublishes, 2, "A confirmed add also leaves the template shelf unchanged")
        XCTAssertEqual(bridge.sidebarStore.snapshot.favorites.count, 1)
    }

    func testCompactInlineBoxParsingAndIsolatedInspectorPublishing() throws {
        let bridge = try populatedBridge(rowCount: 40)

        // Default is true when unset in payload
        XCTAssertTrue(bridge.state.compactInlineBox)
        XCTAssertTrue(bridge.inspectorStore.snapshot.compactInlineBox)

        var sidebarPublishes = 0
        var inspectorPublishes = 0
        var templateShelfPublishes = 0
        var actionPublishes = 0

        let subs = [
            bridge.sidebarStore.objectWillChange.sink { _ in sidebarPublishes += 1 },
            bridge.inspectorStore.objectWillChange.sink { _ in inspectorPublishes += 1 },
            bridge.templateShelfStore.objectWillChange.sink { _ in templateShelfPublishes += 1 },
            bridge.editorActionStore.objectWillChange.sink { _ in actionPublishes += 1 }
        ]
        defer { subs.forEach { $0.cancel() } }

        // Toggling compactInlineBox via payload updates only InspectorRenderStore
        try bridge.applyWorkbenchStatePayload(["compactInlineBox": false])
        XCTAssertFalse(bridge.state.compactInlineBox)
        XCTAssertFalse(bridge.inspectorStore.snapshot.compactInlineBox)
        XCTAssertEqual(inspectorPublishes, 1)
        XCTAssertEqual(sidebarPublishes, 0)
        XCTAssertEqual(templateShelfPublishes, 0)
        XCTAssertEqual(actionPublishes, 0)

        // Pure typing keystrokes do not republish InspectorRenderStore
        try bridge.applyWorkbenchStatePayload(["latex": "x_i^2 + y_j"])
        XCTAssertEqual(inspectorPublishes, 1)
        XCTAssertEqual(sidebarPublishes, 0)

        // Optimistic action updates state & inspectorStore immediately
        bridge.action("setCompactInlineBox", ["value": true])
        XCTAssertTrue(bridge.state.compactInlineBox)
        XCTAssertTrue(bridge.inspectorStore.snapshot.compactInlineBox)
        XCTAssertEqual(inspectorPublishes, 2)
        XCTAssertEqual(sidebarPublishes, 0)

        // Localization strings exist for English
        XCTAssertEqual(InterfaceLanguage.english.text("行内紧凑防撑行"), "Compact inline box")
        XCTAssertEqual(InterfaceLanguage.english.text("瘦身全文行内公式（防撑行 · 另存副本）"), "Compact all inline equations (copy)")
    }

    func testTypingDoesNotInvalidateRootCommandsRulerOrStatus() throws {
        let bridge = try populatedBridge()
        var root = 0, ruler = 0, menu = 0, status = 0
        let subs = [
            bridge.objectWillChange.sink { root += 1 },
            bridge.rulerStore.objectWillChange.sink { ruler += 1 },
            bridge.menuAvailability.objectWillChange.sink { menu += 1 },
            bridge.statusStore.objectWillChange.sink { status += 1 }
        ]
        defer { subs.forEach { $0.cancel() } }
        for i in 0..<100 {
            try bridge.applyWorkbenchStatePayload(["latex": "x+\(i)", "selectionRevision": i])
        }
        XCTAssertTrue(bridge.editorActionStore.snapshot.hasLatex)
        XCTAssertEqual([root, ruler, menu, status], [0, 0, 0, 0])
        try bridge.applyWorkbenchStatePayload(["effectiveZoom": 75, "canRedo": true, "statusTitle": "changed"])
        XCTAssertEqual([root, ruler, menu, status], [0, 1, 1, 1])
        try bridge.applyWorkbenchStatePayload(["documentPath": "another.docx"])
        XCTAssertEqual(root, 1)
    }

    func testRendererWarmupIsDeferredAndRequestedOnce() async {
        let bridge = DesktopBridge()
        var count = 0
        let sent = expectation(description: "Deferred renderer warmup")
        for _ in 0..<3 {
            bridge.scheduleRendererWarmup { count += 1; sent.fulfill() }
        }
        XCTAssertEqual(count, 0)
        await fulfillment(of: [sent], timeout: 2)
        XCTAssertEqual(count, 1)
    }

    func testSparseImagesRemainAtomicWithMalformedSiblingField() throws {
        let bridge = DesktopBridge()
        try bridge.applyWorkbenchStatePayload(["objectsDelta": [
            "generation": "sparse", "baseRevision": 0, "revision": 1, "reset": [["id": 1042, "latex": "x"]]
        ]])
        let delta: [String: Any] = [
            "generation": "sparse", "baseRevision": 1, "revision": 2,
            "upserts": [["id": 1042, "latex": "x", "image": "changed"]]
        ]
        XCTAssertThrowsError(try bridge.applyWorkbenchStatePayload(["objectsDelta": delta, "canRedo": "invalid"]))
        XCTAssertNil(bridge.sidebarStore.snapshot.objects.first?.image)
        let encoded = try JSONSerialization.data(withJSONObject: delta)
        try bridge.applyWorkbenchStatePayload(["collectionJSON": ["objectsDelta": String(decoding: encoded, as: UTF8.self)]])
        XCTAssertEqual(bridge.sidebarStore.snapshot.objects.first?.image, "changed")
    }

    func testVisibilityCrossesWebKitOncePerFrameAndUsesLastEventForEachRow() async throws {
        let bridge = DesktopBridge()
        let web = WKWebView()
        bridge.webView = web
        _ = try await web.evaluateJavaScript("""
            window.framesReceived = [];
            window.nativeWordThumbnailVisibility = json => window.framesReceived.push(JSON.parse(json));
            true
            """)
        for id in 0..<24 {
            let target = DesktopBridge.ThumbnailTarget(index: id, path: "/copy", identity: nil, generation: 7, deckRevision: nil)
            bridge.reportThumbnail(target, visible: true)
            if id == 0 { bridge.reportThumbnail(target, visible: false) }
        }
        var frames: [[[String: Any]]] = []
        for _ in 0..<100 {
            let raw = try await web.evaluateJavaScript("window.framesReceived")
            frames = try XCTUnwrap(raw as? [[[String: Any]]])
            if !frames.isEmpty { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(frames.count, 1)
        let rows = try XCTUnwrap(frames.first)
        XCTAssertEqual(rows.count, 24)
        XCTAssertTrue(rows.allSatisfy { $0["fileCopyGeneration"] as? Int == 7 })
        XCTAssertEqual(rows.first { $0["index"] as? Int == 0 }?["visible"] as? Bool, false)
    }
}
