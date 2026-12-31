import SwiftUI
import AppKit

struct DraftRecoveryBannerPresentation: Equatable {
    let showsRecoveryPill: Bool
    let errorMessage: String?
    let actionsDisabled: Bool

    init(recovery: DraftRecoveryState, busy: Bool, wordOutcomeUnknown: Bool, promptsEnabled: Bool = true) {
        self.showsRecoveryPill = recovery.available && recovery.restored != true && (promptsEnabled || recovery.outcomeUnknown == true)
        let trimmed = recovery.error?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.errorMessage = (trimmed?.isEmpty == false) ? trimmed : nil
        self.actionsDisabled = busy || wordOutcomeUnknown
    }
}

extension DesktopBridge {
    func presentUserPresets(_ mode: UserPresetsSheet.Mode, kind: UserPresetKind) {
        userPresetKind = kind
        showUserPresetsSheet = mode
    }

    var hasWorkbenchPresentation: Bool {
        showCommands || pendingSearchAction != nil || showLetterLibrary || showFeatureLibrary ||
        showCompatibility || showMatrixBuilder || showExportGraphic || showDocumentTools ||
        showUserFontsSheet || showUserPresetsSheet != nil || showOfficePlugins ||
        selectionStyleStore.dialog != nil || !installationMessage.isEmpty
    }

    func canRestoreCanvasFocus(windowIsKey: Bool, hasAttachedSheet: Bool) -> Bool {
        windowIsKey && !hasAttachedSheet && !hasWorkbenchPresentation &&
            !filePanelPending && !updateInstallInputSuspended
    }

    func restoreCanvasFocusIfPossible() {
        // Wait for the dismissing sheet/popover to release first responder. Re-check
        // the destination on that turn in case the command presented a new sheet.
        DispatchQueue.main.async { [weak self] in
            guard let self, let window = self.editorWindow,
                  self.canRestoreCanvasFocus(windowIsKey: window.isKeyWindow, hasAttachedSheet: window.attachedSheet != nil),
                  let web = self.webView as? EquationWKWebView, web.window === window,
                  window.makeFirstResponder(web) else { return }
            self.invoke("nativeFocusCanvas")
        }
    }

    func finishCommandSearch() {
        let action = pendingSearchAction
        pendingSearchAction = nil
        action?(self)
        restoreCanvasFocusIfPossible()
    }
}

struct WorkbenchView: View {
    @ObservedObject var bridge: DesktopBridge
    @ObservedObject var updater: AppUpdater
    @State private var columns: NavigationSplitViewVisibility = .all
    @State private var pendingPresetPlan: UserPresetReference?
    @StateObject private var skillStatus = SkillToolbarStatusMonitor()
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        NavigationSplitView(columnVisibility: $columns) {
            FormulaSidebar(bridge: bridge)
                .navigationSplitViewColumnWidth(min: 196, ideal: 226, max: 292)
        } detail: {
            HStack(spacing: 0) {
                editorPane
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                Rectangle()
                    .fill(WorkbenchSurface.subtleSeparator(colorScheme))
                    .frame(width: bridge.showInspector ? 1 : 0)
                // Keep both panes mounted. Only the inspector's clipping width
                // changes, so WebKit gets one final layout, not a presentation
                // animation or a replacement editor view.
                FormatInspector(bridge: bridge)
                    .frame(width: 300)
                    .frame(width: bridge.showInspector ? 300 : 0, alignment: .leading)
                    .clipped()
                    .disabled(!bridge.showInspector)
                    .allowsHitTesting(bridge.showInspector)
                    .accessibilityHidden(!bridge.showInspector)
            }
            .animation(nil, value: bridge.showInspector)
        }
        .navigationTitle("")
        .frame(minWidth: 1120, minHeight: 730)
        .background(EditorWindowLifecycle(bridge: bridge).frame(width: 0, height: 0))
        .toolbar {
            ToolbarItem(placement: .navigation) { WorkbenchIdentity() }
            ToolbarItemGroup(placement: .primaryAction) {
                if updater.hasUpdate {
                    Button { updater.showPanel = true } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "arrow.down.circle.fill")
                                .font(.system(size: 13, weight: .semibold))
                            Text(bridge.t("有可用更新"))
                                .font(.system(size: 11.5, weight: .medium))
                                .lineLimit(1)
                        }
                        .foregroundStyle(.blue)
                    }
                    .buttonStyle(WorkbenchButtonStyle(tint: .blue, selected: true, surface: true, horizontalPadding: 8))
                    .fixedSize()
                    .help(bridge.t("查看更新与下载进度"))
                    .disabled(updater.phase == .installing)
                }
                Button { bridge.showCommands = true } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "magnifyingglass")
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(.purple)
                        Text("⌘K")
                            .font(.system(size: 11, weight: .medium, design: .rounded))
                            .foregroundStyle(.secondary)
                    }
                    .frame(height: 26)
                    .fixedSize()
                }
                .buttonStyle(WorkbenchButtonStyle(tint: .purple, horizontalPadding: 6))
                .fixedSize()
                .help(bridge.t("搜索现有命令、符号与模板 (⌘K)"))
                .accessibilityLabel(bridge.t("搜索命令"))
                OfficeHostStackControl(state: bridge.officeHostStackState) { host in
                    bridge.officePluginPresentation.present(showsSkillFirst: false, preferredHost: host)
                }
                .equatable()
                AICoordinationControl(english: bridge.language.usesEnglish, skillStatus: skillStatus) {
                    bridge.officePluginPresentation.present(showsSkillFirst: true, preferredHost: nil)
                }
                InterfaceLanguageMenu(bridge: bridge)
                InterfaceAppearanceMenu(appearanceState: bridge.appearanceState, language: bridge.language)
                if !bridge.wordSessionActive {
                    WorkbenchExportButton(bridge: bridge, actions: bridge.editorActionStore)
                }
                Button { bridge.toggleInspector() } label: {
                    Image(systemName: "sidebar.right")
                        .symbolRenderingMode(.hierarchical)
                        .font(.system(size: 16, weight: .medium))
                        .foregroundStyle(bridge.showInspector ? Color.accentColor : Color.secondary)
                        .frame(width: 28, height: 28)
                        .symbolEffect(.bounce, options: .speed(1.5), value: reduceMotion ? false : bridge.showInspector)
                        .symbolEffectsRemoved(reduceMotion)
                }
                .buttonStyle(WorkbenchButtonStyle(selected: bridge.showInspector, horizontalPadding: 0))
                .help(bridge.t(bridge.showInspector ? "隐藏检查器" : "显示检查器"))
                .accessibilityLabel(bridge.t(bridge.showInspector ? "隐藏检查器" : "显示检查器"))
                .accessibilityValue(bridge.language.usesEnglish ? (bridge.showInspector ? "Expanded" : "Collapsed") : (bridge.showInspector ? "已展开" : "已收起"))
            }
        }
        .sheet(isPresented: $bridge.showCommands, onDismiss: bridge.finishCommandSearch) {
            CommandSearch(bridge: bridge)
        }
        .background(SelectionDialogPresenter(bridge: bridge, store: bridge.selectionStyleStore))
        .sheet(isPresented: $bridge.showCompatibility, onDismiss: bridge.restoreCanvasFocusIfPossible) { CompatibilitySheet(bridge: bridge) }
        .sheet(isPresented: $updater.showPanel, onDismiss: bridge.restoreCanvasFocusIfPossible) { AppUpdateSheet(updater: updater, bridge: bridge) }
        .modifier(OfficePluginSheetPresenter(bridge: bridge, presentation: bridge.officePluginPresentation) {
            skillStatus.refresh()
            bridge.restoreCanvasFocusIfPossible()
        })
        .task {
            await skillStatus.refreshNow()
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            skillStatus.refresh()
        }
        .onDisappear {
            skillStatus.cancelRefresh()
        }
        .sheet(isPresented: $bridge.showUserFontsSheet, onDismiss: bridge.restoreCanvasFocusIfPossible) {
            UserFontsSheet(bridge: bridge, store: bridge.userFonts, language: bridge.language)
        }
        .sheet(item: $bridge.showUserPresetsSheet, onDismiss: {
            // A plan opens Document Tools. First let the preset sheet release its window.
            if let preset = pendingPresetPlan {
                pendingPresetPlan = nil
                bridge.action("userPresetsPlan", preset.payload)
            } else {
                bridge.restoreCanvasFocusIfPossible()
            }
        }) { mode in
            UserPresetsSheet(bridge: bridge, store: bridge.inspectorStore, mode: mode, kind: bridge.userPresetKind) {
                pendingPresetPlan = $0
            }
        }
        .sheet(isPresented: $bridge.showDocumentTools, onDismiss: bridge.restoreCanvasFocusIfPossible) { DocumentToolsSheet(bridge: bridge) }
        .sheet(isPresented: $bridge.showMatrixBuilder, onDismiss: bridge.restoreCanvasFocusIfPossible) { MatrixBuilder(bridge: bridge) }
        .sheet(isPresented: $bridge.showExportGraphic, onDismiss: bridge.restoreCanvasFocusIfPossible) { ExportGraphicSheet(bridge: bridge) }
        .alert(bridge.t("Office 插件"), isPresented: Binding(get: { !bridge.showOfficePlugins && !bridge.installationMessage.isEmpty }, set: { if !$0 { bridge.installationMessage = "" } })) {
            Button(bridge.t("好"), role: .cancel) { bridge.installationMessage = "" }
        } message: { Text(bridge.t(bridge.installationMessage)) }
    }

    private var editorPane: some View {
        let recovery = DraftRecoveryBannerPresentation(
            recovery: bridge.state.draftRecovery,
            busy: bridge.state.busy,
            wordOutcomeUnknown: bridge.state.wordOutcomeUnknown,
            promptsEnabled: bridge.draftPromptsEnabled
        )
        return VStack(spacing: 0) {
            TemplateShelf(bridge: bridge)
                .equatable()
            if bridge.showRuler {
                EquationRuler(bridge: bridge)
                    .frame(height: 39)
                    .padding(.horizontal, 18)
                    .padding(.top, 9)
            }
            EquationWebView(bridge: bridge)
                .frame(minHeight: 280)
                .overlay(alignment: .topTrailing) {
                    if recovery.showsRecoveryPill || recovery.errorMessage != nil {
                        VStack(alignment: .trailing, spacing: 6) {
                            if recovery.showsRecoveryPill {
                                draftRecoveryCapsule(disabled: recovery.actionsDisabled)
                            }
                            if let error = recovery.errorMessage {
                                draftRecoveryErrorCapsule(error)
                            }
                        }
                        .padding(.top, 24)
                        .padding(.trailing, 28)
                        .transition(reduceMotion ? .identity : .opacity.combined(with: .offset(y: -4)))
                    }
                }
                .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: recovery)
            WorkbenchStatusBar(bridge: bridge)
        }
    }

    private func draftRecoveryCapsule(disabled: Bool) -> some View {
        let english = bridge.language.usesEnglish
        let amberTint = WorkbenchIconPalette.color(for: .favorite, colorScheme: colorScheme)
        let shape = Capsule(style: .continuous)
        return HStack(spacing: 8) {
            HStack(spacing: 5) {
                Image(systemName: "clock.arrow.circlepath")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(amberTint)
                    .accessibilityHidden(true)
                Text(english ? "Previous draft" : "有上次草稿")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
            }

            Rectangle()
                .fill(amberTint.opacity(0.28))
                .frame(width: 1, height: 12)
                .accessibilityHidden(true)

            Button {
                bridge.invoke("nativeRestoreDraft")
            } label: {
                Text(english ? "Restore" : "恢复")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(amberTint)
            }
            .buttonStyle(.plain)
            .fixedSize()
            .accessibilityLabel(english ? "Restore draft" : "恢复草稿")

            Text("·")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(.secondary.opacity(0.6))
                .accessibilityHidden(true)

            Button {
                bridge.invoke("nativeDiscardRecovery")
            } label: {
                Text(english ? "Dismiss" : "忽略")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
            .fixedSize()
            .accessibilityLabel(english ? "Delete old draft" : "删除旧草稿")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .disabled(disabled)
        .opacity(disabled ? 0.55 : 1)
        .background(amberTint.opacity(colorScheme == .dark ? 0.14 : 0.09), in: shape)
        .background(Color(nsColor: .windowBackgroundColor), in: shape)
        .overlay {
            shape.strokeBorder(amberTint.opacity(colorScheme == .dark ? 0.36 : 0.28), lineWidth: 0.75)
        }
        .help(english
            ? "Stored on this Mac for 14 days; up to 10 recent editor drafts. Recovery never writes to Word automatically."
            : "仅在本机保留最近 10 份草稿，保存 14 天；恢复后不会自动写入 Word。")
    }

    private func draftRecoveryErrorCapsule(_ error: String) -> some View {
        let english = bridge.language.usesEnglish
        let shape = RoundedRectangle(cornerRadius: WorkbenchMetrics.cardCornerRadius, style: .continuous)
        return HStack(spacing: 5) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 10.5))
                .foregroundStyle(.orange)
                .accessibilityHidden(true)
            Text(english ? "Local draft backup is incomplete. Save or export this equation." : error)
                .font(.caption)
                .foregroundStyle(.orange)
                .lineLimit(2)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(Color.orange.opacity(colorScheme == .dark ? 0.14 : 0.09), in: shape)
        .background(Color(nsColor: .windowBackgroundColor), in: shape)
        .overlay {
            shape.strokeBorder(Color.orange.opacity(0.32), lineWidth: 0.75)
        }
    }
}

private struct OfficePluginSheetPresenter: ViewModifier {
    let bridge: DesktopBridge
    @ObservedObject var presentation: OfficePluginPresentationState
    let onDismiss: () -> Void

    func body(content: Content) -> some View {
        content.sheet(isPresented: $presentation.isPresented, onDismiss: {
            presentation.resetContext()
            onDismiss()
        }) {
            OfficePluginSheet(
                bridge: bridge,
                showsSkillFirst: presentation.showsSkillFirst,
                preferredHost: presentation.preferredHost
            )
        }
    }
}

private struct WorkbenchExportButton: View {
    let bridge: DesktopBridge
    @ObservedObject var actions: EditorActionStore

    var body: some View {
        if !actions.snapshot.wordSessionActive { exportButton }
    }

    private var exportButton: some View {
        let exportReady = actions.snapshot.canExport && !actions.snapshot.busy
        return Button {
            if actions.snapshot.canSaveEdit { bridge.action("click", ["id": "save-edit"]) }
            else { bridge.invoke("nativeExport") }
        } label: {
            HStack(spacing: 5) {
                Image(systemName: "square.and.arrow.up")
                    .font(.system(size: 12, weight: .medium))
                Text(bridge.t(actions.snapshot.canSaveEdit ? "另存副本" : "导出 Word"))
                    .font(.system(size: 12, weight: .medium))
                    .lineLimit(1)
            }
            .foregroundStyle(exportReady ? Color.white : Color.secondary)
        }
        .buttonStyle(WorkbenchButtonStyle(
            tint: .blue,
            selected: exportReady,
            filledSelection: exportReady,
            horizontalPadding: 9
        ))
        .fixedSize()
        .disabled(!exportReady)
    }
}

extension WordSyncState {
    static func badgeAnimation(reduceMotion: Bool) -> Animation? {
        reduceMotion ? nil : .easeOut(duration: 0.14)
    }
}

extension StatusSnapshot {
    var awaitingGreekLetter: Bool {
        message == "希腊字母前缀 (G)：等待按键…" || message == "Greek prefix (G): Waiting for a key…"
    }

    var hasAlert: Bool {
        !awaitingGreekLetter && (statusError || statusWarning || messageError)
    }

    var displayedStatusText: String {
        if awaitingGreekLetter { return message }
        if statusError || (statusWarning && !messageError) { return statusDetail }
        if !messageError, !busy, let formulaNotice { return formulaNotice }
        return message.isEmpty ? statusTitle : message
    }
}

struct WorkbenchStatusBar: View {
    private static let copiedLatexMessage = "已复制 LaTeX"
    private static let copiedPNGMessage = "已复制当前原生偏好的预览图片；提交可编辑公式请使用“导出 MathType Word”。"

    private enum CopyKind {
        case latex
        case png
    }

    private struct PendingCopy {
        let kind: CopyKind
        let pasteboardChangeCount: Int
        var sawBusy = false
    }

    let bridge: DesktopBridge
    @ObservedObject private var actions: EditorActionStore
    @ObservedObject private var status: RenderStore<StatusSnapshot>

    init(bridge: DesktopBridge) {
        self.bridge = bridge
        _actions = ObservedObject(wrappedValue: bridge.editorActionStore)
        _status = ObservedObject(wrappedValue: bridge.statusStore)
    }

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pendingCopy: PendingCopy?
    @State private var latexCopySuccess = 0
    @State private var pngCopySuccess = 0

    private var hasAlert: Bool { status.snapshot.hasAlert }

    private var isReady: Bool {
        !hasAlert && actions.snapshot.valid
    }

    private var statusSymbol: String {
        if status.snapshot.awaitingGreekLetter { return "character.cursor.ibeam" }
        if hasAlert { return "exclamationmark.triangle.fill" }
        if isReady { return "checkmark.circle.fill" }
        return "clock"
    }

    private var statusTint: Color {
        if status.snapshot.awaitingGreekLetter { return .accentColor }
        if hasAlert { return .orange }
        if isReady { return .green }
        return .secondary
    }

    private var displayedStatusText: String { bridge.t(status.snapshot.displayedStatusText) }

    @ViewBuilder private var wordUpdateStatus: some View {
        let sync = status.snapshot.wordSyncState
        if let label = sync.label(automatic: bridge.wordAutoSyncEnabled) {
            let tint: Color = sync == .paused ? .orange : (sync == .synced ? .green : .accentColor)
            Text(bridge.t(label))
                .font(.system(size: 11, weight: .medium))
                .lineLimit(1)
                .fixedSize()
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(tint.opacity(0.13), in: Capsule())
                .contentTransition(reduceMotion ? .identity : .opacity)
                .animation(WordSyncState.badgeAnimation(reduceMotion: reduceMotion), value: sync)
        }
        if actions.snapshot.canUndoWordUpdate {
            Button { bridge.runWorkbenchCommand("undo-word-update") } label: {
                Image(systemName: "arrow.uturn.backward.circle")
                    .font(.system(size: 14, weight: .medium))
                    .frame(width: 18)
            }
            .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 5))
            .accessibilityLabel(bridge.t("撤销上次更新"))
            .help(bridge.t("撤销上次更新"))
            .fixedSize()
        }
    }

    var body: some View {
        let latexEmpty = !actions.snapshot.hasLatex
        let english = bridge.language.usesEnglish

        HStack(spacing: 10) {
            HStack(spacing: 7) {
                ZStack {
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .fill(statusTint.opacity(colorScheme == .dark ? 0.16 : 0.11))
                        .overlay {
                            RoundedRectangle(cornerRadius: 6, style: .continuous)
                                .strokeBorder(statusTint.opacity(colorScheme == .dark ? 0.28 : 0.18), lineWidth: 0.5)
                        }
                    Image(systemName: statusSymbol)
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(statusTint)
                }
                .frame(width: 22, height: 22)
                .accessibilityHidden(true)

                Text(displayedStatusText)
                    .font(.system(size: 11.5))
                    .monospacedDigit()
                    .contentTransition(reduceMotion ? .identity : .opacity)
                    .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: actions.snapshot.busy)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .foregroundStyle(status.snapshot.awaitingGreekLetter || hasAlert ? statusTint : Color.secondary)
            }
            .help(status.snapshot.awaitingGreekLetter || status.snapshot.formulaNotice != nil ? displayedStatusText : bridge.t(status.snapshot.statusDetail))

            Spacer(minLength: 10)

            wordUpdateStatus

            ViewThatFits(in: .horizontal) {
                quickActionsBar(showSecondaryLabels: true, latexEmpty: latexEmpty, english: english)
                quickActionsBar(showSecondaryLabels: false, latexEmpty: latexEmpty, english: english)
            }
        }
        .padding(.horizontal, 18)
        .modifier(WorkbenchFooter())
        .onChange(of: status.snapshot.selected) { _, _ in
            pendingCopy = nil
        }
        .onChange(of: status.snapshot.documentPath) { _, _ in
            pendingCopy = nil
        }
        .onChange(of: status.snapshot.wordDocumentIdentity) { _, _ in
            pendingCopy = nil
        }
        .onReceive(status.$snapshot) { state in
            guard var pending = pendingCopy else { return }
            if state.busy {
                pending.sawBusy = true
                pendingCopy = pending
                return
            }
            let pasteboard = NSPasteboard.general
            let pasteboardUpdated = pasteboard.changeCount != pending.pasteboardChangeCount
            if !state.messageError && pasteboardUpdated {
                switch pending.kind {
                case .latex where state.message == Self.copiedLatexMessage
                    && pasteboard.types?.contains(.string) == true:
                    pendingCopy = nil
                    latexCopySuccess += 1
                    return
                case .png where state.message == Self.copiedPNGMessage
                    && pasteboard.types?.contains(.png) == true:
                    pendingCopy = nil
                    pngCopySuccess += 1
                    return
                default:
                    break
                }
            }
            if state.messageError || pending.sawBusy {
                pendingCopy = nil
            }
        }
    }

    @ViewBuilder
    private func quickActionsBar(showSecondaryLabels: Bool, latexEmpty: Bool, english: Bool) -> some View {
        HStack(spacing: 5) {
            HStack(spacing: 4) {
                Button {
                    if !actions.snapshot.busy && !latexEmpty {
                        pendingCopy = PendingCopy(kind: .latex, pasteboardChangeCount: NSPasteboard.general.changeCount)
                    }
                    bridge.action("click", ["id": "copy-latex"])
                } label: {
                    HStack(spacing: 4.5) {
                        Image(systemName: "doc.on.doc")
                            .font(.system(size: 11, weight: .medium))
                            .symbolEffect(.bounce, options: .speed(1.5), value: reduceMotion ? 0 : latexCopySuccess)
                            .symbolEffectsRemoved(reduceMotion)
                        Text("LaTeX")
                            .font(.system(size: 11, weight: .medium))
                    }
                }
                .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 8))
                .workbenchConfirmationFlash(trigger: latexCopySuccess, tint: .green)
                .fixedSize()
                .disabled(latexEmpty || actions.snapshot.busy)
                .help(bridge.t("复制 LaTeX"))
                .accessibilityLabel(bridge.t("复制 LaTeX"))

                Button {
                    if !actions.snapshot.busy && actions.snapshot.canExport {
                        pendingCopy = PendingCopy(kind: .png, pasteboardChangeCount: NSPasteboard.general.changeCount)
                    }
                    bridge.action("click", ["id": "copy-png"])
                } label: {
                    HStack(spacing: 4.5) {
                        Image(systemName: "photo")
                            .font(.system(size: 11.5, weight: .medium))
                            .frame(width: showSecondaryLabels ? nil : 18)
                            .symbolEffect(.bounce, options: .speed(1.5), value: reduceMotion ? 0 : pngCopySuccess)
                            .symbolEffectsRemoved(reduceMotion)
                        if showSecondaryLabels {
                            Text(english ? "Copy Image" : "复制图片")
                                .font(.system(size: 11, weight: .medium))
                                .lineLimit(1)
                        }
                    }
                }
                .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: showSecondaryLabels ? 8 : 5))
                .workbenchConfirmationFlash(trigger: pngCopySuccess, tint: .green)
                .fixedSize()
                .disabled(actions.snapshot.busy || !actions.snapshot.canExport)
                .help(bridge.t("复制公式图片"))
                .accessibilityLabel(bridge.t("复制公式图片"))

                Button {
                    bridge.showExportGraphic = true
                } label: {
                    HStack(spacing: 4.5) {
                        Image(systemName: "photo.on.rectangle.angled")
                            .font(.system(size: 11.5, weight: .medium))
                            .frame(width: showSecondaryLabels ? nil : 18)
                        if showSecondaryLabels {
                            Text(english ? "Export…" : "导出图像…")
                                .font(.system(size: 11, weight: .medium))
                                .lineLimit(1)
                        }
                    }
                }
                .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: showSecondaryLabels ? 8 : 5))
                .fixedSize()
                .disabled(actions.snapshot.busy || !actions.snapshot.canExport)
                .help(bridge.t("导出公式图像…") + " (⌥⌘E)")
                .accessibilityLabel(bridge.t("导出公式图像…"))
            }

            Rectangle()
                .fill(WorkbenchSurface.subtleSeparator(colorScheme))
                .frame(width: 1, height: 16)
                .padding(.horizontal, 3)
                .accessibilityHidden(true)

            Button {
                bridge.action("click", ["id": "keyboard"])
            } label: {
                Image(systemName: "keyboard")
                    .font(.system(size: 12, weight: .medium))
                    .frame(width: 20)
            }
            .buttonStyle(WorkbenchButtonStyle(selected: status.snapshot.keyboardVisible, surface: true, horizontalPadding: 5))
            .fixedSize()
            .disabled(actions.snapshot.busy)
            .help(bridge.t("数学键盘"))
            .accessibilityLabel(bridge.t("数学键盘"))
            .accessibilityValue(bridge.t(status.snapshot.keyboardVisible ? "已展开" : "已收起"))
        }
        .fixedSize()
    }
}
