import SwiftUI
import AppKit

enum WorkbenchUndoTarget: Equatable {
    case nativeText
    case equation
    case none
}

@MainActor
final class NativeTextInputMonitor: ObservableObject {
    static let shared = NativeTextInputMonitor()
    @Published private(set) var isNativeTextFocused = false

    private var keyWindowObservation: NSKeyValueObservation?
    private var firstResponderObservation: NSKeyValueObservation?
    private var notificationTokens: [NSObjectProtocol] = []

    init(observeApplication: Bool = true) {
        guard observeApplication else { return }
        let center = NotificationCenter.default
        let names: [Notification.Name] = [
            NSWindow.didBecomeKeyNotification,
            NSWindow.didResignKeyNotification,
            NSText.didBeginEditingNotification,
            NSText.didEndEditingNotification,
            NSControl.textDidBeginEditingNotification,
            NSControl.textDidEndEditingNotification
        ]
        notificationTokens = names.map { name in
            center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in self?.refresh() }
            }
        }
        if let app = NSApp {
            keyWindowObservation = app.observe(\.keyWindow, options: [.initial, .new]) { [weak self] _, _ in
                Task { @MainActor in self?.attachToKeyWindow() }
            }
        }
        attachToKeyWindow()
    }

    deinit {
        for token in notificationTokens {
            NotificationCenter.default.removeObserver(token)
        }
    }

    static func isNativeTextInput(_ responder: NSResponder?) -> Bool {
        guard let text = responder as? NSText else { return false }
        return text.isFieldEditor || text.isEditable
    }

    static func routeUndoRedo(
        responder: NSResponder?,
        busy: Bool,
        canPerformEquationAction: Bool
    ) -> WorkbenchUndoTarget {
        if isNativeTextInput(responder) {
            return .nativeText
        }
        return (!busy && canPerformEquationAction) ? .equation : .none
    }

    private func attachToKeyWindow() {
        firstResponderObservation = nil
        if let window = NSApp?.keyWindow {
            firstResponderObservation = window.observe(\.firstResponder, options: [.initial, .new]) { [weak self] _, _ in
                Task { @MainActor in self?.refresh() }
            }
        }
        refresh()
    }

    func refresh() {
        let focused = Self.isNativeTextInput(NSApp?.keyWindow?.firstResponder)
        if isNativeTextFocused != focused {
            isNativeTextFocused = focused
        }
    }
}

extension EquationSelectionStyle {
    var shortcut: KeyboardShortcut? {
        switch self {
        case .mathrm: KeyboardShortcut("r", modifiers: [.command, .option])
        case .mathbf: KeyboardShortcut("b")
        case .mathit: KeyboardShortcut("i")
        case .boldsymbol: KeyboardShortcut("b", modifiers: [.command, .shift])
        case .default, .mixed, .mathsf, .mathtt: nil
        }
    }
}

// The inspector, Style / Format menus and command search all send the same
// actions. IDs also let users find annotations by their LaTeX command names.
enum SelectionCommand: Identifiable {
    case slot(EquationSelectionSlot?)
    case style(EquationSelectionStyle)
    case dialog(SelectionStyleStore.Dialog)
    case color(EquationSelectionColor?)
    case wrap(EquationSelectionAnnotation)

    static let fontChoices: [Self] = [.slot(nil)] + EquationSelectionSlot.allCases.map { .slot($0) }
        + [.dialog(.font), .style(.mathsf), .style(.mathtt)]
    static let faces = EquationSelectionStyle.faces.map(Self.style)
    static let colors: [Self] = EquationSelectionColor.allCases.map { .color($0) } + [.dialog(.color), .color(nil)]
    static let annotations = EquationSelectionAnnotation.allCases.map(Self.wrap)
    static let all = fontChoices + faces + colors + annotations
    static let byID = Dictionary(uniqueKeysWithValues: all.map { ($0.id, $0) })

    var id: String {
        switch self {
        case .slot(let slot): "slot.\(slot?.rawValue ?? 0)"
        case .style(let style): "style.\(style.rawValue)"
        case .dialog(let dialog): "dialog.\(dialog.rawValue)"
        case .color(let color): "color.\(color?.rawValue ?? "clear")"
        case .wrap(let annotation): "wrap.\(annotation.rawValue)"
        }
    }

    var titleKey: String {
        switch self {
        case .slot(let slot): slot?.titleKey ?? "数学默认"
        case .style(let style): style.titleKey
        case .dialog(let dialog): dialog.titleKey
        case .color(let color): color?.titleKey ?? "恢复默认颜色"
        case .wrap(let annotation): annotation.titleKey
        }
    }

    var shortcut: KeyboardShortcut? {
        if case .style(let style) = self { return style.shortcut }
        return nil
    }

    var typingStyle: EquationSelectionStyle? {
        guard case .style(let style) = self, EquationSelectionStyle.faces.contains(style) else { return nil }
        return style
    }

    func typingStyle(in state: WorkbenchState) -> EquationSelectionStyle? {
        state.canInsertStructure && !state.hasSelection ? typingStyle : nil
    }

    private var group: (title: String, icon: String) {
        switch self {
        case .color, .dialog(.color): ("选中字符颜色", "paintpalette")
        case .wrap: ("标注选中内容", "pencil.tip")
        default: ("选中字符样式", "textformat")
        }
    }

    func searchItem(language: InterfaceLanguage) -> CommandSearchResults.Command {
        (id, language.text(group.title) + " · " + language.text(titleKey), group.icon)
    }

    var searchAlias: String {
        switch self {
        case .wrap(let annotation): "\\" + annotation.rawValue
        case .style(let style): "\\" + style.rawValue
        case .color(let color): color?.rawValue ?? ""
        default: ""
        }
    }

    func isAvailable(in state: WorkbenchState) -> Bool {
        switch self {
        case .dialog(.color), .color: state.canStyleColor
        case .wrap: state.canWrapSelection
        default: state.canStyleFont
        }
    }

    @MainActor func perform(on bridge: DesktopBridge, fromSearch: Bool = false) {
        guard isAvailable(in: bridge.state) else { return }
        switch self {
        case .slot(let slot): bridge.applySelectionSlot(slot)
        case .style(let style): bridge.applySelectionStyle(style)
        case .color(let color): bridge.applySelectionColor(color?.rawValue)
        case .wrap(let annotation): bridge.wrapSelection(annotation)
        case .dialog(let dialog):
            if fromSearch { bridge.selectionStyleStore.pendingDialog = dialog }
            else { bridge.selectionStyleStore.dialog = dialog }
        }
    }
}

// Only the primary shortcut belongs to AppKit. Alternate Control chords
// stay in the canvas so native text fields retain their editing shortcuts.
struct ClassicShortcut {
    let command: String
    let key: KeyboardShortcut
    let primary: String
    let alternate: String?
    var hint: String { [primary, alternate].compactMap { $0 }.joined(separator: " / ") }

    init(_ command: String, _ key: KeyboardShortcut, _ primary: String, _ alternate: String? = nil) {
        self.command = command
        self.key = key
        self.primary = primary
        self.alternate = alternate
    }

    static let matrix = Self("matrix", KeyboardShortcut("m", modifiers: [.command, .shift]), "⇧⌘M")
    static let greek = Self("greek", KeyboardShortcut("g", modifiers: .control), "⌃G")
    static let text = Self("text", KeyboardShortcut("e", modifiers: [.command, .shift]), "⇧⌘E")
    private static let structures: [String: Self] = [
        "分式": Self("fraction", KeyboardShortcut("f"), "⌘F", "⌃F"),
        "斜分式": Self("slashFraction", KeyboardShortcut("/"), "⌘/"),
        "根号": Self("sqrt", KeyboardShortcut("r"), "⌘R", "⌃R"),
        "n次根": Self("nthRoot", KeyboardShortcut("r", modifiers: [.control, .option]), "⌃⌥R"),
        "下标": Self("subscript", KeyboardShortcut("l"), "⌘L"),
        "上标": Self("superscript", KeyboardShortcut("e"), "⌘E", "⌃H"),
        "上下标": Self("scripts", KeyboardShortcut("j"), "⌘J"),
        "圆括号": Self("parentheses", KeyboardShortcut("("), "⌘("),
        "方括号": Self("brackets", KeyboardShortcut("["), "⌘["),
        "花括号": Self("braces", KeyboardShortcut("{"), "⌘{")
    ]

    static func template(_ item: FormulaTemplate) -> Self? {
        if item.id == "matrix:custom" { return .matrix }
        if item.category == "积分与求和", item.hint == "积分" {
            return Self("integral", KeyboardShortcut("i", modifiers: [.command, .shift]), "⇧⌘I", "⌃I")
        }
        return item.category == "常用结构" ? structures[item.hint] : nil
    }
}

extension DesktopBridge {
    var canInsertStructure: Bool { state.canInsertStructure }

    var saveCommandLabel: String {
        if editorActionStore.snapshot.canUpdateWordKeepingEditor { return "更新到 Word（继续编辑）" }
        guard wordSessionActive else { return "另存 Word 副本…" }
        return wordSessionIsInsertion ? "完成并插入" : "更新公式"
    }

    func canRunWorkbenchCommand(_ id: String) -> Bool {
        if let command = SelectionCommand.byID[id] { return command.isAvailable(in: state) }
        if SceneSizePreset(rawValue: id) != nil { return inspectorStore.snapshot.canApplySizePreset }
        switch id {
        case "new": return !state.busy && !state.wordLiveUpdating && !state.wordOutcomeUnknown
        case "restore-draft": return state.draftRecovery.available && state.draftRecovery.restored != true && !state.busy && !state.wordLiveUpdating && !state.wordOutcomeUnknown
        case "open": return !state.busy && !state.wordLiveUpdating && !editorActionStore.snapshot.wordSessionActive
        case "save":
            guard !state.busy && !state.wordOutcomeUnknown else { return false }
            if editorActionStore.snapshot.canUpdateWordKeepingEditor {
                // WebKit awaits validation of the latest draft, including when
                // ⌘S arrives between a keystroke and its preview result.
                return !state.readOnly && !state.wordDocumentUnavailable && editorActionStore.snapshot.hasLatex
            }
            return !state.wordLiveUpdating && editorActionStore.snapshot.canExport
        case "undo-word-update": return editorActionStore.snapshot.canUndoWordUpdate
        case "word-commit":
            return editorActionStore.snapshot.wordSessionActive && editorActionStore.snapshot.canExport &&
                !state.busy && !state.wordLiveUpdating && !state.wordOutcomeUnknown
        case "copyPNG", "exportGraphic": return editorActionStore.snapshot.canExport && !state.busy
        case "favorite": return favoriteToggleStore.snapshot.canToggleFavorite
        case "copyLatex": return editorActionStore.snapshot.hasLatex && !state.busy
        case "install": return !installationRunning
        case "keyboard", "user-fonts", "manage-presets": return !state.busy
        case "save-preset", "save-layout": return !state.busy && !state.readOnly && !state.sizes.isEmpty
        case "audit": return inspectorStore.snapshot.documentToolAvailability == .ready && state.activeHost != "powerpoint"
        case "text", "greek", "matrix": return canInsertStructure
        case "fonts", "spacing", "document", "letters", "office-plugins", "ai", "compatibility": return true
        default: return false
        }
    }

    func runWorkbenchCommand(_ id: String) {
        guard canRunWorkbenchCommand(id) else { return }
        if let command = SelectionCommand.byID[id] {
            command.perform(on: self)
            return
        }
        if let preset = SceneSizePreset(rawValue: id) {
            applySizePreset(preset)
            return
        }
        switch id {
        case "new": invoke("nativeNew")
        case "restore-draft": invoke("nativeRestoreDraft")
        case "open": invoke("nativeOpen")
        case "save":
            if editorActionStore.snapshot.canUpdateWordKeepingEditor { invoke("nativeUpdateWordKeepingEditor") }
            else if wordSessionActive { invoke("nativeCommitWordSession") }
            else if state.canSaveEdit { action("click", ["id": "save-edit"]) }
            else { invoke("nativeExport") }
        case "undo-word-update": invoke("nativeUndoLastWordUpdate")
        case "word-commit": invoke("nativeCommitWordSession")
        case "fonts": inspectorTab = .style; showInspector = true
        case "spacing": inspectorTab = .spacing; showInspector = true
        case "document": inspectorTab = .document; showInspector = true
        case "keyboard": action("click", ["id": "keyboard"])
        case "letters": showLetterLibrary = true
        case "favorite": toggleCurrentFavorite(favoriteToggleStore.snapshot)
        case "copyLatex": action("click", ["id": "copy-latex"])
        case "copyPNG": action("click", ["id": "copy-png"])
        case "exportGraphic": showExportGraphic = true
        case "install": installWordPlugin()
        case "office-plugins": officePluginPresentation.present()
        case "compatibility": showCompatibility = true
        case "ai": officePluginPresentation.present(showsSkillFirst: true)
        case "user-fonts": showUserFontsSheet = true
        case "save-preset": presentUserPresets(.save, kind: .style)
        case "save-layout": presentUserPresets(.save, kind: .layout)
        case "manage-presets": presentUserPresets(.manage, kind: inspectorTab == .spacing ? .layout : .style)
        case "audit": invoke("nativeDocumentAudit")
        case "matrix": openMatrixBuilder()
        case "text", "greek": action("classicShortcut", ["command": id])
        default: break
        }
    }

    // Queue even non-sheet commands. Open/save actions may need an AppKit file
    // panel, which must wait for the search sheet's onDismiss too.
    func queueSearchResult(_ match: CommandSearchResults.Match) -> Bool {
        guard showCommands, pendingSearchAction == nil else { return false }
        switch match {
        case .command(let id):
            guard canRunWorkbenchCommand(id) else { return false }
            pendingSearchAction = { $0.runWorkbenchCommand(id) }
        case .letter(let item):
            guard canInsertStructure, item.isAvailable(lowercaseGreekFont: state.fonts.first { $0.id == "font-4" }?.value ?? "Symbol") else { return false }
            pendingSearchAction = {
                if $0.canInsertStructure { $0.action("insertLetter", ["latex": item.latex]) }
            }
        case .template(let item):
            guard canInsertStructure else { return false }
            pendingSearchAction = { $0.runTemplate(item) }
        case .catalog(let item):
            guard canInsertStructure else { return false }
            pendingSearchAction = {
                if $0.canInsertStructure { $0.insertCatalogItem(item) }
            }
        }
        return true
    }

    func runTemplate(_ item: FormulaTemplate) {
        guard canInsertStructure else { return }
        if item.id == "matrix:custom" { openMatrixBuilder() }
        else if let shortcut = ClassicShortcut.template(item) {
            action("classicShortcut", ["command": shortcut.command])
        } else {
            action("template", ["id": item.id])
        }
    }
}

struct WorkbenchCommands: Commands {
    static let rulerShortcut = KeyboardShortcut("r", modifiers: [.command, .shift])
    @ObservedObject var bridge: DesktopBridge
    @ObservedObject var updater: AppUpdater
    @ObservedObject private var appearanceState: InterfaceAppearanceState
    @ObservedObject private var actions: EditorActionStore
    @ObservedObject private var availability: RenderStore<MenuAvailability>
    @ObservedObject private var favorites: FavoriteToggleRenderStore
    @ObservedObject private var textFocus = NativeTextInputMonitor.shared

    init(bridge: DesktopBridge, updater: AppUpdater) {
        self.bridge = bridge
        self.updater = updater
        _appearanceState = ObservedObject(wrappedValue: bridge.appearanceState)
        _actions = ObservedObject(wrappedValue: bridge.editorActionStore)
        _availability = ObservedObject(wrappedValue: bridge.menuAvailability)
        _favorites = ObservedObject(wrappedValue: bridge.favoriteToggleStore)
    }
    private var wordSessionSaveLabel: String {
        bridge.wordSessionIsInsertion ? "完成并插入" : "更新公式"
    }
    var body: some Commands {
        commandsPart1
        commandsPart2
        commandsPart3
        commandsPart4
    }

    private func commandButton(_ id: String, _ title: String) -> some View {
        Button(bridge.t(title)) { bridge.runWorkbenchCommand(id) }
            .disabled(!bridge.canRunWorkbenchCommand(id))
    }

    private var editingText: Bool { textFocus.isNativeTextFocused || bridge.webTextFocused }

    @CommandsBuilder private var commandsPart1: some Commands {
        CommandGroup(after: .appInfo) {
            Button(bridge.t("检查更新…")) { updater.check() }
        }
        CommandGroup(replacing: .newItem) {
            WordInsertionMenu(bridge: bridge)
            commandButton("new", "新建独立草稿").keyboardShortcut("n")
            commandButton("open", "打开文件副本…").keyboardShortcut("o")
        }
        CommandGroup(replacing: .saveItem) {
            commandButton("save", bridge.saveCommandLabel)
                .keyboardShortcut("s")
            Button(bridge.t("导出 MathType Word…")) { bridge.invoke("nativeExport") }
                .keyboardShortcut("s", modifiers: [.command, .shift]).disabled(!actions.snapshot.canExport || bridge.state.busy || actions.snapshot.wordSessionActive)
        }
        CommandGroup(after: .saveItem) {
            Menu(bridge.t("导出公式图像")) {
                Button(bridge.t("导出公式图像…")) { bridge.showExportGraphic = true }
                    .keyboardShortcut("e", modifiers: [.command, .option])
                    .disabled(!actions.snapshot.canExport || bridge.state.busy)
                Divider()
                ForEach(ExportGraphicFormat.vectorFormats) { format in
                    Button(format.displayName + "…") {
                        bridge.action("exportGraphic", ExportGraphicSettings.quickExportPayload(for: format))
                    }
                    .disabled(!actions.snapshot.canExport || bridge.state.busy)
                }
                Divider()
                ForEach(ExportGraphicFormat.rasterFormats) { format in
                    Button(format.displayName + "…") {
                        bridge.action("exportGraphic", ExportGraphicSettings.quickExportPayload(for: format))
                    }
                    .disabled(!actions.snapshot.canExport || bridge.state.busy)
                }
            }
            Divider()
            commandButton("restore-draft", "恢复草稿…")
            Toggle(bridge.t("草稿与未保存提醒"), isOn: $bridge.draftPromptsEnabled)
            Divider()
            Button(bridge.t("关闭窗口")) { bridge.editorWindow?.performClose(nil) }.keyboardShortcut("w")
        }
    }

    @MainActor
    private func performUndoRedo(redo: Bool) {
        guard !bridge.updateInstallInputSuspended else { return }
        let responder = NSApp?.keyWindow?.firstResponder
        let canPerform = bridge.webTextFocused || (redo ? availability.snapshot.redo : availability.snapshot.undo)
        switch NativeTextInputMonitor.routeUndoRedo(
            responder: responder,
            busy: bridge.state.busy,
            canPerformEquationAction: canPerform
        ) {
        case .nativeText:
            let selector = Selector((redo ? "redo:" : "undo:"))
            if NSApp?.sendAction(selector, to: nil, from: nil) != true {
                if redo { responder?.undoManager?.redo() } else { responder?.undoManager?.undo() }
            }
        case .equation:
            bridge.action("editorCommand", ["command": redo ? "redo" : "undo"])
        case .none:
            break
        }
    }

    @CommandsBuilder private var commandsPart2: some Commands {
        CommandGroup(replacing: .undoRedo) {
            Button(bridge.t(editingText ? "撤销" : "撤销公式编辑")) {
                performUndoRedo(redo: false)
            }
            .keyboardShortcut("z")
            .disabled(!textFocus.isNativeTextFocused && (bridge.state.busy || (!bridge.webTextFocused && !availability.snapshot.undo)))
            Button(bridge.t(editingText ? "重做" : "重做公式编辑")) {
                performUndoRedo(redo: true)
            }
            .keyboardShortcut("z", modifiers: [.command, .shift])
            .disabled(!textFocus.isNativeTextFocused && (bridge.state.busy || (!bridge.webTextFocused && !availability.snapshot.redo)))
        }
        CommandGroup(after: .pasteboard) {
            Divider()
            Button(bridge.t("复制 LaTeX")) { bridge.action("click", ["id": "copy-latex"]) }
                .disabled(bridge.state.busy || !actions.snapshot.hasLatex)
            Button(bridge.t("复制公式图片")) { bridge.action("click", ["id": "copy-png"]) }.disabled(bridge.state.busy || !actions.snapshot.canExport)
        }
        CommandGroup(after: .sidebar) {
            Button(bridge.t(bridge.showRuler ? "隐藏标尺" : "显示标尺")) { bridge.showRuler.toggle() }
                .keyboardShortcut(Self.rulerShortcut)
            Button(bridge.t(bridge.showInspector ? "隐藏检查器" : "显示检查器")) { bridge.toggleInspector() }
                .keyboardShortcut("i", modifiers: [.command, .option])
            Button(bridge.t("数学键盘")) { bridge.action("click", ["id": "keyboard"]) }.disabled(bridge.state.busy)
            Menu(bridge.t("画布缩放")) {
                Button(bridge.t("放大画布")) { bridge.action("classicShortcut", ["command": "zoomIn"]) }.keyboardShortcut("+")
                Button(bridge.t("缩小画布")) { bridge.action("classicShortcut", ["command": "zoomOut"]) }.keyboardShortcut("-")
                Button(bridge.t("重置画布缩放")) { bridge.action("classicShortcut", ["command": "zoomReset"]) }.keyboardShortcut("0")
                Divider()
                Button(bridge.t("适合窗口")) { bridge.action("zoom", ["value": 0]) }
                ForEach([50, 75, 100, 125, 150, 200, 250, 300], id: \.self) { zoom in
                    Button("\(zoom)%") { bridge.action("zoom", ["value": zoom]) }
                }
            }
            Divider()
            Menu(bridge.t("外观")) {
                Picker(bridge.t("外观"), selection: $appearanceState.selection) {
                    ForEach(InterfaceAppearance.allCases) { option in
                        Text(bridge.t(option.titleKey)).tag(option)
                    }
                }
                .pickerStyle(.inline)
                .labelsHidden()
            }
        }
        CommandMenu(bridge.t("插入")) {
            ForEach(bridge.state.categories, id: \.self) { category in
                Menu(bridge.t(category)) {
                    if category == "希腊字母" {
                        ForEach(["lower", "upper"], id: \.self) { kind in
                            Menu(bridge.t(kind == "upper" ? "大写" : "小写")) {
                                ForEach(LetterCatalog.all.filter { $0.family == "greek" && $0.kind == kind }) { letter in
                                    Button("\(letter.symbol)  \(letter.name)") { bridge.action("insertLetter", ["latex": letter.latex]) }.disabled(bridge.state.readOnly)
                                }
                            }
                        }
                        Button(bridge.t("全部字母…")) { bridge.showLetterLibrary = true }
                    } else {
                        ForEach(bridge.state.templates.filter { $0.category == category }) { item in
                            let shortcut = ClassicShortcut.template(item)
                            let title = item.hint.isEmpty ? item.label : "\(bridge.t(item.hint))  \(item.label)"
                            Button(title + (shortcut?.alternate.map { "   " + $0 } ?? "")) { bridge.runTemplate(item) }
                                .keyboardShortcut(shortcut?.key)
                                .disabled(!bridge.canInsertStructure || editingText)
                        }
                        Divider()
                        Button(bridge.t(FeatureCatalog.title(category)) + "…") { bridge.action("category", ["name": category]); bridge.showFeatureLibrary = true }
                    }
                }
            }
            commandButton("matrix", "自定义矩阵…").keyboardShortcut(ClassicShortcut.matrix.key).disabled(editingText)
            commandButton("greek", "希腊字母前缀").keyboardShortcut(ClassicShortcut.greek.key).disabled(editingText)
            commandButton("text", bridge.state.hasSelection ? "选区转文本" : "插入文本槽")
                .keyboardShortcut(ClassicShortcut.text.key).disabled(editingText)
            Button(bridge.t("全部字母…")) { bridge.showLetterLibrary = true }
            Divider()
            let favorite = favorites.snapshot
            Button(bridge.t(favorite.favoriteActionTitle)) { bridge.toggleCurrentFavorite(favorite) }
                .disabled(!favorite.canToggleFavorite)
        }
    }

    private func selectionButtons(_ commands: [SelectionCommand]) -> some View {
        ForEach(commands) { command in
            let canType = command.typingStyle(in: bridge.state) != nil
            Button(bridge.t(command.titleKey)) {
                guard !NativeTextInputMonitor.isNativeTextInput(NSApp?.keyWindow?.firstResponder), !bridge.webTextFocused else { return }
                if let typingStyle = command.typingStyle(in: bridge.state) {
                    bridge.action("classicShortcut", ["command": typingStyle.rawValue])
                } else {
                    command.perform(on: bridge)
                }
            }
            .keyboardShortcut(command.shortcut)
            .disabled(editingText || (!canType && !command.isAvailable(in: bridge.state)))
        }
    }

    @CommandsBuilder private var commandsPart3: some Commands {
        CommandMenu(bridge.t("格式")) {
            Menu(bridge.t("选中字符样式")) {
                ForEach(EquationSelectionStyle.choices, id: \.self) { style in
                    Button(bridge.t(style == .default ? "恢复默认" : style.titleKey)) {
                        guard !NativeTextInputMonitor.isNativeTextInput(NSApp?.keyWindow?.firstResponder) else { return }
                        bridge.applySelectionStyle(style)
                    }
                }
            }
            .disabled(!bridge.state.canStyleFont || textFocus.isNativeTextFocused)
            Menu(bridge.t("选中字符颜色")) { selectionButtons(SelectionCommand.colors) }
                .disabled(!bridge.state.canStyleColor || textFocus.isNativeTextFocused)
            Menu(bridge.t("标注选中内容")) { selectionButtons(SelectionCommand.annotations) }
                .disabled(!bridge.state.canWrapSelection || textFocus.isNativeTextFocused)
            Divider()
            commandButton("user-fonts", "本地自备字体…")
            Button(bridge.t("字体与样式…")) { bridge.inspectorTab = .style; bridge.showInspector = true }
            Button(bridge.t("定义字号…")) { bridge.inspectorTab = .style; bridge.showInspector = true }
            Button(bridge.t("定义间距…")) { bridge.inspectorTab = .spacing; bridge.showInspector = true }
            Divider()
            Button(bridge.t("加载 MathType 偏好文件…")) { bridge.action("preferencesImport") }.disabled(bridge.state.busy)
            Button(bridge.t("保存 MathType 偏好文件…")) { bridge.action("preferencesExport") }.disabled(bridge.state.busy || bridge.state.fonts.isEmpty)
            Divider()
            Button(bridge.t("保留原结构，替换字符")) { bridge.action("click", ["id": "mode-characters"]) }.disabled(bridge.state.selected == nil)
            Button(bridge.t("重新编辑公式结构")) { bridge.action("click", ["id": "mode-rebuild"]) }.disabled(!bridge.state.canRebuildSelectedFormula)
        }
        CommandMenu(bridge.t("预置")) {
            MathTypeFactoryCommand(bridge: bridge, snapshot: actions.snapshot)
            Menu(bridge.t("场景字号预设")) {
                ForEach(SceneSizePreset.allCases) { preset in
                    commandButton(preset.rawValue, preset.menuTitle(language: bridge.language))
                }
            }
            commandButton("save-preset", "保存自定义预设…")
            commandButton("save-layout", "保存排版预设…")
            commandButton("manage-presets", "管理自定义预设…")
            Divider()
            Button(bridge.t("恢复此公式原始设置")) { bridge.action("click", ["id": "desktop-reset-fonts"]) }.disabled(bridge.state.busy)
            Button(bridge.t("设为新公式默认")) { bridge.action("click", ["id": "desktop-default-fonts"]) }.disabled(!actions.snapshot.valid || bridge.state.busy)
        }
        CommandMenu(bridge.t("样式")) {
            selectionButtons(SelectionCommand.fontChoices)
            Divider()
            selectionButtons(SelectionCommand.faces)
            Divider()
            Menu(bridge.t("定义全局 12 类样式…")) {
                ForEach(bridge.state.fonts) { field in
                    Button(bridge.t("定义\(field.label)样式…")) {
                        bridge.fontRole = field.id; bridge.inspectorTab = .style; bridge.showInspector = true
                    }
                }
            }
        }
        CommandMenu(bridge.t("大小")) {
            Button(bridge.t("定义标准与额外字号…")) { bridge.inspectorTab = .style; bridge.showInspector = true }
        }
    }

    @CommandsBuilder private var commandsPart4: some Commands {
        CommandMenu(bridge.t("工具")) {
            commandButton("audit", "检查编号与引用…")
            commandButton("ai", "AI 与 Agent 接入中心…")
        }
        CommandMenu("Word") {
            Button(bridge.t("安装 / 管理 Office 插件…")) { bridge.showOfficePlugins = true }
            Divider()
            Button(bridge.t("位置与编号…")) { bridge.inspectorTab = .document; bridge.showInspector = true }
            Button(bridge.t("另存编排后的 Word 副本…")) { bridge.action("click", ["id": "arrange"]) }.disabled(!bridge.state.canArrange || bridge.state.busy)
            Divider()
            Button(bridge.t("安装 / 更新 Word 插件…")) { bridge.installWordPlugin() }.disabled(bridge.installationRunning)
            Button(bridge.t("检查 Word 连接")) { bridge.verifyWordPlugin(showResult: true) }.disabled(bridge.installationRunning)
            Button(bridge.t("移除 Word 插件")) { bridge.uninstallWordPlugin() }.disabled(bridge.installationRunning)
            Divider()
            commandButton("undo-word-update", "撤销上次更新")
            if actions.snapshot.wordSessionActive {
                Divider()
                commandButton("word-commit", wordSessionSaveLabel)
                    .keyboardShortcut(.return, modifiers: .command)
                Button(bridge.t(bridge.activeNativeHost == "powerpoint" ? "取消当前 PowerPoint 编辑" : "取消当前 Word 编辑")) { bridge.invoke("nativeCancelWordSession") }.disabled(bridge.state.busy || actions.snapshot.wordLiveUpdating)
            }
        }
        CommandGroup(replacing: .help) {
            Button(bridge.t("搜索命令…")) { bridge.showCommands = true }.keyboardShortcut("k")
            Button(bridge.t("Equation Lab 兼容性说明")) { bridge.showCompatibility = true }
        }
    }
}

struct CommandSearchResults {
    typealias Command = (id: String, title: String, icon: String)

    enum Match {
        case command(String)
        case letter(EquationLetter)
        case template(FormulaTemplate)
        case catalog(CatalogItem)
    }

    let commands: [Command]
    let letters: [EquationLetter]
    let templates: [FormulaTemplate]
    let catalog: [CatalogItem]
    private let query: String

    var isEmpty: Bool { commands.isEmpty && letters.isEmpty && templates.isEmpty && catalog.isEmpty }

    init(query: String, commands: [Command], templates: [FormulaTemplate],
         letters: @autoclosure () -> [EquationLetter], catalog: @autoclosure () -> [CatalogItem],
         localize: (String) -> String) {
        let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
        self.query = query
        if query.isEmpty {
            self.commands = commands
            self.templates = templates
            self.letters = []
            self.catalog = []
            return
        }
        func matches(_ content: String) -> Bool { content.localizedCaseInsensitiveContains(query) }
        self.commands = commands.filter { command in
            if matches("\(localize(command.title)) \(command.title) \(InterfaceLanguage.english.text(command.title))") { return true }
            if command.id == "new", matches("新建公式 New equation") { return true }
            if command.id == "open", matches("打开 Word 文档 Open Word document") { return true }
            if let preset = SceneSizePreset(rawValue: command.id) {
                return matches("场景字号预设 Size presets " + preset.titleKey + " " + preset.title(english: true) + " " + preset.fullSizeDisplay)
            }
            guard let choice = SelectionCommand.byID[command.id] else { return false }
            return matches(choice.searchItem(language: .simplifiedChinese).title) ||
                   matches(choice.searchItem(language: .english).title) ||
                   matches(choice.searchAlias)
        }
        self.letters = letters().filter { matches("\($0.name) \($0.symbol) \($0.latex) \($0.unicode)") }
        self.templates = templates.filter { item in
            let title = item.hint.isEmpty ? item.label : item.hint
            return matches("\(localize(item.category)) \(localize(title)) \(item.category) \(item.hint) \(item.label) \(item.latex)")
        }
        self.catalog = catalog().filter { item in
            item.available && matches("\(localize(item.label)) \(localize(item.hint)) \(item.label) \(item.hint) \(item.latex) \(item.originalToken ?? "")")
        }
    }

    func firstEnabledMatch(commandAvailable: (String) -> Bool, letterAvailable: (EquationLetter) -> Bool,
                           canInsertTemplates: Bool) -> Match? {
        guard !query.isEmpty else { return nil }
        // Keep the Return key in the same order as the visible sections.
        if let command = commands.first(where: { commandAvailable($0.id) }) { return .command(command.id) }
        if let letter = letters.first(where: letterAvailable) { return .letter(letter) }
        guard canInsertTemplates else { return nil }
        if let template = templates.first { return .template(template) }
        return catalog.first.map { .catalog($0) }
    }
}

struct CommandSearch: View {
    @ObservedObject var bridge: DesktopBridge
    @ObservedObject private var actions: EditorActionStore
    @ObservedObject private var availability: RenderStore<MenuAvailability>
    @ObservedObject private var favorites: FavoriteToggleRenderStore

    init(bridge: DesktopBridge) {
        self.bridge = bridge
        _actions = ObservedObject(wrappedValue: bridge.editorActionStore)
        _availability = ObservedObject(wrappedValue: bridge.menuAvailability)
        _favorites = ObservedObject(wrappedValue: bridge.favoriteToggleStore)
    }

    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @FocusState private var focused: Bool
    private var commands: [CommandSearchResults.Command] {
        let favorite = favorites.snapshot
        let general: [CommandSearchResults.Command] = [
            ("new", "新建独立草稿", "plus.circle"), ("open", "打开文件副本…", "folder"),
            ("save", bridge.saveCommandLabel, "square.and.arrow.down"),
            ("undo-word-update", "撤销上次更新", "arrow.uturn.backward"),
            ("restore-draft", "恢复草稿…", "clock.arrow.circlepath"),
            ("fonts", "字体、样式与字号", "textformat"), ("spacing", "定义 30 项原生间距", "arrow.left.and.right"),
            ("document", "Word 位置与编号", "doc.text"), ("keyboard", "数学键盘", "keyboard"),
            ("letters", "全部字母", "character.book.closed.fill"),
            ("favorite", favorite.favoriteActionTitle, favorite.currentEquationFavorited ? "star.fill" : "star"),
            ("copyLatex", "复制 LaTeX", "doc.on.doc"),
            ("copyPNG", "复制公式图片", "photo"),
            ("exportGraphic", "导出公式图像…", "photo.on.rectangle.angled"),
            ("office-plugins", "安装 / 管理 Office 插件", "puzzlepiece.extension"), ("install", "安装 / 更新 Word 插件", "puzzlepiece.extension"),
            ("compatibility", "兼容性说明", "info.circle"),
            ("user-fonts", "本地自备字体…", "textformat"),
            ("save-preset", "保存自定义预设…", "bookmark"),
            ("save-layout", "保存排版预设…", "bookmark"),
            ("manage-presets", "管理自定义预设…", "slider.horizontal.3"),
            ("audit", "检查编号与引用…", "checklist"),
            ("ai", "AI 与 Agent 接入中心…", "sparkles"),
            ("matrix", "自定义矩阵…", "square.grid.3x3"),
            ("greek", "希腊字母前缀", "character"),
            ("text", bridge.state.hasSelection ? "选区转文本" : "插入文本槽", "textformat")
        ] + SceneSizePreset.allCases.map { preset in
            (preset.rawValue, preset.menuTitle(language: bridge.language), "textformat.size")
        }
        guard bridge.state.canStyleSelection || !query.isEmpty else { return general }
        return general + SelectionCommand.all.map { $0.searchItem(language: bridge.language) }
    }
    private func letterAvailable(_ item: EquationLetter) -> Bool {
        bridge.canInsertStructure && item.isAvailable(lowercaseGreekFont: bridge.state.fonts.first { $0.id == "font-4" }?.value ?? "Symbol")
    }
    private func commandAvailable(_ id: String) -> Bool {
        bridge.canRunWorkbenchCommand(id)
    }
    private var searchResults: CommandSearchResults {
        CommandSearchResults(query: query, commands: commands, templates: bridge.state.templates,
                             letters: LetterCatalog.all, catalog: FeatureCatalog.all, localize: bridge.t)
    }
    var body: some View {
        let results = searchResults
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField(bridge.t("搜索命令、符号或模板"), text: $query).textFieldStyle(.plain).focused($focused)
                    .onSubmit {
                        if let match = searchResults.firstEnabledMatch(commandAvailable: commandAvailable, letterAvailable: letterAvailable,
                                                                      canInsertTemplates: bridge.canInsertStructure) {
                            execute(match)
                        }
                    }
                Button(bridge.t("完成")) { dismiss() }.keyboardShortcut(.cancelAction)
            }.padding(18)
            Divider()
            List {
                if !results.commands.isEmpty {
                    Section(bridge.t("命令")) {
                        ForEach(results.commands, id: \.id) { item in
                            Button { execute(.command(item.id)) } label: { Label(bridge.t(item.title), systemImage: item.icon).frame(maxWidth: .infinity, alignment: .leading) }
                                .buttonStyle(WorkbenchButtonStyle()).disabled(!commandAvailable(item.id))
                        }
                    }
                }
                if !results.letters.isEmpty {
                    Section(bridge.t("字母")) {
                        ForEach(results.letters) { item in
                            Button { execute(.letter(item)) } label: {
                                HStack(spacing: 10) {
                                    Text(item.symbol).font(.custom("Times New Roman", size: 20)).frame(width: 24)
                                    Text(item.name + " · " + bridge.t(item.caseName))
                                    Spacer(); Text(item.unicode).font(.caption.monospaced()).foregroundStyle(.secondary)
                                }.frame(maxWidth: .infinity, alignment: .leading)
                            }.buttonStyle(WorkbenchButtonStyle()).disabled(!letterAvailable(item))
                        }
                    }
                }
                if !results.templates.isEmpty {
                    Section(bridge.t("符号与模板")) {
                        ForEach(results.templates) { item in
                            Button { execute(.template(item)) } label: {
                                HStack { Text(bridge.t(item.hint.isEmpty ? item.label : item.hint)); Spacer(); Text(bridge.t(item.category)).font(.caption).foregroundStyle(.secondary) }
                            }.buttonStyle(WorkbenchButtonStyle()).disabled(!bridge.canInsertStructure)
                        }
                    }
                }
                if !results.catalog.isEmpty {
                    Section(bridge.t("完整集合")) {
                        ForEach(results.catalog) { item in
                            Button { execute(.catalog(item)) } label: {
                                HStack { TemplateGlyph(item: item.template).frame(width: 52, height: 32); Text(bridge.t(item.hint)); Spacer() }.frame(maxWidth: .infinity, alignment: .leading)
                            }.buttonStyle(WorkbenchButtonStyle()).disabled(!bridge.canInsertStructure)
                        }
                    }
                }
                if results.isEmpty {
                    WorkbenchEmptyStateCard(
                        icon: "magnifyingglass",
                        tint: .secondary,
                        title: bridge.t("没有匹配的现有命令"),
                        subtitle: "",
                        compact: true
                    )
                    .listRowSeparator(.hidden)
                }
            }.listStyle(.inset)
        }.frame(width: 560, height: 480).onAppear { focused = true }
    }
    private func execute(_ match: CommandSearchResults.Match) {
        if bridge.queueSearchResult(match) { dismiss() }
    }
}

struct CompatibilitySheet: View {
    @ObservedObject var bridge: DesktopBridge
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Label("Equation Lab", systemImage: "function").font(.title2.bold())
            Text(bridge.t("MathType 兼容预览版") + " " + (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""))
                .font(.headline)
            Text(bridge.t("可读取原生 MathType 对象、保留结构替换字符，或重新编辑已支持的公式结构，并另存 Word 副本。字体、字号及已识别的原生间距可保存。"))
            Text(bridge.t("尚未达到原版全部功能：部分模板、精细排版及所有跨平台组合仍需验证；不支持的结构会明确阻止导出。重新编辑结构可能改变局部样式。"))
                .foregroundStyle(.secondary)
            Text(bridge.t("已有公式保留原始设置。选择“MathType 原版匹配”可将当前公式的字体、字号和间距设为 Times+Symbol 12。"))
                .font(.callout)
            Divider()
            Text(bridge.t("建议先用副本验证，并在 Word 与 Windows MathType 中保存、重开后确认可继续编辑。")).font(.callout)
            HStack { Spacer(); Button(bridge.t("完成")) { dismiss() }.keyboardShortcut(.defaultAction) }
        }.padding(28).frame(width: 560)
    }
}
