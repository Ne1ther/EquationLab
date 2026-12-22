import Combine
import SwiftUI
import WebKit
import XCTest
@testable import EquationLab

@MainActor
final class WorkbenchSelectionStyleTests: XCTestCase {
    func testSelectionDeltasOnlyUpdateStyleControls() throws {
        let bridge = DesktopBridge()
        var styles: [EquationSelectionStyle?] = []
        var inspector = 0, sidebar = 0, shelf = 0
        let subscriptions = [
            bridge.selectionStyleStore.$snapshot.dropFirst().sink { styles.append($0.style) },
            bridge.inspectorStore.objectWillChange.sink { _ in inspector += 1 },
            bridge.sidebarStore.objectWillChange.sink { _ in sidebar += 1 },
            bridge.templateShelfStore.objectWillChange.sink { _ in shelf += 1 }
        ]
        defer { subscriptions.forEach { $0.cancel() } }

        for step in 1...25 {
            try bridge.applyWorkbenchStatePayload(["latex": "x_\(step)", "hasSelection": false, "selectionStyle": "default"])
        }
        XCTAssertTrue(styles.isEmpty)
        try bridge.applyWorkbenchStatePayload(["hasSelection": true])
        try bridge.applyWorkbenchStatePayload(["selectionStyle": "mathrm", "latex": #"M_{\mathrm{w},\mathrm{S}}"#])
        try bridge.applyWorkbenchStatePayload(["selectionStyle": "mathrm"])
        try bridge.applyWorkbenchStatePayload(["selectionStyle": "mixed"])
        XCTAssertTrue(bridge.selectionStyleStore.snapshot.canApply)
        XCTAssertThrowsError(try bridge.applyWorkbenchStatePayload(["hasSelection": false, "selectionStyle": "unknown"]))
        XCTAssertTrue(bridge.state.hasSelection)
        try bridge.applyWorkbenchStatePayload(["hasSelection": false, "selectionStyle": "default"])
        XCTAssertFalse(bridge.selectionStyleStore.snapshot.canApply)
        XCTAssertEqual(styles, [.default, .mathrm, .mixed, nil])
        XCTAssertEqual(inspector, 0)
        XCTAssertEqual(sidebar, 0)
        XCTAssertEqual(shelf, 0)
    }

    func testOnlyEditableSelectionsSendLocalStyleCommands() async throws {
        let bridge = DesktopBridge()
        let web = WKWebView()
        bridge.webView = web
        _ = try await web.evaluateJavaScript("""
            window.actions = [];
            window.workbenchAction = (name, payload) => {
                actions.push([name, payload.style]);
                return true;
            };
            true;
            """)
        bridge.applySelectionStyle(.mathbf)
        try bridge.applyWorkbenchStatePayload(["hasSelection": true, "readOnly": true])
        XCTAssertFalse(bridge.selectionStyleStore.snapshot.canApply)
        bridge.applySelectionStyle(.mathit)
        try bridge.applyWorkbenchStatePayload(["readOnly": false, "busy": true])
        bridge.applySelectionStyle(.mathrm)
        try bridge.applyWorkbenchStatePayload(["busy": false, "mode": "characters"])
        bridge.applySelectionStyle(.boldsymbol)
        try bridge.applyWorkbenchStatePayload(["mode": "rebuild", "selectionStyle": "mixed"])
        bridge.applySelectionStyle(.mixed)
        for style in EquationSelectionStyle.choices { bridge.applySelectionStyle(style) }
        let actions = try await web.evaluateJavaScript("window.actions")
        XCTAssertEqual(actions as? [[String]], ["mathrm", "mathbf", "mathit", "boldsymbol", "default"].map {
            ["applySelectionStyle", $0]
        })
        XCTAssertEqual(bridge.state.selectionStyle, .mixed, "Wait for MathLive to confirm the style")
    }

    func testMenuShortcutsAndLabels() {
        let keys = EquationSelectionStyle.choices.compactMap(\.shortcut)
        XCTAssertEqual(keys, [
            KeyboardShortcut("r", modifiers: [.command, .option]), KeyboardShortcut("b"),
            KeyboardShortcut("i"), KeyboardShortcut("b", modifiers: [.command, .shift])
        ])
        XCTAssertFalse(keys.contains(WorkbenchCommands.rulerShortcut))
        XCTAssertEqual(EquationSelectionStyle.choices.map { InterfaceLanguage.english.text($0.titleKey) },
                       ["Regular", "Bold", "Italic", "Bold italic", "Default"])
        XCTAssertEqual(InterfaceLanguage.english.text("选中字符样式"), "Selected Character Style")
    }

    func testSlotFontAndColorPatchesPublishOnlyToLocalControls() throws {
        let bridge = DesktopBridge()
        let store = bridge.selectionStyleStore
        var details = 0, workbench = 0, heavyViews = 0
        let observers = [
            store.$snapshot.dropFirst().sink { _ in details += 1 },
            bridge.$state.dropFirst().sink { _ in workbench += 1 },
            bridge.sidebarStore.objectWillChange.sink { _ in heavyViews += 1 },
            bridge.inspectorStore.objectWillChange.sink { _ in heavyViews += 1 },
            bridge.templateShelfStore.objectWillChange.sink { _ in heavyViews += 1 }
        ]
        defer { observers.forEach { $0.cancel() } }

        try bridge.applyWorkbenchStatePayload(["hasSelection": true, "selectionSlot": 7, "selectionColor": "#1234AB"])
        XCTAssertEqual(store.snapshot.selectionSlot, 7)
        XCTAssertEqual(store.snapshot.selectionColor, "#1234ab")
        XCTAssertEqual(details, 1, "A combined update must not expose an intermediate style")
        try bridge.applyWorkbenchStatePayload(["selectionSlot": NSNull(), "selectionFontFamily": "Avenir Next", "selectionFontBits": 3])
        XCTAssertNil(store.snapshot.selectionSlot)
        XCTAssertEqual(store.snapshot.selectionFontFamily, "Avenir Next")
        XCTAssertEqual(store.snapshot.selectionFontBits, 3)
        XCTAssertEqual(store.snapshot.selectionColor, "#1234ab")
        try bridge.applyWorkbenchStatePayload(["selectionFontBits": 3])
        try bridge.applyWorkbenchStatePayload(["selectionColor": NSNull()])
        XCTAssertNil(store.snapshot.selectionColor)
        XCTAssertEqual(details, 3)
        XCTAssertEqual(workbench, 1)
        let previous = store.snapshot
        for invalid: [String: Any] in [
            ["selectionSlot": 9], ["selectionSlot": true], ["selectionFontBits": 4],
            ["selectionFontFamily": " \t"], ["selectionFontFamily": "X\nY"],
            ["selectionFontFamily": String(repeating: "x", count: 129)],
            ["selectionColor": "#abc"], ["selectionColor": "1234567"]
        ] {
            XCTAssertThrowsError(try bridge.applyWorkbenchStatePayload(invalid.merging(["hasSelection": false]) { _, new in new }))
            XCTAssertEqual(store.snapshot, previous)
            XCTAssertTrue(bridge.state.hasSelection)
        }
        try bridge.applyWorkbenchStatePayload(["hasSelection": false])
        XCTAssertEqual(store.snapshot, SelectionStyleStore.Snapshot())
        for index in 0..<25 {
            try bridge.applyWorkbenchStatePayload(["latex": "x_\(index)", "selectionSlot": NSNull(), "selectionColor": NSNull()])
        }
        XCTAssertEqual(details, 4)
        XCTAssertEqual(heavyViews, 0)
    }

    func testSelectionCommandPayloadsAndEditGuards() async throws {
        let bridge = DesktopBridge()
        let web = WKWebView()
        bridge.webView = web
        _ = try await web.evaluateJavaScript("""
            window.actions = [];
            window.workbenchAction = (name, payload) => {
                actions.push([name, Object.keys(payload).sort().map(key => String(payload[key])).join(",")]);
                return true;
            };
            true;
            """)
        for command in SelectionCommand.all { command.perform(on: bridge) }
        XCTAssertNil(bridge.selectionStyleStore.dialog)
        try bridge.applyWorkbenchStatePayload(["hasSelection": true])
        bridge.applySelectionColor("#xxffbb")
        bridge.applySelectionFont(family: "A\tB", bits: 0)
        bridge.applySelectionFont(family: "Helvetica", bits: 9)
        for command in SelectionCommand.fontChoices { command.perform(on: bridge) }
        XCTAssertEqual(bridge.selectionStyleStore.dialog, .font)
        bridge.applySelectionFont(family: "Avenir Next", bits: 3)
        bridge.applySelectionColor("#Aa99FF")
        bridge.applySelectionColor(nil)
        for command in SelectionCommand.annotations { command.perform(on: bridge, fromSearch: true) }
        SelectionCommand.dialog(.color).perform(on: bridge, fromSearch: true)
        XCTAssertEqual(bridge.selectionStyleStore.pendingDialog, .color)
        try bridge.applyWorkbenchStatePayload(["busy": true])
        bridge.applySelectionFont(family: "Avenir Next", bits: 2)
        bridge.applySelectionColor(nil)
        bridge.applySelectionSlot(.vector)
        bridge.wrapSelection(.vec)
        let actions = try await web.evaluateJavaScript("window.actions")
        var expected = ["null", "7", "1", "2", "3", "10", "11"].map { ["applySelectionSlot", $0] }
        expected += [["applySelectionStyle", "mathsf"], ["applySelectionStyle", "mathtt"],
                     ["applySelectionFont", "3,Avenir Next"], ["applySelectionColor", "#aa99ff"], ["applySelectionColor", "null"]]
        expected += ["boxed", "cancel", "vec", "overline", "underline"].map { ["wrapSelection", $0] }
        XCTAssertEqual(actions as? [[String]], expected)
    }

    func testSelectionSearchLocalizationAndColorRoundTrip() {
        let en = InterfaceLanguage.english
        let zh = InterfaceLanguage.simplifiedChinese
        let items = SelectionCommand.all.map { $0.searchItem(language: zh) }
        XCTAssertEqual(Set(items.map(\.id)).count, items.count)
        for key in SelectionCommand.all.map(\.titleKey) + [
            "样式槽位", "选中字符颜色", "标注", "标注选中内容", "定义全局 12 类样式…", "应用"
        ] {
            XCTAssertNotEqual(en.text(key), key, key)
            XCTAssertEqual(zh.text(key), key)
        }
        for (query, id) in [("方框高亮", "wrap.boxed"), (#"\cancel"#, "wrap.cancel"),
                            ("Vector Arrow", "wrap.vec"), ("User 2", "slot.11"), ("无衬线", "style.mathsf"),
                            ("Custom Color", "dialog.color"), ("#17468f", "color.#17468f")] {
            let results = CommandSearchResults(query: query, commands: items, templates: [], letters: [], catalog: [], localize: zh.text)
            XCTAssertEqual(results.commands.first?.id, id)
        }
        for hex in EquationSelectionColor.allCases.map(\.rawValue) + ["#12abfe"] {
            XCTAssertEqual(EquationSelectionColor.hex(EquationSelectionColor.swatch(hex)), hex)
        }
    }
}
