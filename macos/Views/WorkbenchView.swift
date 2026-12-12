import SwiftUI
import AppKit

struct DraftRecoveryBannerPresentation: Equatable {
    let showsRecoveryPill: Bool
    let errorMessage: String?
    let actionsDisabled: Bool

    init(recovery: DraftRecoveryState, busy: Bool, wordOutcomeUnknown: Bool) {
        self.showsRecoveryPill = recovery.available && recovery.restored != true
        let trimmed = recovery.error?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.errorMessage = (trimmed?.isEmpty == false) ? trimmed : nil
        self.actionsDisabled = busy || wordOutcomeUnknown
    }
}

struct WorkbenchView: View {
    @ObservedObject var bridge: DesktopBridge
    @ObservedObject var updater: AppUpdater
    @State private var columns: NavigationSplitViewVisibility = .all
    @StateObject private var skillStatus = SkillToolbarStatusMonitor()
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        NavigationSplitView(columnVisibility: $columns) {
            FormulaSidebar(bridge: bridge)
                .navigationSplitViewColumnWidth(min: 190, ideal: 220, max: 290)
        } detail: {
            HStack(spacing: 0) {
                editorPane
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                Rectangle().fill(.separator).frame(width: bridge.showInspector ? 1 : 0)
                // Keep both panes mounted. Only the inspector's clipping width
                // changes, so WebKit gets one final layout, not a presentation
                // animation or a replacement editor view.
                FormatInspector(bridge: bridge)
                    .frame(width: 300)
                    .frame(width: bridge.showInspector ? 300 : 0, alignment: .leading)
                    .clipped()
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
                        Label(bridge.t("有可用更新"), systemImage: "arrow.down.circle.fill").foregroundStyle(.blue)
                    }.help(bridge.t("查看更新与下载进度"))
                        .disabled(updater.phase == .installing)
                }
                Button { bridge.showCommands = true } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "magnifyingglass").font(.system(size: 14, weight: .medium)).foregroundStyle(.purple)
                        Text("⌘K")
                            .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                            .foregroundStyle(.secondary)
                    }
                    .padding(.horizontal, 3)
                    .frame(height: 26)
                    .fixedSize()
                }
                .buttonStyle(WorkbenchButtonStyle(tint: .purple, horizontalPadding: 4))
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
                    Button {
                        if bridge.state.canSaveEdit { bridge.action("click", ["id": "save-edit"]) }
                        else { bridge.invoke("nativeExport") }
                    } label: {
                        Label(bridge.t(bridge.state.canSaveEdit ? "另存副本" : "导出 Word"), systemImage: "square.and.arrow.up")
                    }.labelStyle(.titleAndIcon)
                        .buttonStyle(.borderedProminent).tint(.blue).fixedSize()
                        .disabled(!bridge.state.canExport || bridge.state.busy)
                }
                Button { bridge.showInspector.toggle() } label: {
                    Image(systemName: "sidebar.right")
                        .symbolRenderingMode(.hierarchical).font(.system(size: 17, weight: .medium))
                        .foregroundStyle(.blue).frame(width: 30, height: 28)
                        .symbolEffect(.bounce, options: .speed(1.5), value: reduceMotion ? false : bridge.showInspector)
                        .symbolEffectsRemoved(reduceMotion)
                }
                .buttonStyle(WorkbenchButtonStyle(selected: bridge.showInspector, horizontalPadding: 0))
                .help(bridge.t(bridge.showInspector ? "隐藏检查器" : "显示检查器"))
                .accessibilityLabel(bridge.t(bridge.showInspector ? "隐藏检查器" : "显示检查器"))
                .accessibilityValue(bridge.language.usesEnglish ? (bridge.showInspector ? "Expanded" : "Collapsed") : (bridge.showInspector ? "已展开" : "已收起"))
            }
        }
        .sheet(isPresented: $bridge.showCommands, onDismiss: {
            if bridge.matrixBuilderPending { bridge.matrixBuilderPending = false; bridge.showMatrixBuilder = true }
        }) { CommandSearch(bridge: bridge) }
        .sheet(isPresented: $bridge.showCompatibility) { CompatibilitySheet(bridge: bridge) }
        .sheet(isPresented: $updater.showPanel) { AppUpdateSheet(updater: updater, bridge: bridge) }
        .modifier(OfficePluginSheetPresenter(bridge: bridge, presentation: bridge.officePluginPresentation) {
            skillStatus.refresh()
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
        .sheet(isPresented: $bridge.showDocumentTools) { DocumentToolsSheet(bridge: bridge) }
        .sheet(isPresented: $bridge.showMatrixBuilder) { MatrixBuilder(bridge: bridge) }
        .alert(bridge.t("Office 插件"), isPresented: Binding(get: { !bridge.showOfficePlugins && !bridge.installationMessage.isEmpty }, set: { if !$0 { bridge.installationMessage = "" } })) {
            Button(bridge.t("好"), role: .cancel) { bridge.installationMessage = "" }
        } message: { Text(bridge.t(bridge.installationMessage)) }
    }

    private var pluginSetupLabel: String {
        bridge.language.usesEnglish ? "Manage Word, PowerPoint Add-ins and Skill" : "管理 Word / PowerPoint 插件与 Skill"
    }

    private var editorPane: some View {
        let recovery = DraftRecoveryBannerPresentation(
            recovery: bridge.state.draftRecovery,
            busy: bridge.state.busy,
            wordOutcomeUnknown: bridge.state.wordOutcomeUnknown
        )
        return VStack(spacing: 0) {
            TemplateShelf(bridge: bridge)
                .equatable()
            if bridge.showRuler {
                EquationRuler(bridge: bridge)
                    .frame(height: 39)
                    .padding(.horizontal, 18)
                    .padding(.top, 8)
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
                        .transition(reduceMotion ? .opacity : .opacity.combined(with: .move(edge: .top)))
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
        .background(.ultraThinMaterial, in: shape)
        .background(amberTint.opacity(colorScheme == .dark ? 0.14 : 0.09), in: shape)
        .overlay {
            shape.strokeBorder(amberTint.opacity(colorScheme == .dark ? 0.36 : 0.28), lineWidth: 0.75)
        }
        .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.28 : 0.10), radius: 8, y: 3)
        .disabled(disabled)
        .opacity(disabled ? 0.55 : 1)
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
        .background(.ultraThinMaterial, in: shape)
        .background(Color.orange.opacity(colorScheme == .dark ? 0.14 : 0.09), in: shape)
        .overlay {
            shape.strokeBorder(Color.orange.opacity(0.32), lineWidth: 0.75)
        }
        .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.24 : 0.08), radius: 6, y: 2)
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

    @ObservedObject var bridge: DesktopBridge
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pendingCopy: PendingCopy?
    @State private var latexCopySuccess = 0
    @State private var pngCopySuccess = 0

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: bridge.state.statusError || bridge.state.statusWarning || bridge.state.messageError ? "exclamationmark.triangle" : bridge.state.valid ? "checkmark.circle" : "clock")
                .foregroundStyle(bridge.state.statusError || bridge.state.statusWarning || bridge.state.messageError ? .orange : bridge.state.valid ? .green : .secondary)
                Text(bridge.t(bridge.state.statusError || bridge.state.statusWarning && !bridge.state.messageError ? bridge.state.statusDetail : bridge.state.message.isEmpty ? bridge.state.statusTitle : bridge.state.message))
                .font(.caption).lineLimit(1)
                .foregroundStyle(bridge.state.messageError || bridge.state.statusError || bridge.state.statusWarning ? .orange : .secondary)
                .help(bridge.t(bridge.state.statusDetail))
            Spacer(minLength: 8)
            Button {
                if !bridge.state.busy,
                   !bridge.state.latex.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    pendingCopy = PendingCopy(kind: .latex, pasteboardChangeCount: NSPasteboard.general.changeCount)
                }
                bridge.action("click", ["id": "copy-latex"])
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "doc.on.doc")
                        .symbolEffect(.bounce, options: .speed(1.5), value: reduceMotion ? 0 : latexCopySuccess)
                        .symbolEffectsRemoved(reduceMotion)
                    Text("LaTeX")
                }
                .font(.system(size: 11))
            }
            .buttonStyle(WorkbenchButtonStyle())
            .workbenchConfirmationFlash(trigger: latexCopySuccess, tint: .green)
            .fixedSize().disabled(bridge.state.latex.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || bridge.state.busy)
            .help(bridge.t("复制 LaTeX")).accessibilityLabel(bridge.t("复制 LaTeX"))
            Button {
                if !bridge.state.busy && bridge.state.canExport {
                    pendingCopy = PendingCopy(kind: .png, pasteboardChangeCount: NSPasteboard.general.changeCount)
                }
                bridge.action("click", ["id": "copy-png"])
            } label: {
                Image(systemName: "photo")
                    .frame(width: 18)
                    .symbolEffect(.bounce, options: .speed(1.5), value: reduceMotion ? 0 : pngCopySuccess)
                    .symbolEffectsRemoved(reduceMotion)
            }
                .buttonStyle(WorkbenchButtonStyle())
                .workbenchConfirmationFlash(trigger: pngCopySuccess, tint: .green)
                .disabled(bridge.state.busy || !bridge.state.canExport)
                .help(bridge.t("复制公式图片")).accessibilityLabel(bridge.t("复制公式图片"))
            Button { bridge.action("click", ["id": "keyboard"]) } label: { Image(systemName: "keyboard").frame(width: 18) }
                .buttonStyle(WorkbenchButtonStyle(selected: bridge.state.keyboardVisible))
                .disabled(bridge.state.busy)
                .help(bridge.t("数学键盘")).accessibilityLabel(bridge.t("数学键盘"))
                .accessibilityValue(bridge.t(bridge.state.keyboardVisible ? "已展开" : "已收起"))
        }
        .padding(.horizontal, 16)
        .modifier(WorkbenchFooter())
        .onChange(of: bridge.state.selected) { _, _ in
            pendingCopy = nil
        }
        .onChange(of: bridge.state.documentPath) { _, _ in
            pendingCopy = nil
        }
        .onChange(of: bridge.state.wordDocumentIdentity) { _, _ in
            pendingCopy = nil
        }
        .onReceive(bridge.$state) { state in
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
}
