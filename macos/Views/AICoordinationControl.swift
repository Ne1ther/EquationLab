import SwiftUI
import AppKit

/// Defers a follow-up presentation (sheet or open panel) until after a popover
/// closes so macOS AppKit does not start `beginSheet` or modal panel setup in
/// the same transaction as `NSPopover` dismissal.
@MainActor
final class PopoverActionHandoff: ObservableObject {
    typealias Scheduler = @MainActor (_ delayNanoseconds: UInt64, _ work: @escaping @MainActor () -> Void) -> () -> Void

    private let postDismissDelayNanoseconds: UInt64
    private let fallbackDelayNanoseconds: UInt64
    private let schedule: Scheduler
    private var pendingAction: (() -> Void)?
    private var cancelFallback: (() -> Void)?
    private var cancelDelivery: (() -> Void)?

    init(
        postDismissDelayNanoseconds: UInt64 = 50_000_000,
        fallbackDelayNanoseconds: UInt64 = 350_000_000,
        schedule: @escaping Scheduler = PopoverActionHandoff.defaultSchedule
    ) {
        self.postDismissDelayNanoseconds = postDismissDelayNanoseconds
        self.fallbackDelayNanoseconds = fallbackDelayNanoseconds
        self.schedule = schedule
    }

    var hasPendingAction: Bool { pendingAction != nil }

    func trigger(dismissPopover: () -> Void, action: @escaping () -> Void) {
        guard pendingAction == nil else {
            dismissPopover()
            return
        }
        pendingAction = action
        cancelDelivery?()
        cancelDelivery = nil
        cancelFallback?()
        cancelFallback = schedule(fallbackDelayNanoseconds) { [weak self] in
            self?.deliverIfPending()
        }
        dismissPopover()
    }

    func popoverDidAppear() {
        cancel()
    }

    func popoverDidDisappear() {
        guard pendingAction != nil else { return }
        cancelFallback?()
        cancelFallback = nil
        cancelDelivery?()
        cancelDelivery = schedule(postDismissDelayNanoseconds) { [weak self] in
            self?.deliverIfPending()
        }
    }

    func cancel() {
        pendingAction = nil
        cancelFallback?()
        cancelFallback = nil
        cancelDelivery?()
        cancelDelivery = nil
    }

    private func deliverIfPending() {
        cancelFallback?()
        cancelFallback = nil
        cancelDelivery?()
        cancelDelivery = nil
        guard let action = pendingAction else { return }
        pendingAction = nil
        action()
    }

    static func defaultSchedule(delayNanoseconds: UInt64, work: @escaping @MainActor () -> Void) -> () -> Void {
        let task = Task { @MainActor in
            if delayNanoseconds > 0 {
                try? await Task.sleep(nanoseconds: delayNanoseconds)
            } else {
                await Task.yield()
            }
            guard !Task.isCancelled else { return }
            work()
        }
        return { task.cancel() }
    }
}

/// Lightweight background monitor for the toolbar AI Skill badge and one-click update.
/// Always uses `verifySymlinkTarget: false` to stay fast and avoid macOS TCC prompts.
@MainActor
final class SkillToolbarStatusMonitor: ObservableObject {
    typealias InstallerProvider = @Sendable () -> EquationLabSkillInstallation?

    enum UpdateFeedback: Equatable {
        case none
        case updated
        case conflict
        case failed
    }

    @Published private(set) var badgeState: SkillToolbarBadgeState = .none
    @Published private(set) var sharedStatus: EquationLabSkillInstallation.Existing? = nil
    @Published private(set) var isUpdating = false
    @Published private(set) var feedback: UpdateFeedback = .none

    private let installerProvider: InstallerProvider
    private var refreshGeneration = 0
    private var refreshTask: Task<Void, Never>?
    private var updateTask: Task<Void, Never>?

    init(installerProvider: @escaping InstallerProvider = { EquationLabSkillInstallation.bundled }) {
        self.installerProvider = installerProvider
    }

    func refresh() {
        guard !isUpdating else { return }
        refreshTask?.cancel()
        refreshTask = Task { @MainActor [weak self] in
            await self?.refreshNow()
        }
    }

    func refreshNow() async {
        guard !isUpdating else { return }
        refreshGeneration += 1
        let generation = refreshGeneration
        let provider = installerProvider
        let snapshot = await Task.detached(priority: .utility) {
            provider()?.statusSnapshot(verifySymlinkTarget: false)
        }.value
        guard !Task.isCancelled, generation == refreshGeneration, !isUpdating else { return }
        apply(snapshot)
    }

    func triggerUpdate() {
        guard !isUpdating else { return }
        updateTask = Task { @MainActor [weak self] in
            await self?.updateSharedSkill()
        }
    }

    func updateSharedSkill() async {
        guard !isUpdating else { return }
        isUpdating = true
        feedback = .none
        refreshTask?.cancel()
        refreshTask = nil
        refreshGeneration += 1
        let provider = installerProvider
        let outcome: (Result<Void, Error>, EquationLabSkillInstallation.StatusSnapshot?) =
            await Task.detached(priority: .userInitiated) {
                guard let installer = provider() else {
                    return (.failure(CocoaError(.fileReadNoSuchFile)), nil)
                }
                let result: Result<Void, Error>
                do {
                    try installer.install(in: installer.sharedDirectory)
                    result = .success(())
                } catch {
                    result = .failure(error)
                }
                let snapshot = installer.statusSnapshot(verifySymlinkTarget: false)
                return (result, snapshot)
            }.value
        isUpdating = false
        updateTask = nil
        apply(outcome.1)
        switch outcome.0 {
        case .success:
            feedback = badgeState == .conflict ? .conflict : .updated
        case .failure(is EquationLabSkillInstallation.Conflict):
            feedback = .conflict
        case .failure:
            feedback = .failed
        }
    }

    func clearFeedback() {
        feedback = .none
    }

    func cancelRefresh() {
        refreshTask?.cancel()
        refreshTask = nil
    }

    private func apply(_ snapshot: EquationLabSkillInstallation.StatusSnapshot?) {
        let nextBadge = SkillToolbarBadgeState(snapshot: snapshot)
        sharedStatus = snapshot?.shared
        badgeState = nextBadge
        if nextBadge != .none && feedback == .updated {
            feedback = .none
        }
    }
}

struct AICoordinationControl: View {
    let english: Bool
    @ObservedObject var skillStatus: SkillToolbarStatusMonitor
    let openSkillSetup: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    @State private var showingPanel = false
    @State private var copied = false
    @State private var copyFlash = 0
    @State private var sweep = 0
    @StateObject private var handoff = PopoverActionHandoff()

    private var spectrum: [Color] { [.cyan, .blue, .purple, .pink, .orange] }

    private var tooltipText: String {
        switch skillStatus.badgeState {
        case .updateAvailable:
            label("Equation Lab Skill 有新版本可更新", "Equation Lab Skill update available")
        case .conflict:
            label("共享 Skill 存在自定义修改", "Shared Skill has custom changes")
        case .none:
            label("AI 与 Agent 接入中心 · Skill、CLI 与 MCP", "AI & Agent Integrations · Skill, CLI and MCP")
        }
    }

    private var accessibilityText: String {
        switch skillStatus.badgeState {
        case .updateAvailable:
            label("AI 技能，有新版本可更新", "AI Skills, update available")
        case .conflict:
            label("AI 技能，共享 Skill 存在自定义修改", "AI Skills, shared Skill has custom changes")
        case .none:
            label("AI 与 Agent 接入中心", "AI & Agent Integrations")
        }
    }

    var body: some View {
        Button {
            copied = false
            if !showingPanel {
                handoff.cancel()
                skillStatus.clearFeedback()
                skillStatus.refresh()
            }
            showingPanel.toggle()
            if showingPanel && !reduceMotion { sweep += 1 }
        } label: {
            HStack(spacing: 4.5) {
                Image(systemName: "sparkles")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(LinearGradient(colors: spectrum, startPoint: .bottomLeading, endPoint: .topTrailing))
                aiTitle
            }
            .frame(height: WorkbenchMetrics.controlHeight)
            .fixedSize()
        }
        .buttonStyle(WorkbenchButtonStyle(
            tint: WorkbenchIconPalette.color(for: .featureCatalog, colorScheme: colorScheme),
            selected: showingPanel,
            horizontalPadding: 6,
            cornerRadius: WorkbenchMetrics.cornerRadius
        ))
        .overlay(alignment: .topTrailing) {
            if skillStatus.badgeState != .none {
                Circle()
                    .fill(skillStatus.badgeState == .updateAvailable ? Color.blue : Color.orange)
                    .frame(width: 6, height: 6)
                    .overlay {
                        Circle()
                            .strokeBorder(colorScheme == .dark ? Color.black.opacity(0.7) : Color.white.opacity(0.95), lineWidth: 1)
                    }
                    .offset(x: -1.5, y: 1.5)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
        .help(tooltipText)
        .accessibilityLabel(accessibilityText)
        .popover(isPresented: $showingPanel, arrowEdge: .bottom) { panel }
        .onDisappear { handoff.cancel() }
        .task {
            if !reduceMotion && sweep == 0 { sweep += 1 }
        }
    }

    private var aiTitle: some View {
        let title = Text("AI").font(.system(size: 11, weight: .semibold))
        let sweepColors = [.clear] + spectrum + [.clear]
        return title.foregroundStyle(Color.primary)
            .overlay {
                if !reduceMotion {
                    Color.clear.keyframeAnimator(initialValue: -0.5, trigger: sweep) { _, position in
                        LinearGradient(colors: sweepColors,
                                       startPoint: UnitPoint(x: position - 0.5, y: 0.5),
                                       endPoint: UnitPoint(x: position + 0.5, y: 0.5))
                    } keyframes: { _ in
                        MoveKeyframe(-0.5)
                        LinearKeyframe(1.5, duration: 0.85)
                    }
                    .mask { title }
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                }
            }
    }

    private var panel: some View {
        let badgeShape = RoundedRectangle(cornerRadius: 7, style: .continuous)
        return VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 9) {
                ZStack {
                    badgeShape
                        .fill(Color.purple.opacity(colorScheme == .dark ? 0.22 : 0.12))
                        .overlay {
                            badgeShape.strokeBorder(Color.purple.opacity(colorScheme == .dark ? 0.32 : 0.20), lineWidth: 0.5)
                        }
                    Image(systemName: "sparkles")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(LinearGradient(colors: spectrum, startPoint: .bottomLeading, endPoint: .topTrailing))
                }
                .frame(width: 28, height: 28)
                .accessibilityHidden(true)

                Text(label("AI 与 Agent 接入中心", "AI & Agent Integrations"))
                    .font(.system(size: 14, weight: .semibold))
            }

            Text(label("通过 Skill、无头 CLI 或 MCP，让 AI 核对公式编号和交叉引用，或批量修改可编辑的 MathType 公式。",
                       "Use a Skill, the headless CLI or MCP to check numbering and references or batch-edit MathType equations."))
                .font(.system(size: 12))
                .lineSpacing(1.5)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            if skillStatus.badgeState == .updateAvailable {
                updateBanner
            } else if skillStatus.badgeState == .conflict {
                conflictBanner
            }

            if skillStatus.feedback != .none && !(skillStatus.feedback == .conflict && skillStatus.badgeState == .conflict) {
                feedbackRow
            }

            Rectangle()
                .fill(WorkbenchSurface.subtleSeparator(colorScheme))
                .frame(height: 0.5)

            HStack(spacing: 8) {
                Button {
                    NSPasteboard.general.clearContents()
                    copied = NSPasteboard.general.setString(label(
                        "请用 equation-lab 技能检查这份 Word 文档的公式、编号和交叉引用。",
                        "Use the equation-lab skill to check this Word document’s equations, numbering, and cross-references."), forType: .string)
                    if copied { copyFlash += 1 }
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: copied ? "checkmark" : "doc.on.doc")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(copied ? .green : .secondary)
                        Text(copied ? label("已复制", "Copied") : label("复制示例", "Copy example"))
                            .font(.system(size: 11.5, weight: .medium))
                    }
                }
                .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 10))
                .workbenchConfirmationFlash(trigger: copyFlash, tint: .green)

                Spacer(minLength: 4)

                Button(label("打开接入中心…", "Set Up Integrations…")) {
                    handoff.trigger(dismissPopover: { showingPanel = false }) {
                        openSkillSetup()
                    }
                }
                .buttonStyle(.borderedProminent)
            }
        }
        .padding(16)
        .frame(width: 348, alignment: .leading)
        .onAppear { handoff.popoverDidAppear() }
        .onDisappear { handoff.popoverDidDisappear() }
    }

    private var updateBanner: some View {
        let shape = RoundedRectangle(cornerRadius: WorkbenchMetrics.cardCornerRadius, style: .continuous)
        let message = skillStatus.sharedStatus == .relink
            ? label("App 位置已变化，更新后即可恢复所有已链接客户端。",
                    "The app moved. Update to reconnect linked AI clients.")
            : label("共享 Skill 有新版本，更新后将自动同步到已链接客户端。",
                    "A Skill update is available and will apply to all linked clients.")
        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 6) {
                Image(systemName: "arrow.triangle.2.circlepath.circle.fill")
                    .foregroundStyle(.blue)
                    .font(.system(size: 13))
                    .padding(.top, 1)
                    .accessibilityHidden(true)
                Text(message)
                    .font(.caption)
                    .foregroundStyle(.primary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                Spacer(minLength: 0)
                Button {
                    skillStatus.triggerUpdate()
                } label: {
                    HStack(spacing: 5) {
                        if skillStatus.isUpdating {
                            ProgressView().controlSize(.small)
                        }
                        Text(skillStatus.isUpdating
                             ? label("正在更新…", "Updating…")
                             : label("更新 Skill", "Update Skill"))
                    }
                }
                .buttonStyle(.borderedProminent)
                .tint(.blue)
                .controlSize(.small)
                .disabled(skillStatus.isUpdating)
            }
        }
        .padding(10)
        .background(WorkbenchSurface.bannerFill(tint: .blue, colorScheme), in: shape)
        .overlay {
            shape.strokeBorder(WorkbenchSurface.bannerBorder(tint: .blue, colorScheme), lineWidth: 0.7)
        }
    }

    private var conflictBanner: some View {
        let shape = RoundedRectangle(cornerRadius: WorkbenchMetrics.cardCornerRadius, style: .continuous)
        return HStack(alignment: .top, spacing: 6) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
                .font(.system(size: 13))
                .padding(.top, 1)
                .accessibilityHidden(true)
            Text(label("已保留共享 Skill 中的自定义修改。可在接入中心的「其他客户端」中导出新版本对比。",
                       "Your custom Skill was preserved. Open Other clients in Integrations to export the new version for comparison."))
                .font(.caption)
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(10)
        .background(WorkbenchSurface.bannerFill(tint: .orange, colorScheme), in: shape)
        .overlay {
            shape.strokeBorder(WorkbenchSurface.bannerBorder(tint: .orange, colorScheme), lineWidth: 0.7)
        }
    }

    @ViewBuilder
    private var feedbackRow: some View {
        switch skillStatus.feedback {
        case .none:
            EmptyView()
        case .updated:
            Label(label("共享 Skill 已更新，已链接客户端同步生效。", "Shared Skill updated for all linked clients."),
                  systemImage: "checkmark.circle.fill")
                .font(.caption)
                .foregroundStyle(.green)
                .fixedSize(horizontal: false, vertical: true)
        case .conflict:
            Label(label("检测到自定义修改，未覆盖现有 Skill。", "Custom changes detected; existing Skill was preserved."),
                  systemImage: "exclamationmark.triangle.fill")
                .font(.caption)
                .foregroundStyle(.orange)
                .fixedSize(horizontal: false, vertical: true)
        case .failed:
            Label(label("更新失败，请检查 ~/.agents/skills 的写入权限。", "Update failed. Check write access to ~/.agents/skills."),
                  systemImage: "exclamationmark.circle.fill")
                .font(.caption)
                .foregroundStyle(.orange)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func label(_ zh: String, _ en: String) -> String { english ? en : zh }
}
