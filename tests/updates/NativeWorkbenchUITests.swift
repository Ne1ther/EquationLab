import AppKit
import SwiftUI
import WebKit
import XCTest
@testable import EquationLab

@MainActor
final class NativeWorkbenchUITests: XCTestCase {
    func testHiddenInspectorCanPresentManagementAndChainSheetsAfterSearch() {
        let bridge = DesktopBridge()
        bridge.showInspector = false
        for id in ["user-fonts", "manage-presets", "compatibility", "office-plugins", "ai", "letters", "matrix"] {
            bridge.showCommands = true
            XCTAssertTrue(bridge.queueSearchResult(.command(id)))
            XCTAssertFalse(bridge.queueSearchResult(.command("compatibility")), "A second click must not replace the pending command")
            XCTAssertFalse(bridge.showUserFontsSheet || bridge.showCompatibility || bridge.showOfficePlugins ||
                           bridge.showLetterLibrary || bridge.showMatrixBuilder || bridge.showUserPresetsSheet != nil)
            bridge.showCommands = false
            XCTAssertTrue(bridge.hasWorkbenchPresentation, "Do not focus the canvas between presentations")
            bridge.finishCommandSearch()
            XCTAssertNil(bridge.pendingSearchAction)
            XCTAssertTrue(bridge.hasWorkbenchPresentation)
            XCTAssertFalse(bridge.showInspector)
            switch id {
            case "user-fonts":
                XCTAssertTrue(bridge.showUserFontsSheet)
                bridge.showUserFontsSheet = false
            case "manage-presets":
                XCTAssertEqual(bridge.showUserPresetsSheet, .manage)
                bridge.showUserPresetsSheet = nil
            case "compatibility":
                XCTAssertTrue(bridge.showCompatibility)
                bridge.showCompatibility = false
            case "office-plugins", "ai":
                XCTAssertTrue(bridge.showOfficePlugins)
                XCTAssertEqual(bridge.officePluginPresentation.showsSkillFirst, id == "ai")
                bridge.showOfficePlugins = false
                bridge.officePluginPresentation.resetContext()
            case "letters":
                XCTAssertTrue(bridge.showLetterLibrary)
                bridge.showLetterLibrary = false
            default:
                XCTAssertTrue(bridge.showMatrixBuilder)
                bridge.showMatrixBuilder = false
            }
            bridge.finishCommandSearch()
            XCTAssertFalse(bridge.hasWorkbenchPresentation, "Dismissal may deliver the command only once")
        }
    }

    func testCanvasFocusReturnsOnlyAfterTheLastPresentationCloses() {
        let bridge = DesktopBridge()
        func eligible() -> Bool {
            bridge.canRestoreCanvasFocus(windowIsKey: true, hasAttachedSheet: false)
        }
        bridge.toggleInspector()
        XCTAssertFalse(bridge.showInspector)
        XCTAssertTrue(eligible())
        XCTAssertFalse(bridge.canRestoreCanvasFocus(windowIsKey: false, hasAttachedSheet: false))
        XCTAssertFalse(bridge.canRestoreCanvasFocus(windowIsKey: true, hasAttachedSheet: true))
        bridge.showCommands = true
        XCTAssertTrue(bridge.queueSearchResult(.command("user-fonts")))
        bridge.showCommands = false
        XCTAssertFalse(eligible(), "Do not steal focus from a pending sheet")
        bridge.finishCommandSearch()
        XCTAssertFalse(eligible())
        bridge.showUserFontsSheet = false
        XCTAssertTrue(eligible())
        bridge.showDocumentTools = true
        XCTAssertFalse(eligible())
        bridge.showDocumentTools = false
        bridge.selectionStyleStore.dialog = .color
        XCTAssertFalse(eligible())
        bridge.selectionStyleStore.dialog = nil
        XCTAssertTrue(eligible())
    }

    func testPowerPointHintWithBlackTextMeetsDarkModeContrast() {
        let color = WorkbenchIconPalette.spec(for: .presetSlide, colorScheme: .dark)
        func linear(_ component: Double) -> Double {
            component <= 0.04045 ? component / 12.92 : pow((component + 0.055) / 1.055, 2.4)
        }
        let luminance = 0.2126 * linear(color.red) + 0.7152 * linear(color.green) + 0.0722 * linear(color.blue)
        XCTAssertGreaterThanOrEqual((luminance + 0.05) / 0.05, 4.5)
    }

    func testRecoveryCommandDoesNotRequireDraftPrompts() throws {
        let bridge = DesktopBridge()
        XCTAssertFalse(bridge.canRunWorkbenchCommand("restore-draft"))
        try bridge.applyWorkbenchStatePayload(["draftRecovery": ["available": true]])
        XCTAssertTrue(bridge.canRunWorkbenchCommand("restore-draft"))
        try bridge.applyWorkbenchStatePayload(["busy": true])
        XCTAssertFalse(bridge.canRunWorkbenchCommand("restore-draft"))
        try bridge.applyWorkbenchStatePayload(["busy": false, "wordOutcomeUnknown": true])
        XCTAssertFalse(bridge.canRunWorkbenchCommand("restore-draft"))
    }

    func testCommandsUseTheSameWordAndDocumentChecks() throws {
        let bridge = DesktopBridge()
        bridge.wordSessionActive = true
        try bridge.applyWorkbenchStatePayload(["canExport": true])
        XCTAssertTrue(bridge.canRunWorkbenchCommand("new"))
        XCTAssertFalse(bridge.canRunWorkbenchCommand("open"))
        XCTAssertTrue(bridge.canRunWorkbenchCommand("save"))
        XCTAssertFalse(bridge.canRunWorkbenchCommand("audit"))
        try bridge.applyWorkbenchStatePayload(["documentPath": "/example.docx"])
        XCTAssertTrue(bridge.canRunWorkbenchCommand("audit"))
        try bridge.applyWorkbenchStatePayload(["wordOutcomeUnknown": true])
        for id in ["new", "save", "audit"] { XCTAssertFalse(bridge.canRunWorkbenchCommand(id)) }
        try bridge.applyWorkbenchStatePayload(["wordOutcomeUnknown": false, "busy": true])
        for id in ["new", "save", "audit", "user-fonts", "matrix", "text"] { XCTAssertFalse(bridge.canRunWorkbenchCommand(id)) }
        try bridge.applyWorkbenchStatePayload(["busy": false, "mode": "characters"])
        for id in ["text", "greek", "matrix"] { XCTAssertFalse(bridge.canRunWorkbenchCommand(id)) }
    }

    func testStyleAndSpacingPresetsAreDistinctAndSceneChangesAreAtomic() async throws {
        let bridge = DesktopBridge()
        let web = WKWebView()
        bridge.webView = web
        _ = try await web.evaluateJavaScript("""
            window.actions = [];
            window.workbenchAction = (name, payload) => {
                actions.push([name, payload.steps.map(step => step.id + '=' + step.value).join(',')]);
                return true;
            };
            true;
            """)
        bridge.state.sizes = SceneSizePreset.standardPaper.targetFields.map {
            EditorField(id: $0.fieldID, label: "Size", value: "1", disabled: false, unit: $0.unit, units: ["pt", "%"])
        }
        for (id, kind) in [("save-preset", UserPresetKind.style), ("save-layout", .layout)] {
            bridge.runWorkbenchCommand(id)
            XCTAssertEqual(bridge.showUserPresetsSheet, .save)
            XCTAssertEqual(bridge.userPresetKind, kind)
            bridge.showUserPresetsSheet = nil
        }
        for preset in SceneSizePreset.allCases {
            XCTAssertTrue(bridge.canRunWorkbenchCommand(preset.rawValue))
            bridge.runWorkbenchCommand(preset.rawValue)
        }
        let commands = try await web.evaluateJavaScript("window.actions")
        let expected = SceneSizePreset.allCases.map {
            ["sceneSizePreset", "sizes-0=\($0.fullSizeValue),sizes-1=58,sizes-2=42,sizes-3=150,sizes-4=100"]
        }
        XCTAssertEqual(commands as? [[String]], expected)
    }

    func testClassicShortcutsAndTemplateHints() throws {
        for (hint, keys) in [
            ("分式", "⌘F / ⌃F"), ("斜分式", "⌘/"), ("根号", "⌘R / ⌃R"), ("n次根", "⌃⌥R"),
            ("下标", "⌘L"), ("上标", "⌘E / ⌃H"), ("上下标", "⌘J"), ("积分", "⇧⌘I / ⌃I"),
            ("圆括号", "⌘("), ("方括号", "⌘["), ("花括号", "⌘{")
        ] {
            let item = FormulaTemplate(id: "sample", label: "", hint: hint, category: hint == "积分" ? "积分与求和" : "常用结构", latex: "")
            let shortcut = try XCTUnwrap(ClassicShortcut.template(item))
            XCTAssertEqual(shortcut.hint, keys)
            XCTAssertNotEqual(shortcut.key, KeyboardShortcut("h"))
        }
        let matrix = FormulaTemplate(id: "矩阵:1", label: "", hint: "圆括号", category: "矩阵", latex: "")
        XCTAssertNil(ClassicShortcut.template(matrix), "Matrix delimiters are not stretchy-fence shortcuts")
        XCTAssertEqual(ClassicShortcut.matrix.key, KeyboardShortcut("m", modifiers: [.command, .shift]))
        XCTAssertEqual(ClassicShortcut.greek.key, KeyboardShortcut("g", modifiers: .control))
        XCTAssertEqual(ClassicShortcut.text.key, KeyboardShortcut("e", modifiers: [.command, .shift]))
        XCTAssertEqual(SelectionCommand.faces.compactMap(\.typingStyle), [.mathrm, .mathbf, .mathit, .boldsymbol])
    }

    func testBoldItalicShortcutCanTypeWithEmptySelection() throws {
        let command = try XCTUnwrap(SelectionCommand.byID["style.boldsymbol"])
        XCTAssertEqual(command.shortcut, KeyboardShortcut("b", modifiers: [.command, .shift]))
        var state = WorkbenchState()
        XCTAssertEqual(command.typingStyle(in: state), .boldsymbol)
        try state.apply(["hasSelection": true])
        XCTAssertNil(command.typingStyle(in: state))
        try state.apply(["hasSelection": false, "mode": "characters"])
        XCTAssertNil(command.typingStyle(in: state))
    }

    func testCharactersOnlyDisablesRebuildAndRulerWithLocalizedNotice() throws {
        let bridge = DesktopBridge()
        XCTAssertFalse(bridge.state.canRebuildSelectedFormula)
        let messages = ["zh": "结构只读。", "en": "Structure is read-only."]
        try bridge.applyWorkbenchStatePayload([
            "selected": 0, "selectedCharactersOnly": true, "selectedFormulaMessages": messages,
            "mode": "characters", "message": "已读取 1 个 MathType 对象"
        ])
        XCTAssertFalse(bridge.state.readOnly)
        XCTAssertFalse(bridge.state.canRebuildSelectedFormula)
        XCTAssertFalse(bridge.canInsertStructure)
        XCTAssertTrue(bridge.rulerStore.snapshot.disabled)
        XCTAssertEqual(StatusSnapshot(bridge.state, language: .simplifiedChinese).displayedStatusText, messages["zh"])
        XCTAssertEqual(StatusSnapshot(bridge.state, language: .english).displayedStatusText, messages["en"])
        try bridge.applyWorkbenchStatePayload(["statusError": true, "statusDetail": "Preview failed"])
        XCTAssertEqual(bridge.statusStore.snapshot.displayedStatusText, "Preview failed")
        XCTAssertTrue(bridge.rulerStore.snapshot.disabled)
        try bridge.applyWorkbenchStatePayload([
            "selected": 1, "selectedCharactersOnly": false, "selectedFormulaMessages": NSNull(),
            "mode": "rebuild", "statusError": false
        ])
        XCTAssertTrue(bridge.state.canRebuildSelectedFormula)
        XCTAssertTrue(bridge.canInsertStructure)
        XCTAssertFalse(bridge.rulerStore.snapshot.disabled)
        XCTAssertNil(bridge.statusStore.snapshot.formulaNotice)
    }

    func testGreekPrefixTemporarilyTakesPrecedenceOverErrors() {
        var state = WorkbenchState()
        state.statusError = true
        state.statusDetail = "Previous error"
        for prompt in ["希腊字母前缀 (G)：等待按键…", "Greek prefix (G): Waiting for a key…"] {
            state.message = prompt
            let status = StatusSnapshot(state)
            XCTAssertTrue(status.awaitingGreekLetter)
            XCTAssertFalse(status.hasAlert)
            XCTAssertEqual(status.displayedStatusText, prompt)
        }
        state.message = ""
        XCTAssertTrue(StatusSnapshot(state).hasAlert)
        XCTAssertEqual(StatusSnapshot(state).displayedStatusText, state.statusDetail)
    }

    func testMatchedCardAndCompactControlsFitTheInspectorInBothLanguages() {
        // 300 pt minus scroll margins (28), card insets (22) and button padding (16).
        let available: CGFloat = 234
        for language in [InterfaceLanguage.english, .simplifiedChinese] {
            for matched in [true, false] {
                let label = MathTypeFactoryLabel(matched: matched, language: language)
                    .font(.system(size: 11.5, weight: .semibold))
                    .environment(\.locale, language.locale)
                let host = NSHostingController(rootView: label)
                let size = host.sizeThatFits(in: CGSize(width: available, height: 100))
                XCTAssertLessThanOrEqual(size.width, available)
                XCTAssertGreaterThanOrEqual(size.height, 26)
                XCTAssertLessThan(size.height, 65)
            }
            XCTAssertLessThan((language.text("MathType 原版匹配") as NSString).size(withAttributes: [
                .font: NSFont.systemFont(ofSize: 11.5, weight: .semibold)
            ]).width, available - 26 - 8 - 20)
        }
        XCTAssertEqual(InterfaceLanguage.english.compactStyleTitle(.boldsymbol), "B+I")
        XCTAssertEqual(InterfaceLanguage.english.text("复制公式图片"), "Copy Image")
        XCTAssertEqual(InterfaceLanguage.english.text("安装 Word 插件…"), "Install Add-in…")
        for key in ["本地自备字体…", "检查编号与引用…", "AI 与 Agent 接入中心…", "保存自定义预设…",
                    "保存排版预设…", "管理自定义预设…", "选区转文本", "插入文本槽", "希腊字母前缀"] {
            XCTAssertNotEqual(InterfaceLanguage.english.text(key), key)
            XCTAssertEqual(InterfaceLanguage.simplifiedChinese.text(key), key)
        }
    }

    func testQuickExportRespectsPreferencesWithoutSwitchingStoredFormat() throws {
        let domain = "NativeWorkbenchUITests." + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: domain))
        defer { defaults.removePersistentDomain(forName: domain) }
        let original = ExportGraphicSettings(format: .tiff, dpi: 1200, background: .white, compactBounds: true)
        original.save(to: defaults)
        for format in [ExportGraphicFormat.pdf, .svg, .png] {
            let payload = ExportGraphicSettings.quickExportPayload(for: format, from: defaults)
            XCTAssertEqual(payload["format"] as? String, format.rawValue)
            XCTAssertEqual(payload["dpi"] as? Int, format.isRaster ? 1200 : nil)
            XCTAssertEqual(payload["background"] as? String, "white")
            XCTAssertEqual(payload["compactInline"] as? Bool, true)
        }
        XCTAssertEqual(ExportGraphicSettings.load(from: defaults), original)
    }
}
