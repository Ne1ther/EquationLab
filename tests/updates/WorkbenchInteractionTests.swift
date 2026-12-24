import AppKit
import SwiftUI
import XCTest
@testable import EquationLab

@MainActor
final class WorkbenchInteractionTests: XCTestCase {
    func testDocumentToolsWaitForCompleteFreshSourceAndOfferAppropriateRecovery() throws {
        var state = WorkbenchState()
        XCTAssertEqual(DocumentToolAvailability(state: state), .noDocument)
        state.wordDocumentReadState = .loading
        XCTAssertEqual(DocumentToolAvailability(state: state), .loading)
        state.wordDocumentReadState = .failed
        let failed = DocumentToolAvailability(state: state)
        XCTAssertEqual(failed, .loadFailed)
        XCTAssertEqual(failed.refreshAction, "nativeRetryWordDocumentRead")

        state.documentPath = "/tmp/document-copy.docx"
        XCTAssertEqual(DocumentToolAvailability(state: state), .ready, "A prior Word open failure does not block an active DOCX copy")
        state.objects = [try JSONDecoder().decode(SidebarFormula.self, from: Data(#"{"id":0,"numberStatus":"stale"}"#.utf8))]
        let stale = DocumentToolAvailability(state: state)
        XCTAssertEqual(stale, .staleNumbers)
        XCTAssertEqual(stale.refreshAction, "nativeRefreshWordWorkspace")

        state.busy = true
        XCTAssertEqual(DocumentToolAvailability(state: state), .busy)
        XCTAssertNil(DocumentToolAvailability(state: state).refreshAction)
        state.busy = false
        state.wordDocumentContextMissing = true
        let contextMissing = DocumentToolAvailability(state: state)
        XCTAssertEqual(contextMissing, .contextMissing)
        XCTAssertEqual(contextMissing.refreshAction, "nativeRebindWordDocument")
        state.wordDocumentRebinding = true
        XCTAssertEqual(DocumentToolAvailability(state: state), .loading)
        state.wordDocumentRebinding = false
        state.wordDocumentContextMissing = false
        state.wordOutcomeUnknown = true
        XCTAssertEqual(DocumentToolAvailability(state: state), .unconfirmedSave)
        XCTAssertNil(DocumentToolAvailability(state: state).refreshAction)
    }

    func testCommandSearchReturnUsesVisibleTemplateBeforeMatchingCatalogEntry() {
        let template = FormulaTemplate(id: "basic-fraction", label: "分式", hint: "普通分式", category: "分式", latex: #"\frac{#0}{#1}"#)
        let catalog = CatalogItem(id: "compact-fraction", category: "分式", group: "small", label: "紧凑分式",
                                  latex: #"\tfrac{a}{b}"#, sample: "", hint: "紧凑分式", originalToken: nil, sourceStatus: "verified-local")
        let letter = EquationLetter(id: "fraction-letter", family: "test", pair: 0, name: "Fraction letter",
                                    symbol: "x", latex: "x", kind: "lower", requiresUnicodeFont: false)
        let results = CommandSearchResults(query: " \tFRACTION\n", commands: [("fraction-settings", "Fraction settings", "gear")],
                                           templates: [template], letters: [letter], catalog: [catalog], localize: {
            $0.contains("分式") ? "Fraction" : $0
        })
        XCTAssertEqual(results.commands.map(\.id), ["fraction-settings"])
        XCTAssertEqual(results.letters.map(\.id), [letter.id])
        XCTAssertEqual(results.templates.map(\.id), [template.id])
        XCTAssertEqual(results.catalog.map(\.id), [catalog.id])

        // Disabled command and letter rows must not block the first enabled section below them.
        let match = results.firstEnabledMatch(commandAvailable: { _ in false }, letterAvailable: { _ in false }, canInsertTemplates: true)
        guard case .template(let matched)? = match else { return XCTFail("Expected the visible template before the catalog result") }
        XCTAssertEqual(matched.id, template.id)
        XCTAssertNil(results.firstEnabledMatch(commandAvailable: { _ in false }, letterAvailable: { _ in false }, canInsertTemplates: false))
    }

    func testCommandSearchReturnDoesNothingOnBlankQueryAndKeepsBrowseRows() {
        let results = CommandSearchResults(query: " \n\u{3000}", commands: [("new", "New equation", "plus")],
                                           templates: [], letters: [], catalog: [], localize: { $0 })
        XCTAssertEqual(results.commands.first?.id, "new")
        XCTAssertNil(results.firstEnabledMatch(commandAvailable: { _ in true }, letterAvailable: { _ in true }, canInsertTemplates: true))
    }

    private func userFonts(enabled: Bool, imported: Bool) throws -> UserFontsStatus {
        let groups = ["windowsSymbol": imported, "mtExtra": imported, "euclid": imported]
        let payload: [String: Any] = [
            "enabled": enabled, "active": enabled && imported, "dir": "/tmp/isolated/UserFonts",
            "fileCount": imported ? 18 : 0, "detectedGroups": groups,
            "detectedFamilies": imported ? ["Symbol", "MT Extra", "Euclid", "Euclid Symbol", "Euclid Math Two"] : []
        ]
        return try XCTUnwrap(UserFontsStatus.decode(imported ? ["status": payload] : payload))
    }

    func testUserFontsBadgeSeparatesDetectedSetsFromFilesAndActiveFonts() throws {
        let empty = try userFonts(enabled: true, imported: false)
        let enabled = try userFonts(enabled: true, imported: true)
        let disabled = try userFonts(enabled: false, imported: true)
        XCTAssertEqual(empty.badge, .empty)
        XCTAssertEqual(enabled.badge, .enabled(3))
        XCTAssertEqual(disabled.badge, .disabled)
        XCTAssertTrue(empty.pickerFamilies.isEmpty)
        XCTAssertTrue(disabled.pickerFamilies.isEmpty)
        XCTAssertEqual(enabled.pickerFamilies, enabled.detectedFamilies)
        XCTAssertEqual(enabled.detectedGroups, disabled.detectedGroups)
        XCTAssertEqual(enabled.fileCount, disabled.fileCount)
        let zh = InterfaceLanguage.simplifiedChinese, en = InterfaceLanguage.english
        XCTAssertEqual(zh.userFontsBadge(empty.badge), "未导入")
        XCTAssertEqual(zh.userFontsBadge(enabled.badge), "已启用 · 3 套")
        XCTAssertEqual(zh.userFontsBadge(disabled.badge), "已停用")
        XCTAssertEqual(en.userFontsBadge(empty.badge), "Not imported")
        XCTAssertEqual(en.userFontsBadge(enabled.badge), "Enabled · 3 sets")
        XCTAssertEqual(en.userFontsBadge(disabled.badge), "Disabled")
        XCTAssertEqual(zh.userFontFileCount(enabled.fileCount), "已导入 18 个字体文件")
        XCTAssertEqual(en.userFontFileCount(1), "1 font file imported")
        XCTAssertEqual(try userFonts(enabled: false, imported: false).badge, .empty)
        let forced = try XCTUnwrap(UserFontsStatus.decode([
            "dir": "/tmp/isolated", "enabled": false, "forcedDisabled": true, "active": false, "fileCount": 1,
            "detectedGroups": ["windowsSymbol": false, "mtExtra": true, "euclid": false], "detectedFamilies": ["MT Extra"]
        ]))
        XCTAssertEqual(forced.forcedDisabled, true)
        XCTAssertEqual(forced.badge, .disabled)
        XCTAssertTrue(forced.detectedGroups.mtExtra)
        XCTAssertTrue(forced.pickerFamilies.isEmpty)
        XCTAssertNil(UserFontsStatus.decode(["error": "offline"]))
    }

    func testUserFontsSheetUsesLocalInstructionsInBothLanguages() {
        let en = InterfaceLanguage.english
        XCTAssertEqual(en.text("本地自备字体"), "Local Fonts")
        XCTAssertEqual(en.text("启用本地自备字体"), "Enable local fonts")
        XCTAssertEqual(en.text("已就绪"), "Ready")
        XCTAssertEqual(en.text("导入字体文件…"), "Import Font Files…")
        XCTAssertEqual(en.text("在访达中打开"), "Open in Finder")
        XCTAssertEqual(en.text("清空…"), "Clear…")
        XCTAssertNil(en.userFontsSkipped([]))
        XCTAssertTrue(en.userFontsSkipped([["reason": "file-limit"]])?.contains("64") == true)
        XCTAssertTrue(en.userFontsSkipped([["reason": "already-exists"]])?.contains("unchanged") == true)
        XCTAssertTrue(en.text("Equation Lab 不内置也不分发任何商业字体（如 Windows Symbol、MT Extra、Euclid）。").contains("does not bundle or distribute"))
        for language in [InterfaceLanguage.simplifiedChinese, .english] {
            let guide = language.userFontGuide
            XCTAssertEqual(guide.count, 3)
            XCTAssertTrue(guide[0].contains("C:\\Windows\\Fonts\\"))
            XCTAssertTrue(guide[1].contains("symbol.ttf"))
            XCTAssertTrue(guide[1].contains("mtextra.ttf"))
            XCTAssertTrue(guide[1].contains("euclid*.ttf"))
            XCTAssertTrue(guide[2].contains(language.text("导入字体文件…")))
        }
    }

    func testUserFontsRefreshPickerWithoutRegisteringOrChangingTheValue() throws {
        let family = "ELPrivateFamilyFixture"
        let groups = ["windowsSymbol": false, "mtExtra": false, "euclid": false]
        let imported = try XCTUnwrap(UserFontsStatus.decode([
            "dir": "/tmp/isolated", "enabled": true, "active": true, "fileCount": 2,
            "detectedGroups": groups, "detectedFamilies": [family, family.lowercased()]
        ]))
        XCTAssertEqual(imported.badge, .enabled(1))
        let store = RenderStore<UserFontsStatus?>(nil)
        let picker = FontFamilyPicker(value: .constant("Original"), placeholder: "", accessibilityLabel: "", userFonts: store)
        let coordinator = picker.makeCoordinator()
        let view = NSComboBox()
        let count = coordinator.numberOfItems(in: view)
        store.update(imported)
        coordinator.updateFamilies(in: view)
        XCTAssertEqual(coordinator.numberOfItems(in: view), count + 1)
        XCTAssertEqual(coordinator.comboBox(view, completedString: family.lowercased()), family)
        XCTAssertFalse(NSFontManager.shared.availableFontFamilies.contains(family))
        store.update(try userFonts(enabled: false, imported: true))
        coordinator.updateFamilies(in: view)
        XCTAssertEqual(coordinator.numberOfItems(in: view), count)
        XCTAssertNil(coordinator.comboBox(view, completedString: family))
        XCTAssertEqual(coordinator.committedValue, "Original")
    }

    func testFontFamilyFieldRestoresBlankAndCommitsCanonicalFamilyOnce() throws {
        let family = try XCTUnwrap(NSFontManager.shared.availableFontFamilies.first { $0 != $0.lowercased() })
        var value = "Existing Word Font"
        var writes: [String] = []
        let picker = FontFamilyPicker(value: Binding(get: { value }, set: { value = $0; writes.append($0) }),
                                     placeholder: "Font family", accessibilityLabel: "Font family", userFonts: RenderStore(nil))
        let coordinator = picker.makeCoordinator()
        let comboBox = NSComboBox()
        let endEditing = Notification(name: NSControl.textDidEndEditingNotification, object: comboBox)

        comboBox.stringValue = " \t "
        coordinator.controlTextDidEndEditing(endEditing)
        XCTAssertEqual(comboBox.stringValue, "Existing Word Font")
        XCTAssertTrue(writes.isEmpty)

        comboBox.stringValue = "  \(family.lowercased())  "
        coordinator.controlTextDidEndEditing(endEditing)
        XCTAssertEqual(comboBox.stringValue, family)
        XCTAssertEqual(value, family)

        coordinator.controlTextDidEndEditing(endEditing)
        XCTAssertEqual(writes, [family])

        // A family authored in Word may need to round trip without being installed here.
        comboBox.stringValue = "  Document Font From Another Workstation  "
        coordinator.controlTextDidEndEditing(endEditing)
        XCTAssertEqual(comboBox.stringValue, "Document Font From Another Workstation")
        XCTAssertEqual(value, "Document Font From Another Workstation")
    }

    func testFontFamilyFieldRejectsControlsAndOversizedUTF8BeforeTrimming() {
        var value = "Georgia"
        var invalid = false
        let picker = FontFamilyPicker(value: Binding(get: { value }, set: { value = $0 }),
                                      placeholder: "Font family", accessibilityLabel: "Font family",
                                      invalidFamily: Binding(get: { invalid }, set: { invalid = $0 }), userFonts: RenderStore(nil))
        let coordinator = picker.makeCoordinator()
        let comboBox = NSComboBox()
        let endEditing = Notification(name: NSControl.textDidEndEditingNotification, object: comboBox)
        for raw in ["Arial\t", "Arial\u{85}", "Arial\u{200D}", String(repeating: "字", count: 43),
                    String(repeating: " ", count: 125) + "Arial"] {
            comboBox.stringValue = raw
            coordinator.controlTextDidEndEditing(endEditing)
            XCTAssertTrue(invalid)
            XCTAssertEqual(value, "Georgia")
            XCTAssertEqual(comboBox.stringValue, "Georgia")
        }
        comboBox.stringValue = "Avenir Next"
        coordinator.controlTextDidEndEditing(endEditing)
        XCTAssertFalse(invalid)
        XCTAssertEqual(value, "Avenir Next")
        XCTAssertTrue(SelectionStyleStore.validFamily(String(repeating: "字", count: 42) + "AB"))
    }

    func testRulerDragPreservesOriginalPositionOnCollisionAndDeletesOutOfBounds() {
        let first = RulerTab(position: 640, type: 0)
        let second = RulerTab(position: 1280, type: 2)
        let current = [first, second]
        let scale: CGFloat = 2.0

        // Dropping onto an existing tab stop's position preserves the original tab stops.
        let collision = EquationRuler.tabsAfterDrag(
            current,
            dragging: first,
            location: CGPoint(x: 40 * scale, y: 20), // 40 pt * 32 = 1280
            horizontalTranslation: 20 * scale,
            width: 300,
            scale: scale
        )
        XCTAssertNil(collision)

        // Dropping onto its own position is a no-op.
        let samePosition = EquationRuler.tabsAfterDrag(
            current,
            dragging: first,
            location: CGPoint(x: 20 * scale, y: 20), // 20 pt * 32 = 640
            horizontalTranslation: 0,
            width: 300,
            scale: scale
        )
        XCTAssertNil(samePosition)

        // Dropping to a free position inside bounds moves the tab and keeps its type.
        let moved = EquationRuler.tabsAfterDrag(
            current,
            dragging: first,
            location: CGPoint(x: 30 * scale, y: 25), // 30 pt * 32 = 960
            horizontalTranslation: 10 * scale,
            width: 300,
            scale: scale
        )
        XCTAssertEqual(moved, [second, RulerTab(position: 960, type: 0)])

        // Dragging out of bounds explicitly deletes the tab stop.
        for point in [
            CGPoint(x: 30 * scale, y: -20),
            CGPoint(x: 30 * scale, y: 60),
            CGPoint(x: -5, y: 20),
            CGPoint(x: 305, y: 20)
        ] {
            let deleted = EquationRuler.tabsAfterDrag(
                current,
                dragging: first,
                location: point,
                horizontalTranslation: point.x - 20 * scale,
                width: 300,
                scale: scale
            )
            XCTAssertEqual(deleted, [second])
        }
    }

    func testRulerDragPreservesPointerGrabOffset() {
        let tab = RulerTab(position: 40 * 32, type: 2)
        let scale: CGFloat = 50 * 0.29 / 12
        let pointerAfterDrag = CGPoint(x: 40 * scale + 8 + 4, y: 25)
        let updated = EquationRuler.tabsAfterDrag([tab], dragging: tab, location: pointerAfterDrag,
                                                 horizontalTranslation: 4, width: 300, scale: scale)
        XCTAssertEqual(updated, [RulerTab(position: 43 * 32, type: 2)])
    }

    func testRulerTapAndDragRejectUnrepresentablePositions() {
        XCTAssertEqual(EquationRuler.tabPosition(at: 1023, scale: 1), 1023 * 32)
        XCTAssertNil(EquationRuler.tabPosition(at: 1024, scale: 1))
        XCTAssertNil(EquationRuler.tabPosition(at: 100, scale: 0))
        XCTAssertNil(EquationRuler.tabPosition(at: .infinity, scale: 1))
        let tab = RulerTab(position: 32, type: 0)
        XCTAssertNil(EquationRuler.tabsAfterDrag([tab], dragging: tab, location: CGPoint(x: 1024, y: 25),
                                                horizontalTranslation: 1023, width: 1200, scale: 1))
    }

    func testUndoRedoRoutingPrefersNativeFieldEditorWithoutInterceptingTextInput() {
        let fieldEditor = NSTextView()
        fieldEditor.isFieldEditor = true
        fieldEditor.isEditable = true

        let textEditor = NSTextView()
        textEditor.isFieldEditor = false
        textEditor.isEditable = true

        let readOnlyText = NSTextView()
        readOnlyText.isFieldEditor = false
        readOnlyText.isEditable = false

        let nonTextView = NSView()

        XCTAssertTrue(NativeTextInputMonitor.isNativeTextInput(fieldEditor))
        XCTAssertTrue(NativeTextInputMonitor.isNativeTextInput(textEditor))
        XCTAssertFalse(NativeTextInputMonitor.isNativeTextInput(readOnlyText))
        XCTAssertFalse(NativeTextInputMonitor.isNativeTextInput(nonTextView))
        XCTAssertFalse(NativeTextInputMonitor.isNativeTextInput(nil))

        // Native field editor always gets Cmd+Z / Shift+Cmd+Z even when equation cannot undo or is busy.
        XCTAssertEqual(
            NativeTextInputMonitor.routeUndoRedo(responder: fieldEditor, busy: true, canPerformEquationAction: false),
            .nativeText
        )
        XCTAssertEqual(
            NativeTextInputMonitor.routeUndoRedo(responder: textEditor, busy: false, canPerformEquationAction: true),
            .nativeText
        )

        // Non-text focus (WebView, toolbar, ruler, read-only text) routes to equation history when enabled.
        XCTAssertEqual(
            NativeTextInputMonitor.routeUndoRedo(responder: nonTextView, busy: false, canPerformEquationAction: true),
            .equation
        )
        XCTAssertEqual(
            NativeTextInputMonitor.routeUndoRedo(responder: readOnlyText, busy: false, canPerformEquationAction: true),
            .equation
        )
        XCTAssertEqual(
            NativeTextInputMonitor.routeUndoRedo(responder: nonTextView, busy: true, canPerformEquationAction: true),
            .none
        )
        XCTAssertEqual(
            NativeTextInputMonitor.routeUndoRedo(responder: nonTextView, busy: false, canPerformEquationAction: false),
            .none
        )
    }
}
