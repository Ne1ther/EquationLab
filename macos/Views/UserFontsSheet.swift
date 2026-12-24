import AppKit
import SwiftUI

struct UserFontsStatus: Decodable, Equatable {
    struct Groups: Decodable, Equatable {
        let windowsSymbol, mtExtra, euclid: Bool
    }
    enum Badge: Equatable {
        case empty, disabled, enabled(Int)
    }

    let enabled, active: Bool
    let forcedDisabled: Bool?
    let dir: String
    let fileCount: Int
    let detectedGroups: Groups
    let detectedFamilies: [String]

    static func decode(_ result: [String: Any]) -> Self? {
        let payload = result["status"] as? [String: Any] ?? result
        guard let data = try? JSONSerialization.data(withJSONObject: payload) else { return nil }
        return try? JSONDecoder().decode(Self.self, from: data)
    }

    var pickerFamilies: [String] { enabled && active ? detectedFamilies : [] }

    var badge: Badge {
        guard fileCount > 0 else { return .empty }
        guard enabled else { return .disabled }
        guard active else { return .empty }
        // The Euclid faces and styles are a single set in the inspector.
        let groups = [detectedGroups.windowsSymbol, detectedGroups.mtExtra, detectedGroups.euclid]
        let others = Set(detectedFamilies.map { $0.lowercased() }).filter {
            $0 != "symbol" && $0 != "mt extra" && $0 != "euclid" && !$0.hasPrefix("euclid ")
        }
        return .enabled(max(1, groups.filter { $0 }.count + others.count))
    }
}

struct UserFontsButton: View {
    let bridge: DesktopBridge
    @ObservedObject var store: RenderStore<UserFontsStatus?>
    let language: InterfaceLanguage
    @State private var showSheet = false

    var body: some View {
        Button { showSheet = true } label: {
            HStack(spacing: 6) {
                Text(language.text("本地自备字体"))
                    .font(.system(size: 12, weight: .medium))
                Spacer(minLength: 4)
                if let badge = store.snapshot?.badge {
                    if badge != .empty {
                        Circle()
                            .fill(badge == .disabled ? Color.secondary : Color.green)
                            .frame(width: 6, height: 6)
                            .accessibilityHidden(true)
                    }
                    Text(language.userFontsBadge(badge))
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.tertiary)
            }
            .lineLimit(1)
            .contentShape(Rectangle())
        }
        .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 8))
        .sheet(isPresented: $showSheet) {
            UserFontsSheet(bridge: bridge, store: store, language: language)
        }
    }
}

struct UserFontsSheet: View {
    let bridge: DesktopBridge
    @ObservedObject var store: RenderStore<UserFontsStatus?>
    let language: InterfaceLanguage
    @Environment(\.dismiss) private var dismiss
    @State private var confirmingClear = false
    @State private var pending = false
    @State private var notice: String?

    private func t(_ key: String) -> String { language.text(key) }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 5) {
                Text(t("本地自备字体")).font(.title2.weight(.semibold))
                Text(t("仅在本应用内进程隔离加载，不安装到 macOS 系统字体册，零冲突"))
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.9)
            }

            if let status = store.snapshot {
                VStack(alignment: .leading, spacing: 12) {
                    Toggle(t("启用本地自备字体"), isOn: Binding(
                        get: { status.enabled },
                        set: { submit("userFontsSetEnabled", ["enabled": $0]) }
                    ))
                    .toggleStyle(.switch)
                    .disabled(status.forcedDisabled == true)
                    if status.forcedDisabled == true {
                        Text(t("当前环境已强制停用本地自备字体。")).font(.caption).foregroundStyle(.secondary)
                    }
                    detectionCard(status)
                    actions(status)
                }
                .disabled(pending)
            }
            if let notice {
                Text(notice).font(.callout).foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }

            GroupBox {
                VStack(alignment: .leading, spacing: 8) {
                    Text(t("Equation Lab 不内置也不分发任何商业字体（如 Windows Symbol、MT Extra、Euclid）。"))
                        .fontWeight(.medium)
                    ForEach(Array(language.userFontGuide.enumerated()), id: \.offset) { index, step in
                        HStack(alignment: .firstTextBaseline, spacing: 7) {
                            Text("\(index + 1).").monospacedDigit().foregroundStyle(.secondary)
                            Text(step).textSelection(.enabled)
                        }
                    }
                }
                .font(.callout)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(6)
            }

            HStack {
                if pending { ProgressView().controlSize(.small) }
                Spacer()
                Button(t("完成")) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                    .disabled(pending)
            }
        }
        .padding(20)
        .frame(width: 456)
        .interactiveDismissDisabled(pending)
        .onAppear { submit("userFontsStatus") }
        .alert(t("清空本地自备字体？"), isPresented: $confirmingClear) {
            Button(t("清空"), role: .destructive) { submit("userFontsClear") }
            Button(t("取消"), role: .cancel) {}
        } message: {
            Text(t("仅删除 UserFonts 文件夹中的字体副本，保留原文件和其他文件。"))
        }
    }

    private func detectionCard(_ status: UserFontsStatus) -> some View {
        GroupBox {
            VStack(alignment: .leading, spacing: 8) {
                detectionRow("Symbol (Windows)", ready: status.detectedGroups.windowsSymbol)
                detectionRow("MT Extra", ready: status.detectedGroups.mtExtra)
                detectionRow(t("Euclid 系列"), ready: status.detectedGroups.euclid)
                Divider()
                Text(language.userFontFileCount(status.fileCount))
                    .font(.callout.monospacedDigit()).foregroundStyle(.secondary)
            }
            .padding(6)
        }
    }

    private func detectionRow(_ name: String, ready: Bool) -> some View {
        HStack(spacing: 6) {
            Text(name)
            Spacer()
            Image(systemName: ready ? "checkmark.circle.fill" : "circle.fill")
                .font(.system(size: ready ? 13 : 6))
                .foregroundStyle(ready ? Color.green : Color.secondary)
                .frame(width: 14)
                .accessibilityHidden(true)
            Text(t(ready ? "已就绪" : "未导入"))
                .font(.callout).foregroundStyle(.secondary)
        }
    }

    private func actions(_ status: UserFontsStatus) -> some View {
        HStack(spacing: 8) {
            Button(t("导入字体文件…")) {
                bridge.chooseUserFontFiles { paths in
                    if !paths.isEmpty { submit("userFontsImport", ["paths": paths]) }
                }
            }
            .buttonStyle(.borderedProminent)
            Button(t("在访达中打开")) { openFolder(status.dir) }
            Spacer(minLength: 0)
            Button(t("清空…"), role: .destructive) { confirmingClear = true }
                .disabled(status.fileCount == 0)
        }
    }

    private func submit(_ name: String, _ payload: [String: Any] = [:]) {
        guard !pending else { return }
        pending = true
        notice = nil
        bridge.userFontsAction(name, payload) { message in
            pending = false
            notice = message
        }
    }

    private func openFolder(_ path: String) {
        let folder = URL(fileURLWithPath: path, isDirectory: true)
        let manager = FileManager.default
        do {
            try manager.createDirectory(at: folder, withIntermediateDirectories: true)
            guard try manager.attributesOfItem(atPath: path)[.type] as? FileAttributeType == .typeDirectory,
                  NSWorkspace.shared.open(folder) else { throw CocoaError(.fileReadUnknown) }
            notice = nil
        } catch {
            notice = t("无法打开本地自备字体目录。")
        }
    }
}
