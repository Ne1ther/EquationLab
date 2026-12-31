import SwiftUI
import AppKit
import WebKit
import UniformTypeIdentifiers
import CoreFoundation

@MainActor
final class InspectorNavigationState: ObservableObject {
    @Published var selectedTab: InspectorTab = .style
    @Published private(set) var documentToolsRequest = 0

    func showDocumentTools() {
        if selectedTab != .document { selectedTab = .document }
        documentToolsRequest += 1
    }
}

private func arraysEqualFast<T: Equatable>(_ lhs: [T], _ rhs: [T]) -> Bool {
    guard lhs.count == rhs.count else { return false }
    if lhs.isEmpty { return true }
    let sameStorage = lhs.withUnsafeBufferPointer { left in
        rhs.withUnsafeBufferPointer { right in
            left.baseAddress == right.baseAddress
        }
    }
    return sameStorage || lhs == rhs
}

struct SidebarRenderSnapshot: Equatable {
    var activeHost = "standalone"
    var documentName = "新建公式"
    var documentPath = ""
    var fileCopyGeneration: Int? = nil
    var openWordDocuments: [OpenWordDocument] = []
    var wordWorkspaceConnected = false
    var wordAppInsertionSupported = false
    var wordDocumentIdentity: String? = nil
    var openPowerPointPresentations: [OpenPowerPointPresentation] = []
    var powerPointWorkspaceConnected = false
    var powerPointSnapshotRevision: Int? = nil
    var powerPointSnapshotSource: String? = nil
    var powerPointRefreshFailed = false
    var powerPointDocumentIdentity: String? = nil
    var selected: Int? = nil
    var objects: [SidebarFormula] = []
    var favorites: [SidebarFormula] = []
    var hasStaleNumbers = false
    var wordDocumentLoading = false
    var wordDocumentLoadFailed = false
    var wordDocumentContextMissing = false
    var wordDocumentRebinding = false
    var wordDocumentRebindFailed = false
    var wordDocumentRebindFailureReason: String?
    var wordDocumentReadState: WordDocumentReadState? = nil
    var wordCatalogAvailable = false
    var wordDocumentTotal = 0
    var ommlCount = 0
    var wordDocumentUnavailable = false
    var wordOutcomeUnknown = false
    var busy = false
    var readOnly = false
    var messageError = false
    var language: InterfaceLanguage = .system
    var wordSessionActive = false
    var wordSessionIsInsertion = false
    var activeNativeHost = "word"
    var wordPresentationRevision = 0
    var wordDocumentRequestPending = false

    func isCurrentWordDocument(_ identity: String) -> Bool {
        fileCopyGeneration == nil && !wordDocumentContextMissing && activeHost != "powerpoint" &&
        !wordDocumentUnavailable && wordDocumentReadState != .failed && wordDocumentIdentity == identity
    }

    var canRevealWordFormula: Bool {
        wordDocumentIdentity != nil && fileCopyGeneration == nil && !busy &&
        !wordOutcomeUnknown && !wordSessionIsInsertion && !wordDocumentRequestPending
    }

    static func == (lhs: SidebarRenderSnapshot, rhs: SidebarRenderSnapshot) -> Bool {
        lhs.activeHost == rhs.activeHost &&
        lhs.documentName == rhs.documentName &&
        lhs.documentPath == rhs.documentPath &&
        lhs.fileCopyGeneration == rhs.fileCopyGeneration &&
        lhs.wordWorkspaceConnected == rhs.wordWorkspaceConnected &&
        lhs.wordAppInsertionSupported == rhs.wordAppInsertionSupported &&
        lhs.wordDocumentIdentity == rhs.wordDocumentIdentity &&
        lhs.powerPointWorkspaceConnected == rhs.powerPointWorkspaceConnected &&
        lhs.powerPointSnapshotRevision == rhs.powerPointSnapshotRevision &&
        lhs.powerPointSnapshotSource == rhs.powerPointSnapshotSource &&
        lhs.powerPointRefreshFailed == rhs.powerPointRefreshFailed &&
        lhs.powerPointDocumentIdentity == rhs.powerPointDocumentIdentity &&
        lhs.selected == rhs.selected &&
        lhs.hasStaleNumbers == rhs.hasStaleNumbers &&
        lhs.wordDocumentLoading == rhs.wordDocumentLoading &&
        lhs.wordDocumentLoadFailed == rhs.wordDocumentLoadFailed &&
        lhs.wordDocumentContextMissing == rhs.wordDocumentContextMissing &&
        lhs.wordDocumentRebinding == rhs.wordDocumentRebinding &&
        lhs.wordDocumentRebindFailed == rhs.wordDocumentRebindFailed &&
        lhs.wordDocumentRebindFailureReason == rhs.wordDocumentRebindFailureReason &&
        lhs.wordDocumentReadState == rhs.wordDocumentReadState &&
        lhs.wordCatalogAvailable == rhs.wordCatalogAvailable &&
        lhs.wordDocumentTotal == rhs.wordDocumentTotal &&
        lhs.ommlCount == rhs.ommlCount &&
        lhs.wordDocumentUnavailable == rhs.wordDocumentUnavailable &&
        lhs.wordOutcomeUnknown == rhs.wordOutcomeUnknown &&
        lhs.busy == rhs.busy &&
        lhs.readOnly == rhs.readOnly &&
        lhs.messageError == rhs.messageError &&
        lhs.language == rhs.language &&
        lhs.wordSessionActive == rhs.wordSessionActive &&
        lhs.wordSessionIsInsertion == rhs.wordSessionIsInsertion &&
        lhs.activeNativeHost == rhs.activeNativeHost &&
        lhs.wordPresentationRevision == rhs.wordPresentationRevision &&
        lhs.wordDocumentRequestPending == rhs.wordDocumentRequestPending &&
        arraysEqualFast(lhs.openWordDocuments, rhs.openWordDocuments) &&
        arraysEqualFast(lhs.openPowerPointPresentations, rhs.openPowerPointPresentations) &&
        lhs.objects.first?.thumbnailStore === rhs.objects.first?.thumbnailStore &&
        arraysEqualFast(lhs.objects, rhs.objects) &&
        arraysEqualFast(lhs.favorites, rhs.favorites)
    }
}

@MainActor
final class SidebarRenderStore: ObservableObject {
    @Published private(set) var snapshot = SidebarRenderSnapshot()

    func updateIfNeeded(_ next: SidebarRenderSnapshot) {
        if snapshot != next {
            snapshot = next
        }
    }
}

struct InspectorRenderSnapshot: Equatable {
    var canFactoryReset = false
    var matchesMathTypeFactory = false
    var canApplyMathTypeFactory: Bool { !readOnly && !busy && canFactoryReset }
    var userPresets = UserPresetCatalog()
    var activeCustomPreset: UserPresetReference?
    var fonts: [EditorField] = []
    var sizes: [EditorField] = []
    var extraSizes: [EditorField] = []
    var spaces: [EditorField] = []
    var layout: [EditorField] = []
    var fontRole = "font-3"
    var language: InterfaceLanguage = .system
    var effectiveOfficeHost: OfficeHostProduct = .word
    var readOnly = false
    var busy = false
    var selected: Int? = nil
    var numbering: DocumentNumbering? = nil
    var documentNumberFormat: String? = nil
    var wordNumberingRestarts = false
    var wordNumberingMayMigrate = false
    var wordInsertionEquation: Int? = nil
    var canArrange = false
    var arrangeAll = false
    var compactInlineBox = true
    var draftPromptsEnabled = false
    var wordAutoSyncEnabled = false
    var wordDocumentLoading = false
    var wordDocumentLoadFailed = false
    var documentToolAvailability: DocumentToolAvailability = .noDocument
    var wordSessionActive = false
    var wordSessionIsInsertion = false
    var nativeWordStatus = "尚未安装 Word 插件"
    var installationRunning = false

    static func == (lhs: InspectorRenderSnapshot, rhs: InspectorRenderSnapshot) -> Bool {
        lhs.canFactoryReset == rhs.canFactoryReset &&
        lhs.matchesMathTypeFactory == rhs.matchesMathTypeFactory &&
        lhs.activeCustomPreset == rhs.activeCustomPreset &&
        lhs.userPresets == rhs.userPresets &&
        lhs.fontRole == rhs.fontRole &&
        lhs.language == rhs.language &&
        lhs.effectiveOfficeHost == rhs.effectiveOfficeHost &&
        lhs.readOnly == rhs.readOnly &&
        lhs.busy == rhs.busy &&
        lhs.selected == rhs.selected &&
        lhs.numbering == rhs.numbering &&
        lhs.documentNumberFormat == rhs.documentNumberFormat &&
        lhs.wordNumberingRestarts == rhs.wordNumberingRestarts &&
        lhs.wordNumberingMayMigrate == rhs.wordNumberingMayMigrate &&
        lhs.wordInsertionEquation == rhs.wordInsertionEquation &&
        lhs.canArrange == rhs.canArrange &&
        lhs.arrangeAll == rhs.arrangeAll &&
        lhs.compactInlineBox == rhs.compactInlineBox &&
        lhs.draftPromptsEnabled == rhs.draftPromptsEnabled &&
        lhs.wordAutoSyncEnabled == rhs.wordAutoSyncEnabled &&
        lhs.wordDocumentLoading == rhs.wordDocumentLoading &&
        lhs.wordDocumentLoadFailed == rhs.wordDocumentLoadFailed &&
        lhs.documentToolAvailability == rhs.documentToolAvailability &&
        lhs.wordSessionActive == rhs.wordSessionActive &&
        lhs.wordSessionIsInsertion == rhs.wordSessionIsInsertion &&
        lhs.nativeWordStatus == rhs.nativeWordStatus &&
        lhs.installationRunning == rhs.installationRunning &&
        arraysEqualFast(lhs.fonts, rhs.fonts) &&
        arraysEqualFast(lhs.sizes, rhs.sizes) &&
        arraysEqualFast(lhs.extraSizes, rhs.extraSizes) &&
        arraysEqualFast(lhs.spaces, rhs.spaces) &&
        arraysEqualFast(lhs.layout, rhs.layout)
    }
}

@MainActor
final class InspectorRenderStore: ObservableObject {
    @Published private(set) var snapshot = InspectorRenderSnapshot()

    func updateIfNeeded(_ next: InspectorRenderSnapshot) {
        if snapshot != next {
            snapshot = next
        }
    }
}

// Only the local style buttons observe selection changes. A collapsed caret
// has no highlighted style, even if MathLive reports a style at its position.
@MainActor
final class SelectionStyleStore: ObservableObject {
    static let detailKeys: Set<String> = ["selectionSlot", "selectionFontFamily", "selectionFontBits", "selectionColor", "selectionRevision"]
    enum Dialog: String, Identifiable {
        case font, color
        var id: String { rawValue }
        var titleKey: String { self == .font ? "其他字体…" : "自定义颜色…" }
    }

    @Published var dialog: Dialog?
    var pendingDialog: Dialog?

    struct Snapshot: Equatable {
        var style: EquationSelectionStyle?
        var canApply = false
        var canStyleFont = false
        var canStyleColor = false
        var canWrapSelection = false
        var selectionRevision = 0
        var selectionSlot: Int?
        var selectionFontFamily: String?
        var selectionFontBits: Int?
        var selectionColor: String?

        mutating func apply(_ payload: [String: Any]) throws {
            // A missing key keeps the previous value. An explicit null clears it.
            func detail<T>(_ key: String, _ previous: T?, _ valid: (T) -> Bool) throws -> T? {
                guard let raw = payload[key] else { return previous }
                if raw is NSNull { return nil }
                guard let value = raw as? T, valid(value),
                      !(raw is NSNumber && CFGetTypeID(raw as CFTypeRef) == CFBooleanGetTypeID())
                else { throw CocoaError(.coderInvalidValue) }
                return value
            }
            selectionRevision = try detail("selectionRevision", selectionRevision) { $0 >= 0 } ?? 0
            selectionSlot = try detail("selectionSlot", selectionSlot) { EquationSelectionSlot(rawValue: $0) != nil }
            selectionFontFamily = try detail("selectionFontFamily", selectionFontFamily, SelectionStyleStore.validFamily)
            selectionFontBits = try detail("selectionFontBits", selectionFontBits) { (0...3).contains($0) }
            selectionColor = try detail("selectionColor", selectionColor) { EquationSelectionColor.rgb($0) != nil }?.lowercased()
        }
    }
    @Published private(set) var snapshot = Snapshot()

    nonisolated static func validFamily(_ value: String) -> Bool {
        value.utf8.count <= 128 && !value.trimmingCharacters(in: .equationEditorWhitespace).isEmpty &&
            value.rangeOfCharacter(from: .controlCharacters) == nil
    }

    func updateIfNeeded(_ state: WorkbenchState, details: Snapshot? = nil) {
        var next = state.hasSelection ? (details ?? snapshot) : Snapshot()
        next.style = state.hasSelection ? state.selectionStyle : nil
        next.canApply = state.canStyleSelection
        next.canStyleFont = state.canStyleFont
        next.canStyleColor = state.canStyleColor
        next.canWrapSelection = state.canWrapSelection
        if snapshot != next { snapshot = next }
    }
}

struct EditorActionSnapshot: Equatable {
    var hasLatex = false
    var canSaveEdit = false
    var valid = false
    var canExport = false
    var busy = false
    var canFactoryReset = false
    var matchesMathTypeFactory = false
    var wordSessionActive = false
    var canUpdateWordKeepingEditor = false
    var canUndoWordUpdate = false
    var wordLiveUpdating = false
    var language: InterfaceLanguage = .system
}

@MainActor
final class EditorActionStore: ObservableObject {
    @Published private(set) var snapshot = EditorActionSnapshot()

    func updateIfNeeded(_ next: EditorActionSnapshot) {
        if snapshot != next {
            snapshot = next
        }
    }
}

struct FavoriteToggleRenderSnapshot: Equatable {
    var currentEquationFavorited = false
    var canToggleFavorite = false
    var favoriteSuccessCount = 0

    var favoriteActionTitle: String {
        currentEquationFavorited ? "取消收藏当前公式" : "收藏当前公式"
    }

    func payload(for latex: String) -> [String: Any] {
        ["expectedLatex": latex.trimmingCharacters(in: .equationEditorWhitespace),
         "expectedFavorited": currentEquationFavorited]
    }
}

@MainActor
final class FavoriteToggleRenderStore: ObservableObject {
    @Published private(set) var snapshot = FavoriteToggleRenderSnapshot()

    func updateIfNeeded(_ next: FavoriteToggleRenderSnapshot) {
        if snapshot != next { snapshot = next }
    }
}

@MainActor
final class FavoriteListRenderStore: ObservableObject {
    @Published private(set) var favorites: [SidebarFormula] = []

    func updateIfNeeded(_ next: [SidebarFormula]) {
        if !arraysEqualFast(favorites, next) { favorites = next }
    }
}

struct TemplateShelfRenderSnapshot: Equatable {
    var categories: [String] = []
    var templates: [FormulaTemplate] = []
    var activeCategory = "常用结构"
    var canUndo = false
    var canRedo = false
    var busy = false
    var readOnly = false
    var zoom = 0
    var showRuler = false
    var showLetterLibrary = false
    var showFeatureLibrary = false
    var isWordInlineInsertion = false
    var favoritesDisabled = false
    var lowercaseGreekFont = "Symbol"
    var language: InterfaceLanguage = .system

    static func == (lhs: TemplateShelfRenderSnapshot, rhs: TemplateShelfRenderSnapshot) -> Bool {
        lhs.activeCategory == rhs.activeCategory &&
        lhs.canUndo == rhs.canUndo &&
        lhs.canRedo == rhs.canRedo &&
        lhs.busy == rhs.busy &&
        lhs.readOnly == rhs.readOnly &&
        lhs.zoom == rhs.zoom &&
        lhs.showRuler == rhs.showRuler &&
        lhs.showLetterLibrary == rhs.showLetterLibrary &&
        lhs.showFeatureLibrary == rhs.showFeatureLibrary &&
        lhs.isWordInlineInsertion == rhs.isWordInlineInsertion &&
        lhs.favoritesDisabled == rhs.favoritesDisabled &&
        lhs.lowercaseGreekFont == rhs.lowercaseGreekFont &&
        lhs.language == rhs.language &&
        arraysEqualFast(lhs.categories, rhs.categories) &&
        arraysEqualFast(lhs.templates, rhs.templates)
    }
}

@MainActor
final class TemplateShelfRenderStore: ObservableObject {
    @Published private(set) var snapshot = TemplateShelfRenderSnapshot()

    func updateIfNeeded(_ next: TemplateShelfRenderSnapshot) {
        if snapshot != next {
            snapshot = next
        }
    }
}

@MainActor
final class OfficePluginPresentationState: ObservableObject {
    @Published var isPresented = false
    @Published var showsSkillFirst = false
    @Published var preferredHost: OfficeHostProduct? = nil

    func present(showsSkillFirst: Bool = false, preferredHost: OfficeHostProduct? = nil) {
        if self.showsSkillFirst != showsSkillFirst { self.showsSkillFirst = showsSkillFirst }
        if self.preferredHost != preferredHost { self.preferredHost = preferredHost }
        if !isPresented { isPresented = true }
    }

    func resetContext() {
        if showsSkillFirst { showsSkillFirst = false }
        if preferredHost != nil { preferredHost = nil }
    }
}

// Keep a full-state publisher for explicit subscribers. Only structural
// changes should invalidate every view observing the bridge itself.
@propertyWrapper
final class WorkbenchStorage {
    @Published var wrappedValue: WorkbenchState
    var projectedValue: Published<WorkbenchState>.Publisher { $wrappedValue }
    init(wrappedValue: WorkbenchState) { self.wrappedValue = wrappedValue }
}

@MainActor
final class RenderStore<Value: Equatable>: ObservableObject {
    @Published private(set) var snapshot: Value
    init(_ value: Value) { snapshot = value }
    func update(_ value: Value) {
        if snapshot != value { snapshot = value }
    }
}

struct StatusSnapshot: Equatable {
    let statusTitle, statusDetail, message, documentPath: String
    let formulaNotice: String?
    let statusError, statusWarning, messageError, keyboardVisible, busy: Bool
    let selected: Int?
    let wordDocumentIdentity: String?
    let wordSyncState: WordSyncState

    init(_ state: WorkbenchState, language: InterfaceLanguage = .system) {
        statusTitle = state.statusTitle
        statusDetail = state.statusDetail
        formulaNotice = state.selectedFormulaMessages?[language.usesEnglish ? "en" : "zh"]
        message = state.message
        documentPath = state.documentPath
        statusError = state.statusError
        statusWarning = state.statusWarning
        messageError = state.messageError
        keyboardVisible = state.keyboardVisible
        busy = state.busy
        selected = state.selected
        wordDocumentIdentity = state.wordDocumentIdentity
        wordSyncState = state.wordSyncState
    }
}

struct RulerSnapshot: Equatable {
    var fullSize: String?
    var effectiveZoom = 100
    var ruler: [RulerTab] = []
    var rulerChanged = false
    var disabled = false
    var language: InterfaceLanguage = .system
}

struct MenuAvailability: Equatable {
    var font = false, color = false, wrap = false
    var undo = false, redo = false
}

private extension WorkbenchState {
    // The common editor patch is small. Walk its actual fields once instead
    // of probing every document, inspector and template field on each key.
    // A different shape or type takes the full, strict decoder path.
    mutating func applyTypingFields(_ payload: [String: Any]) -> Bool {
        for (key, value) in payload {
            switch key {
            case "latex", "statusTitle", "statusDetail":
                guard let text = value as? String else { return false }
                if key == "latex" { latex = text }
                else if key == "statusTitle" { statusTitle = text }
                else { statusDetail = text }
            case "valid", "canExport", "statusError", "statusWarning", "canToggleFavorite", "currentEquationFavorited":
                guard let flag = value as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID() else { return false }
                switch key {
                case "valid": valid = flag.boolValue
                case "canExport": canExport = flag.boolValue
                case "statusError": statusError = flag.boolValue
                case "statusWarning": statusWarning = flag.boolValue
                case "canToggleFavorite": canToggleFavorite = flag.boolValue
                default: currentEquationFavorited = flag.boolValue
                }
            default: return false
            }
        }
        return true
    }
}

@MainActor
final class DesktopBridge: NSObject, ObservableObject, WKScriptMessageHandler, WKNavigationDelegate {
    weak var webView: WKWebView? {
        didSet {
            if oldValue !== webView { workbenchSource &+= 1 }
            guard let webView, oldValue !== webView else { return }
            // Installed before loadFileURL, including on a fresh WebKit process.
            webView.configuration.userContentController.addUserScript(WKUserScript(
                source: "window.equationLabWorkbenchVersion = 2",
                injectionTime: .atDocumentStart, forMainFrameOnly: true
            ))
        }
    }
    weak var editorWindow: NSWindow? {
        didSet {
            guard oldValue !== editorWindow else { return }
            // AppKit's persistent UI snapshot is a window-sized Retina bitmap.
            // A stale picture can expose the previous Office document on launch.
            // Keep window state restoration and the editor's own draft recovery.
            oldValue?.enableSnapshotRestoration()
            editorWindow?.disableSnapshotRestoration()
            warmRendererWhenReady()
        }
    }
    var updateInstallInputSuspended = false
    let sidebarStore = SidebarRenderStore()
    let inspectorStore = InspectorRenderStore()
    let userFonts = RenderStore<UserFontsStatus?>(nil)
    private var userFontsRequest: UUID?
    private var approvedFontChange: (action: String, payload: [String: Any])?
    let selectionStyleStore = SelectionStyleStore()
    let editorActionStore = EditorActionStore()
    let statusStore = RenderStore(StatusSnapshot(WorkbenchState()))
    let rulerStore = RenderStore(RulerSnapshot())
    let menuAvailability = RenderStore(MenuAvailability())
    let templateShelfStore = TemplateShelfRenderStore()
    let favoriteToggleStore = FavoriteToggleRenderStore()
    let favoriteListStore = FavoriteListRenderStore()
    private var awaitingFavoriteAdd = false
    private var favoriteSuccessCount = 0

    func toggleCurrentFavorite(_ expected: FavoriteToggleRenderSnapshot) {
        guard expected.canToggleFavorite, expected == favoriteToggleStore.snapshot, !updateInstallInputSuspended else { return }
        awaitingFavoriteAdd = !expected.currentEquationFavorited
        // Read the latest bound LaTeX on tap without publishing every keystroke to the button.
        action("toggleFavorite", expected.payload(for: state.latex))
    }

    private func updateFavoriteConfirmation(oldValue: WorkbenchState, newValue: WorkbenchState) {
        guard awaitingFavoriteAdd else { return }
        if oldValue.latex != newValue.latex ||
            oldValue.selected != newValue.selected ||
            oldValue.documentPath != newValue.documentPath ||
            oldValue.wordDocumentIdentity != newValue.wordDocumentIdentity ||
            oldValue.powerPointDocumentIdentity != newValue.powerPointDocumentIdentity ||
            newValue.statusError || newValue.messageError {
            awaitingFavoriteAdd = false
            return
        }
        if newValue.currentEquationFavorited {
            awaitingFavoriteAdd = false
            favoriteSuccessCount += 1
        }
    }

    func syncIsolatedStores() {
        // Read the @Published value once, sharing all array storage.
        let state = self.state
        sidebarStore.updateIfNeeded(SidebarRenderSnapshot(
            activeHost: state.activeHost,
            documentName: state.documentName,
            documentPath: state.documentPath,
            fileCopyGeneration: state.fileCopyGeneration,
            openWordDocuments: state.openWordDocuments,
            wordWorkspaceConnected: state.wordWorkspaceConnected,
            wordAppInsertionSupported: state.wordAppInsertionSupported,
            wordDocumentIdentity: state.wordDocumentIdentity,
            openPowerPointPresentations: state.openPowerPointPresentations,
            powerPointWorkspaceConnected: state.powerPointWorkspaceConnected,
            powerPointSnapshotRevision: state.powerPointSnapshotRevision,
            powerPointSnapshotSource: state.powerPointSnapshotSource,
            powerPointRefreshFailed: state.powerPointRefreshFailed,
            powerPointDocumentIdentity: state.powerPointDocumentIdentity,
            selected: state.selected,
            objects: state.objects,
            favorites: state.favorites,
            hasStaleNumbers: state.hasStaleNumbers,
            wordDocumentLoading: state.wordDocumentLoading,
            wordDocumentLoadFailed: state.wordDocumentLoadFailed,
            wordDocumentContextMissing: state.wordDocumentContextMissing,
            wordDocumentRebinding: state.wordDocumentRebinding,
            wordDocumentRebindFailed: state.wordDocumentRebindFailed,
            wordDocumentRebindFailureReason: state.wordDocumentRebindFailureReason,
            wordDocumentReadState: state.wordDocumentReadState,
            wordCatalogAvailable: state.wordCatalogAvailable,
            wordDocumentTotal: state.wordDocumentTotal,
            ommlCount: state.ommlCount,
            wordDocumentUnavailable: state.wordDocumentUnavailable,
            wordOutcomeUnknown: state.wordOutcomeUnknown,
            busy: state.busy,
            readOnly: state.readOnly,
            messageError: state.messageError,
            language: language,
            wordSessionActive: wordSessionActive,
            wordSessionIsInsertion: wordSessionIsInsertion,
            activeNativeHost: activeNativeHost,
            wordPresentationRevision: wordPresentationRevision,
            wordDocumentRequestPending: wordDocumentRequestPending
        ))
        func editorFields(_ fields: [EditorField]) -> [EditorField] {
            guard state.editorFieldsBusy else { return fields }
            var disabled = fields
            for index in disabled.indices { disabled[index].disabled = true }
            return disabled
        }
        inspectorStore.updateIfNeeded(InspectorRenderSnapshot(
            canFactoryReset: state.canFactoryReset,
            matchesMathTypeFactory: state.matchesMathTypeFactory,
            userPresets: state.userPresets,
            activeCustomPreset: state.activeCustomPreset,
            fonts: editorFields(state.fonts),
            sizes: editorFields(state.sizes),
            extraSizes: editorFields(state.extraSizes),
            spaces: editorFields(state.spaces),
            layout: editorFields(state.layout),
            fontRole: fontRole,
            language: language,
            effectiveOfficeHost: effectiveOfficeHost,
            readOnly: state.readOnly,
            busy: state.busy,
            selected: state.selected,
            numbering: state.numbering,
            documentNumberFormat: state.documentNumberFormat,
            wordNumberingRestarts: state.wordNumberingRestarts,
            wordNumberingMayMigrate: state.wordNumberingMayMigrate,
            wordInsertionEquation: state.wordInsertionEquation,
            canArrange: state.canArrange,
            arrangeAll: state.arrangeAll,
            compactInlineBox: state.compactInlineBox,
            draftPromptsEnabled: draftPromptsEnabled,
            wordAutoSyncEnabled: wordAutoSyncEnabled,
            wordDocumentLoading: state.wordDocumentLoading,
            wordDocumentLoadFailed: state.wordDocumentLoadFailed,
            documentToolAvailability: DocumentToolAvailability(state: state),
            wordSessionActive: wordSessionActive,
            wordSessionIsInsertion: wordSessionIsInsertion,
            nativeWordStatus: nativeWordStatus,
            installationRunning: installationRunning
        ))
        syncEditingStores(state)
        favoriteListStore.updateIfNeeded(state.favorites)
        templateShelfStore.updateIfNeeded(TemplateShelfRenderSnapshot(
            categories: state.categories,
            templates: state.templates,
            activeCategory: state.activeCategory,
            canUndo: state.canUndo,
            canRedo: state.canRedo,
            busy: state.busy,
            readOnly: state.readOnly,
            zoom: state.zoom,
            showRuler: showRuler,
            showLetterLibrary: showLetterLibrary,
            showFeatureLibrary: showFeatureLibrary,
            isWordInlineInsertion: TemplateShelfOrder.isWordInlineInsertion(
                wordSessionActive: wordSessionActive,
                wordSessionIsInsertion: wordSessionIsInsertion,
                layout: state.layout
            ),
            favoritesDisabled: state.busy || (wordSessionActive && (state.readOnly || state.wordOutcomeUnknown || state.wordDocumentUnavailable)),
            lowercaseGreekFont: state.fonts.first { $0.id == "font-4" }?.value ?? "Symbol",
            language: language
        ))
    }

    private func syncEditingStores(_ state: WorkbenchState) {
        selectionStyleStore.updateIfNeeded(state)
        statusStore.update(StatusSnapshot(state, language: language))
        menuAvailability.update(MenuAvailability(font: state.canStyleFont, color: state.canStyleColor, wrap: state.canWrapSelection,
                                                 undo: state.canUndo, redo: state.canRedo))
        rulerStore.update(RulerSnapshot(fullSize: state.sizes.first?.value, effectiveZoom: state.effectiveZoom,
                                        ruler: state.ruler, rulerChanged: state.rulerChanged,
                                        disabled: state.readOnly || state.busy || state.selectedCharactersOnly, language: language))
        let hasLatex = state.latex.unicodeScalars.contains { !CharacterSet.equationEditorWhitespace.contains($0) }
        // After a confirmed update, the editor can remain bound to a document
        // and a formula hash even though Word has consumed the actual ticket.
        let wordContent = state.activeHost == "word" && activeNativeHost == "word" &&
            !wordSessionIsInsertion && state.fileCopyGeneration == nil
        let keepEditing = wordContent && state.canUpdateWordKeepingEditor
        editorActionStore.updateIfNeeded(EditorActionSnapshot(
            hasLatex: hasLatex,
            canSaveEdit: state.canSaveEdit,
            valid: state.valid,
            canExport: state.canExport,
            busy: state.busy,
            canFactoryReset: state.canFactoryReset && !state.readOnly,
            matchesMathTypeFactory: state.matchesMathTypeFactory,
            wordSessionActive: wordSessionActive || keepEditing,
            canUpdateWordKeepingEditor: keepEditing,
            canUndoWordUpdate: wordContent && state.canUndoWordUpdate && !state.wordOutcomeUnknown &&
                !state.wordDocumentUnavailable && !state.wordLiveUpdating && !state.busy,
            wordLiveUpdating: state.wordLiveUpdating,
            language: language
        ))
        favoriteToggleStore.updateIfNeeded(FavoriteToggleRenderSnapshot(
            currentEquationFavorited: state.currentEquationFavorited,
            canToggleFavorite: state.canToggleFavorite && hasLatex && !state.busy && !state.statusError && !state.wordOutcomeUnknown,
            favoriteSuccessCount: favoriteSuccessCount
        ))
    }

    // Only these keys are independent of the inspector, sidebar and shelf.
    // Native edits and unknown fields always take the complete path.
    private static let editingKeys = SelectionStyleStore.detailKeys.union([
        "latex", "hasSelection", "canStyleFont", "canStyleColor", "canWrapSelection", "selectionStyle", "valid", "canExport", "statusTitle", "statusDetail", "statusWarning",
        "statusError", "currentEquationFavorited", "canToggleFavorite", "matrix", "message", "keyboardVisible", "effectiveZoom", "ruler", "rulerChanged",
        "canUpdateWordKeepingEditor", "canUndoWordUpdate", "wordSyncState", "wordLiveUpdating"
    ])
    private var editingPatch = false
    private var isolatedPatch = false
    private static let localKeys = editingKeys.union([
        "canUndo", "canRedo", "messageError", "userPresets", "activeCustomPreset", "wordDocumentRebindFailureReason"
    ])

    // Decode immutable wire data in order. Never move the live stores (or a
    // copy of the state sharing their references) onto the worker. A scalar
    // message behind a reset must cross the same queue, even if it is tiny.
    private let workbenchDecoder = DispatchQueue(label: "app.equationlab.workbench.decode", qos: .userInitiated)
    private var workbenchSource: UInt64 = 0
    private var queuedFrames = 0

    func receiveWorkbenchState(_ payload: [String: Any]) {
        let collections = payload["collectionJSON"] != nil || payload["objectsDelta"] != nil ||
            payload["objects"] != nil || payload["favoritesDelta"] != nil || payload["favorites"] != nil
        if !collections && queuedFrames == 0 {
            commitWorkbenchState(payload, prepared: .success(nil))
            return
        }
        let source = workbenchSource
        queuedFrames += 1
        workbenchDecoder.async { [weak self] in
            let result = Result { collections ? try WorkbenchCollections.decode(payload) : nil }
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.queuedFrames -= 1
                guard self.workbenchSource == source else { return }
                self.commitWorkbenchState(payload, prepared: result)
            }
        }
    }

    private func commitWorkbenchState(_ payload: [String: Any], prepared: Result<WorkbenchCollections?, Error>) {
        do { try applyWorkbenchStatePayload(payload, prepared: prepared.get()) }
        catch {
            invoke("nativeResetSidebar")
            state.message = "工作台状态读取失败：\(error.localizedDescription)"
            state.messageError = true
        }
    }

    func applyWorkbenchStatePayload(_ payload: [String: Any], prepared: WorkbenchCollections? = nil) throws {
        guard !payload.isEmpty else { return }
        var next = state
        if prepared == nil, next.applyTypingFields(payload) {
            editingPatch = true
            isolatedPatch = true
            state = next
            return
        }
        next = state
        let detailKeys = SelectionStyleStore.detailKeys
        var details = selectionStyleStore.snapshot
        let hasDetails = !detailKeys.isDisjoint(with: payload.keys)
        if hasDetails { try details.apply(payload) }
        try next.apply(payload, prepared: prepared)
        if hasDetails {
            selectionStyleStore.updateIfNeeded(next, details: details)
            if payload.keys.allSatisfy(detailKeys.contains) { return }
        }
        // A thumbnail-only frame advances the wire revision but retains the
        // same array storage. Its row publishers have already been notified.
        let collections = payload["collectionJSON"] as? [String: String]
        let sidebarOnly = payload.count == 1 && (payload["objectsDelta"] != nil ||
            (collections?.count == 1 && collections?["objectsDelta"] != nil))
        let imagesOnly = sidebarOnly && state.objects.withUnsafeBufferPointer { old in
            next.objects.withUnsafeBufferPointer { new in old.count == new.count && old.baseAddress == new.baseAddress }
        }
        thumbnailPatch = imagesOnly
        editingPatch = imagesOnly || payload.keys.allSatisfy(Self.editingKeys.contains)
        isolatedPatch = editingPatch || payload.keys.allSatisfy(Self.localKeys.contains)
        state = next
    }

    private var thumbnailPatch = false
    @WorkbenchStorage var state = WorkbenchState() {
        willSet {
            if !isolatedPatch { objectWillChange.send() }
        }
        didSet {
            isolatedPatch = false
            let editingOnly = editingPatch
            editingPatch = false
            if thumbnailPatch { thumbnailPatch = false; return }
            if oldValue.categories != state.categories { scheduleMenuLocalization() }
            if oldValue.valid != state.valid || oldValue.canExport != state.canExport {
                EditorLifecycleLog.logger.info("validation valid=\(self.state.valid, privacy: .public) export_available=\(self.state.canExport, privacy: .public)")
            }
            updateFavoriteConfirmation(oldValue: oldValue, newValue: state)
            if editingOnly { syncEditingStores(state) }
            else { syncIsolatedStores() }
        }
    }
    private let engine = EquationEngine()
    private let wordQuitPreparation = WordQuitPreparation()
    var wordPluginDiagnosticInput: [String: Any] = [:]
    @Published var copyingWordDiagnostics = false
    @Published var showDocumentTools = false
    @Published var documentToolKind = "audit"
    @Published var documentToolResult: [String: Any] = [:]
    @Published var showLetterLibrary = false { didSet { syncIsolatedStores() } }
    @Published var showFeatureLibrary = false { didSet { syncIsolatedStores() } }
    @Published var showMatrixBuilder = false
    @Published var showExportGraphic = false
    let exportGraphicState = ExportGraphicState()
    var matrixInitialRows = 3
    var matrixInitialColumns = 3
    @Published var showUserFontsSheet = false
    @Published var showUserPresetsSheet: UserPresetsSheet.Mode?
    @Published var webTextFocused = false
    var userPresetKind: UserPresetKind = .style
    var pendingSearchAction: ((DesktopBridge) -> Void)?

    struct ExportSource: Equatable {
        let path, latex, mode: String
        let word, ppt: String?
        let selected: Int?

        init(_ state: WorkbenchState) {
            path = state.documentPath
            latex = state.latex
            mode = state.mode
            word = state.wordDocumentIdentity
            ppt = state.powerPointDocumentIdentity
            selected = state.selected
        }
    }

    func requestExportGraphic(_ payload: [String: Any]) {
        guard !exportGraphicState.isExporting else { return }
        var request = payload
        request["requestId"] = exportGraphicState.beginExport()
        action("exportGraphic", request)
    }

    func requestExportGraphicPreview(compactInline: Bool) {
        let requestID = exportGraphicState.beginPreview()
        action("exportGraphicPreview", ["compactInline": compactInline, "requestId": requestID])
    }
    static let showRulerDefaultsKey = "showEquationRuler"
    static let draftPromptsEnabledDefaultsKey = "draftPromptsEnabled"
    static let wordAutoSyncEnabledDefaultsKey = "wordAutoSyncEnabled"

    static func defaultShowRuler(from defaults: UserDefaults = .standard) -> Bool {
        defaults.object(forKey: showRulerDefaultsKey) as? Bool ?? false
    }

    static func defaultDraftPromptsEnabled(from defaults: UserDefaults = .standard) -> Bool {
        defaults.object(forKey: draftPromptsEnabledDefaultsKey) as? Bool ?? false
    }

    static func defaultWordAutoSyncEnabled(from defaults: UserDefaults = .standard) -> Bool {
        guard let flag = defaults.object(forKey: wordAutoSyncEnabledDefaultsKey) as? NSNumber,
              CFGetTypeID(flag) == CFBooleanGetTypeID() else { return false }
        return flag.boolValue
    }

    @Published var showRuler = DesktopBridge.defaultShowRuler() {
        didSet {
            UserDefaults.standard.set(showRuler, forKey: Self.showRulerDefaultsKey)
            syncIsolatedStores()
        }
    }
    @Published var draftPromptsEnabled = DesktopBridge.defaultDraftPromptsEnabled() {
        didSet {
            UserDefaults.standard.set(draftPromptsEnabled, forKey: Self.draftPromptsEnabledDefaultsKey)
            syncIsolatedStores()
        }
    }
    @Published private(set) var wordAutoSyncEnabled = DesktopBridge.defaultWordAutoSyncEnabled()
    func setWordAutoSyncEnabled(_ enabled: Bool, in defaults: UserDefaults = .standard) {
        // UserDefaults treats an integer 1 and true as equal when writing.
        // Replace a malformed numeric value before persisting an explicit opt-in.
        if let previous = defaults.object(forKey: Self.wordAutoSyncEnabledDefaultsKey) as? NSNumber,
           CFGetTypeID(previous) != CFBooleanGetTypeID() {
            defaults.removeObject(forKey: Self.wordAutoSyncEnabledDefaultsKey)
        }
        defaults.set(enabled, forKey: Self.wordAutoSyncEnabledDefaultsKey)
        if enabled != wordAutoSyncEnabled { wordAutoSyncEnabled = enabled }
        syncWordAutoSync()
        syncIsolatedStores()
    }
    func syncWordAutoSync() {
        webView?.evaluateJavaScript("window.nativeSetWordAutoSync?.(\(wordAutoSyncEnabled))", completionHandler: nil)
    }
    @Published var language = InterfaceLanguage(rawValue: UserDefaults.standard.string(forKey: "interfaceLanguage") ?? "system") ?? .system {
        didSet {
            UserDefaults.standard.set(language.rawValue, forKey: "interfaceLanguage")
            syncInterfaceLanguage()
            syncIsolatedStores()
        }
    }
    let appearanceState = InterfaceAppearanceState()
    var appearance: InterfaceAppearance {
        get { appearanceState.selection }
        set {
            guard appearanceState.selection != newValue else { return }
            appearanceState.selection = newValue
        }
    }
    func applyInterfaceAppearance() {
        let target = appearance.nsAppearance
        if let app = NSApp {
            app.appearance = target
            for window in app.windows {
                window.appearance = target
                window.contentView?.appearance = target
            }
        }
        webView?.appearance = target
        (webView as? EquationWKWebView)?.syncAppearance(override: target)
    }
    func t(_ source: String) -> String { language.text(source) }
    private var menuLocalizationPending = false
    private func scheduleMenuLocalization() {
        guard !menuLocalizationPending else { return }
        menuLocalizationPending = true
        // SwiftUI installs standard menu titles after its Commands update.
        // Coalesce those updates, then localize the existing native menu.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { [weak self] in
            guard let self else { return }
            self.menuLocalizationPending = false
            if let menu = NSApp.mainMenu { self.language.localizeStandardMenu(menu) }
        }
    }
    private func syncInterfaceLanguage() {
        scheduleMenuLocalization()
        guard editorReady else { return }
        // Update chrome in place. Recreating the web view would discard the
        // current selection, undo history and native Word edit session.
        action("language", ["value": language.usesEnglish ? "en" : "zh-Hans"])
    }
    weak var inspectorFocusAnchor: NSView?

    func toggleInspector() {
        if showInspector, let window = editorWindow,
           InspectorFieldFocus.owns(window.firstResponder, anchor: inspectorFocusAnchor) {
            guard window.makeFirstResponder(nil) else { return }
        }
        showInspector.toggle()
    }

    @Published var showInspector = true {
        didSet {
            if oldValue != showInspector {
                EditorLifecycleLog.logger.info("inspector visible=\(self.showInspector, privacy: .public)")
                DispatchQueue.main.async { [weak self] in
                    // Finish the native pane layout in the same drawing pass;
                    // don't leave stale control regions behind the resized web view.
                    guard let content = self?.editorWindow?.contentView else { return }
                    content.layoutSubtreeIfNeeded()
                    content.displayIfNeeded()
                    if self?.showInspector == false { self?.restoreCanvasFocusIfPossible() }
                }
            }
        }
    }
    let inspectorNavigation = InspectorNavigationState()
    var inspectorTab: InspectorTab {
        get { inspectorNavigation.selectedTab }
        set {
            if inspectorNavigation.selectedTab != newValue {
                inspectorNavigation.selectedTab = newValue
            }
        }
    }
    @Published var fontRole = "font-3" { didSet { syncIsolatedStores() } }
    @Published var showCommands = false
    @Published var showCompatibility = false
    let officePluginPresentation = OfficePluginPresentationState()
    var showOfficePlugins: Bool {
        get { officePluginPresentation.isPresented }
        set {
            if officePluginPresentation.isPresented != newValue {
                officePluginPresentation.isPresented = newValue
            }
        }
    }
    @Published var installationMessage = ""
    @Published var installationRunning = false { didSet { syncIsolatedStores() } }
    @Published var powerPointPluginChecking = false
    @Published var nativeWordStatus = "尚未安装 Word 插件" { didSet { syncIsolatedStores() } }
    @Published var wordApplicationPath = ""
    @Published var wordApplicationVersion = ""
    @Published var wordPluginConnected = false
    @Published var wordPluginPhase = ""
    @Published var wordPluginNeedsUpdate = false
    @Published var nativePowerPointStatus = "尚未安装 PowerPoint 插件"
    @Published var powerPointApplicationPath = ""
    @Published var powerPointApplicationVersion = ""
    @Published var powerPointRegistryInstalled = false
    @Published var powerPointPluginConnected = false
    @Published var powerPointPluginPhase = ""
    @Published var isWordRunning = false { didSet { syncIsolatedStores() } }
    @Published var isPowerPointRunning = false { didSet { syncIsolatedStores() } }
    @Published var activeNativeHost = "word" { didSet { syncIsolatedStores() } }
    @Published var powerPointOfficeAccessRequired = false
    @Published var wordOfficeAccessRequired = false
    @Published var wordPluginSetupPending = false
    @Published var wordPluginInstallationPending = false
    var deferredWordSetupPresented = false
    var wordOfficeAccessURL: URL?
    @Published var wordSessionActive = false { didSet { syncIsolatedStores() } }
    @Published private(set) var wordPresentationRevision = 0 { didSet { syncIsolatedStores() } }
    @Published var wordSessionIsInsertion = false { didSet { syncIsolatedStores() } }
    @Published var wordDocumentRequestPending = false { didSet { syncIsolatedStores() } }
    var lastWordPluginVerification: (date: Date, wordPID: pid_t?)?
    var lastPowerPointPluginVerification: (date: Date, pptPID: pid_t?)?
    var wordHostProbeGeneration: UInt64 = 0
    var powerPointHostProbeGeneration: UInt64 = 0
    var pendingWordVerify: (generation: UInt64, showResult: Bool)?
    var pendingPowerPointVerify: (generation: UInt64, showResult: Bool)?
    var wordPluginVerifyOverride: ((Bool) -> Void)?
    var powerPointPluginVerifyOverride: ((Bool) -> Void)?
    var lastObservedWordPID: pid_t?
    var lastObservedPowerPointPID: pid_t?
    private(set) var lastEndedNativeHost = "word"

    @discardableResult
    func invalidateWordHostProbes() -> UInt64 {
        wordHostProbeGeneration &+= 1
        return wordHostProbeGeneration
    }

    @discardableResult
    func invalidatePowerPointHostProbes() -> UInt64 {
        powerPointHostProbeGeneration &+= 1
        return powerPointHostProbeGeneration
    }

    func recordPendingWordVerify(showResult: Bool) {
        let current = wordHostProbeGeneration
        let mergedShow = (pendingWordVerify?.generation == current ? pendingWordVerify?.showResult : false) ?? false
        pendingWordVerify = (generation: current, showResult: mergedShow || showResult)
    }

    func recordPendingPowerPointVerify(showResult: Bool) {
        let current = powerPointHostProbeGeneration
        let mergedShow = (pendingPowerPointVerify?.generation == current ? pendingPowerPointVerify?.showResult : false) ?? false
        pendingPowerPointVerify = (generation: current, showResult: mergedShow || showResult)
    }

    func drainPendingPluginVerifications() {
        guard !installationRunning else { return }
        if let pending = pendingPowerPointVerify, !powerPointPluginChecking {
            pendingPowerPointVerify = nil
            if pending.generation == powerPointHostProbeGeneration {
                lastPowerPointPluginVerification = nil
                verifyPowerPointPlugin(showResult: pending.showResult)
            }
        }
        if !installationRunning, let pending = pendingWordVerify {
            pendingWordVerify = nil
            if pending.generation == wordHostProbeGeneration {
                lastWordPluginVerification = nil
                verifyWordPlugin(showResult: pending.showResult)
            }
        }
    }
    var activeHostBundleIdentifier: String {
        activeNativeHost == "powerpoint" ? PowerPointHostInstallation.bundleIdentifier : "com.microsoft.Word"
    }
    var returnHostBundleIdentifier: String {
        lastEndedNativeHost == "powerpoint" ? PowerPointHostInstallation.bundleIdentifier : "com.microsoft.Word"
    }
    var wordTicket: String?
    private var backgroundWordTicket: String?
    private var backgroundWordRequestPending = false
    private var editorReady = false
    private var wordSessionDelivered = false
    private var wordOpenStarted: CFAbsoluteTime?
    private var pendingWordTickets: [String] = []
    @Published private(set) var filePanelPending = false
    private var wordToolIntents: [String: String] = [:]
    private var wordDocumentRequestIDs: [String: String] = [:]
    private var deliveringWordTicket: String?
    private(set) var refreshWordDocumentAfterLoad = false
    private var wordWorkspaceTimer: Timer?
    private var wordWorkspaceTimerInterval: TimeInterval?
    private var officeAppObservers: [NSObjectProtocol] = []

    override init() {
        super.init()
        // Overlap worker imports with SwiftUI's initial scene and menu creation.
        prewarmEngine()
        appearanceState.onChange = { [weak self] _ in
            self?.applyInterfaceAppearance()
        }
        refreshRunningOfficeHosts()
        syncIsolatedStores()
    }

    var effectiveOfficeHost: OfficeHostProduct {
        if wordSessionActive {
            return activeNativeHost == "powerpoint" ? .powerpoint : .word
        }
        if state.activeHost == "powerpoint" || state.powerPointDocumentIdentity != nil {
            return .powerpoint
        }
        if state.wordWorkspaceConnected || !state.openWordDocuments.isEmpty {
            return .word
        }
        if state.powerPointWorkspaceConnected || !state.openPowerPointPresentations.isEmpty {
            return .powerpoint
        }
        if isPowerPointRunning && !isWordRunning {
            return .powerpoint
        }
        return .word
    }

    var wordConnectionStatus: OfficeHostConnectionStatus {
        if wordPluginConnected || state.wordWorkspaceConnected || (wordSessionActive && activeNativeHost == "word") {
            return wordPluginNeedsUpdate ? .partial : .connected
        }
        if wordPluginSetupPending || wordOfficeAccessRequired || wordPluginNeedsUpdate ||
            wordPluginPhase == "awaiting-word-restart" || wordPluginPhase == "startup-path-mismatch" {
            return .partial
        }
        return .idle
    }

    var powerPointConnectionStatus: OfficeHostConnectionStatus {
        if powerPointOfficeAccessRequired { return .partial }
        if powerPointPluginPhase == "native-registered" {
            return .connected
        }
        if powerPointPluginPhase == "native-registered-edit-only" || powerPointPluginPhase == "awaiting-ppt-restart" {
            return .partial
        }
        if (wordSessionActive && activeNativeHost == "powerpoint") || state.powerPointWorkspaceConnected {
            return powerPointRegistryInstalled ? .connected : .partial
        }
        if powerPointPluginConnected {
            return powerPointRegistryInstalled ? .connected : .partial
        }
        return .idle
    }

    var officeHostStackState: OfficeHostStackState {
        let english = language.usesEnglish
        let primary: OfficeHostProduct = effectiveOfficeHost == .powerpoint ? .powerpoint : .word
        let wordStatus = wordConnectionStatus
        let pptStatus = powerPointConnectionStatus
        let wordText = t(nativeWordStatus)
        let wordTooltip = english ? "Word Add-in: \(wordText)" : "Word 插件：\(wordText)"
        let pptTooltip: String
        if powerPointOfficeAccessRequired {
            pptTooltip = english ? "Allow access to the PowerPoint add-in folder" : "请授权访问 PowerPoint 加载项目录"
        } else if powerPointPluginPhase == "native-registered-edit-only" ||
            (pptStatus == .partial && (powerPointPluginConnected || state.powerPointWorkspaceConnected) && !powerPointRegistryInstalled) {
            pptTooltip = english
                ? "PowerPoint Add-in connected (double-click edit ready; install EquationLab.reg to create new equations)"
                : "PowerPoint 插件已连接（可双击编辑；装入 EquationLab.reg 后支持新建）"
        } else {
            let pptText = t(nativePowerPointStatus)
            pptTooltip = english ? "PowerPoint Add-in: \(pptText)" : "PowerPoint 插件：\(pptText)"
        }
        let wordSummary: String
        switch wordStatus {
        case .connected:
            wordSummary = english ? "Word connected" : "Word 已连接"
        case .partial:
            wordSummary = english ? "Word needs attention" : "Word 待完善"
        case .idle:
            wordSummary = english ? "Word not connected" : "Word 未连接"
        }
        let pptSummary: String
        switch pptStatus {
        case .connected:
            pptSummary = english ? "PowerPoint connected" : "PowerPoint 已连接"
        case .partial:
            if powerPointOfficeAccessRequired {
                pptSummary = english ? "PowerPoint needs permission" : "PowerPoint 待授权"
            } else if powerPointPluginPhase == "native-registered-edit-only" ||
                ((powerPointPluginConnected || state.powerPointWorkspaceConnected) && !powerPointRegistryInstalled) {
                pptSummary = english ? "PowerPoint edit-only" : "PowerPoint 仅编辑模式"
            } else {
                pptSummary = english ? "PowerPoint needs restart" : "PowerPoint 待重启"
            }
        case .idle:
            pptSummary = english ? "PowerPoint not connected" : "PowerPoint 未连接"
        }
        let combinedTooltip = english
            ? "\(wordSummary) · \(pptSummary) (Click to manage Office plugins)"
            : "\(wordSummary) · \(pptSummary)（点击管理 Office 插件）"
        let accessibilityLabel = english
            ? "Manage Word and PowerPoint Add-ins"
            : "管理 Word 与 PowerPoint 插件"
        return OfficeHostStackState(
            primaryHost: primary,
            wordStatus: wordStatus,
            powerPointStatus: pptStatus,
            wordTooltip: wordTooltip,
            powerPointTooltip: pptTooltip,
            combinedTooltip: combinedTooltip,
            accessibilityLabel: accessibilityLabel
        )
    }

    func refreshRunningOfficeHosts() {
        let wordRunning = !NSRunningApplication.runningApplications(withBundleIdentifier: "com.microsoft.Word").isEmpty
        let pptRunning = !NSRunningApplication.runningApplications(withBundleIdentifier: PowerPointHostInstallation.bundleIdentifier).isEmpty
        if isWordRunning != wordRunning { isWordRunning = wordRunning }
        if isPowerPointRunning != pptRunning { isPowerPointRunning = pptRunning }
    }

    func workspacePollInterval(editorIsFrontmost: Bool, windowVisible: Bool, windowMiniaturized: Bool) -> TimeInterval? {
        guard needsWordFollowRecheck || (windowVisible && !windowMiniaturized) else { return nil }
        return editorIsFrontmost ? 2.0 : 4.0
    }

    func updateWorkspacePollingSchedule() {
        refreshRunningOfficeHosts()
        guard shouldPollWordWorkspace(wordRunning: isWordRunning, powerPointRunning: isPowerPointRunning) else {
            wordWorkspaceTimer?.invalidate()
            wordWorkspaceTimer = nil
            wordWorkspaceTimerInterval = nil
            return
        }
        let windowVisible = editorWindow?.isVisible ?? true
        let windowMiniaturized = editorWindow?.isMiniaturized ?? false
        let editorIsFrontmost = NSWorkspace.shared.frontmostApplication?.processIdentifier == ProcessInfo.processInfo.processIdentifier
        guard let desired = workspacePollInterval(
            editorIsFrontmost: editorIsFrontmost,
            windowVisible: windowVisible,
            windowMiniaturized: windowMiniaturized
        ) else {
            wordWorkspaceTimer?.invalidate()
            wordWorkspaceTimer = nil
            wordWorkspaceTimerInterval = nil
            return
        }
        if wordWorkspaceTimer != nil && wordWorkspaceTimerInterval == desired { return }
        wordWorkspaceTimer?.invalidate()
        let timer = Timer.scheduledTimer(withTimeInterval: desired, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in self?.syncActiveWordWorkspace() }
        }
        timer.tolerance = 0.4
        wordWorkspaceTimer = timer
        wordWorkspaceTimerInterval = desired
    }

    func startWordWorkspaceObservation() {
        refreshRunningOfficeHosts()
        if officeAppObservers.isEmpty {
            let center = NSWorkspace.shared.notificationCenter
            let handleOfficeLifecycle: @Sendable (Notification) -> Void = { [weak self] notification in
                let application = notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
                let bundleID = application?.bundleIdentifier
                let isWord = bundleID == "com.microsoft.Word"
                let isPowerPoint = bundleID?.caseInsensitiveCompare(PowerPointHostInstallation.bundleIdentifier) == .orderedSame
                guard isWord || isPowerPoint else { return }
                let launched = notification.name == NSWorkspace.didLaunchApplicationNotification
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    self.refreshRunningOfficeHosts()
                    if isWord {
                        self.invalidateWordHostProbes()
                        self.lastObservedWordPID = NSRunningApplication.runningApplications(withBundleIdentifier: "com.microsoft.Word").first?.processIdentifier
                        self.lastWordPluginVerification = nil
                        if launched {
                            self.updateWorkspacePollingSchedule()
                            self.syncActiveWordWorkspace()
                        }
                        self.verifyWordPlugin()
                    }
                    if isPowerPoint {
                        self.invalidatePowerPointHostProbes()
                        self.lastObservedPowerPointPID = NSRunningApplication.runningApplications(withBundleIdentifier: PowerPointHostInstallation.bundleIdentifier).first?.processIdentifier
                        self.lastPowerPointPluginVerification = nil
                        if launched {
                            self.updateWorkspacePollingSchedule()
                            self.syncActiveWordWorkspace()
                        }
                        self.verifyPowerPointPlugin()
                    }
                }
            }
            officeAppObservers = [
                center.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [weak self] notification in
                    let app = notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
                    guard app?.bundleIdentifier == "com.microsoft.Word" else { return }
                    Task { @MainActor [weak self] in self?.recheckPendingWordFollow() }
                },
                center.addObserver(forName: NSWorkspace.didLaunchApplicationNotification, object: nil, queue: .main, using: handleOfficeLifecycle),
                center.addObserver(forName: NSWorkspace.didTerminateApplicationNotification, object: nil, queue: .main, using: handleOfficeLifecycle)
            ]
        }
        updateWorkspacePollingSchedule()
    }
    // The sidebar and the WebKit delivery callback are independent. Keep the
    // request binding through first-frame validation even if pending clears.
    // JavaScript filters out manual choices before reading workspace status.
    private var needsWordFollowRecheck: Bool {
        wordDocumentRequestPending || !wordDocumentRequestIDs.isEmpty
    }
    private func recheckPendingWordFollow() {
        guard editorReady, needsWordFollowRecheck, !filePanelPending else { return }
        webView?.evaluateJavaScript("void window.nativeRecheckWordAutoFollow?.()", completionHandler: nil)
    }
    func shouldPollWordWorkspace(wordRunning: Bool, powerPointRunning: Bool = false) -> Bool {
        hasWordSessionOrRequest || state.wordWorkspaceConnected || !state.openWordDocuments.isEmpty ||
            state.powerPointWorkspaceConnected || !state.openPowerPointPresentations.isEmpty ||
            wordRunning || powerPointRunning
    }
    func wordWorkspaceSyncOperation(editorIsFrontmost: Bool) -> String? {
        // Switching windows inside Word does not activate the application again.
        // Poll just the pending automatic target, without publishing the picker.
        if needsWordFollowRecheck { return "nativeRecheckWordAutoFollow" }
        guard deliveringWordTicket == nil, pendingWordTickets.isEmpty else { return nil }
        if wordSessionActive && activeNativeHost == "powerpoint" {
            return "nativeRefreshWordDocumentList"
        }
        return editorIsFrontmost ? "nativeSyncWordWorkspace" : "nativeRefreshWordDocumentList"
    }
    func syncActiveWordWorkspace() {
        refreshRunningOfficeHosts()
        guard shouldPollWordWorkspace(wordRunning: isWordRunning, powerPointRunning: isPowerPointRunning) else {
            wordWorkspaceTimer?.invalidate()
            wordWorkspaceTimer = nil
            wordWorkspaceTimerInterval = nil
            return
        }
        guard editorReady, let webView, !filePanelPending,
              needsWordFollowRecheck || (editorWindow?.isVisible == true && editorWindow?.isMiniaturized != true) else { return }
        // Keep the picker current while the window is visible behind Word or
        // while a PowerPoint session owns the editor. Only a foreground editor
        // outside a PowerPoint session may follow another Word document.
        let editorIsFrontmost = NSWorkspace.shared.frontmostApplication?.processIdentifier == ProcessInfo.processInfo.processIdentifier
        guard let operation = wordWorkspaceSyncOperation(editorIsFrontmost: editorIsFrontmost) else { return }
        webView.evaluateJavaScript("void window.\(operation)?.()", completionHandler: nil)
    }
    deinit {
        wordWorkspaceTimer?.invalidate()
        for observer in officeAppObservers {
            NSWorkspace.shared.notificationCenter.removeObserver(observer)
        }
    }
    private(set) var pendingEditorReveal: (reason: String, ticket: String?, generation: Int)?
    private(set) var wordPresentationGeneration = 0
    private var pendingReturnHideGeneration = 0
    private(set) var waitingForResignHide = false
    private var focusEventSequence = 0
    private func recordWindowEvent(_ event: String, reason: String) {
        focusEventSequence += 1
        EditorLifecycleLog.logger.info("window_event sequence=\(self.focusEventSequence) event=\(event, privacy: .public) reason=\(reason, privacy: .public)")
    }
    func recordApplicationFocus(_ active: Bool) {
        let front = NSWorkspace.shared.frontmostApplication
        EditorLifecycleLog.logger.info("app_focus active=\(active, privacy: .public) front_pid=\(front?.processIdentifier ?? 0, privacy: .public) window_visible=\(self.editorWindow?.isVisible ?? false, privacy: .public) window_key=\(self.editorWindow?.isKeyWindow ?? false, privacy: .public)")
    }
    private var nativeService: Process?
    enum ServiceKickstart { case idle, running, succeeded }
    private var serviceKickstart: ServiceKickstart = .idle
    private var hasWordBindingOrRequest: Bool {
        wordSessionActive || wordDocumentRequestPending || deliveringWordTicket != nil || !pendingWordTickets.isEmpty
    }
    var hasWordSessionOrRequest: Bool { hasWordBindingOrRequest || state.wordLiveUpdating }
    func bundledNodeURL() -> URL? {
        guard let path = Bundle.main.object(forInfoDictionaryKey: "EquationLabNode") as? String else { return nil }
        return path.hasPrefix("/") ? URL(fileURLWithPath: path) : Bundle.main.resourceURL?.appendingPathComponent(path)
    }
    func prewarmEngine() {
        guard let root = Bundle.main.resourceURL?.appendingPathComponent("engine"), let node = bundledNodeURL() else { return }
        engine.prewarm(node: node, root: root)
    }
    private var rendererWarmupScheduled = false

    func scheduleRendererWarmup(_ submit: @escaping @MainActor @Sendable () -> Void) {
        guard !rendererWarmupScheduled else { return }
        rendererWarmupScheduled = true
        DispatchQueue.main.async(qos: .utility) { submit() }
    }

    private func warmRendererWhenReady() {
        guard editorReady, editorWindow != nil else { return }
        scheduleRendererWarmup { [weak self] in
            guard let self, let node = self.bundledNodeURL(),
                  let root = Bundle.main.resourceURL?.appendingPathComponent("engine") else { return }
            // The worker gives warmup the lowest priority. Older workers may
            // reject this optional action without affecting editor readiness.
            self.engine.request(id: UUID().uuidString, action: "warmRenderer", payload: [:],
                                node: node, root: root) { _ in }
        }
    }

    func ensureNativeService() {
        let record = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/Equation Lab/word-service-install.json")
        if let data = try? Data(contentsOf: record), let state = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           state["schema"] as? String == "equationlab.word-service-install.v1", state["app"] as? String == Bundle.main.bundlePath {
            // The installed launchd agent owns the native transport. Avoid a
            // redundant kickstart when the app returns to the foreground.
            guard serviceKickstart == .idle else { return }
            serviceKickstart = .running
            DispatchQueue.global(qos: .utility).async { [weak self] in
                let process = Process(); process.executableURL = URL(fileURLWithPath: "/bin/launchctl")
                process.arguments = ["kickstart", "gui/\(getuid())/app.equationlab.word-service"]
                process.standardOutput = FileHandle.nullDevice; process.standardError = FileHandle.nullDevice
                let succeeded: Bool
                do {
                    try process.run()
                    process.waitUntilExit()
                    succeeded = process.terminationReason == .exit && process.terminationStatus == 0
                } catch { succeeded = false }
                DispatchQueue.main.async { [weak self] in
                    self?.serviceKickstart = succeeded ? .succeeded : .idle
                }
            }
            return
        }
        guard nativeService?.isRunning != true else { return }
        nativeService = nil
        // The helper validates and reuses a compatible external native service.
        // It never evicts an occupied port.
        startNativeService()
    }
    private func startNativeService() {
        guard nativeService == nil, let root = Bundle.main.resourceURL?.appendingPathComponent("engine"), let node = bundledNodeURL() else { return }
        let process = Process(); process.executableURL = node; process.arguments = [root.appendingPathComponent("src/app-services.mjs").path]; process.currentDirectoryURL = root
        var environment = ProcessInfo.processInfo.environment
        environment.removeValue(forKey: "EQUATIONLAB_HOST_TRACE")
        environment["EQUATIONLAB_NATIVE_PORT"] = "37952"
        process.environment = environment
        process.standardOutput = FileHandle.nullDevice; process.standardError = FileHandle.nullDevice
        do { try process.run(); nativeService = process }
        catch { nativeWordStatus = "本机服务未能启动：\(error.localizedDescription)" }
    }
    func stopOwnedNativeService() { if nativeService?.isRunning == true { nativeService?.terminate() }; nativeService = nil }
    func restartOwnedNativeService() {
        guard let process = nativeService else { ensureNativeService(); return }
        nativeService = nil
        if process.isRunning { process.terminate() }
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            process.waitUntilExit()
            DispatchQueue.main.async { self?.startNativeService() }
        }
    }
    func openWordURL(_ url: URL) {
        if url.scheme == "equationlab", url.host == "word-tool", url.query == nil, url.fragment == nil {
            switch String(url.path.dropFirst()) {
            case "editor": break
            case "typography": inspectorTab = .style; showInspector = true
            case "spacing": inspectorTab = .spacing; showInspector = true
            case "numbering": inspectorTab = .document; showInspector = true
            case "export": showInspector = true; inspectorTab = .document
            case "help", "capabilities": showCompatibility = true
            default: return
            }
            ensureNativeService(); showEditorWindow(); return
        }
        if url.scheme == "equationlab", url.host == "wake", url.path.isEmpty, url.query == nil, url.fragment == nil { ensureNativeService(); return }
        guard url.scheme == "equationlab", url.host == "word-edit", url.fragment == nil else { return }
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        guard Set(query.map(\.name)).count == query.count, query.count <= 2,
              query.allSatisfy({ item in
                  item.name == "tool" && ["typography", "spacing", "export", "numbering"].contains(item.value ?? "") ||
                  item.name == "request" && item.value?.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
              }) else { return }
        let ticket = String(url.path.dropFirst())
        guard ticket.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { return }
        let wasRechecking = needsWordFollowRecheck
        if let tool = query.first(where: { $0.name == "tool" })?.value { wordToolIntents[ticket] = tool }
        if let request = query.first(where: { $0.name == "request" })?.value { wordDocumentRequestIDs[ticket] = request }
        guard deliveringWordTicket != ticket, !pendingWordTickets.contains(ticket) else { return }
        cancelPendingReturnHide()
        // Only the most recent not-yet-opened selection matters. Release
        // superseded requests instead of replaying every click through Word.
        for obsolete in pendingWordTickets { cancelUndeliveredWordTicket(obsolete) }
        pendingWordTickets = [ticket]
        if editorReady && wasRechecking != needsWordFollowRecheck { updateWorkspacePollingSchedule() }
        if editorReady { deliverWordSession() }
    }
    static let deferredReturnHideTimeout: TimeInterval = 0.45

    static func shouldSkipRedundantWindowReveal(
        isVisible: Bool,
        isKeyWindow: Bool,
        isMiniaturized: Bool,
        isAppActive: Bool,
        editorIsFrontmost: Bool
    ) -> Bool {
        isVisible && !isMiniaturized && isKeyWindow && (editorIsFrontmost || isAppActive)
    }

    func showEditorWindow(reason: String = "user") {
        cancelPendingReturnHide()
        // A retained SwiftUI sidebar may already exist with the same selection;
        // signal every accepted Word reveal even when no selection value changes.
        if reason == "word-delivered" { wordPresentationRevision &+= 1 }
        pendingEditorReveal = (reason, reason == "word-delivered" ? wordTicket : nil, wordPresentationGeneration)
        guard let editorWindow else { recordWindowEvent("reveal_pending", reason: reason); return }
        pendingEditorReveal = nil
        let front = NSWorkspace.shared.frontmostApplication
        let editorIsFrontmost = front?.processIdentifier == ProcessInfo.processInfo.processIdentifier
        let hostApp = NSRunningApplication.runningApplications(withBundleIdentifier: activeHostBundleIdentifier).first
        let hostIsFrontmost = hostApp != nil && front?.processIdentifier == hostApp?.processIdentifier
        let fromWord = reason == "word-delivered"
        if fromWord && !editorIsFrontmost && !hostIsFrontmost {
            // The user already switched to another app while the host prepared
            // this formula. Keep the session ready without popping the window
            // behind or over the user's current foreground app.
            recordWindowEvent("reveal_background_skipped", reason: reason)
            return
        }
        if Self.shouldSkipRedundantWindowReveal(
            isVisible: editorWindow.isVisible,
            isKeyWindow: editorWindow.isKeyWindow,
            isMiniaturized: editorWindow.isMiniaturized,
            isAppActive: NSApp.isActive,
            editorIsFrontmost: editorIsFrontmost
        ) {
            recordWindowEvent("reveal_unchanged", reason: reason)
            return
        }
        recordWindowEvent("reveal", reason: reason)
        EditorLifecycleLog.logger.info("editor_presentation front_pid=\(front?.processIdentifier ?? 0, privacy: .public) editor_active=\(NSApp.isActive, privacy: .public) hidden=\(NSApp.isHidden, privacy: .public)")
        if NSApp.isHidden { NSApp.unhideWithoutActivation() }
        if editorWindow.isMiniaturized { editorWindow.deminiaturize(nil) }
        // Request activation before ordering the window front so WindowServer
        // raises the editor already active in one frame instead of flashing an
        // unfocused window chrome first and snapping forward on a second frame.
        WordFocusHandoff.begin(editorIsFrontmost: editorIsFrontmost, wordIsFrontmost: hostIsFrontmost, fromWord: fromWord,
            activateFromWord: { if let hostApp {
                let allowed = NSRunningApplication.current.activate(from: hostApp, options: [])
                EditorLifecycleLog.logger.info("word_focus_request allowed=\(allowed, privacy: .public)")
                if !allowed, NSWorkspace.shared.frontmostApplication?.processIdentifier == hostApp.processIdentifier {
                    // Same explicit host gesture, still on host app. Do not retry
                    // later over an app the user has switched to.
                    NSApp.activate()
                }
            } },
            activate: { NSApp.activate() })
        editorWindow.makeKeyAndOrderFront(nil)
        updateWorkspacePollingSchedule()
        webView?.evaluateJavaScript("window.nativeResumeWordThumbnails?.()", completionHandler: nil)
        (webView as? EquationWKWebView)?.refreshAfterReveal()
        if fromWord, let ticket = wordTicket {
            let generation = wordPresentationGeneration
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in
                guard let self, generation == self.wordPresentationGeneration,
                      self.wordSessionActive, self.wordTicket == ticket else { return }
                let front = NSWorkspace.shared.frontmostApplication
                EditorLifecycleLog.logger.info("word_focus_observed front_pid=\(front?.processIdentifier ?? 0, privacy: .public) editor_active=\(NSApp.isActive, privacy: .public) window_key=\(self.editorWindow?.isKeyWindow ?? false, privacy: .public)")
            }
        }
    }
    func editorWindowDidAttach() {
        guard let pending = pendingEditorReveal else { return }
        pendingEditorReveal = nil
        if let ticket = pending.ticket {
            guard pending.generation == wordPresentationGeneration, shouldRevealWordDelivery(ticket, accepted: true) else { return }
        }
        showEditorWindow(reason: pending.reason)
    }
    func reopenEditorFromDock() {
        showEditorWindow(reason: "dock-reopen")
        // A Dock click during an edit only reveals that edit. Deferring a
        // document restore here would open another OLE as soon as Save/Cancel
        // releases this session and block the next Word insertion.
        guard !hasWordSessionOrRequest else {
            refreshWordDocumentAfterLoad = false
            recheckPendingWordFollow()
            return
        }
        refreshWordDocumentAfterLoad = true
        refreshVisibleWordDocumentIfNeeded()
    }
    func refreshVisibleWordDocumentIfNeeded() {
        guard refreshWordDocumentAfterLoad, editorReady, let webView, editorWindow?.isVisible == true,
              !wordSessionActive, deliveringWordTicket == nil, pendingWordTickets.isEmpty else { return }
        refreshWordDocumentAfterLoad = false
        if wordDocumentRequestPending { recheckPendingWordFollow(); return }
        let wordRunning = !NSRunningApplication.runningApplications(withBundleIdentifier: "com.microsoft.Word").isEmpty
        webView.callAsyncJavaScript("return await window.nativeResumeWordDocument(wordRunning)", arguments: ["wordRunning": wordRunning], in: nil, in: .page) { [weak self] result in
            if case .failure(let error) = result { self?.state.message = "未能恢复 Word 文档：\(error.localizedDescription)"; self?.state.messageError = true }
        }
    }
    // Returns whether this state update should hand the visible editor back to Word.
    func updateWordSessionState(_ payload: [String: Any]) -> Bool {
        let wasRechecking = needsWordFollowRecheck
        defer {
            if editorReady && wasRechecking != needsWordFollowRecheck { updateWorkspacePollingSchedule() }
        }
        if let pending = payload["wordDocumentRequestPending"] as? Bool {
            backgroundWordRequestPending = pending && payload["keepEditing"] as? Bool == true
            if wordDocumentRequestPending != pending { wordDocumentRequestPending = pending }
        }
        guard let active = payload["wordSession"] as? Bool else { return false }
        if active {
            cancelPendingReturnHide()
            refreshWordDocumentAfterLoad = false
            if !wordSessionActive { wordSessionActive = true }
            wordSessionDelivered = true
            let nextInsertion = payload["wordSessionIsInsertion"] as? Bool ?? false
            if wordSessionIsInsertion != nextInsertion { wordSessionIsInsertion = nextInsertion }
            let nextHost = (payload["nativeHost"] as? String == "powerpoint") ? "powerpoint" : "word"
            if activeNativeHost != nextHost { activeNativeHost = nextHost }
            if let ticket = payload["wordTicket"] as? String {
                if ticket != backgroundWordTicket { backgroundWordTicket = nil }
                wordTicket = ticket
                if nextHost == "word", !nextInsertion, payload["keepEditing"] as? Bool == true {
                    backgroundWordTicket = ticket
                }
            }
        } else if payload["wordSessionEnded"] as? Bool == true {
            guard let ended = payload["endedWordTicket"] as? String,
                  ended == wordTicket || ended == deliveringWordTicket || pendingWordTickets.contains(ended) else { return false }
            let wasActive = wordSessionActive && ended == wordTicket
            if wasActive {
                let endedHost = payload["nativeHost"] as? String
                lastEndedNativeHost = (endedHost == "powerpoint" || activeNativeHost == "powerpoint") ? "powerpoint" : "word"
            }
            // An older cancellation must not invalidate a replacement already
            // being delivered, clear its ticket, or hide its window.
            if ended == deliveringWordTicket { wordPresentationGeneration += 1 }
            if ended == wordTicket {
                if wordSessionActive { wordSessionActive = false }
                if wordSessionIsInsertion { wordSessionIsInsertion = false }
                wordTicket = nil
                backgroundWordTicket = nil
                wordSessionDelivered = false
                if activeNativeHost != "word" { activeNativeHost = "word" }
            }
            if pendingEditorReveal?.ticket == ended { pendingEditorReveal = nil }
            wordToolIntents.removeValue(forKey: ended)
            wordDocumentRequestIDs.removeValue(forKey: ended)
            pendingWordTickets.removeAll { $0 == ended }
            let replacing = (deliveringWordTicket != nil && deliveringWordTicket != ended) || !pendingWordTickets.isEmpty
            return wasActive && !replacing && payload["wordSessionSwitching"] as? Bool != true &&
                payload["keepEditing"] as? Bool != true
        }
        return false
    }
    func shouldRevealWordDelivery(_ ticket: String, accepted: Bool) -> Bool {
        accepted && wordSessionActive && wordTicket == ticket && backgroundWordTicket != ticket && pendingWordTickets.isEmpty
    }
    func applyReadyWordTool(_ ticket: String) {
        guard wordSessionActive, wordTicket == ticket, let tool = wordToolIntents.removeValue(forKey: ticket) else { return }
        switch tool {
        case "typography": inspectorTab = .style
        case "spacing": inspectorTab = .spacing
        case "numbering": inspectorTab = .document
        case "export": inspectorTab = .document
        default: return
        }
        showInspector = true
    }
    func beginWordTicketDelivery() -> (ticket: String, requestID: String?)? {
        guard deliveringWordTicket == nil, !pendingWordTickets.isEmpty else { return nil }
        let ticket = pendingWordTickets.removeFirst()
        deliveringWordTicket = ticket
        // WebKit can resolve nativeOpenWordSession before its active-ticket
        // state reaches us. Only a request-bound reopen may bypass reveal.
        if backgroundWordRequestPending, wordDocumentRequestIDs[ticket] != nil {
            backgroundWordTicket = ticket
        }
        return (ticket, wordDocumentRequestIDs[ticket])
    }
    func finishWordTicketDelivery(_ ticket: String) {
        guard deliveringWordTicket == ticket else { return }
        deliveringWordTicket = nil
        if wordDocumentRequestIDs.removeValue(forKey: ticket) != nil && editorReady && !needsWordFollowRecheck {
            updateWorkspacePollingSchedule()
        }
    }
    private func deliverWordSession() {
        guard editorReady, let web = webView, let (ticket, requestID) = beginWordTicketDelivery() else { return }
        let presentationGeneration = wordPresentationGeneration
        wordOpenStarted = CFAbsoluteTimeGetCurrent()
        recordWindowEvent("word_delivery_begin", reason: "word-activation")
        recordWordConnectionOperation(kind: "open", stage: "editor-launch", state: "not-observed", editorAccepted: false)
        var arguments: [String: Any] = ["ticket": ticket]
        arguments["documentRequestId"] = requestID.map { $0 as Any } ?? NSNull()
        web.callAsyncJavaScript("return await window.nativeOpenWordSession(ticket, documentRequestId)", arguments: arguments, in: nil, in: .page) { [weak self] result in
            guard let self else { return }
            self.finishWordTicketDelivery(ticket)
            guard presentationGeneration == self.wordPresentationGeneration else {
                self.recordWindowEvent("word_delivery_ignored", reason: "editor-ended")
                self.cancelUndeliveredWordTicket(ticket); self.deliverWordSession(); return
            }
            var reveal = false
            if case .success(let ready) = result, ready as? Bool == true {
                self.wordTicket = ticket; self.wordSessionActive = true; self.wordSessionDelivered = true
                self.applyReadyWordTool(ticket)
                reveal = true
                if let started = self.wordOpenStarted {
                    let elapsed = (CFAbsoluteTimeGetCurrent() - started) * 1000
                    self.recordWordConnectionOperation(kind: "open", stage: "editor-accepted", state: "editing", elapsedMs: elapsed, editorAccepted: true)
                    EditorLifecycleLog.logger.info("word_editor_ready ms=\(elapsed, format: .fixed(precision: 1))")
                }
            } else if case .failure(let error) = result {
                // A WebKit failure must release the newly-created Word request.
                // Never cancel the older ticket whose unsaved edits remain open.
                self.cancelUndeliveredWordTicket(ticket)
                let hostName = self.activeNativeHost == "powerpoint" ? "PowerPoint" : "Word"
                self.state.message = "未能打开 \(hostName) 公式：\(error.localizedDescription)"; self.state.messageError = true
            }
            if !reveal { self.wordToolIntents.removeValue(forKey: ticket) }
            self.recordWindowEvent("word_delivery_end", reason: reveal ? "accepted" : "rejected")
            if self.shouldRevealWordDelivery(ticket, accepted: reveal) { self.showEditorWindow(reason: "word-delivered") }
            self.deliverWordSession()
        }
    }
    private func cancelUndeliveredWordTicket(_ ticket: String) {
        wordToolIntents.removeValue(forKey: ticket)
        wordDocumentRequestIDs.removeValue(forKey: ticket)
        var request = URLRequest(url: URL(string: "http://127.0.0.1:37952/api/native-cancel")!)
        request.httpMethod = "POST"; request.timeoutInterval = 3
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["ticket": ticket])
        URLSession.shared.dataTask(with: request).resume()
    }
    func cancelPendingReturnHide() {
        pendingReturnHideGeneration &+= 1
        waitingForResignHide = false
    }
    func completeDeferredReturnHideIfNeeded() {
        guard waitingForResignHide else { return }
        waitingForResignHide = false
        pendingReturnHideGeneration &+= 1
        // A normal Finish may have reopened in the background first. Its
        // final progress frame can arrive after Word has already taken focus.
        guard !hasWordBindingOrRequest else { return }
        (webView as? EquationWKWebView)?.markHidden()
        editorWindow?.orderOut(nil)
        updateWorkspacePollingSchedule()
        EditorLifecycleLog.logger.info("word_editor_hidden")
    }
    func finishWindowClose(_ sender: NSWindow?) {
        // When saving back to Word already scheduled a resign-triggered hide,
        // wait for Word to take the foreground before ordering the window out.
        guard !waitingForResignHide else { return }
        (webView as? EquationWKWebView)?.markHidden()
        sender?.orderOut(nil)
        updateWorkspacePollingSchedule()
    }
    func returnToWord(hideEditor: Bool = true, hostBundleIdentifier: String? = nil) {
        let targetBundle = hostBundleIdentifier ?? (hideEditor ? returnHostBundleIdentifier : activeHostBundleIdentifier)
        recordWindowEvent("word_return", reason: hideEditor ? "session-ended" : "handoff")
        let hostApp = NSRunningApplication.runningApplications(withBundleIdentifier: targetBundle).first
        let front = NSWorkspace.shared.frontmostApplication
        let editorIsActive = front?.processIdentifier == ProcessInfo.processInfo.processIdentifier
        let wordIsActive = hostApp == nil || front?.processIdentifier == hostApp?.processIdentifier
        WordFocusHandoff.finish(editorIsActive: editorIsActive,
            wordIsActive: wordIsActive,
            yield: { if let hostApp { NSApp.yieldActivation(to: hostApp) } },
            activate: { if let hostApp {
                let allowed = hostApp.activate(from: .current, options: [])
                EditorLifecycleLog.logger.info("word_return_focus allowed=\(allowed, privacy: .public)")
                if !allowed {
                    _ = hostApp.activate(options: [])
                }
            } },
            hide: { if hideEditor {
                self.webView?.evaluateJavaScript("window.nativeStopWordThumbnails?.()", completionHandler: nil)
                if editorIsActive && !wordIsActive && hostApp != nil {
                    // Defer orderOut until Word actually takes foreground focus
                    // (applicationDidResignActive) so the desktop/background
                    // apps do not flash between hiding the editor and raising Word.
                    self.pendingReturnHideGeneration &+= 1
                    let generation = self.pendingReturnHideGeneration
                    self.waitingForResignHide = true
                    DispatchQueue.main.asyncAfter(deadline: .now() + Self.deferredReturnHideTimeout) { [weak self] in
                        guard let self, self.waitingForResignHide, self.pendingReturnHideGeneration == generation else { return }
                        self.completeDeferredReturnHideIfNeeded()
                    }
                } else {
                    self.cancelPendingReturnHide()
                    (self.webView as? EquationWKWebView)?.markHidden()
                    self.editorWindow?.orderOut(nil)
                    EditorLifecycleLog.logger.info("word_editor_hidden")
                }
            } })
        // Retain the window and engine so the next OLE activation is warm.
        if !hideEditor { EditorLifecycleLog.logger.info("word_navigation_handoff") }
    }
    var canRevealWordFormula: Bool {
        state.wordDocumentIdentity != nil && state.fileCopyGeneration == nil && !state.busy &&
        !state.wordOutcomeUnknown && !wordSessionIsInsertion && !wordDocumentRequestPending
    }
    func revealWordFormula(_ index: Int, documentIdentity: String, revealToken: String?) {
        guard documentIdentity == state.wordDocumentIdentity,
              let revealToken, state.objects.contains(where: { $0.id == index && $0.revealToken == revealToken }) else {
            state.message = "公式位置可能已变化，请在 Word 打开目标文档并刷新公式列表。"
            state.messageError = true
            return
        }
        guard canRevealWordFormula, let webView else { return }
        webView.callAsyncJavaScript("return await window.nativeRevealWordFormula(index, documentIdentity, revealToken)",
                                    arguments: ["index": index, "documentIdentity": documentIdentity, "revealToken": revealToken], in: nil, in: .page) { [weak self] result in
            guard let self, self.state.wordDocumentIdentity == documentIdentity,
                  self.state.objects.contains(where: { $0.id == index && $0.revealToken == revealToken }) else { return }
            switch result {
            case .success(let revealed):
                if revealed as? Bool == true { self.returnToWord(hideEditor: false) }
            case .failure:
                self.state.message = "Word 暂时没有响应，请稍后再试。"
                self.state.messageError = true
            }
        }
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        editorReady = true
        if webTextFocused { webTextFocused = false }
        warmRendererWhenReady()
        if needsWordFollowRecheck { updateWorkspacePollingSchedule() }
        (webView as? EquationWKWebView)?.recordLifecycle("loaded")
        webView.appearance = appearance.nsAppearance
        (webView as? EquationWKWebView)?.syncAppearance(override: appearance.nsAppearance)
        (webView as? EquationWKWebView)?.syncCaretActivity(force: true)
        syncInterfaceLanguage()
        syncWordAutoSync()
        deliverWordSession()
        if refreshWordDocumentAfterLoad { refreshVisibleWordDocumentIfNeeded() }
        userFontsAction("userFontsStatus")
    }
    struct ThumbnailTarget: Hashable {
        let index: Int
        let path: String
        let identity: String?
        let generation: Int?
        let deckRevision: Int?

        func payload(visible: Bool) -> [String: Any] {
            var result: [String: Any] = ["index": index, "path": path, "visible": visible]
            if let identity { result["documentIdentity"] = identity }
            if let generation { result["fileCopyGeneration"] = generation }
            if let deckRevision { result["powerPointSnapshotRevision"] = deckRevision }
            return result
        }
    }

    private var pendingVisibility: [ThumbnailTarget: Bool] = [:]

    func reportThumbnail(_ target: ThumbnailTarget, visible: Bool) {
        let schedule = pendingVisibility.isEmpty
        pendingVisibility[target] = visible
        guard schedule else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(16)) { [weak self] in
            guard let self else { return }
            let batch = self.pendingVisibility.map { $0.key.payload(visible: $0.value) }
            self.pendingVisibility.removeAll(keepingCapacity: true)
            guard let data = try? JSONSerialization.data(withJSONObject: batch),
                  let argument = String(data: data, encoding: .utf8) else { return }
            self.invoke("nativeWordThumbnailVisibility", argument: argument)
        }
    }

    func invoke(_ function: String, argument: Int? = nil) {
        guard !updateInstallInputSuspended else { return }
        if function == "nativeNew" || (function == "nativeFavorite" && !wordSessionActive) {
            cancelPendingReturnHide()
        }
        webView?.evaluateJavaScript("window.\(function)?.(\(argument.map(String.init) ?? ""))", completionHandler: nil)
    }
    func invoke(_ function: String, argument: String) {
        guard !updateInstallInputSuspended,
              let data = try? JSONSerialization.data(withJSONObject: [argument], options: [.fragmentsAllowed]),
              let encoded = String(data: data, encoding: .utf8),
              let webView else { return }
        webView.evaluateJavaScript("window.\(function)?.(\(encoded.dropFirst().dropLast()))", completionHandler: nil)
    }
    func prepareWordSessionToQuit(_ completion: @escaping (Bool) -> Void) {
        let closingWebView = webView
        wordQuitPreparation.run(
            prepareToClose: { attempt, finish in self.prepareToClose(quitAttempt: attempt, finish) },
            invalidate: { [weak closingWebView] token in
                closingWebView?.evaluateJavaScript("window.nativeInvalidateQuitPreparation?.(\(token))", completionHandler: nil)
            },
            prepareDraft: prepareDraftToQuit,
            timedOut: wordQuitPreparationTimedOut,
            reply: completion
        )
    }
    // A close and a quit share the token sequence checked by WebKit and
    // by the save/cancel bridge. Never accept an ACK from a previous attempt.
    func prepareWindowClose(seconds: TimeInterval = 6, _ completion: @escaping @MainActor (Bool) -> Void) {
        let closingWebView = webView
        wordQuitPreparation.run(
            seconds: seconds,
            prepareToClose: { attempt, finish in
                if self.hasWordSessionOrRequest {
                    self.prepareToClose(quitAttempt: attempt, finish)
                    return
                }
                guard let closingWebView, self.editorReady else { finish(true); return }
                let flush = """
                const before = window.editorDraftKey?.()
                const saved = await window.nativeFlushDraft()
                return saved === true && before === window.editorDraftKey?.() && !window.editorIsComposing?.()
                """
                closingWebView.callAsyncJavaScript(flush, arguments: [:],
                                                   in: nil, in: .page) { [weak self, weak closingWebView] result in
                    guard let self, self.wordQuitPreparation.accepts(attempt.token) else { return }
                    let saved = (try? result.get()) as? Bool == true
                    if !saved {
                        self.state.message = self.language.usesEnglish
                            ? "Draft backup failed. The editor is still open."
                            : "草稿备份未完成，窗口已保留。"
                        self.state.messageError = true
                    }
                    finish(saved && closingWebView != nil && closingWebView === self.webView && !self.hasWordSessionOrRequest)
                }
            },
            invalidate: { [weak closingWebView] token in
                closingWebView?.evaluateJavaScript("window.nativeInvalidateQuitPreparation?.(\(token))", completionHandler: nil)
            },
            prepareDraft: { $0(true) },
            timedOut: { [weak self] in
                guard let self else { return }
                self.cancelPendingReturnHide()
                self.invoke("nativeResumeWordThumbnails")
                self.state.message = self.language.usesEnglish
                    ? "Closing timed out. The draft is still open. Check the save result before retrying."
                    : "关闭超时，已保留草稿。请核实保存结果后重试。"
                self.state.messageError = true
            },
            reply: { [weak self] saved in
                if saved { self?.invoke("nativeStopWordThumbnails") }
                completion(saved)
            }
        )
    }
    private func prepareToClose(quitAttempt: WordQuitPreparation.Attempt, _ completion: @escaping @MainActor (Bool) -> Void) {
        recordWindowEvent("close_requested", reason: wordSessionActive ? "word-session" : "standalone")
        guard !state.wordLiveUpdating else {
            state.message = t("请等待 Word 确认本次更新后再关闭。")
            completion(false)
            return
        }
        guard hasWordSessionOrRequest else {
            webView?.evaluateJavaScript("window.nativeStopWordThumbnails?.()", completionHandler: nil)
            completion(true)
            return
        }
        guard let webView, editorReady else {
            if !wordSessionActive {
                // No draft was delivered yet. A loading request can be ended
                // without trapping an unresponsive or not-yet-created editor.
                wordPresentationGeneration += 1
                if let ticket = deliveringWordTicket { cancelUndeliveredWordTicket(ticket) }
                for ticket in pendingWordTickets { cancelUndeliveredWordTicket(ticket) }
                pendingWordTickets.removeAll()
                wordDocumentRequestIDs.removeAll()
                completion(true); return
            }
            state.message = "公式仍在载入，请稍后关闭窗口。"; state.messageError = true; completion(false); return
        }
        let script = "return await window.nativePrepareToClose(quitToken, deadlineMilliseconds)"
        let arguments: [String: Any] = ["quitToken": quitAttempt.token, "deadlineMilliseconds": quitAttempt.deadlineMilliseconds]
        webView.callAsyncJavaScript(script, arguments: arguments, in: nil, in: .page) { [weak self, weak webView] result in
            guard let bridge = self, let webView, bridge.webView === webView,
                  bridge.wordQuitPreparation.accepts(quitAttempt.token) else { return }
            switch result {
            case .success(let value):
                // A completed close belongs to the session that requested it.
                // Do not hide or terminate a replacement opened during its ACK.
                let accepted = value as? Bool == true && self?.hasWordSessionOrRequest != true
                if !accepted { self?.webView?.evaluateJavaScript("window.nativeResumeWordThumbnails?.()", completionHandler: nil) }
                self?.recordWindowEvent("close_result", reason: accepted ? "accepted" : "kept-draft")
                completion(accepted)
            case .failure(let error):
                self?.state.message = "保存未完成：\(error.localizedDescription)"; self?.state.messageError = true; completion(false)
            }
        }
    }
    private func wordQuitPreparationTimedOut() {
        webView?.evaluateJavaScript("window.nativeResumeWordThumbnails?.()", completionHandler: nil)
        let hostName = activeNativeHost == "powerpoint" ? "PowerPoint" : "Word"
        state.message = language.usesEnglish
            ? "Timed out waiting for the \(hostName) session. Save the equation before trying to quit again."
            : "等待 \(hostName) 会话响应超时，已取消退出。请保存公式后重试。"
        state.messageError = true
    }
    func prepareDraftToQuit(_ completion: @escaping (Bool) -> Void) {
        guard let webView, editorReady else { completion(true); return }
        let deadline = MainRunLoopDeadline<Result<Any, Error>?>(seconds: 6, onTimeout: { nil }) { [weak self] result in
            guard let self else { completion(false); return }
            guard let result else {
                self.state.message = self.language.usesEnglish ? "Draft backup timed out. Save the equation before quitting." : "草稿备份超时，已取消退出。请保存公式后重试。"
                self.state.messageError = true
                completion(false)
                return
            }
            if case .success(let value) = result, value as? Bool == true { completion(true); return }
            if self.editorWindow?.attachedSheet != nil {
                self.state.message = self.language.usesEnglish ? "Draft backup is incomplete. Close the current panel and try again." : "草稿备份尚未完成，请关闭当前面板后重试。"
                self.state.messageError = true
                completion(false)
                return
            }
            let alert = NSAlert()
            alert.messageText = self.language.usesEnglish ? "Draft backup is incomplete" : "草稿备份尚未完成"
            alert.informativeText = self.language.usesEnglish ? "Finish composing text or save the equation before quitting. You can also quit without this backup." : "可以完成输入、保存或导出公式后再退出，也可以放弃本次备份并退出。"
            alert.addButton(withTitle: self.language.usesEnglish ? "Keep editing" : "继续编辑")
            alert.addButton(withTitle: self.language.usesEnglish ? "Quit without backup" : "放弃备份并退出")
            completion(alert.runModal() == .alertSecondButtonReturn)
        }
        webView.callAsyncJavaScript("return await window.nativeFlushDraft?.() ?? true", arguments: [:], in: nil, in: .page) { [weak deadline] result in
            deadline?.resolve(result)
        }
    }
    func applySelectionStyle(_ style: EquationSelectionStyle) {
        guard state.canStyleFont, style != .mixed else { return }
        action("applySelectionStyle", ["style": style.rawValue])
    }

    func applySelectionSlot(_ slot: EquationSelectionSlot?) {
        guard state.canStyleFont else { return }
        action("applySelectionSlot", ["slot": slot.map { $0.rawValue as Any } ?? NSNull()])
    }

    func applySelectionFont(family: String, bits: Int) {
        guard state.canStyleFont, SelectionStyleStore.validFamily(family), (0...3).contains(bits) else { return }
        action("applySelectionFont", ["family": family, "bits": bits])
    }

    func applySelectionColor(_ hex: String?) {
        guard state.canStyleColor else { return }
        if let hex, EquationSelectionColor.rgb(hex) == nil { return }
        action("applySelectionColor", ["color": hex.map { $0.lowercased() as Any } ?? NSNull()])
    }

    func wrapSelection(_ annotation: EquationSelectionAnnotation) {
        guard state.canWrapSelection else { return }
        action("wrapSelection", ["command": annotation.rawValue])
    }

    private func graphicActionFailed(_ action: String, payload: [String: Any], error: String?) {
        guard let id = payload["requestId"] as? String else { return }
        let preview = action == "exportGraphicPreview"
        let fallback = language.usesEnglish
            ? (preview ? "Preview failed." : "Cannot export. Check the equation and try again.")
            : (preview ? "预览失败" : "未能导出，请检查公式后重试。")
        let failure: [String: Any] = ["ok": false, "error": error ?? fallback]
        if preview { exportGraphicState.applyPreviewResult(requestID: id, result: failure) }
        else if action == "exportGraphic" { exportGraphicState.finishExport(requestID: id, result: failure) }
    }

    func action(_ action: String, _ payload: [String: Any] = [:], completion: (([String: Any]?) -> Void)? = nil) {
        let graphic = action == "exportGraphic" || action == "exportGraphicPreview"
        guard !updateInstallInputSuspended, (!graphic && completion == nil) || webView != nil else {
            graphicActionFailed(action, payload: payload, error: nil)
            completion?(nil)
            return
        }
        if action == "category", let name = payload["name"] as? String, state.categories.contains(name) { state.activeCategory = name }
        if (action == "setCompactInlineBox" || action == "compactInlineBox"), let enabled = payload["value"] as? Bool { state.compactInlineBox = enabled }
        let start = DispatchTime.now().uptimeNanoseconds
        webView?.callAsyncJavaScript("return await window.workbenchAction(action, payload)", arguments: ["action": action, "payload": payload], in: nil, in: .page) { [weak self] result in
            let elapsed = Double(DispatchTime.now().uptimeNanoseconds - start) / 1_000_000
            EditorLifecycleLog.logger.info("interaction action=\(action, privacy: .public) editor_ms=\(elapsed, format: .fixed(precision: 2))")
            if graphic, (try? result.get()) as? Bool != true {
                if case .failure(let error) = result {
                    self?.graphicActionFailed(action, payload: payload, error: error.localizedDescription)
                } else {
                    self?.graphicActionFailed(action, payload: payload, error: nil)
                }
            }
            if action == "toggleFavorite", (try? result.get()) as? Bool != true { self?.awaitingFavoriteAdd = false }
            if case .failure(let error) = result { self?.state.message = error.localizedDescription; self?.state.messageError = true }
            completion?((try? result.get()) as? [String: Any])
        }
    }
    func userFontsAction(_ name: String, _ payload: [String: Any] = [:], completion: ((String?) -> Void)? = nil) {
        let failure = t("未能更新本地字体，请检查文件和文件夹权限后重试。")
        guard editorReady, approvedFontChange == nil else { completion?(failure); return }
        let request = UUID()
        userFontsRequest = request
        if name != "userFontsStatus" { approvedFontChange = (name, payload) }
        action(name, payload) { [weak self] result in
            guard let self, request == self.userFontsRequest else { completion?(nil); return }
            self.approvedFontChange = nil
            guard let result, let status = UserFontsStatus.decode(result) else { completion?(failure); return }
            self.userFonts.update(status)
            completion?(self.language.userFontsSkipped(result["skipped"] as? [[String: Any]] ?? []))
        }
    }

    func chooseUserFontFiles(completion: @escaping ([String]) -> Void) {
        guard !filePanelPending else { completion([]); return }
        let panel = NSOpenPanel()
        panel.title = t("导入字体文件…")
        panel.allowedContentTypes = ["ttf", "otf", "ttc"].compactMap { UTType(filenameExtension: $0) }
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.resolvesAliases = false
        filePanelPending = true
        let finish: (NSApplication.ModalResponse) -> Void = { [weak self] response in
            self?.filePanelPending = false
            completion(response == .OK ? panel.urls.map(\.path) : [])
        }
        if let window = editorWindow?.attachedSheet ?? editorWindow {
            panel.beginSheetModal(for: window, completionHandler: finish)
        } else {
            panel.begin(completionHandler: finish)
        }
    }

    func previewNumbering(_ pattern: String, chapter: Int, section: Int, equation: Int, completion: @escaping (String?) -> Void) {
        guard let root = Bundle.main.resourceURL?.appendingPathComponent("engine"), let node = bundledNodeURL() else { completion(nil); return }
        engine.request(id: UUID().uuidString, action: "numberingPreview", payload: ["pattern": pattern, "values": ["chapter": chapter, "section": section, "equation": equation]], node: node, root: root) { result in
            DispatchQueue.main.async { completion((result["data"] as? [String: Any])?["text"] as? String) }
        }
    }
    func fieldBinding(_ id: String, fallback: String) -> Binding<String> {
        Binding(get: { [weak self] in
            guard let self else { return fallback }
            if let found = self.state.fonts.first(where: { $0.id == id }) { return found.value }
            if let found = self.state.sizes.first(where: { $0.id == id }) { return found.value }
            if let found = self.state.extraSizes.first(where: { $0.id == id }) { return found.value }
            if let found = self.state.spaces.first(where: { $0.id == id }) { return found.value }
            if let found = self.state.layout.first(where: { $0.id == id }) { return found.value }
            return fallback
        }, set: { [weak self] value in
            guard let self else { return }
            if let i = self.state.fonts.firstIndex(where: { $0.id == id }) { self.state.fonts[i].value = value }
            else if let i = self.state.sizes.firstIndex(where: { $0.id == id }) { self.state.sizes[i].value = value }
            else if let i = self.state.extraSizes.firstIndex(where: { $0.id == id }) { self.state.extraSizes[i].value = value }
            else if let i = self.state.spaces.firstIndex(where: { $0.id == id }) { self.state.spaces[i].value = value }
            else if let i = self.state.layout.firstIndex(where: { $0.id == id }) { self.state.layout[i].value = value }
            self.action("field", ["id": id, "value": value])
        })
    }
    func reply(_ id: String, _ result: [String: Any], to request: WKScriptMessage? = nil) {
        guard let data = try? JSONSerialization.data(withJSONObject: ["id": id, "result": result]), let json = String(data: data, encoding: .utf8) else { return }
        if let request {
            // A rejected request must finish in its own frame. A subframe can
            // use IDs that overlap with requests pending in the main editor.
            request.webView?.evaluateJavaScript("window.nativeReply?.(\(json))", in: request.frameInfo, in: .page) { result in
                if case .failure(let error) = result { EditorLifecycleLog.logger.error("reply failed \(error.localizedDescription, privacy: .public)") }
            }
            return
        }
        webView?.evaluateJavaScript("window.nativeReply(\(json))") { _, error in
            if let error { EditorLifecycleLog.logger.error("reply failed \(error.localizedDescription, privacy: .public)") }
        }
    }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let action = body["action"] as? String else { return }
        func milliseconds(_ key: String, in payload: [String: Any], limit: Double) -> Double? {
            guard let value = payload[key] as? NSNumber,
                  CFGetTypeID(value) != CFBooleanGetTypeID() else { return nil }
            let number = value.doubleValue
            return number.isFinite && number >= 0 && number < limit ? number : nil
        }
        if action == "wordOpenTiming" {
            let keys: Set<String> = ["readMs", "prepareMs", "sidebarMs", "validateMs", "totalMs"]
            guard let payload = body["payload"] as? [String: Any], Set(payload.keys) == keys else { return }
            guard let readMs = milliseconds("readMs", in: payload, limit: 60_000),
                  let prepareMs = milliseconds("prepareMs", in: payload, limit: 60_000),
                  let sidebarMs = milliseconds("sidebarMs", in: payload, limit: 60_000),
                  let validateMs = milliseconds("validateMs", in: payload, limit: 60_000),
                  let totalMs = milliseconds("totalMs", in: payload, limit: 60_000) else { return }
            EditorLifecycleLog.logger.info("word_open_timing read_ms=\(readMs, format: .fixed(precision: 1)) prepare_ms=\(prepareMs, format: .fixed(precision: 1)) sidebar_ms=\(sidebarMs, format: .fixed(precision: 1)) validate_ms=\(validateMs, format: .fixed(precision: 1)) total_ms=\(totalMs, format: .fixed(precision: 1))")
            return
        }
        if action == "wordSaveTiming" {
            guard let payload = body["payload"] as? [String: Any],
                  let kind = payload["kind"] as? String, ["save", "insert"].contains(kind),
                  let confirmedMs = milliseconds("confirmedMs", in: payload, limit: 120_000),
                  let totalMs = milliseconds("totalMs", in: payload, limit: 120_000), totalMs >= confirmedMs else { return }
            let scoped = payload["scoped"] as? Bool == true
            EditorLifecycleLog.logger.info("word_save_timing kind=\(kind, privacy: .public) scoped=\(scoped, privacy: .public) confirmed_ms=\(confirmedMs, format: .fixed(precision: 1)) total_ms=\(totalMs, format: .fixed(precision: 1))")
            recordWordConnectionOperation(kind: kind, stage: "finished", state: "committed", elapsedMs: confirmedMs, receiptObserved: true)
            return
        }
        if action == "editorMenu" {
            if let payload = body["payload"] as? [String: Any], let matrix = payload["matrix"] as? [String: Int], let rows = matrix["rows"], let columns = matrix["columns"] { state.matrix = MatrixContext(rows: rows, columns: columns) }
            else { state.matrix = nil }
            let payload = body["payload"] as? [String: Any]
            let point: NSPoint? = (payload?["x"] as? Double).flatMap { x in (payload?["y"] as? Double).map { NSPoint(x: x, y: $0) } }
            showEditorMenu(atWebPoint: point); return
        }
        if action == "workbenchError" {
            state.message = "工作台状态读取失败：" + ((body["payload"] as? [String: Any])?["error"] as? String ?? "未知错误")
            state.messageError = true
            return
        }
        if action == "workbenchState" {
            guard let payload = body["payload"] as? [String: Any] else { return }
            guard message.webView === webView, message.frameInfo.isMainFrame else { return }
            receiveWorkbenchState(payload)
            return
        }
        guard let id = body["id"] as? String else { return }
        var payload = body["payload"] as? [String: Any] ?? [:]
        if action == "webTextFocus" || action == "showMatrixBuilder" || action == "standaloneDraft" {
            guard message.webView === webView, message.frameInfo.isMainFrame else {
                reply(id, ["ok": false, "cancelled": true], to: message)
                return
            }
            if action == "webTextFocus" {
                let focused = payload["focused"] as? Bool == true
                if webTextFocused != focused { webTextFocused = focused }
            } else if action == "standaloneDraft" {
                cancelPendingReturnHide()
            } else if !state.readOnly && !state.busy && !updateInstallInputSuspended {
                openMatrixBuilder()
            }
            reply(id, ["ok": true, "data": true])
            return
        }
        if action.hasPrefix("userFonts") {
            guard message.webView === webView, message.frameInfo.isMainFrame,
                  message.frameInfo.request.url?.isFileURL == true else {
                reply(id, ["ok": false, "cancelled": true], to: message)
                return
            }
            // Only a native selection, switch or confirmed clear can grant a
            // single change. Never accept arbitrary import paths from WebKit.
            if action != "userFontsStatus" {
                guard let approvedFontChange, approvedFontChange.action == action else {
                    reply(id, ["ok": false, "cancelled": true], to: message)
                    return
                }
                self.approvedFontChange = nil
                payload = approvedFontChange.payload
            } else {
                payload = [:]
            }
        }
        if action.hasPrefix("userPresets") {
            guard message.webView === webView, message.frameInfo.isMainFrame,
                  message.frameInfo.request.url?.isFileURL == true else {
                reply(id, ["ok": false, "error": t("预设请求必须来自本机编辑器。")], to: message)
                return
            }
        }
        if let token = payload.removeValue(forKey: "quitToken") {
            // A message sent before expiry may reach this process after it.
            guard let origin = message.webView, origin === webView, message.frameInfo.isMainFrame,
                  wordQuitPreparation.acceptsBridgeToken(token) else {
                if action == "wordSessionInsert" || action == "wordSessionSave" {
                    reply(id, ["ok": false, "error": "The Word quit preparation expired.",
                               "submissionState": "not-submitted"], to: message)
                } else {
                    reply(id, ["ok": false, "cancelled": true], to: message)
                }
                return
            }
        }
        if action == "confirmDraftDiscard" {
            if !draftPromptsEnabled {
                reply(id, ["ok": true, "data": ["discard": true]]); return
            }
            let alert = NSAlert()
            alert.messageText = language.usesEnglish ? "Discard the recovery draft?" : "丢弃这份恢复草稿？"
            alert.informativeText = language.usesEnglish ? "This removes only the local recovery copy. Your Word document and current editor are unchanged." : "仅删除本机的这份恢复副本，不修改 Word 文档或当前编辑内容。"
            alert.addButton(withTitle: language.usesEnglish ? "Keep draft" : "保留草稿")
            alert.addButton(withTitle: language.usesEnglish ? "Discard" : "丢弃")
            reply(id, ["ok": true, "data": ["discard": alert.runModal() == .alertSecondButtonReturn]]); return
        }
        if action == "documentToolsResult" {
            documentToolKind = payload["kind"] as? String ?? "audit"
            documentToolResult = payload["result"] as? [String: Any] ?? [:]
            showDocumentTools = true
            reply(id, ["ok": true, "data": [:]]); return
        }
        if action == "state" {
            if updateWordSessionState(payload) { returnToWord(hideEditor: payload["wordSessionNavigating"] as? Bool != true) }
            reply(id, ["ok": true, "data": [:]]); return
        }
        if action == "wordSessionWillSave" {
            // The native owner completes in the background. Keep the editor
            // visible until acknowledgement, then return to Word once.
            reply(id, ["ok": true, "data": [:]]); return
        }
        if action == "confirmWordNumberingMigration" {
            showEditorWindow()
            let alert = NSAlert()
            alert.messageText = t("转换整篇文档的旧编号？")
            alert.informativeText = t("要写入本次编号修改，Word 会先将本文档的旧 Equation Lab 编号转换为共享 MathType 编号。现有引用仍指向原公式。")
            alert.addButton(withTitle: t("保留编号草稿"))
            alert.addButton(withTitle: t("转换并更新"))
            reply(id, ["ok": true, "data": ["confirmed": alert.runModal() == .alertSecondButtonReturn]]); return
        }
        if action == "confirmWordInsertionLayout" {
            let labels = ["numberFormat": t("编号格式"), "chapter": t("章"), "section": t("节")]
            let fields = (payload["fields"] as? [String] ?? []).compactMap { labels[$0] }
            guard !fields.isEmpty else {
                reply(id, ["ok": true, "data": ["confirmed": false]]); return
            }
            showEditorWindow()
            let alert = NSAlert()
            let english = language.usesEnglish
            alert.messageText = english ? "Use the Word layout for insertion?" : "使用 Word 布局继续插入？"
            let explanation = english
                ? "The target Word layout will replace these settings you edited in your draft."
                : "目标 Word 布局将替换你在草稿中修改过的以下设置。"
            alert.informativeText = explanation + "\n\n" + fields.joined(separator: english ? ", " : "、")
            let cancel = alert.addButton(withTitle: english ? "Cancel (keep draft)" : "取消（保留当前草稿）")
            cancel.keyEquivalent = "\u{1b}"
            alert.addButton(withTitle: english ? "Continue (use Word layout)" : "继续插入（使用 Word 布局）")
            reply(id, ["ok": true, "data": ["confirmed": alert.runModal() == .alertSecondButtonReturn]]); return
        }
        if action == "confirmWordSessionSwitch" {
            if !draftPromptsEnabled {
                // The page must durably save the current draft before replacing it.
                reply(id, ["ok": true, "data": ["discard": true, "backupRequired": true]]); return
            }
            showEditorWindow()
            let alert = NSAlert()
            let closing = payload["closing"] as? Bool == true
            let browsing = payload["browsing"] as? Bool == true
            let switchingDocument = payload["document"] as? Bool == true
            let newFormula = payload["newFormula"] as? Bool == true
            let fileCopy = payload["fileCopy"] as? Bool == true
            let characterMode = payload["characterMode"] as? Bool == true
            let currentHost = (payload["currentHost"] as? String) ?? activeNativeHost
            let incomingHost = payload["incomingHost"] as? String
            let powerpoint = currentHost == "powerpoint"
            let currentHostName = powerpoint ? "PowerPoint" : "Word"
            let incomingHostName = incomingHost == "powerpoint" ? "PowerPoint" : "Word"
            let crossHost = incomingHost != nil && incomingHost != currentHost
            alert.messageText = t(closing ? "当前公式尚不能保存" : "当前公式还有未保存的修改")
            if characterMode {
                alert.informativeText = t("保留结构模式只修改原公式的字符。你可以继续编辑，或放弃结构修改并切换模式。")
            } else if fileCopy {
                alert.informativeText = t("继续编辑当前公式，或放弃草稿并打开所选文件。")
            } else if closing {
                alert.informativeText = t(powerpoint
                    ? "可以继续保留当前编辑，或结束本次编辑并返回 PowerPoint。保存失败时，请检查 PowerPoint 中的公式。"
                    : "可以继续保留当前编辑，或结束本次编辑并返回 Word。保存失败时，请检查 Word 中的公式。")
            } else if switchingDocument && incomingHost == "powerpoint" {
                alert.informativeText = language.usesEnglish
                    ? "Your current equation has unsaved changes. Keep editing, or discard these changes and switch to the selected PowerPoint presentation."
                    : "当前公式还有未保存的修改。继续编辑当前公式，或放弃草稿并切换到所选 PowerPoint 演示文稿。"
            } else if switchingDocument && powerpoint {
                alert.informativeText = language.usesEnglish
                    ? "Your current PowerPoint equation has unsaved changes. Keep editing, or discard these changes and switch to the selected Word document."
                    : "当前 PowerPoint 公式还有未保存的修改。继续编辑当前公式，或放弃草稿并切换到所选 Word 文档。"
            } else if crossHost {
                alert.informativeText = language.usesEnglish
                    ? "Your current \(currentHostName) equation has unsaved changes. Keep editing, or discard these changes and open the \(incomingHostName) equation."
                    : "当前 \(currentHostName) 公式还有未保存的修改。继续编辑当前公式，或放弃这些修改并打开 \(incomingHostName) 中的公式。"
            } else {
                alert.informativeText = t(newFormula ? "继续编辑当前公式，或放弃草稿并新建公式。" : switchingDocument ? "继续编辑当前公式，或放弃草稿并切换到所选 Word 文档。" : browsing ? "继续编辑当前公式，或放弃草稿并打开选中的公式。" : "继续编辑当前公式，或放弃这些修改并打开刚才双击的公式。")
            }
            alert.addButton(withTitle: t("继续编辑当前公式"))
            alert.addButton(withTitle: t(characterMode ? "放弃结构修改并切换" : closing ? (powerpoint ? "放弃修改并返回 PowerPoint" : "放弃修改并返回 Word") : newFormula ? "放弃修改并新建" : "放弃修改并打开"))
            let answer: NSApplication.ModalResponse
            answer = alert.runModal()
            reply(id, ["ok": true, "data": ["discard": answer == .alertSecondButtonReturn]]); return
        }
        if action == "open" {
            let panel = NSOpenPanel(); panel.allowedContentTypes = [UTType(filenameExtension: "docx")!]; panel.allowsMultipleSelection = false
            panel.message = t("打开含旧 MathType 公式的 .docx 文档，原文件会保留。")
            runAfterFileSelection(panel, id: id, action: "inspect", payload: payload, pathKey: "path")
            return
        }
        if action == "preferencesImport" {
            let panel = NSOpenPanel(); panel.allowedContentTypes = [UTType(filenameExtension: "eqp") ?? .plainText]; panel.allowsMultipleSelection = false
            runAfterFileSelection(panel, id: id, action: action, payload: payload, pathKey: "path")
            return
        }
        if action == "userPresetsImport" || action == "userPresetsExport" {
            let importing = action == "userPresetsImport"
            let panel: NSSavePanel
            if importing {
                let openPanel = NSOpenPanel()
                openPanel.allowsMultipleSelection = false
                openPanel.resolvesAliases = false
                panel = openPanel
            } else {
                panel = NSSavePanel()
                panel.nameFieldStringValue = "Equation Lab Presets.json"
            }
            panel.allowedContentTypes = [.json]
            panel.title = t(importing ? "导入预设包" : "导出预设包")
            runAfterFileSelection(panel, id: id, action: action, payload: payload, pathKey: importing ? "input" : "output")
            return
        }
        if action == "chooseDocumentToolSource" {
            let panel = NSOpenPanel()
            panel.allowedContentTypes = [UTType(filenameExtension: "docx")!]
            panel.allowsMultipleSelection = false
            panel.message = language.usesEnglish
                ? "Save the document in Word, then select the saved .docx as the source for the copy."
                : "请先在 Word 保存，再选择用于生成副本的 .docx 文件。"
            if let name = payload["name"] as? String { panel.nameFieldStringValue = name }
            selectFile(panel, id: id) { bridge, url in
                bridge.reply(id, ["ok": true, "data": ["path": url.path, "name": url.lastPathComponent]])
            }
            return
        }
        if action == "preferencesExport" || action == "exportGraphic" {
            if action == "preferencesExport" {
                let panel = NSSavePanel()
                panel.allowedContentTypes = [UTType(filenameExtension: "eqp") ?? .data]
                panel.nameFieldStringValue = "Equation Lab.eqp"
                runAfterFileSelection(panel, id: id, action: action, payload: payload, pathKey: "output")
                return
            }
            if let request = payload["requestId"] as? String, request != exportGraphicState.activeExportRequestID {
                reply(id, ["ok": false, "cancelled": true])
                return
            }
            let rawFormat = payload["format"] as? String ?? "svg"
            guard let normalizedExt = ExportGraphicFormat.normalizedExtension(for: rawFormat) else {
                graphicActionFailed(action, payload: payload, error: "未知格式")
                reply(id, ["ok": false, "error": "未知格式"])
                return
            }
            let requestedExt = (payload["fileExtension"] as? String).flatMap { ExportGraphicFormat.normalizedExtension(for: $0) }
            let ext = requestedExt ?? (normalizedExt == "jpeg" ? "jpg" : normalizedExt)
            let panel = NSSavePanel()
            panel.allowedContentTypes = [ExportGraphicFormat.contentType(forFileExtension: ext)]
            panel.nameFieldStringValue = "Equation Lab.\(ext)"
            runAfterFileSelection(panel, id: id, action: action, payload: payload, pathKey: "output")
            return
        }
        if action == "exportGraphicPreview" {
            run(id, action: action, payload: payload)
            return
        }
        if ["export", "edit", "saveEdit", "save", "saveBatch", "arrange", "documentTypographyApply", "documentNumberingApply", "documentOmmlApply"].contains(action) {
            let panel = NSSavePanel(); panel.allowedContentTypes = [UTType(filenameExtension: "docx")!]
            panel.nameFieldStringValue = language.usesEnglish ? (action == "export" ? "MathType equation.docx" : action == "arrange" ? "Equations arranged-copy.docx" : "Equations edited-copy.docx") : (action == "export" ? "MathType原生公式.docx" : action == "arrange" ? "公式已编排-副本.docx" : "公式已编辑-副本.docx")
            if action == "documentOmmlApply" {
                let target = payload["direction"] as? String == "native-to-omml" ? "OMML" : "MathType"
                let name = (payload["input"] as? String).map { URL(fileURLWithPath: $0).deletingPathExtension().lastPathComponent } ?? "Equations"
                panel.nameFieldStringValue = "\(name)-\(target).docx"
                panel.message = language.usesEnglish ? "Choose a new file for the converted copy." : "请选择新文件保存公式转换副本。"
            } else {
                panel.message = t("保存含原生 MathType 对象的 Word 文档")
            }
            runAfterFileSelection(panel, id: id, action: action, payload: payload, pathKey: "output")
            return
        }
        if action == "copyLatex" {
            NSPasteboard.general.clearContents(); NSPasteboard.general.setString(payload["latex"] as? String ?? "", forType: .string)
            reply(id, ["ok": true, "data": ["copied": true]]); return
        }
        if action == "readLatexPasteboard" {
            guard message.webView === webView, message.frameInfo.isMainFrame,
                  message.frameInfo.request.url?.isFileURL == true else {
                reply(id, ["ok": false, "error": "Clipboard request is not from the editor."], to: message)
                return
            }
            reply(id, ["ok": true, "data": LaTeXPasteboard.snapshot(NSPasteboard.general).payload], to: message)
            return
        }
        if action == "copyPNG" {
            run(id, action: "preview", payload: payload, copyPNG: true); return
        }
        run(id, action: action, payload: payload)
    }
    private func selectFile(_ panel: NSSavePanel, id: String, exportRequest: String? = nil, completion: @escaping (DesktopBridge, URL) -> Void) {
        guard !filePanelPending else {
            if let exportRequest { exportGraphicState.finishExport(requestID: exportRequest, result: ["cancelled": true]) }
            reply(id, ["ok": false, "cancelled": true])
            return
        }
        filePanelPending = true
        // Leave the WebKit callback before AppKit lays out the remote file view.
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            let finish: (NSApplication.ModalResponse) -> Void = { [weak self] response in
                guard let self else { return }
                self.filePanelPending = false
                guard response == .OK, let url = panel.url else {
                    if let exportRequest { self.exportGraphicState.finishExport(requestID: exportRequest, result: ["cancelled": true]) }
                    self.reply(id, ["ok": false, "cancelled": true])
                    return
                }
                completion(self, url)
            }
            if let window = self.editorWindow, window.isVisible {
                panel.beginSheetModal(for: window.attachedSheet ?? window, completionHandler: finish)
            } else {
                panel.begin(completionHandler: finish)
            }
        }
    }
    private func runAfterFileSelection(_ panel: NSSavePanel, id: String, action: String, payload: [String: Any], pathKey: String) {
        let exportRequest = action == "exportGraphic" ? payload["requestId"] as? String : nil
        selectFile(panel, id: id, exportRequest: exportRequest) { bridge, url in
            if let exportRequest, exportRequest != bridge.exportGraphicState.activeExportRequestID {
                bridge.reply(id, ["ok": false, "cancelled": true])
                return
            }
            var selectedPayload = payload
            selectedPayload[pathKey] = url.path
            bridge.run(id, action: action, payload: selectedPayload)
        }
    }
    private func run(_ id: String, action: String, payload: [String: Any], copyPNG: Bool = false) {
        guard let root = Bundle.main.resourceURL?.appendingPathComponent("engine"),
              let node = bundledNodeURL() else { reply(id, ["ok": false, "error": "找不到本地公式引擎"]); return }
        let operationStarted = CFAbsoluteTimeGetCurrent()
        let needsNativeReply = copyPNG || ["wordSessionInsert", "wordSessionSave", "wordSessionStatus",
                                           "wordSessionCancel", "exportGraphicPreview", "exportGraphic"].contains(action)
        let forward: (String) -> Void = { [weak self] json in
            DispatchQueue.main.async {
                // Pass worker data as an argument, never as executable script.
                // Avoid building a second object graph and re-encoding it on main.
                self?.webView?.callAsyncJavaScript(
                    "const result = JSON.parse(line); window.nativeReply({id: result.id, result});",
                    arguments: ["line": json], in: nil, in: .page
                ) { outcome in
                    if case .failure(let error) = outcome {
                        EditorLifecycleLog.logger.error("reply failed \(error.localizedDescription, privacy: .public)")
                    }
                }
            }
        }
        engine.request(id: id, action: action, payload: payload, node: node, root: root,
                       forwardJSON: needsNativeReply ? nil : forward) { [weak self] result in
            DispatchQueue.main.async {
                if ["wordSessionInsert", "wordSessionSave", "wordSessionStatus", "wordSessionCancel"].contains(action), result["ok"] as? Bool == true {
                    let data = result["data"] as? [String: Any] ?? [:]
                    let receipt = data["state"] as? String ?? (action == "wordSessionCancel" ? "cancelled" : "queued")
                    self?.recordWordConnectionOperation(kind: action == "wordSessionInsert" ? "insert" : action == "wordSessionCancel" ? "cancel" : "save", stage: action == "wordSessionStatus" ? "word-confirmation" : "save-request", state: receipt, elapsedMs: (CFAbsoluteTimeGetCurrent() - operationStarted) * 1000, receiptObserved: action == "wordSessionStatus")
                }
                if action == "exportGraphicPreview" {
                    self?.exportGraphicState.applyPreviewResult(requestID: payload["requestId"] as? String, result: result)
                    self?.reply(id, Self.graphicPreviewReply(result))
                    return
                } else if action == "exportGraphic", let request = payload["requestId"] as? String {
                    self?.exportGraphicState.finishExport(requestID: request, result: result)
                }
                if copyPNG, let data = result["data"] as? [String: Any], let png = data["png"] as? String, let bytes = Data(base64Encoded: png) {
                    NSPasteboard.general.clearContents(); NSPasteboard.general.setData(bytes, forType: .png)
                    self?.reply(id, ["ok": true, "data": ["copied": true]])
                } else { self?.reply(id, result) }
            }
        }
    }
    static func graphicPreviewReply(_ result: [String: Any]) -> [String: Any] {
        result["ok"] as? Bool == true ? ["ok": true] : result
    }

    func stopEngine() { engine.stop() }
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if navigationAction.request.url?.isFileURL == true { decisionHandler(.allow) } else { decisionHandler(.cancel) }
    }
}

