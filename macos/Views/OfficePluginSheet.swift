import AppKit
import SwiftUI

struct OfficePluginSheet: View {
    @ObservedObject var bridge: DesktopBridge
    let showsSkillFirst: Bool
    var preferredHost: OfficeHostProduct? = nil
    @Environment(\.dismiss) private var dismiss
    @State private var showingPowerPointInstallConfirm = false

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            HStack {
                sheetHeader
                Spacer()
                Button(bridge.t("完成")) { dismiss() }.keyboardShortcut(.cancelAction)
            }
            ScrollView { pluginContent.padding(.trailing, 6) }
                .frame(maxHeight: 520)
            if bridge.installationRunning { ProgressView(bridge.t("正在处理插件…")).controlSize(.small) }
        }
        .padding(26).frame(width: 620)
        .task {
            try? await Task.sleep(nanoseconds: 260_000_000)
            guard !Task.isCancelled else { return }
            bridge.verifyWordPlugin()
            bridge.verifyPowerPointPlugin()
        }
        .alert(bridge.t("Office 插件"), isPresented: Binding(get: { !bridge.installationMessage.isEmpty }, set: { if !$0 { bridge.installationMessage = "" } })) {
            Button(bridge.t("好"), role: .cancel) { bridge.installationMessage = "" }
        } message: { Text(bridge.t(bridge.installationMessage)) }
        .alert(
            skillText("安装 PowerPoint 插件前请确认", "Confirm PowerPoint Add-in Installation"),
            isPresented: $showingPowerPointInstallConfirm
        ) {
            Button(bridge.t("取消"), role: .cancel) {}
            Button(skillText("了解风险，继续安装", "Continue Installation")) {
                bridge.installPowerPointPlugin()
            }
        } message: {
            Text(skillText(
                "PowerPoint 插件属于可选扩展，默认不推荐非必要用户安装。\n\n• 将在当前用户的 PowerPoint 启动文件夹写入加载项（EquationLabPowerPoint.ppam）和桥接组件（EquationLabPptBridge.bundle）。\n• 如需从顶栏新建公式，将请求一次 macOS 管理员授权（触控 ID 或密码），向系统目录写入注册表文件：/Library/Application Support/Microsoft/Registries/com.microsoft.PowerPoint/EquationLab.reg。\n• 风险提示：会注册 Equation.DSMT4 处理器，可能与本机已装的 MathType / MathCapture 插件存在冲突；若跳过管理员授权，不会修改系统目录，仅支持双击编辑已有公式。\n• 不需要时可随时点击“移除…”一并清理。",
                "The PowerPoint add-in is optional and not recommended by default.\n\n• Installs the add-in (EquationLabPowerPoint.ppam) and bridge bundle (EquationLabPptBridge.bundle) in your user PowerPoint Startup folder.\n• Creating new equations also requests one-time macOS administrator authorization (Touch ID or password) to write /Library/Application Support/Microsoft/Registries/com.microsoft.PowerPoint/EquationLab.reg.\n• Risk notice: Registers the Equation.DSMT4 equation handler, which may conflict with an existing MathType or MathCapture add-in. Declining administrator authorization leaves system files untouched (double-click editing only).\n• You can remove everything anytime with “Remove…”."
            ))
        }
    }

    private var pluginContent: some View {
        let showPowerPointFirst = !showsSkillFirst &&
            preferredHost == .powerpoint &&
            (bridge.powerPointPluginConnected || bridge.state.powerPointWorkspaceConnected ||
             (bridge.wordSessionActive && bridge.activeNativeHost == "powerpoint"))
        return VStack(alignment: .leading, spacing: 16) {
            if showsSkillFirst { SkillInstallationCard(english: bridge.language.usesEnglish) }
            if showPowerPointFirst {
                powerPointInstallation
                wordInstallation
            } else {
                wordInstallation
                powerPointInstallation
            }
            if !showsSkillFirst { SkillInstallationCard(english: bridge.language.usesEnglish) }
        }
    }

    private var powerPointInstallation: some View {
        GroupBox {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 8) {
                    OfficeProductLabel(bridge: bridge, product: .powerpoint).font(.headline)
                    Text(skillText("可选 · 非默认推荐", "Optional"))
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(Capsule().fill(.quaternary))
                }
                if bridge.powerPointApplicationPath.isEmpty {
                    Text(bridge.t("没有找到桌面版 Microsoft PowerPoint。请安装 PowerPoint，或选择它的实际位置。"))
                        .foregroundStyle(.secondary)
                } else {
                    Text("Microsoft PowerPoint \(bridge.powerPointApplicationVersion)")
                    Text(bridge.powerPointApplicationPath).font(.caption).foregroundStyle(.secondary)
                        .textSelection(.enabled)
                }
                Text(skillText("在幻灯片中插入原生 MathType 公式、双击原地编辑，支持深色背景透明排版。",
                               "Insert native MathType equations into slides and double-click to edit in place with transparent backgrounds."))
                    .fixedSize(horizontal: false, vertical: true)
                Text(bridge.t(bridge.nativePowerPointStatus)).font(.callout).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                VStack(alignment: .leading, spacing: 4) {
                    Text(skillText("权限与风险说明（默认不推荐安装）", "Permissions & Risks (Not Recommended by Default)"))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.orange)
                    Text(skillText(
                        "• 需要写入用户 PowerPoint 启动目录；若启用顶栏新建公式，还需一次管理员授权（Touch ID / 密码）向 /Library/Application Support/Microsoft/Registries/com.microsoft.PowerPoint/ 写入 EquationLab.reg。\n• 会注册 Equation.DSMT4 处理器，可能与已安装的 MathType / MathCapture 存在冲突；跳过管理员授权则仅启用双击编辑，不修改系统目录。\n• 随时可点击“移除…”一并清理用户组件与系统注册表文件。",
                        "• Writes add-in files to your user PowerPoint Startup folder. Enabling new equation insertion also requires one-time administrator authorization to write EquationLab.reg to /Library/Application Support/Microsoft/Registries/com.microsoft.PowerPoint/.\n• Registers Equation.DSMT4, which may conflict with an existing MathType / MathCapture add-in. Declining admin authorization keeps double-click editing without modifying system files.\n• Use “Remove…” anytime to uninstall both user files and EquationLab.reg."
                    ))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(Color.orange.opacity(0.08))
                        .overlay {
                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                .strokeBorder(Color.orange.opacity(0.22), lineWidth: 0.75)
                        }
                )
                HStack {
                    Button(skillText("安装 / 更新 PowerPoint 插件…", "Install / Update PowerPoint add-in…")) {
                        showingPowerPointInstallConfirm = true
                    }
                    .buttonStyle(.bordered)
                    Button(bridge.t("检查连接")) { bridge.verifyPowerPointPlugin(showResult: true) }
                    Button(bridge.t("移除…")) { bridge.uninstallPowerPointPlugin() }
                }
                .disabled(bridge.installationRunning || bridge.powerPointPluginChecking)
                if bridge.wordOfficeAccessRequired {
                    Button(skillText("允许访问 Office 文件夹…", "Allow access to Office folder…")) { bridge.chooseWordOfficeDirectory() }
                        .disabled(bridge.installationRunning || bridge.powerPointPluginChecking)
                }
                HStack {
                    Button(skillText("选择 PowerPoint 应用…", "Choose PowerPoint…")) { bridge.choosePowerPointApplication() }
                }
                .controlSize(.small)
                .disabled(bridge.installationRunning || bridge.powerPointPluginChecking)
                Text(skillText("保存演示文稿并退出 PowerPoint 后安装。重新打开 PowerPoint 即可使用 Equation Lab 顶栏。",
                               "Save your presentations and quit PowerPoint before installing. Reopen PowerPoint to use the Equation Lab ribbon."))
                    .font(.caption).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }.frame(maxWidth: .infinity, alignment: .leading).padding(10)
        }
    }

    private var wordInstallation: some View {
        GroupBox {
            VStack(alignment: .leading, spacing: 12) {
                OfficeProductLabel(bridge: bridge, product: .word).font(.headline)
                if bridge.wordApplicationPath.isEmpty {
                    Text(bridge.t("没有找到桌面版 Microsoft Word。请安装 Word，或选择它的实际位置。"))
                        .foregroundStyle(.secondary)
                } else {
                    Text("Microsoft Word \(bridge.wordApplicationVersion)")
                    Text(bridge.wordApplicationPath).font(.caption).foregroundStyle(.secondary)
                        .textSelection(.enabled)
                }
                Text(bridge.t("固定顶栏、公式插入与双击编辑、编号和引用。按照窗口提示完成安装即可。"))
                    .fixedSize(horizontal: false, vertical: true)
                if bridge.wordPluginSetupPending {
                    Text(bridge.t("App 已安装，Word 插件尚未配置。按提示允许访问 Word 文件夹后，点击安装插件。"))
                        .font(.callout)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Text(bridge.t(bridge.nativeWordStatus)).font(.callout).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                HStack {
                    Button(bridge.wordPluginInstallationPending ? (bridge.language.usesEnglish ? "Continue Word plugin setup…" : "继续安装 / 更新 Word 插件…") : bridge.t("安装 / 更新 Word 插件…")) { bridge.installWordPlugin() }
                        .buttonStyle(.borderedProminent)
                    Button(bridge.t("检查连接")) { bridge.verifyWordPlugin(showResult: true) }
                    Button(bridge.t("移除…")) { bridge.uninstallWordPlugin() }
                }
                .disabled(bridge.installationRunning)
                if bridge.wordOfficeAccessRequired {
                    Button(bridge.t("允许访问 Word 文件夹…")) { bridge.chooseWordOfficeDirectory() }
                        .disabled(bridge.installationRunning)
                }
                HStack {
                    Button(skillText("复制连接诊断", "Copy connection diagnostics")) { bridge.copyWordConnectionDiagnostics() }
                        .disabled(bridge.copyingWordDiagnostics)
                        .help(skillText("仅复制版本与连接状态。", "Copies only versions and connection status."))
                    Button(bridge.t("选择 Word 应用…")) { bridge.chooseWordApplication() }
                }
                .controlSize(.small)
                .disabled(bridge.installationRunning)
                Text(skillText("保存文档并退出 Word 后安装。重新打开 Word，即可使用 Equation Lab 顶栏。",
                               "Save your documents and quit Word before installing. Reopen Word to use the Equation Lab ribbon."))
                    .font(.caption).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }.frame(maxWidth: .infinity, alignment: .leading).padding(10)
        }
    }

    @ViewBuilder
    private var sheetHeader: some View {
        HStack(spacing: 8) {
            if showsSkillFirst {
                Image(systemName: "sparkles")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(.purple)
                    .accessibilityHidden(true)
                Text(skillText("AI Skill 与 Office 插件", "AI Skill & Office Plugins"))
            } else {
                HStack(spacing: 4) {
                    if let wordImage = WorkbenchArtwork.word {
                        Image(nsImage: wordImage)
                            .resizable()
                            .renderingMode(.original)
                            .scaledToFit()
                            .frame(width: 21, height: 21)
                    } else {
                        Image(systemName: "doc.text")
                            .foregroundStyle(.tint)
                            .font(.system(size: 16, weight: .semibold))
                            .frame(width: 21, height: 21)
                    }
                    if let pptImage = WorkbenchArtwork.powerpoint {
                        Image(nsImage: pptImage)
                            .resizable()
                            .renderingMode(.original)
                            .scaledToFit()
                            .frame(width: 21, height: 21)
                    } else {
                        Image(systemName: "play.rectangle.fill")
                            .foregroundStyle(.orange)
                            .font(.system(size: 16, weight: .semibold))
                            .frame(width: 21, height: 21)
                    }
                }
                .accessibilityHidden(true)
                Text(skillText("Office 插件", "Office Plugins"))
            }
        }
        .font(.title2.bold())
    }

    private func skillText(_ chinese: String, _ english: String) -> String {
        bridge.language.usesEnglish ? english : chinese
    }
}
