import SwiftUI
import AppKit

enum WorkbenchArtwork {
    static let header = load("EquationLab-header")
    static let darkHeader = load("EquationLab-header-dark")
    static let word = load("Word")
    static let powerpoint = load("PowerPoint")
    static let office = load("Microsoft365")
    static let codex = load("Codex")
    static let antigravity = load("Antigravity")
    static let claudeCode = load("ClaudeCode")
    static let deepSeekHarness = load("DeepSeekHarness")
    static let deepSeekHarnessDark = load("DeepSeekHarnessDark")
    static let workBuddy = load("WorkBuddy")
    private static func load(_ name: String) -> NSImage? {
        guard let url = Bundle.main.resourceURL?.appendingPathComponent("brand/\(name).png") else { return nil }
        return NSImage(contentsOf: url)
    }
}

enum OfficeHostProduct: String, Equatable {
    case word, powerpoint, office
}

enum OfficeHostConnectionStatus: Equatable {
    case connected, partial, idle
}

struct WorkbenchIdentity: View {
    @Environment(\.colorScheme) private var colorScheme
    var body: some View {
        HStack(spacing: 9) {
            if let image = colorScheme == .dark ? WorkbenchArtwork.darkHeader : WorkbenchArtwork.header {
                Image(nsImage: image).resizable().scaledToFit().frame(width: 47, height: 32).accessibilityHidden(true)
            }
            Text("Equation Lab").font(.system(size: 16, weight: .semibold))
        }.fixedSize().accessibilityElement(children: .combine)
    }
}

struct OfficeProductLabel: View {
    @ObservedObject var bridge: DesktopBridge
    var product: OfficeHostProduct? = nil
    var wordOnly = false
    var showsTitle = true
    var iconSize: CGFloat = 21

    private var resolvedProduct: OfficeHostProduct {
        if let product { return product }
        if wordOnly { return .word }
        let host = bridge.effectiveOfficeHost
        if host == .powerpoint { return .powerpoint }
        if bridge.wordSessionActive || bridge.state.activeHost == "word" ||
            bridge.state.wordWorkspaceConnected || !bridge.state.openWordDocuments.isEmpty {
            return .word
        }
        return .office
    }

    private var iconImage: NSImage? {
        switch resolvedProduct {
        case .word: WorkbenchArtwork.word
        case .powerpoint: WorkbenchArtwork.powerpoint
        case .office: WorkbenchArtwork.office
        }
    }

    private var titleKey: String {
        switch resolvedProduct {
        case .word: "Word 插件"
        case .powerpoint: "PowerPoint 插件"
        case .office: "Office 插件"
        }
    }

    var body: some View {
        HStack(spacing: 7) {
            if let image = iconImage {
                Image(nsImage: image)
                    .resizable()
                    .renderingMode(.original)
                    .scaledToFit()
                    .frame(width: iconSize, height: iconSize)
                    .accessibilityHidden(true)
            } else if resolvedProduct == .powerpoint {
                Image(systemName: "play.rectangle.fill")
                    .foregroundStyle(.orange)
                    .font(.system(size: max(14, iconSize - 4), weight: .semibold))
                    .frame(width: iconSize, height: iconSize)
                    .accessibilityHidden(true)
            } else {
                Image(systemName: "doc.text")
                    .foregroundStyle(.tint)
                    .frame(width: iconSize, height: iconSize)
                    .accessibilityHidden(true)
            }
            if showsTitle { Text(bridge.t(titleKey)) }
        }
    }
}

struct OfficeHostStackState: Equatable {
    let primaryHost: OfficeHostProduct
    let wordStatus: OfficeHostConnectionStatus
    let powerPointStatus: OfficeHostConnectionStatus
    let wordTooltip: String
    let powerPointTooltip: String
    let combinedTooltip: String
    let accessibilityLabel: String

    var secondaryHost: OfficeHostProduct {
        primaryHost == .powerpoint ? .word : .powerpoint
    }

    func status(for host: OfficeHostProduct) -> OfficeHostConnectionStatus {
        host == .powerpoint ? powerPointStatus : wordStatus
    }

    func tooltip(for host: OfficeHostProduct) -> String {
        host == .powerpoint ? powerPointTooltip : wordTooltip
    }
}

struct OfficeHostStackControl: View, Equatable {
    static let controlWidth: CGFloat = 56
    static let controlHeight: CGFloat = 26

    let state: OfficeHostStackState
    let onSelectHost: (OfficeHostProduct) -> Void

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.state == rhs.state
    }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    @State private var isExpanded = false
    @State private var collapseTask: Task<Void, Never>? = nil

    private var expandAnimation: Animation? {
        reduceMotion ? nil : .spring(response: 0.28, dampingFraction: 0.80)
    }

    private func setExpanded(_ expanded: Bool) {
        collapseTask?.cancel()
        collapseTask = nil
        if isExpanded != expanded {
            withAnimation(expandAnimation) {
                isExpanded = expanded
            }
        }
    }

    private func collapseImmediately() {
        collapseTask?.cancel()
        collapseTask = nil
        guard isExpanded else { return }
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) {
            isExpanded = false
        }
    }

    private func handleContainerHover(_ hovering: Bool) {
        if hovering {
            setExpanded(true)
        } else {
            collapseTask?.cancel()
            collapseTask = Task { @MainActor in
                try? await Task.sleep(nanoseconds: 100_000_000)
                guard !Task.isCancelled else { return }
                setExpanded(false)
            }
        }
    }

    @ViewBuilder
    private func hostIcon(_ host: OfficeHostProduct, isPrimary: Bool) -> some View {
        let hostStatus = state.status(for: host)
        let showDot = isExpanded || isPrimary
        ZStack(alignment: .bottomTrailing) {
            Group {
                if let image = (host == .powerpoint ? WorkbenchArtwork.powerpoint : WorkbenchArtwork.word) {
                    Image(nsImage: image)
                        .resizable()
                        .renderingMode(.original)
                        .scaledToFit()
                } else if host == .powerpoint {
                    Image(systemName: "play.rectangle.fill")
                        .foregroundStyle(.orange)
                        .font(.system(size: 14, weight: .semibold))
                } else {
                    Image(systemName: "doc.text")
                        .foregroundStyle(.tint)
                        .font(.system(size: 14, weight: .semibold))
                }
            }
            .frame(width: 19, height: 19)
            .shadow(color: (!isExpanded && isPrimary) ? Color.black.opacity(colorScheme == .dark ? 0.35 : 0.14) : .clear,
                    radius: 2, x: 0, y: 1)

            if showDot && hostStatus != .idle {
                Circle()
                    .fill(hostStatus == .connected ? Color.green : Color.orange)
                    .frame(width: 5.5, height: 5.5)
                    .overlay {
                        Circle()
                            .strokeBorder(colorScheme == .dark ? Color.black.opacity(0.65) : Color.white.opacity(0.95), lineWidth: 1)
                    }
                    .offset(x: 1, y: 1)
                    .accessibilityHidden(true)
            }
        }
        .frame(width: 22, height: 22)
        .scaleEffect(isExpanded ? 1.0 : (isPrimary ? 1.0 : 0.82))
        .rotationEffect(.degrees(isExpanded ? 0 : (isPrimary ? 0 : 7)))
        .opacity(isExpanded ? 1.0 : (isPrimary ? 1.0 : 0.84))
        .offset(x: isExpanded ? (isPrimary ? -13 : 13) : (isPrimary ? -4 : 5),
                y: isExpanded ? 0 : (isPrimary ? 0 : -1))
        .zIndex(isPrimary ? 2 : 1)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: WorkbenchMetrics.cornerRadius, style: .continuous)
        Button {
            collapseImmediately()
            onSelectHost(state.primaryHost)
        } label: {
            ZStack {
                shape
                    .fill(Color.primary.opacity(isExpanded ? (colorScheme == .dark ? 0.14 : 0.08) : 0))
                    .overlay {
                        shape.strokeBorder(Color.primary.opacity(isExpanded ? 0.12 : 0), lineWidth: 0.5)
                    }
                    .scaleEffect(x: isExpanded ? 1.0 : 0.72, y: 1.0)
                    .allowsHitTesting(false)
                hostIcon(state.secondaryHost, isPrimary: false)
                hostIcon(state.primaryHost, isPrimary: true)
            }
            .frame(width: Self.controlWidth, height: Self.controlHeight)
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .onHover(perform: handleContainerHover)
        .help(state.combinedTooltip)
        .accessibilityLabel(state.accessibilityLabel)
        .onDisappear {
            collapseTask?.cancel()
            collapseTask = nil
        }
        .animation(expandAnimation, value: isExpanded)
        .animation(expandAnimation, value: state.primaryHost)
    }
}

struct InterfaceLanguageMenu: View {
    @ObservedObject var bridge: DesktopBridge
    var body: some View {
        Menu {
            Picker(bridge.t("界面语言"), selection: $bridge.language) {
                Text(bridge.t("跟随系统")).tag(InterfaceLanguage.system)
                Text("简体中文").tag(InterfaceLanguage.simplifiedChinese)
                Text("English").tag(InterfaceLanguage.english)
            }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "globe.asia.australia.fill")
                    .symbolRenderingMode(.palette)
                    .foregroundStyle(.green, .blue)
                    .font(.system(size: 14))
                    .accessibilityHidden(true)
                Text(bridge.language.shortLabel)
                    .font(.system(size: 12, weight: .medium))
                    .lineLimit(1)
            }
            .fixedSize(horizontal: true, vertical: false)
        }
        .menuStyle(.borderlessButton)
        .modifier(WorkbenchMenuSurface()).fixedSize()
        .help(bridge.t("界面语言"))
        .accessibilityLabel(bridge.t("界面语言"))
    }
}

struct InterfaceAppearanceMenu: View {
    @ObservedObject var appearanceState: InterfaceAppearanceState
    let language: InterfaceLanguage

    private var current: InterfaceAppearance { appearanceState.selection }

    private var iconTint: Color {
        switch current {
        case .system: .secondary
        case .light: .orange
        case .dark: .indigo
        }
    }

    private var tooltipText: String {
        let mode = language.text(current.titleKey)
        return language.usesEnglish ? "Appearance: \(mode)" : "外观：\(mode)"
    }

    var body: some View {
        Menu {
            appearanceButton(.system)
            appearanceButton(.light)
            appearanceButton(.dark)
        } label: {
            Image(systemName: current.iconName)
                .font(.system(size: 13.5, weight: .medium))
                .foregroundStyle(iconTint)
                .frame(width: 18, height: 18)
        }
        .menuStyle(.borderlessButton)
        .modifier(WorkbenchMenuSurface())
        .fixedSize()
        .help(tooltipText)
        .accessibilityLabel(language.text("外观"))
        .accessibilityValue(language.text(current.titleKey))
    }

    @ViewBuilder
    private func appearanceButton(_ option: InterfaceAppearance) -> some View {
        Button {
            appearanceState.selection = option
        } label: {
            if current == option {
                Label(language.text(option.titleKey), systemImage: "checkmark")
            } else {
                Text(language.text(option.titleKey))
            }
        }
    }
}
