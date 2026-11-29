import AppKit
import SwiftUI

struct AppUpdateSheet: View {
    @ObservedObject var updater: AppUpdater
    @ObservedObject var bridge: DesktopBridge
    @Environment(\.dismiss) private var dismiss
    @State private var wordRunning = AppUpdater.isWordRunning
    private var installBlocker: AppUpdater.InstallBlocker? {
        guard updater.phase == .ready else { return nil }
        return updater.installBlocker(bridge: bridge, wordRunning: wordRunning)
    }
    private var title: String {
        switch updater.phase {
        case .checking: "正在检查更新…"
        case .current: "已经是最新版本"
        case .available: "有新版本可以用了"
        case .downloading: "正在下载更新…"
        case .verifying: "正在校验安装包…"
        case .ready: "更新已准备好"
        case .installing: "正在准备安装…"
        case .failed: "更新暂未完成"
        case .idle: "Equation Lab 更新"
        }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            HStack(spacing: 16) {
                Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 64, height: 64)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 6) {
                    Text(bridge.t(title)).font(.title2.bold())
                    HStack(spacing: 8) {
                        Text("\(updater.currentVersion) (\(updater.currentBuild))").foregroundStyle(.secondary)
                        if let update = updater.manifest {
                            Image(systemName: "arrow.right").foregroundStyle(.tertiary)
                            Text("\(update.version) (\(update.build))").foregroundStyle(.blue)
                        }
                    }.font(.system(.callout, design: .rounded)).monospacedDigit()
                }
                Spacer()
            }
            if let update = updater.manifest {
                ScrollView {
                    Text(bridge.language.usesEnglish ? update.notesEN : update.notesZH)
                        .textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                }.frame(maxHeight: 140)
                if updater.phase == .downloading, let progress = updater.downloadProgress {
                    let byteFormat = ByteCountFormatStyle(style: .file, spellsOutZero: false).locale(bridge.language.locale)
                    let percent = Int(progress.fraction * 100)
                    let sizes = "\(progress.receivedBytes.formatted(byteFormat)) / \(progress.totalBytes.formatted(byteFormat))"
                    VStack(alignment: .leading, spacing: 6) {
                        ProgressView(value: progress.fraction)
                            .accessibilityLabel(bridge.t("下载进度"))
                        Text("\(percent)% · \(sizes)")
                            .font(.caption).foregroundStyle(.secondary).monospacedDigit()
                    }
                } else if updater.working { ProgressView().controlSize(.small) }
                if let blocker = installBlocker ?? updater.blockedInstallation {
                    Label(bridge.t(blocker.rawValue), systemImage: "exclamationmark.circle")
                        .font(.callout).foregroundStyle(.orange)
                } else {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(bridge.t("安装前请保存公式并完全退出 Word。更新会同时维护 Word 插件，已有文档和收藏会保留。"))
                        if updater.phase == .ready {
                            Text(bridge.t("安装时可能需要管理员验证。"))
                        }
                    }.font(.callout).foregroundStyle(.secondary)
                }
            } else if updater.phase == .checking { ProgressView().controlSize(.small) }
            if let failure = updater.failure {
                Label(failure.message(in: bridge.language), systemImage: "exclamationmark.circle")
                    .font(.callout).foregroundStyle(.orange).textSelection(.enabled)
            }
            Divider()
            VStack(alignment: .leading, spacing: 10) {
                Toggle(bridge.t("自动检查更新（每天一次）"), isOn: $updater.automaticChecks)
                    .onChange(of: updater.automaticChecks) { _, enabled in if enabled { updater.checkAutomaticallyIfDue() } }
                Toggle(bridge.t("发现新版时自动下载安装包"), isOn: $updater.automaticDownloads)
                    .onChange(of: updater.automaticDownloads) { _, enabled in if enabled && updater.phase == .available { updater.download() } }
                Text(bridge.t("只向 GitHub 请求版本和安装包，不发送公式或文档。下载后仍由你决定何时安装。"))
                    .font(.caption).foregroundStyle(.secondary)
                if let date = updater.lastChecked {
                    Text(bridge.t("上次检查：") + date.formatted(date: .abbreviated, time: .shortened))
                        .font(.caption).foregroundStyle(.secondary)
                }
            }.toggleStyle(.checkbox)
            HStack {
                Link(bridge.t(updater.phase == .failed ? "在 GitHub 手动下载" : "GitHub 发布说明"), destination: updater.releaseURL)
                Spacer()
                Button(bridge.t("关闭")) { dismiss() }.keyboardShortcut(.cancelAction)
                    .disabled(updater.phase == .installing)
                if updater.working {
                    if updater.phase != .installing {
                        Button(bridge.t("取消")) { updater.cancel() }
                    }
                } else if updater.phase == .ready {
                    Button(bridge.t("关闭 App 并更新")) { updater.install(bridge: bridge) }
                        .buttonStyle(.borderedProminent)
                        .disabled(installBlocker != nil)
                } else if updater.phase == .failed {
                    Button(bridge.t("重试")) { updater.retry(bridge: bridge) }
                        .buttonStyle(.borderedProminent)
                } else if updater.manifest != nil {
                    Button(bridge.t("下载更新")) { updater.download() }.buttonStyle(.borderedProminent)
                } else {
                    Button(bridge.t("检查更新")) { updater.check() }.buttonStyle(.borderedProminent)
                }
            }
        }
        .padding(26).frame(width: 510)
        .onChange(of: installBlocker) { _, blocker in
            if blocker == nil { updater.clearInstallationBlocker() }
        }
        .onAppear { wordRunning = AppUpdater.isWordRunning }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.didLaunchApplicationNotification)) { _ in
            wordRunning = AppUpdater.isWordRunning
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.didTerminateApplicationNotification)) { _ in
            wordRunning = AppUpdater.isWordRunning
        }
    }
}
