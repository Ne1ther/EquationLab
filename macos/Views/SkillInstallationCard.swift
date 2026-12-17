import AppKit
import SwiftUI

enum AIClientBadgeKind: Hashable, CaseIterable {
    case codex
    case antigravity
    case claude
    case dsh
    case workbuddy

    var isFullBleed: Bool { self == .workbuddy }
    var usesTemplateRendering: Bool { self == .codex }
    var badgeSize: CGFloat { 28 }
    var cornerRadius: CGFloat { WorkbenchMetrics.cornerRadius }
    var artworkSize: CGFloat { isFullBleed ? 28 : 18 }
}

struct AIClientBadgeAppearance: Equatable {
    let badgeSize: CGFloat
    let cornerRadius: CGFloat
    let artworkSize: CGFloat
    let isFullBleed: Bool
    let usesTemplateRendering: Bool
    let fillColor: Color
    let borderColor: Color

    static func resolve(for kind: AIClientBadgeKind, colorScheme: ColorScheme) -> AIClientBadgeAppearance {
        let dark = colorScheme == .dark
        let fill: Color
        let border: Color
        switch kind {
        case .workbuddy:
            fill = .clear
            border = dark ? Color.white.opacity(0.14) : Color.black.opacity(0.10)
        case .codex:
            fill = Color.primary.opacity(dark ? 0.11 : 0.06)
            border = dark ? Color.white.opacity(0.14) : Color.black.opacity(0.09)
        case .antigravity:
            let tint = Color(red: 0.24, green: 0.52, blue: 0.96)
            fill = tint.opacity(dark ? 0.19 : 0.10)
            border = tint.opacity(dark ? 0.30 : 0.18)
        case .claude:
            let tint = Color(red: 0.85, green: 0.47, blue: 0.34)
            fill = tint.opacity(dark ? 0.19 : 0.11)
            border = tint.opacity(dark ? 0.30 : 0.20)
        case .dsh:
            let tint = Color(red: 0.31, green: 0.44, blue: 0.94)
            fill = tint.opacity(dark ? 0.19 : 0.10)
            border = tint.opacity(dark ? 0.30 : 0.18)
        }
        return AIClientBadgeAppearance(
            badgeSize: kind.badgeSize,
            cornerRadius: kind.cornerRadius,
            artworkSize: kind.artworkSize,
            isFullBleed: kind.isFullBleed,
            usesTemplateRendering: kind.usesTemplateRendering,
            fillColor: fill,
            borderColor: border
        )
    }
}

struct AIClientBadgeIcon: View {
    let kind: AIClientBadgeKind
    let image: NSImage?
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let spec = AIClientBadgeAppearance.resolve(for: kind, colorScheme: colorScheme)
        let shape = RoundedRectangle(cornerRadius: spec.cornerRadius, style: .continuous)
        ZStack {
            if !spec.isFullBleed {
                shape.fill(spec.fillColor)
            }
            if let image {
                Image(nsImage: image)
                    .resizable()
                    .interpolation(.high)
                    .renderingMode(spec.usesTemplateRendering ? .template : .original)
                    .scaledToFit()
                    .frame(width: spec.artworkSize, height: spec.artworkSize)
                    .foregroundStyle(.primary)
            } else {
                Image(systemName: "app.dashed")
                    .font(.system(size: 16))
                    .foregroundStyle(.secondary)
            }
        }
        .frame(width: spec.badgeSize, height: spec.badgeSize)
        .clipShape(shape)
        .overlay {
            shape.strokeBorder(spec.borderColor, lineWidth: 0.5)
        }
        .accessibilityHidden(true)
    }
}

struct SkillInstallationCard: View {
    let english: Bool
    @Environment(\.colorScheme) private var colorScheme

    typealias Installer = EquationLabSkillInstallation

    struct Setup: Sendable {
        let installer: Installer
        let skill: Installer.StatusSnapshot
        let cli: Installer.CLIConfiguration
        let path: String

        init(_ installer: Installer, path: String, verify: Bool = false) {
            self.installer = installer
            self.path = path
            skill = installer.statusSnapshot(verifySymlinkTarget: verify)
            cli = installer.cliConfiguration(path: path, shared: skill.shared)
        }
    }

    private enum Action: Sendable {
        case refresh, skill(Client?), export(URL), installCLI, removeCLI

        var isCLI: Bool {
            switch self {
            case .installCLI, .removeCLI: true
            default: false
            }
        }

        func run(_ installer: Installer) throws -> URL? {
            switch self {
            case .refresh: break
            case .skill(let client):
                if let link = client?.link { try installer.link(link) }
                else { try installer.install(in: installer.sharedDirectory) }
            case .export(let directory): return try installer.install(in: directory)
            case .installCLI: try installer.installCLI()
            case .removeCLI: try installer.uninstallCLI()
            }
            return nil
        }
    }

    @State private var setup: Setup?
    @State private var unavailable = false
    @State private var feedback: String?
    @State private var feedbackIsError = false
    @State private var cliError: String?
    @State private var showingOtherClients = false
    @State private var guidedClient: Client?
    @State private var operationInFlight = false
    @State private var activeOperation: Task<Void, Never>?
    @StateObject private var exportHandoff = PopoverActionHandoff()

    init(english: Bool, initialSetup: Setup? = nil) {
        self.english = english
        _setup = State(initialValue: initialSetup)
    }

    private enum Client: CaseIterable, Sendable {
        case codex, antigravity, claude, dsh, workbuddy

        var name: String {
            switch self {
            case .codex: "Codex"
            case .antigravity: "Antigravity"
            case .claude: "Claude Code"
            case .dsh: "DeepSeek Harness"
            case .workbuddy: "WorkBuddy"
            }
        }

        func icon(dark: Bool) -> NSImage? {
            switch self {
            case .codex: WorkbenchArtwork.codex
            case .antigravity: WorkbenchArtwork.antigravity
            case .claude: WorkbenchArtwork.claudeCode
            case .dsh: dark ? WorkbenchArtwork.deepSeekHarnessDark : WorkbenchArtwork.deepSeekHarness
            case .workbuddy: WorkbenchArtwork.workBuddy
            }
        }

        var badgeKind: AIClientBadgeKind {
            switch self {
            case .codex: .codex
            case .antigravity: .antigravity
            case .claude: .claude
            case .dsh: .dsh
            case .workbuddy: .workbuddy
            }
        }

        var link: EquationLabSkillInstallation.Client? {
            switch self {
            case .codex, .dsh: nil
            case .antigravity: .antigravity
            case .claude: .claude
            case .workbuddy: .workbuddy
            }
        }
    }

    private enum ClientStatus: Equatable {
        case ready, notInstalled, notLinked, unverified, needsUpdate, conflict
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(label("通过 Skill、无头 CLI 或 MCP，让 AI 和 Agent 直接读写文档中的可编辑 MathType 公式。",
                       "Let AI agents read and write editable MathType equations via a Skill, headless CLI or MCP."))
                .font(.callout).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if let setup {
                overview(setup)
                skillSection(setup)
                CLISetupCard(english: english, cli: setup.cli, busy: operationInFlight, error: cliError,
                             install: { perform(.installCLI, using: setup.installer) },
                             remove: { perform(.removeCLI, using: setup.installer) })
            } else if unavailable {
                Label(label("这个构建未随附 Skill 和 CLI 运行环境。", "This build does not include the Skill and CLI runtime."),
                      systemImage: "exclamationmark.triangle")
                    .foregroundStyle(.secondary)
            } else {
                ProgressView(label("正在检测本机配置…", "Checking local setup…")).controlSize(.small)
            }
            AgentPrompts(english: english)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task {
            guard setup == nil else { return }
            let loaded = await Task.detached(priority: .userInitiated) {
                Installer.bundled.map { Setup($0, path: $0.shellSearchPath()) }
            }.value
            guard !Task.isCancelled else { return }
            setup = loaded
            unavailable = loaded == nil
            if let loaded { showStatus(loaded.skill) }
        }
        .onDisappear {
            exportHandoff.cancel()
            activeOperation?.cancel()
            activeOperation = nil
        }
    }

    private func overview(_ setup: Setup) -> some View {
        HStack(spacing: 8) {
            switch setup.skill.shared {
            case .current, .linked:
                SetupBadge(title: label("Skill 就绪", "Skill ready"), color: .green)
            case .available:
                SetupBadge(title: label("Skill 未安装", "No Skill installed"))
            case .upgrade, .relink:
                SetupBadge(title: label("Skill 待更新", "Skill update"), color: .orange)
            case .unverifiedLink:
                SetupBadge(title: label("Skill 待核验", "Verify Skill"), color: .orange)
            case .conflict:
                SetupBadge(title: label("Skill 冲突", "Skill conflict"), color: .orange)
            }
            cliBadge(setup.cli.status, english: english, overview: true)
            Spacer()
            if operationInFlight { ProgressView().controlSize(.small) }
            Button {
                perform(.refresh, using: setup.installer)
            } label: {
                Label(label("刷新", "Refresh"), systemImage: "arrow.clockwise")
            }
            .controlSize(.small)
            .disabled(operationInFlight)
            .help(label("重新核验共享 Skill、客户端链接、CLI 和登录 Shell 的 PATH",
                        "Recheck the Skill, client links, CLI and login shell PATH"))
        }
    }

    private func skillSection(_ setup: Setup) -> some View {
        let shared = setup.skill.shared
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Label(label("AI 客户端 Skill", "AI client Skill"), systemImage: "sparkles")
                    .font(.headline)
                Text(verbatim: "~/.agents/skills/equation-lab")
                    .font(.caption.monospaced()).foregroundStyle(.secondary)
                    .textSelection(.enabled)
                Spacer(minLength: 0)
                if shared == .available || shared == .upgrade || shared == .relink {
                    Button(shared == .available ? label("安装共享 Skill", "Install shared Skill")
                                                : label("更新共享 Skill", "Update shared Skill")) {
                        perform(.skill(nil), using: setup.installer)
                    }
                    .controlSize(.small)
                    .buttonStyle(.borderedProminent)
                    .disabled(operationInFlight)
                }
            }
            clientGrid(installer: setup.installer, snapshot: setup.skill)
            if let feedback {
                Text(feedback)
                    .font(.caption)
                    .foregroundStyle(feedbackIsError ? Color.orange : Color.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
            if let guidedClient { clientGuide(guidedClient) }
        }
        .setupSurface()
    }

    private func clientGrid(installer: Installer, snapshot: Installer.StatusSnapshot) -> some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 3), spacing: 8) {
            ForEach(Client.allCases, id: \.self) { client in
                clientButton(client, installer: installer, snapshot: snapshot)
            }
            otherClientsButton(installer)
        }
    }

    private func clientButton(_ client: Client, installer: Installer, snapshot: Installer.StatusSnapshot) -> some View {
        let status = clientStatus(client, snapshot: snapshot)
        let action: String = switch status {
        case .ready: label("就绪 · 查看用法", "Ready · Usage")
        case .notInstalled: client.link == nil ? label("安装 Skill", "Install Skill") : label("安装并链接", "Install & link")
        case .notLinked: label("链接 Skill", "Link Skill")
        case .unverified: label("核验链接", "Verify link")
        case .needsUpdate: label("更新 Skill", "Update Skill")
        case .conflict: label("已有同名项", "Name conflict")
        }
        let symbol: String = switch status {
        case .ready: "checkmark.circle.fill"
        case .notInstalled: "arrow.down"
        case .notLinked: "link"
        case .unverified: "questionmark.circle"
        case .needsUpdate: "arrow.clockwise"
        case .conflict: "exclamationmark.triangle.fill"
        }
        let symbolColor: Color = switch status {
        case .ready: .green
        case .conflict: .orange
        default: .secondary
        }
        return Button {
            if status == .ready {
                showClientGuide(client)
            } else if status == .conflict {
                guidedClient = nil
                show(label("已有同名项，已保留原内容。请先检查共享目录和客户端的 Skill 目录。",
                           "An existing item was preserved. Check the shared and client Skill folders."), error: true)
            } else {
                perform(.skill(client), using: installer)
            }
        } label: {
            HStack(spacing: 8) {
                AIClientBadgeIcon(
                    kind: client.badgeKind,
                    image: client.icon(dark: colorScheme == .dark)
                )
                VStack(alignment: .leading, spacing: 2) {
                    Text(client.name)
                        .font(.callout.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 4) {
                        Image(systemName: symbol).foregroundStyle(symbolColor).accessibilityHidden(true)
                        Text(action).foregroundStyle(status == .conflict ? Color.orange : Color.secondary)
                    }
                    .font(.caption)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
            .padding(.vertical, 5)
        }
        .buttonStyle(WorkbenchButtonStyle(tint: .accentColor, selected: guidedClient == client,
                                          surface: true, horizontalPadding: 8, cornerRadius: WorkbenchMetrics.cardCornerRadius))
        .disabled(operationInFlight)
        .accessibilityLabel(client.name + ", " + action)
        .accessibilityHint(status == .ready ? label("显示用法并提供可复制的指令", "Show usage and a command to copy") : action)
    }

    private func clientStatus(_ client: Client, snapshot: Installer.StatusSnapshot) -> ClientStatus {
        if snapshot.shared == .conflict { return .conflict }
        if let target = client.link {
            switch snapshot.linkStatus(for: target) {
            case .conflict: return .conflict
            case .unverifiedLink: return .unverified
            case .notLinked:
                return snapshot.shared == .available ? .notInstalled : .notLinked
            case .linked: break
            }
        }
        switch snapshot.shared {
        case .current, .linked: return .ready
        case .available: return .notInstalled
        case .relink, .upgrade: return .needsUpdate
        case .unverifiedLink: return .unverified
        case .conflict: return .conflict
        }
    }

    private func clientGuide(_ client: Client) -> some View {
        let instruction: String = switch client {
        case .codex: label("在 Codex 新会话里粘贴指令。", "Paste the command in a new Codex session.")
        case .antigravity: label("打开新会话，或先在 agy 里运行 /skills reload。", "Start a new session or run /skills reload in agy first.")
        case .claude: label("在 Claude Code 新会话里粘贴指令。", "Paste the command in a new Claude Code session.")
        case .dsh: label("在 Harness 新会话里粘贴。使用自定义配置时，在 customSkillDirs 中加入共享目录。", "Paste in a new Harness session. For a custom profile, add the shared folder to customSkillDirs.")
        case .workbuddy: label("在 WorkBuddy 新会话里输入 /equation-lab 或直接提及 equation-lab Skill 即可调用。", "Use /equation-lab or mention the equation-lab Skill in a new WorkBuddy session.")
        }
        let invocation: String = switch client {
        case .codex: "$equation-lab"
        case .claude, .workbuddy: "/equation-lab"
        case .antigravity, .dsh: label("请使用 equation-lab Skill，先说明你能做哪些 Word 公式操作。", "Use the equation-lab Skill and list the Word equation actions you can perform.")
        }
        let guideShape = RoundedRectangle(cornerRadius: WorkbenchMetrics.cornerRadius, style: .continuous)
        return HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 2.5) {
                Text(client.name).font(.system(size: 12.5, weight: .semibold))
                Text(instruction).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 6)
            SetupCopyButton(english: english, title: label("复制指令", "Copy command"), value: invocation)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(WorkbenchSurface.recessedFill(colorScheme), in: guideShape)
        .overlay {
            guideShape.strokeBorder(WorkbenchSurface.hairlineBorder(colorScheme), lineWidth: 0.5)
        }
    }

    private func otherClientsButton(_ installer: Installer) -> some View {
        Button {
            if !showingOtherClients { exportHandoff.cancel() }
            showingOtherClients.toggle()
        } label: {
            HStack(spacing: 8) {
                let badgeShape = RoundedRectangle(cornerRadius: WorkbenchMetrics.cornerRadius, style: .continuous)
                ZStack {
                    badgeShape.fill(Color.primary.opacity(colorScheme == .dark ? 0.09 : 0.055))
                    Image(systemName: "ellipsis")
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundStyle(.secondary)
                }
                .frame(width: 28, height: 28)
                .overlay {
                    badgeShape.strokeBorder(colorScheme == .dark ? Color.white.opacity(0.12) : Color.black.opacity(0.08), lineWidth: 0.5)
                }
                .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(label("其他客户端", "Other clients"))
                        .font(.callout.weight(.semibold))
                        .lineLimit(1)
                    Text(label("连接或导出", "Setup or export"))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
                Image(systemName: "chevron.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
            }
            .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
            .padding(.vertical, 5)
        }
        .buttonStyle(WorkbenchButtonStyle(tint: .pink, surface: true, horizontalPadding: 8, cornerRadius: WorkbenchMetrics.cardCornerRadius))
        .disabled(operationInFlight)
        .popover(isPresented: $showingOtherClients, arrowEdge: .bottom) {
            otherClientsGuide(installer)
        }
    }

    private var connectionPrompt: String {
        label(
            "请读取 ~/.agents/skills/equation-lab/SKILL.md，并在当前客户端加载 equation-lab。若客户端已有共享目录扫描，重新加载 Skill 即可。若它使用独立的 Skill 目录，请查明实际路径，在其中创建名为 equation-lab 的符号链接，指向 ~/.agents/skills/equation-lab。保留已有同名内容并告知我。完成后确认客户端能发现该 Skill。",
            "Read ~/.agents/skills/equation-lab/SKILL.md and load equation-lab in this client. If this client scans the shared Skills folder, reload its Skills list. If it uses a separate directory, find its configured Skills folder and create a symlink named equation-lab there pointing to ~/.agents/skills/equation-lab. Keep any existing item with the same name and report it. Then verify the client discovers the Skill."
        )
    }

    private func otherClientsGuide(_ installer: EquationLabSkillInstallation) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(label("其他客户端", "Other clients")).font(.headline)
            Text(label("先安装共享 Skill，再把下面的说明发给同一台 Mac 上的智能体。", "Install the shared Skill, then send these instructions to an agent on the same Mac."))
                .font(.callout).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Text(verbatim: connectionPrompt)
                .font(.callout)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            HStack {
                Button(label("导出文件夹…", "Export Folder…")) {
                    exportHandoff.trigger(dismissPopover: { showingOtherClients = false }) {
                        exportSkill(installer)
                    }
                }
                .disabled(operationInFlight)
                Spacer(minLength: 8)
                SetupCopyButton(english: english, title: label("复制给智能体", "Copy for Agent"), value: connectionPrompt)
                .buttonStyle(.borderedProminent)
            }
        }
        .padding(16)
        .frame(width: 418)
        .onAppear { exportHandoff.popoverDidAppear() }
        .onDisappear { exportHandoff.popoverDidDisappear() }
    }

    private func showStatus(_ snapshot: Installer.StatusSnapshot) {
        feedback = nil
        switch snapshot.shared {
        case .current, .linked:
            break
        case .unverifiedLink:
            show(label("共享目录使用手工链接。点击「刷新」核验目标。", "Click Refresh to verify the shared Skill’s manual link."))
        case .relink:
            show(label("App 位置已变化。更新共享 Skill 即可恢复连接。", "The app moved. Update the shared Skill to restore its connection."))
        case .upgrade:
            show(label("共享 Skill 有可用更新。", "A shared Skill update is available."))
        case .conflict:
            show(label("共享目录已有同名 Skill。可从「其他客户端」导出此版本。",
                       "The shared folder already contains a Skill with this name. Export this version from Other clients."), error: true)
        case .available:
            break
        }
    }

    private func showClientGuide(_ client: Client) {
        feedback = nil
        guidedClient = client
    }

    @MainActor
    private func perform(_ action: Action, using installer: Installer) {
        guard !operationInFlight else { return }
        operationInFlight = true
        cliError = nil
        if !action.isCLI { guidedClient = nil }
        let lastPath = setup?.path
        activeOperation = Task { @MainActor in
            let (result, next) = await Task.detached(priority: .userInitiated) {
                let result = Result { try action.run(installer) }
                let verify: Bool
                var path = lastPath
                switch action {
                case .refresh:
                    path = installer.shellSearchPath()
                    verify = true
                case .skill, .installCLI: verify = true
                case .export, .removeCLI: verify = false
                }
                return (result, Setup(installer, path: path ?? "", verify: verify))
            }.value
            guard !Task.isCancelled else { return }
            operationInFlight = false
            activeOperation = nil
            setup = next
            if let guidedClient, clientStatus(guidedClient, snapshot: next.skill) != .ready {
                self.guidedClient = nil
            }
            showStatus(next.skill)
            switch result {
            case .success(let destination):
                if let destination {
                    show(label("Skill 文件夹已准备好。", "The Skill folder is ready."))
                    NSWorkspace.shared.activateFileViewerSelecting([destination])
                } else if case .skill(let client) = action {
                    if let client { showClientGuide(client) }
                    else { show(label("选择客户端以链接或查看用法。", "Select a client to link it or see how to use it.")) }
                }
            case .failure(let error):
                if action.isCLI {
                    cliError = error is Installer.Conflict
                        ? label("无法确认链接归属，未更改同名项。", "Could not verify ownership. The existing item was preserved.")
                        : label("请检查启动器的执行权限和 ~/.local/bin 的写入权限。",
                                "Check that the launcher is executable and ~/.local/bin is writable.")
                } else if let conflict = error as? Installer.Conflict {
                    show(label("已保留同名项。\n\(conflict.destination.path)",
                               "The existing item was preserved.\n\(conflict.destination.path)"), error: true)
                } else {
                    show(label("无法设置 Skill，请检查目标目录的写入权限。",
                               "Could not set up the Skill. Check write access to the destination."), error: true)
                }
            }
        }
    }

    @MainActor
    private func exportSkill(_ installer: Installer) {
        guard !operationInFlight else { return }
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        panel.prompt = label("导出", "Export")
        panel.message = label("选择存放 equation-lab Skill 文件夹的位置。", "Choose a destination for the equation-lab Skill folder.")
        panel.begin { result in
            guard result == .OK, let directory = panel.url else { return }
            perform(.export(directory), using: installer)
        }
    }

    private func show(_ message: String, error: Bool = false) {
        feedback = message
        feedbackIsError = error
    }

    private func label(_ zh: String, _ en: String) -> String { english ? en : zh }
}

private extension View {
    func setupSurface() -> some View {
        self.padding(.horizontal, 12)
            .padding(.vertical, 11)
            .frame(maxWidth: .infinity, alignment: .leading)
            .workbenchCard(cornerRadius: WorkbenchMetrics.cardCornerRadius)
    }
}

private struct SetupBadge: View {
    let title: String
    var color: Color = .secondary

    var body: some View {
        HStack(spacing: 5) {
            Circle().fill(color).frame(width: 6, height: 6)
            Text(title).font(.caption.weight(.medium))
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(color.opacity(0.11), in: Capsule())
    }
}

private func cliBadge(_ status: EquationLabSkillInstallation.CliStatus, english: Bool, overview: Bool) -> SetupBadge {
    let prefix = overview ? "CLI " : ""
    switch status {
    case .installed:
        let title = overview ? (english ? "CLI ready" : "CLI 就绪") : (english ? "Connected" : "已接入")
        return SetupBadge(title: title, color: .green)
    case .upgrade:
        return SetupBadge(title: prefix + (english ? "Update needed" : "需更新"), color: .orange)
    case .conflict:
        return SetupBadge(title: prefix + (english ? "Conflict" : "冲突保护"), color: .orange)
    case .missing:
        return SetupBadge(title: prefix + (english ? "Not installed" : "未安装"))
    }
}

private struct CLISetupCard: View {
    let english: Bool
    let cli: EquationLabSkillInstallation.CLIConfiguration
    let busy: Bool
    let error: String?
    let install: () -> Void
    let remove: () -> Void
    @Environment(\.colorScheme) private var colorScheme
    @State private var format = EquationLabSkillInstallation.MCPFormat.json

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 8) {
                Label(english ? "Headless CLI & MCP" : "无头 CLI 与 MCP", systemImage: "terminal")
                    .font(.headline)
                cliBadge(cli.status, english: english, overview: false)
                Spacer(minLength: 0)
                cliActions
            }
            HStack {
                Text(verbatim: "~/.local/bin/equationlab")
                    .font(.callout.monospaced()).foregroundStyle(.secondary)
                    .textSelection(.enabled)
                Spacer()
                SetupCopyButton(english: english, title: english ? "Copy doctor command" : "复制自检命令",
                                value: cli.doctorCommand)
                    .help(cli.doctorCommand)
            }
            if case .conflict = cli.status {
                Text(english ? "The shortcut is protected. These commands use the launcher directly."
                             : "无法确认快捷命令归属，已保留原内容。下方配置直接使用启动器。")
                    .font(.caption).foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            } else if !cli.inPath {
                pathHint
            }
            if let error {
                Text(error).font(.caption).foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Rectangle()
                .fill(WorkbenchSurface.subtleSeparator(colorScheme))
                .frame(height: 0.5)
            mcpConfiguration
        }
        .controlSize(.small)
        .disabled(busy)
        .setupSurface()
    }

    @ViewBuilder
    private var cliActions: some View {
        switch cli.status {
        case .installed, .upgrade:
            Button(english ? "Remove CLI" : "移除 CLI", action: remove)
                .help(english ? "Remove only the shortcut. Keep the Skill." : "仅移除快捷命令，保留共享 Skill。")
            if case .upgrade = cli.status {
                Button(english ? "Update CLI" : "更新 CLI", action: install)
                    .buttonStyle(.borderedProminent)
            }
        case .missing:
            Button(english ? "Install CLI" : "安装 CLI", action: install)
                .buttonStyle(.borderedProminent)
        case .conflict:
            EmptyView()
        }
    }

    private var pathHint: some View {
        HStack(spacing: 8) {
            Text(english ? "Add to PATH" : "加入 PATH")
                .font(.caption.weight(.medium))
            Text(verbatim: EquationLabSkillInstallation.pathExport)
                .font(.caption.monospaced()).textSelection(.enabled)
            Spacer(minLength: 0)
            SetupCopyButton(english: english, title: english ? "Copy" : "复制", value: EquationLabSkillInstallation.pathExport)
        }
        .padding(.horizontal, 9).padding(.vertical, 6)
        .background(WorkbenchSurface.bannerFill(tint: .orange, colorScheme), in: RoundedRectangle(cornerRadius: WorkbenchMetrics.cornerRadius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: WorkbenchMetrics.cornerRadius, style: .continuous)
                .strokeBorder(WorkbenchSurface.bannerBorder(tint: .orange, colorScheme), lineWidth: 0.55)
        }
        .help(english ? "Run in your terminal or add this line to your shell profile."
                      : "在终端执行，或把这一行加入 Shell 配置文件。")
    }

    private var mcpConfiguration: some View {
        let snippet = EquationLabSkillInstallation.mcpSnippet(format, command: cli.command)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 10) {
                Text("MCP").font(.callout.weight(.semibold))
                Picker(english ? "MCP configuration" : "MCP 配置", selection: $format) {
                    Text(english ? "JSON" : "JSON 配置").tag(EquationLabSkillInstallation.MCPFormat.json)
                    Text("Claude Code").tag(EquationLabSkillInstallation.MCPFormat.claude)
                    Text("Codex CLI").tag(EquationLabSkillInstallation.MCPFormat.codex)
                }
                .labelsHidden().pickerStyle(.segmented)
                .frame(maxWidth: 286)
                Spacer(minLength: 0)
                SetupCopyButton(english: english, title: english ? "Copy MCP" : "复制配置", value: snippet)
            }
            Text(verbatim: snippet)
                .font(.system(size: 11, design: .monospaced))
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, minHeight: 42, alignment: .leading)
                .padding(9)
                .background(WorkbenchSurface.recessedFill(colorScheme), in: RoundedRectangle(cornerRadius: WorkbenchMetrics.cornerRadius, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: WorkbenchMetrics.cornerRadius, style: .continuous)
                        .strokeBorder(WorkbenchSurface.hairlineBorder(colorScheme), lineWidth: 0.5)
                }
        }
    }
}

private struct SetupCopyButton: View {
    let english: Bool
    let title: String
    let value: String
    @State private var copied = false

    var body: some View {
        Button {
            NSPasteboard.general.clearContents()
            copied = NSPasteboard.general.setString(value, forType: .string)
        } label: {
            Label(copied ? (english ? "Copied" : "已复制") : title,
                  systemImage: copied ? "checkmark" : "doc.on.doc")
        }
        .fixedSize()
        .controlSize(.small)
        .onChange(of: value) { copied = false }
        .task(id: copied) {
            guard copied else { return }
            try? await Task.sleep(for: .seconds(1.5))
            if !Task.isCancelled { copied = false }
        }
    }
}

private struct AgentPrompts: View {
    let english: Bool

    var body: some View {
        DisclosureGroup {
            VStack(spacing: 8) {
                prompt(english ? "Set equation size and keep lines compact" : "批改论文公式字号并防撑行",
                       english ? "Use Equation Lab to set the equations in this Word paper to the cjk-5 preset and compact inline equations to preserve line spacing. Save a new copy and report the changes."
                               : "请用 Equation Lab 把这份 Word 论文中的公式统一为五号字（cjk-5），压紧行内公式以避免撑高行距，另存为新文档并汇总改动。")
                Divider()
                prompt(english ? "Check all equation numbers and cross-references" : "核对论文所有公式编号与交叉引用",
                       english ? "Use Equation Lab to check all equation numbers and cross-references in this paper. List gaps, duplicates and broken references with their locations. Leave the original unchanged."
                               : "请用 Equation Lab 核对这篇论文的所有公式编号与交叉引用，列出跳号、重复编号和失效引用的位置，不修改原文。")
                Divider()
                prompt(english ? "Convert LaTeX to editable Word equations" : "从 LaTeX 批量生成可编辑 Word 公式文档",
                       english ? "Use Equation Lab to convert these LaTeX expressions in order into editable MathType equations in a new Word document. Flag any expressions that could not be converted."
                               : "请用 Equation Lab 按原有顺序把这批 LaTeX 公式转换成可编辑的 MathType 公式，生成新的 Word 文档，并标出未能转换的公式。")
            }
            .padding(.top, 8)
        } label: {
            Label(english ? "AI prompts" : "常用 AI 提示词", systemImage: "text.bubble")
                .font(.headline)
        }
        .setupSurface()
    }

    private func prompt(_ title: String, _ value: String) -> some View {
        HStack {
            Text(title).font(.callout).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 6)
            SetupCopyButton(english: english, title: english ? "Copy" : "复制", value: value)
                .accessibilityLabel((english ? "Copy " : "复制") + title)
                .help(value)
        }
    }
}
