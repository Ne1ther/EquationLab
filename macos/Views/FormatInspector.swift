import SwiftUI
import CoreText

enum DocumentToolAvailability: Equatable {
    case ready, noDocument, contextMissing, loading, loadFailed, disconnected, unconfirmedSave, staleNumbers, busy

    init(state: WorkbenchState) {
        if state.wordOutcomeUnknown { self = .unconfirmedSave }
        else if state.wordDocumentUnavailable { self = .disconnected }
        else if state.wordDocumentLoading || state.wordDocumentRebinding || (state.documentPath.isEmpty && state.wordDocumentReadState == .loading) { self = .loading }
        else if state.busy { self = .busy }
        else if state.wordDocumentContextMissing { self = .contextMissing }
        else if state.wordDocumentLoadFailed || (state.documentPath.isEmpty && state.wordDocumentReadState == .failed) { self = .loadFailed }
        else if state.documentPath.isEmpty { self = .noDocument }
        else if state.hasStaleNumbers { self = .staleNumbers }
        else { self = .ready }
    }

    var refreshAction: String? {
        switch self {
        case .contextMissing: "nativeRebindWordDocument"
        case .loadFailed: "nativeRetryWordDocumentRead"
        case .staleNumbers: "nativeRefreshWordWorkspace"
        default: nil
        }
    }

    func message(english: Bool) -> String? {
        let text: (zh: String, en: String)
        switch self {
        case .ready: return nil
        case .noDocument: text = ("在 Word 中打开文档或打开 DOCX 副本后可用。", "Open a Word document or a DOCX copy to use these tools.")
        case .contextMissing: text = ("尚未读取此公式所属文档；点击重新读取可补齐文档列表并保留当前草稿。", "This equation is in single-equation mode. Read its Word document to load the list while keeping your draft.")
        case .loading: text = ("正在载入完整文档…", "Loading the full document…")
        case .loadFailed: text = ("完整文档载入失败，可重试。", "The document did not finish loading. Try again.")
        case .disconnected: text = ("Word 文档连接已结束，请重新打开文档。", "The Word connection ended. Reopen the document.")
        case .unconfirmedSave: text = ("请先确认上次 Word 保存结果。", "Confirm the previous Word save in Word first.")
        case .staleNumbers: text = ("Word 中的编号已更新，请先刷新文档快照。", "Numbers changed in Word. Refresh the document snapshot first.")
        case .busy: text = ("正在处理当前操作…", "Finishing the current operation…")
        }
        return english ? text.en : text.zh
    }
}

struct SceneSizeFieldTarget: Equatable {
    let fieldID: String
    let value: String
    let unit: String
}

struct SceneSizeBridgeAction: Equatable {
    let action: String
    let id: String
    let value: String
}

enum SceneSizePreset: String, CaseIterable, Identifiable {
    case standardPaper
    case compactChinese
    case ieeeTwoColumn
    case presentationSlide

    var id: String { rawValue }

    var fullPointSize: Double {
        switch self {
        case .standardPaper: 12
        case .compactChinese: 10.5
        case .ieeeTwoColumn: 10
        case .presentationSlide: 20
        }
    }

    var fullSizeValue: String {
        switch self {
        case .standardPaper: "12"
        case .compactChinese: "10.5"
        case .ieeeTwoColumn: "10"
        case .presentationSlide: "20"
        }
    }

    var fullSizeDisplay: String {
        "\(fullSizeValue) pt"
    }

    var iconKind: WorkbenchIconKind {
        switch self {
        case .standardPaper: .presetPaper
        case .compactChinese: .presetCompactPaper
        case .ieeeTwoColumn: .presetTwoColumn
        case .presentationSlide: .presetSlide
        }
    }

    var titleKey: String {
        switch self {
        case .standardPaper: "国标论文"
        case .compactChinese: "中文五号"
        case .ieeeTwoColumn: "IEEE 双栏"
        case .presentationSlide: "PPT 演示"
        }
    }

    func title(english: Bool) -> String {
        switch self {
        case .standardPaper: english ? "Standard Paper" : "国标论文"
        case .compactChinese: english ? "Compact 10.5" : "中文五号"
        case .ieeeTwoColumn: english ? "IEEE Two-Col" : "IEEE 双栏"
        case .presentationSlide: english ? "Slide 20 pt" : "PPT 演示"
        }
    }

    func menuTitle(language: InterfaceLanguage) -> String {
        let name = language.text(titleKey)
        return name.contains(fullSizeDisplay) ? name : name + " · " + fullSizeDisplay
    }

    var targetFields: [SceneSizeFieldTarget] {
        [
            SceneSizeFieldTarget(fieldID: "sizes-0", value: fullSizeValue, unit: "pt"),
            SceneSizeFieldTarget(fieldID: "sizes-1", value: "58", unit: "%"),
            SceneSizeFieldTarget(fieldID: "sizes-2", value: "42", unit: "%"),
            SceneSizeFieldTarget(fieldID: "sizes-3", value: "150", unit: "%"),
            SceneSizeFieldTarget(fieldID: "sizes-4", value: "100", unit: "%")
        ]
    }

    static func currentFullPointSize(in sizes: [EditorField]) -> Double? {
        guard let full = sizes.first(where: { $0.id == "sizes-0" }) ?? sizes.first else { return nil }
        let trimmed = full.value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let value = Double(trimmed), value.isFinite, value > 0 else { return nil }
        return value
    }

    static func matching(sizes: [EditorField], activeCustomPreset: UserPresetReference? = nil, matchesMathTypeFactory: Bool = false) -> SceneSizePreset? {
        guard !matchesMathTypeFactory, activeCustomPreset?.kind != .style, let current = currentFullPointSize(in: sizes) else { return nil }
        return allCases.first { preset in
            preset.fullPointSize == current && preset.targetFields.allSatisfy { target in
                guard let field = sizes.first(where: { $0.id == target.fieldID }), !field.disabled else { return false }
                return field.unit.trimmingCharacters(in: .whitespacesAndNewlines) == target.unit &&
                    field.value.trimmingCharacters(in: .whitespacesAndNewlines) == target.value
            }
        }
    }

    func plannedActions(for currentSizes: [EditorField]) -> [SceneSizeBridgeAction] {
        var actions: [SceneSizeBridgeAction] = []
        for target in targetFields {
            guard let field = currentSizes.first(where: { $0.id == target.fieldID }), !field.disabled else { continue }
            var unitChanged = false
            if !target.unit.isEmpty, field.unit != target.unit, field.units.contains(target.unit) {
                actions.append(SceneSizeBridgeAction(action: "unit", id: target.fieldID, value: target.unit))
                unitChanged = true
            }
            let currentTrimmed = field.value.trimmingCharacters(in: .whitespacesAndNewlines)
            if unitChanged || currentTrimmed != target.value {
                actions.append(SceneSizeBridgeAction(action: "field", id: target.fieldID, value: target.value))
            }
        }
        return actions
    }

    static func shouldShowPowerPointSizeHint(
        effectiveHost: OfficeHostProduct,
        sizes: [EditorField],
        readOnly: Bool
    ) -> Bool {
        guard effectiveHost == .powerpoint, !readOnly else { return false }
        guard let full = currentFullPointSize(in: sizes) else { return false }
        return full < 16.0
    }
}

extension InspectorRenderSnapshot {
    var canApplySizePreset: Bool { !readOnly && !busy && sizes.contains { !$0.disabled } }
}

extension DesktopBridge {
    func applySizePreset(_ preset: SceneSizePreset) {
        let snapshot = inspectorStore.snapshot
        guard snapshot.canApplySizePreset else { return }
        let steps = preset.plannedActions(for: snapshot.sizes)
        guard !steps.isEmpty || snapshot.activeCustomPreset?.kind == .style else { return }
        // Applying all five sizes together keeps a single entry in the editor's undo history.
        action("sceneSizePreset", ["steps": steps.map { ["action": $0.action, "id": $0.id, "value": $0.value] }])
    }
}

@MainActor
enum InspectorFieldFocus {
    static func owns(_ responder: NSResponder?, anchor: NSView?) -> Bool {
        guard let anchor, let window = anchor.window, let text = responder as? NSText,
              text.isFieldEditor || text.isEditable, text.window === window else { return false }
        // The window shares one field editor between the inspector and search.
        // Its delegate owns the field, even if it has scrolled vertically offscreen.
        let owner = (text.isFieldEditor ? text.delegate as? NSView : nil) ?? text
        guard owner.window === window else { return false }
        let x = anchor.convert(owner.bounds, from: owner).midX
        return x >= anchor.bounds.minX && x < anchor.bounds.maxX
    }
}

private struct InspectorFocusAnchor: NSViewRepresentable {
    let bridge: DesktopBridge

    func makeNSView(context: Context) -> NSView {
        let view = NSView()
        bridge.inspectorFocusAnchor = view
        return view
    }

    func updateNSView(_ view: NSView, context: Context) {
        bridge.inspectorFocusAnchor = view
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSView, context: Context) -> CGSize? {
        proposal.replacingUnspecifiedDimensions()
    }
}

struct MathTypeFactoryLabel: View {
    let matched: Bool
    let language: InterfaceLanguage

    var body: some View {
        HStack(alignment: .center, spacing: 8) {
            MathTypeBadgeIcon(size: 26, selected: matched)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 4) {
                    Text(language.text("MathType 原版匹配"))
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                    Spacer(minLength: 0)
                    if matched {
                        Image(systemName: "checkmark.circle.fill")
                            .foregroundStyle(Color.accentColor)
                            .accessibilityHidden(true)
                    }
                }
                Text(language.text("Times+Symbol 12 · 字体、字号与 30 项间距"))
                    .fixedSize(horizontal: false, vertical: true)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }
}

struct FormatInspector: View {
    let bridge: DesktopBridge
    @ObservedObject private var store: InspectorRenderStore
    @ObservedObject private var navigation: InspectorNavigationState
    @Environment(\.colorScheme) private var colorScheme
    // Keep the pending color edit and numbering draft alive after first use.
    // Spacing rows bind directly to the bridge and need only a scroll position.
    @State private var mountedTabs: Set<InspectorTab> = []
    @State private var spacingScrollID: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showAllFonts = false
    @State private var showExtraSizes = false
    @State private var numberingFormatInvalid = false
    private let documentToolsAnchor = "document-tools"
    private var snapshot: InspectorRenderSnapshot { store.snapshot }
    private var english: Bool { snapshot.language.usesEnglish }
    private func t(_ source: String) -> String { snapshot.language.text(source) }
    private func label(_ zh: String, _ en: String) -> String { english ? en : zh }
    private var sizePresetsDisabled: Bool {
        !snapshot.canApplySizePreset
    }

    init(bridge: DesktopBridge) {
        self.bridge = bridge
        _store = ObservedObject(wrappedValue: bridge.inspectorStore)
        _navigation = ObservedObject(wrappedValue: bridge.inspectorNavigation)
    }

    var body: some View {
        VStack(spacing: 0) {
            Picker(t("检查器"), selection: $navigation.selectedTab) {
                ForEach(InspectorTab.allCases) { Text(t($0.rawValue)).tag($0) }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .padding(.horizontal, 14)
            .padding(.top, 12)
            .padding(.bottom, 10)
            .overlay(alignment: .bottom) {
                Rectangle()
                    .fill(WorkbenchSurface.subtleSeparator(colorScheme))
                    .frame(height: 0.5)
            }

            ScrollViewReader { scroll in
                VStack(spacing: 0) {
                    ZStack(alignment: .topLeading) {
                        if mountedTabs.contains(.style) || navigation.selectedTab == .style {
                            tabContainer(for: .style) {
                                ScrollView {
                                    VStack(alignment: .leading, spacing: 12) {
                                        styleSections
                                    }
                                    .padding(14)
                                }
                            }
                        }
                        if navigation.selectedTab == .spacing {
                            ScrollView {
                                VStack(alignment: .leading, spacing: 12) {
                                    spacingSections
                                }
                                .padding(14)
                            }
                            .scrollPosition(id: $spacingScrollID, anchor: .top)
                            .transition(reduceMotion ? .identity : .asymmetric(insertion: .opacity, removal: .identity))
                        }
                        if mountedTabs.contains(.document) || navigation.selectedTab == .document {
                            tabContainer(for: .document) {
                                ScrollView {
                                    VStack(alignment: .leading, spacing: 12) {
                                        documentSections
                                    }
                                    .padding(14)
                                }
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: navigation.selectedTab)

                    HStack(spacing: 8) {
                        Button {
                            navigation.showDocumentTools()
                        } label: {
                            Label(label("文档工具", "Document tools"), systemImage: "doc.text.magnifyingglass")
                        }
                        .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 8))
                        .fixedSize()
                        .help(t("文档检查与批量处理"))

                        InspectorPresetMenuView(bridge: bridge, kind: navigation.selectedTab == .spacing ? .layout : .style)
                    }
                    .font(.system(size: 11.5, weight: .medium))
                    .padding(.horizontal, 14)
                    .modifier(WorkbenchFooter())
                }
                .onChange(of: navigation.documentToolsRequest) { _, request in
                    // Give the newly mounted document tab a layout pass.
                    DispatchQueue.main.async {
                        guard navigation.selectedTab == .document, navigation.documentToolsRequest == request else { return }
                        scroll.scrollTo(documentToolsAnchor, anchor: .top)
                    }
                }
            }
        }
        .background(Color(nsColor: .windowBackgroundColor))
        .background { InspectorFocusAnchor(bridge: bridge).allowsHitTesting(false) }
        .onChange(of: navigation.selectedTab) { _, _ in
            // If an input inside the previously visible tab held focus, clear
            // its field editor after the hidden tab disables so it cannot steal
            // keystrokes or Tab navigation.
            DispatchQueue.main.async {
                if let text = NSApp?.keyWindow?.firstResponder as? NSText,
                   text.isFieldEditor,
                   let control = text.delegate as? NSControl,
                   !control.isEnabled {
                    control.window?.makeFirstResponder(nil)
                }
            }
        }
    }

    private func tabContainer<Content: View>(for tab: InspectorTab, @ViewBuilder content: () -> Content) -> some View {
        let isSelected = navigation.selectedTab == tab
        return content()
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .onAppear { mountedTabs.insert(tab) }
            .opacity(isSelected ? 1 : 0)
            .offset(y: isSelected || reduceMotion ? 0 : 3)
            .transition(reduceMotion ? .identity : .opacity)
            .allowsHitTesting(isSelected)
            .accessibilityHidden(!isSelected)
            .disabled(!isSelected)
            .zIndex(isSelected ? 1 : 0)
    }

    @ViewBuilder
    private func activePresetBadge(_ kind: UserPresetKind) -> some View {
        if let preset = snapshot.activeCustomPreset, preset.kind == kind {
            HStack(spacing: 5) {
                Image(systemName: "bookmark.fill").foregroundStyle(Color.accentColor)
                Text(verbatim: preset.name).lineLimit(1).truncationMode(.middle)
                Button {
                    bridge.action("userPresetsClear", ["kind": kind.rawValue])
                } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(t("清除标记，保留当前设置"))
                .help(t("清除标记，保留当前设置"))
                .disabled(snapshot.busy)
            }
            .font(.caption.weight(.medium))
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(Color.accentColor.opacity(0.12), in: Capsule())
            .help(preset.name)
        }
    }

    private func mathTypeFactoryButton(compact: Bool) -> some View {
        let matched = snapshot.matchesMathTypeFactory
        let tint = Color.accentColor
        return Button {
            bridge.action("click", ["id": "desktop-factory-fonts"])
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                if compact {
                    HStack(spacing: 7) {
                        MathTypeBadgeIcon(size: 18, selected: matched)
                        Text(t(matched ? "已对齐 MathType 原版" : "对齐 MathType 30 项原版间距"))
                            .foregroundStyle(tint)
                            .lineLimit(1)
                            .minimumScaleFactor(0.85)
                        Spacer(minLength: 0)
                        if matched {
                            Image(systemName: "checkmark.circle.fill")
                                .foregroundStyle(tint)
                                .accessibilityHidden(true)
                        }
                    }
                    if !matched {
                        Text(t("同时应用原版字体和字号"))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                } else {
                    MathTypeFactoryLabel(matched: matched, language: snapshot.language)
                }
            }
            .font(.system(size: 11.5, weight: .semibold))
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 7)
        }
        .buttonStyle(WorkbenchButtonStyle(selected: matched, surface: true, horizontalPadding: 8))
        .disabled(!snapshot.canApplyMathTypeFactory)
        .accessibilityAddTraits(matched ? .isSelected : [])
        .help(t("字体、字号与 30 项间距一键对齐"))
    }

    @ViewBuilder
    private var sceneSizePresetSection: some View {
        let matchedPreset = SceneSizePreset.matching(
            sizes: snapshot.sizes,
            activeCustomPreset: snapshot.activeCustomPreset,
            matchesMathTypeFactory: snapshot.matchesMathTypeFactory
        )
        let showPowerPointHint = SceneSizePreset.shouldShowPowerPointSizeHint(
            effectiveHost: snapshot.effectiveOfficeHost,
            sizes: snapshot.sizes,
            readOnly: snapshot.readOnly
        )
        let coralTint = WorkbenchIconPalette.color(for: .presetSlide, colorScheme: colorScheme)

        InspectorSection("场景字号预设", icon: "textformat.size.larger", tint: .accentColor, language: snapshot.language) {
            mathTypeFactoryButton(compact: false)
            activePresetBadge(.style)
            if showPowerPointHint {
                let bannerShape = RoundedRectangle(cornerRadius: WorkbenchMetrics.cornerRadius, style: .continuous)
                HStack(spacing: 8) {
                    Image(systemName: "play.rectangle.fill")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(coralTint)
                        .accessibilityHidden(true)
                    Text(label("已连接 PowerPoint，建议切演示字号", "PowerPoint connected · Slide size recommended"))
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.primary)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 4)
                    Button {
                        bridge.applySizePreset(.presentationSlide)
                    } label: {
                        Text(label("切 20 pt", "Use 20 pt"))
                            .font(.system(size: 10.5, weight: .semibold, design: .rounded))
                            .monospacedDigit()
                            .foregroundStyle(colorScheme == .dark ? Color.black : Color.white)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(colorScheme == .dark ? coralTint : Color(red: 0.72, green: 0.24, blue: 0.08), in: Capsule(style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .fixedSize()
                    .disabled(sizePresetsDisabled)
                    .accessibilityLabel(label("切换为 PowerPoint 演示字号 20 pt", "Switch to PowerPoint slide size 20 pt"))
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
                .background(coralTint.opacity(colorScheme == .dark ? 0.14 : 0.09), in: bannerShape)
                .overlay {
                    bannerShape
                        .strokeBorder(coralTint.opacity(colorScheme == .dark ? 0.34 : 0.28), lineWidth: 0.75)
                        .allowsHitTesting(false)
                }
            }

            LazyVGrid(
                columns: [
                    GridItem(.flexible(), spacing: 7),
                    GridItem(.flexible(), spacing: 7)
                ],
                spacing: 7
            ) {
                ForEach(SceneSizePreset.allCases) { preset in
                    let isMatched = matchedPreset == preset
                    let chipTint = WorkbenchIconPalette.color(for: preset.iconKind, colorScheme: colorScheme)
                    let iconTile = RoundedRectangle(cornerRadius: 5.5, style: .continuous)
                    Button {
                        bridge.applySizePreset(preset)
                    } label: {
                        VStack(alignment: .leading, spacing: 7) {
                            HStack(spacing: 5) {
                                ZStack {
                                    iconTile
                                        .fill(chipTint.opacity(isMatched ? (colorScheme == .dark ? 0.24 : 0.15) : (colorScheme == .dark ? 0.13 : 0.08)))
                                    WorkbenchIcon(kind: preset.iconKind, tint: chipTint, size: 13.5)
                                }
                                .frame(width: 22, height: 22)

                                Spacer(minLength: 2)

                                Text(preset.fullSizeDisplay)
                                    .font(.system(size: 10.5, weight: .semibold, design: .rounded))
                                    .monospacedDigit()
                                    .foregroundStyle(isMatched ? chipTint : Color.secondary)
                                    .padding(.horizontal, 5.5)
                                    .padding(.vertical, 1.5)
                                    .background(
                                        isMatched
                                            ? chipTint.opacity(colorScheme == .dark ? 0.18 : 0.11)
                                            : WorkbenchSurface.recessedFill(colorScheme),
                                        in: Capsule(style: .continuous)
                                    )
                                    .lineLimit(1)
                            }
                            HStack(spacing: 4) {
                                Text(preset.title(english: english))
                                    .font(.system(size: 11.5, weight: isMatched ? .semibold : .medium))
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.85)
                                Spacer(minLength: 0)
                                Circle()
                                    .fill(isMatched ? chipTint : Color.clear)
                                    .frame(width: 5, height: 5)
                                    .accessibilityHidden(true)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 7)
                    }
                    .buttonStyle(WorkbenchButtonStyle(
                        tint: chipTint,
                        selected: isMatched,
                        surface: true,
                        horizontalPadding: 8,
                        cornerRadius: WorkbenchMetrics.cornerRadius
                    ))
                    .disabled(sizePresetsDisabled)
                    .accessibilityLabel("\(preset.title(english: english)), \(preset.fullSizeDisplay)")
                    .accessibilityAddTraits(isMatched ? .isSelected : [])
                    .help(label(
                        "完整 \(preset.fullSizeDisplay) · 上下标 58% · 次级 42% · 符号 150% · 次级符号 100%",
                        "Full \(preset.fullSizeDisplay) · Sub 58% · Sub-sub 42% · Symbol 150% · Sub-symbol 100%"
                    ))
                }
            }
        }
    }

    private var styleSections: some View {
        Group {
            sceneSizePresetSection

            InspectorSection("字体与样式", icon: "textformat", tint: .indigo, language: snapshot.language) {
                SelectionStyleControls(bridge: bridge, store: bridge.selectionStyleStore, language: snapshot.language)
                Divider()
                Text(t("整条公式默认样式（全局）"))
                    .font(.system(size: 11.5, weight: .medium))
                Picker(t("样式"), selection: Binding(get: { snapshot.fontRole }, set: { bridge.fontRole = $0 })) {
                    ForEach(snapshot.fonts) { Text(t($0.label)).tag($0.id) }
                }
                .controlSize(.small)

                if let field = snapshot.fonts.first(where: { $0.id == snapshot.fontRole }) ?? snapshot.fonts.first {
                    FontEditorRow(bridge: bridge, field: field, language: snapshot.language, showLabel: false)
                        .equatable()
                }

                InspectorDisclosure(
                    "全部 \(snapshot.fonts.count) 类字体",
                    badge: "\(snapshot.fonts.count)",
                    language: snapshot.language,
                    isExpanded: $showAllFonts
                ) {
                    LazyVStack(spacing: 12) {
                        ForEach(snapshot.fonts) {
                            FontEditorRow(bridge: bridge, field: $0, language: snapshot.language, showLabel: true)
                                .equatable()
                        }
                    }
                    .padding(.top, 8)
                }
                .font(.caption)
                .monospacedDigit()

                Text(t("每类字体与字形写入原生公式设置。"))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                UserFontsButton(bridge: bridge, store: bridge.userFonts, language: snapshot.language)
                    .disabled(snapshot.busy)
            }

            InspectorSection("标准字号", icon: "textformat.size", tint: .blue, language: snapshot.language) {
                VStack(spacing: 7) {
                    ForEach(snapshot.sizes) {
                        DimensionEditorRow(bridge: bridge, field: $0, language: snapshot.language)
                            .equatable()
                    }
                }
                InspectorDisclosure(
                    "额外字号",
                    badge: snapshot.extraSizes.isEmpty ? nil : "\(snapshot.extraSizes.count)",
                    language: snapshot.language,
                    isExpanded: $showExtraSizes
                ) {
                    VStack(spacing: 7) {
                        ForEach(snapshot.extraSizes) {
                            DimensionEditorRow(bridge: bridge, field: $0, language: snapshot.language)
                                .equatable()
                        }
                    }
                    .padding(.top, 8)
                }
                .font(.caption)
            }
        }
    }

    private var spacingSections: some View {
        Group {
            InspectorSection("原生间距", icon: "arrow.left.and.right", tint: .teal, lazy: true, language: snapshot.language) {
                mathTypeFactoryButton(compact: true)
                activePresetBadge(.layout)
                Text(t("30 项原版间距可分别定义；预览尚未完全复现所有间距。"))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                ForEach(snapshot.spaces) {
                    DimensionEditorRow(bridge: bridge, field: $0, language: snapshot.language)
                        .equatable()
                }
            }

            InspectorSection("矩阵与多行", icon: "square.grid.2x2", tint: .purple, language: snapshot.language) {
                Button {
                    bridge.action("category", ["name": "矩阵"])
                } label: {
                    Label(t("浏览矩阵与对齐模板"), systemImage: "square.grid.2x2")
                        .font(.system(size: 11.5, weight: .medium))
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 9))
                Text(t("选择模板后，在画布中逐格编辑；Tab 前往下一个位置。"))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var documentSections: some View {
        let availability = snapshot.documentToolAvailability
        let modeField = snapshot.layout.first(where: { $0.id == "layout-mode" })
        let chapterField = snapshot.layout.first(where: { $0.id == "layout-chapter" })
        let sectionField = snapshot.layout.first(where: { $0.id == "layout-section" })
        let formatField = snapshot.layout.first(where: { $0.id == "layout-format" })
        return Group {
            if let formatField {
                NumberingFormatEditor(
                    bridge: bridge,
                    field: formatField,
                    documentTools: availability,
                    modeField: modeField,
                    chapterField: chapterField,
                    sectionField: sectionField,
                    formatInvalid: $numberingFormatInvalid
                ).id(snapshot.selected)
            } else {
                compactDocumentStatusFallback(availability)
            }
            documentTools(availability).id(documentToolsAnchor)
            InspectorCopyExportSection(bridge: bridge)
            InspectorSection("编辑提醒", icon: "bell.badge", tint: .orange, language: snapshot.language) {
                HStack(spacing: 8) {
                    Text(t("停手自动同步到 Word")).font(.caption)
                    Spacer(minLength: 4)
                    Toggle(t("停手自动同步到 Word"), isOn: Binding(
                        get: { snapshot.wordAutoSyncEnabled },
                        set: { bridge.setWordAutoSyncEnabled($0) }
                    ))
                    .labelsHidden()
                    .toggleStyle(.switch)
                    .controlSize(.mini)
                }
                Text(t("仅更新已有公式的内容。插入和编号更改仍需手动确认。"))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Divider()
                HStack(alignment: .center, spacing: 8) {
                    Text(t("草稿与未保存提醒"))
                        .font(.caption)
                        .foregroundStyle(.primary)
                    Spacer(minLength: 4)
                    Toggle(t("草稿与未保存提醒"), isOn: Binding(
                        get: { snapshot.draftPromptsEnabled },
                        set: { bridge.draftPromptsEnabled = $0 }
                    ))
                    .labelsHidden()
                    .toggleStyle(.switch)
                    .controlSize(.mini)
                }
                Text(t("默认关闭：切换公式或返回 Word 时直接执行，不再弹出草稿确认提示。"))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            InspectorSection("Word 插件", icon: "puzzlepiece.extension", tint: .blue, language: snapshot.language) {
                HStack(spacing: 6) {
                    Circle()
                        .fill(snapshot.nativeWordStatus.contains("已") || snapshot.nativeWordStatus.lowercased().contains("ready") || snapshot.nativeWordStatus.lowercased().contains("connected") ? Color.green : Color.secondary.opacity(0.6))
                        .frame(width: 6, height: 6)
                        .accessibilityHidden(true)
                    Text(t(snapshot.nativeWordStatus))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                HStack(spacing: 6) {
                    Button {
                        bridge.installWordPlugin()
                    } label: {
                        Text(t(snapshot.installationRunning ? "正在安装…" : "安装 Word 插件…"))
                            .font(.system(size: 11.5, weight: .medium))
                            .lineLimit(1)
                            .minimumScaleFactor(0.9)
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 8))
                    .disabled(snapshot.installationRunning)

                    Button {
                        bridge.verifyWordPlugin(showResult: true)
                    } label: {
                        Text(t("检查连接"))
                            .font(.system(size: 11.5, weight: .medium))
                            .lineLimit(1)
                    }
                    .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 9))
                    .fixedSize()
                    .disabled(snapshot.installationRunning)
                }
            }
            Button {
                bridge.showCompatibility = true
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "info.circle")
                        .font(.system(size: 11))
                    Text(t("查看兼容性说明…"))
                        .font(.caption)
                }
                .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 4)
            .padding(.top, 2)
        }
    }

    private func compactDocumentStatusFallback(_ availability: DocumentToolAvailability) -> some View {
        InspectorSection(label("当前公式编号", "Current equation"), icon: "number.square", tint: .accentColor, language: snapshot.language) {
            Text(availability.message(english: english) ?? label("在 Word 中打开文档或打开 DOCX 副本后可查看编号。", "Open a Word document or DOCX copy to inspect numbering."))
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if let action = availability.refreshAction {
                Button(availability == .contextMissing
                    ? label("重新读取所属文档", "Read Document")
                    : availability == .loadFailed
                    ? label("重试载入", "Retry loading")
                    : label("刷新文档快照", "Refresh snapshot")) {
                    bridge.invoke(action)
                }
                .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 10))
                .font(.system(size: 11.5, weight: .medium))
            } else if availability == .noDocument && !snapshot.wordSessionActive {
                Button(t("打开文件副本…")) { bridge.invoke("nativeOpen") }
                    .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 10))
                    .font(.system(size: 11.5, weight: .medium))
            }
        }
    }

    private func documentTools(_ availability: DocumentToolAvailability) -> some View {
        let batchNumberingDisabled = availability != .ready || numberingFormatInvalid
        return InspectorSection("文档检查与批量处理", icon: "doc.text.magnifyingglass", tint: .indigo, language: snapshot.language) {
            if let message = availability.message(english: english) {
                Text(message)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            } else if numberingFormatInvalid {
                Text(label("请先修正上方编号格式，再进行批量编号预检。", "Fix the number format above before previewing batch numbering."))
                    .font(.caption2)
                    .foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text(label("批量修改会先预检受影响公式，再另存新副本；原文档保持不变。", "Batch changes preview affected equations first and save a copy without modifying the original."))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            VStack(spacing: 6) {
                Menu {
                    Button("Word OMML → MathType…") { bridge.invoke("nativeDocumentOmmlPlan", argument: "omml-to-native") }
                    Button("MathType → Word OMML…") { bridge.invoke("nativeDocumentOmmlPlan", argument: "native-to-omml") }
                } label: {
                    toolLabel(label("选择 DOCX 转换公式…", "Convert equations in a DOCX…"), icon: "arrow.left.arrow.right", trailingChevron: true)
                }
                .menuStyle(.borderlessButton)
                .modifier(WorkbenchMenuSurface(horizontalPadding: 9))
                .disabled(availability == .busy || availability == .unconfirmedSave)

                Button { bridge.invoke("nativeDocumentAudit") } label: {
                    toolLabel(label("检查编号与引用…", "Check numbering and references…"), icon: "checklist")
                }
                .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 9))
                .disabled(availability != .ready)

                Menu {
                    Button(label("当前公式", "Current equation")) { bridge.invoke("nativeDocumentTypographyPlan", argument: "current") }
                        .disabled(snapshot.selected == nil)
                    Button(label("全文公式（另存副本）", "All equations in a copy")) { bridge.invoke("nativeDocumentTypographyPlan", argument: "all") }
                    Button(label("瘦身全文行内公式（防撑行 · 另存副本）", "Compact all inline equations (copy)")) { bridge.invoke("nativeDocumentTypographyPlan", argument: "compact-inline") }
                    Button(label("保存文档预设（另存副本）", "Store document preset in a copy")) { bridge.invoke("nativeDocumentTypographyPlan", argument: "future") }
                    Divider()
                    Button(label("将文档预设载入当前草稿", "Load document preset into draft")) { bridge.invoke("nativeUseDocumentTypography") }
                } label: {
                    toolLabel(label("应用当前公式样式…", "Apply current formula style…"), icon: "textformat", trailingChevron: true)
                }
                .menuStyle(.borderlessButton)
                .modifier(WorkbenchMenuSurface(horizontalPadding: 9))
                .disabled(availability != .ready)

                Menu {
                    Button(label("当前公式", "Current equation")) { bridge.invoke("nativeDocumentNumberingPlan", argument: "current") }
                        .disabled(snapshot.selected == nil)
                    Button(label("全部已有编号（另存副本）", "All existing numbers (copy)")) { bridge.invoke("nativeDocumentNumberingPlan", argument: "all") }
                    Button(label("仅设为后续新增默认（另存副本）", "Future equations default only (copy)")) { bridge.invoke("nativeDocumentNumberingPlan", argument: "future") }
                } label: {
                    toolLabel(label("将编号格式应用到副本…", "Apply numbering format to a copy…"), icon: "list.number", trailingChevron: true)
                }
                .menuStyle(.borderlessButton)
                .modifier(WorkbenchMenuSurface(horizontalPadding: 9))
                .disabled(batchNumberingDisabled)
                .help(label("使用上方“位置与编号”中设置的编号格式。", "Uses the number format set under Placement & numbering above."))
            }
            .font(.system(size: 11.5, weight: .medium))

            if let action = availability.refreshAction {
                Button(availability == .contextMissing
                    ? label("重新读取所属文档", "Read Document")
                    : availability == .loadFailed
                    ? label("重试载入", "Retry loading")
                    : label("刷新文档快照", "Refresh snapshot")) {
                    bridge.invoke(action)
                }
                .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 10))
                .font(.system(size: 11.5, weight: .medium))
            } else if availability == .noDocument && !snapshot.wordSessionActive {
                Button(t("打开文件副本…")) { bridge.invoke("nativeOpen") }
                    .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 10))
                    .font(.system(size: 11.5, weight: .medium))
            }
        }
    }

    private func toolLabel(_ title: String, icon: String, trailingChevron: Bool = false) -> some View {
        HStack(spacing: 7) {
            Image(systemName: icon)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(.secondary)
                .frame(width: 15)
            Text(title)
                .lineLimit(1)
                .minimumScaleFactor(0.88)
                .frame(maxWidth: .infinity, alignment: .leading)
            if trailingChevron {
                Image(systemName: "chevron.up.chevron.down")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(.tertiary)
            }
        }
    }
}

struct MathTypeFactoryCommand: View {
    let bridge: DesktopBridge
    let snapshot: EditorActionSnapshot

    var body: some View {
        let title = snapshot.language.text("MathType 原版匹配") + " (Times+Symbol 12)"
        Button {
            bridge.action("click", ["id": "desktop-factory-fonts"])
        } label: {
            if snapshot.matchesMathTypeFactory {
                Label(title, systemImage: "checkmark")
            } else {
                Text(title)
            }
        }
        .disabled(!snapshot.canFactoryReset || snapshot.busy)
    }
}

// Only the original default commands depend on per-edit validation. Keep
// their subscription out of the menu that renders up to 100 custom names.
private struct InspectorDefaultCommands: View {
    let bridge: DesktopBridge
    @ObservedObject var store: EditorActionStore

    var body: some View {
        let snapshot = store.snapshot
        MathTypeFactoryCommand(bridge: bridge, snapshot: snapshot)
        Button(snapshot.language.text("恢复此公式原始设置")) { bridge.action("click", ["id": "desktop-reset-fonts"]) }
        Button(snapshot.language.text("设为新公式默认")) { bridge.action("click", ["id": "desktop-default-fonts"]) }
            .disabled(!snapshot.valid)
    }
}

private struct InspectorPresetMenuView: View {
    let bridge: DesktopBridge
    let kind: UserPresetKind
    @ObservedObject private var inspector: InspectorRenderStore

    init(bridge: DesktopBridge, kind: UserPresetKind) {
        self.bridge = bridge
        self.kind = kind
        _inspector = ObservedObject(wrappedValue: bridge.inspectorStore)
    }

    private var snapshot: InspectorRenderSnapshot { inspector.snapshot }
    private func t(_ source: String) -> String { snapshot.language.text(source) }

    var body: some View {
        Menu {
            InspectorDefaultCommands(bridge: bridge, store: bridge.editorActionStore)
            Divider()
            Menu(t(kind.menuTitle)) {
                ForEach(snapshot.userPresets[kind]) { preset in
                    Button {
                        bridge.action("userPresetsLoad", preset.payload)
                    } label: {
                        if preset == snapshot.activeCustomPreset {
                            Label(preset.name, systemImage: "checkmark")
                        } else {
                            Text(verbatim: preset.name)
                        }
                    }
                    .disabled(snapshot.readOnly)
                }
                if !snapshot.userPresets[kind].isEmpty { Divider() }
                Button(t("保存当前设置为预设…")) { bridge.presentUserPresets(.save, kind: kind) }
                    .disabled(snapshot.readOnly || snapshot.sizes.isEmpty)
                Button(t("管理自定义预设…")) { bridge.presentUserPresets(.manage, kind: kind) }
            }
        } label: {
            Label(t("原版默认与预设"), systemImage: "slider.horizontal.3")
                .lineLimit(1)
                .minimumScaleFactor(0.85)
                .frame(maxWidth: .infinity)
        }
        .menuStyle(.borderlessButton)
        .controlSize(.small)
        .disabled(snapshot.busy)
        .modifier(WorkbenchMenuSurface())
    }
}

private struct InspectorCopyExportSection: View {
    let bridge: DesktopBridge
    @ObservedObject private var store: EditorActionStore
    @State private var latexFlash = 0
    @State private var pngFlash = 0

    init(bridge: DesktopBridge) {
        self.bridge = bridge
        _store = ObservedObject(wrappedValue: bridge.editorActionStore)
    }

    private var snapshot: EditorActionSnapshot { store.snapshot }
    private func t(_ source: String) -> String { snapshot.language.text(source) }

    var body: some View {
        InspectorSection("复制与导出", icon: "square.and.arrow.up", tint: .accentColor, language: snapshot.language) {
            VStack(spacing: 6) {
                HStack(spacing: 6) {
                    Button {
                        bridge.action("click", ["id": "copy-latex"])
                        latexFlash += 1
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "doc.on.doc")
                                .font(.system(size: 11, weight: .medium))
                                .foregroundStyle(.secondary)
                            Text(t("复制 LaTeX"))
                                .lineLimit(1)
                                .minimumScaleFactor(0.86)
                        }
                        .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 8))
                    .workbenchConfirmationFlash(trigger: latexFlash, tint: .green)
                    .disabled(snapshot.busy || !snapshot.hasLatex)

                    Button {
                        bridge.action("click", ["id": "copy-png"])
                        pngFlash += 1
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "photo")
                                .font(.system(size: 11, weight: .medium))
                                .foregroundStyle(.secondary)
                            Text(t("复制公式图片"))
                                .lineLimit(1)
                                .minimumScaleFactor(0.86)
                        }
                        .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 8))
                    .workbenchConfirmationFlash(trigger: pngFlash, tint: .green)
                    .disabled(snapshot.busy || !snapshot.canExport)
                }

                Button {
                    bridge.showExportGraphic = true
                } label: {
                    HStack(spacing: 7) {
                        Image(systemName: "photo.on.rectangle.angled")
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(Color.accentColor)
                            .frame(width: 15)
                        Text(t("导出公式图像…"))
                            .lineLimit(1)
                        Spacer(minLength: 4)
                        WorkbenchShortcutBadge("⌥⌘E")
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 9))
                .disabled(snapshot.busy || !snapshot.canExport)

                Button {
                    bridge.invoke("nativeExport")
                } label: {
                    HStack(spacing: 7) {
                        Image(systemName: "square.and.arrow.up")
                            .font(.system(size: 11.5, weight: .semibold))
                            .foregroundStyle(Color.accentColor)
                            .frame(width: 15)
                        Text(t("导出 MathType Word…"))
                            .fontWeight(.semibold)
                            .lineLimit(1)
                        Spacer(minLength: 4)
                        WorkbenchShortcutBadge("⇧⌘S")
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(WorkbenchButtonStyle(tint: .accentColor, selected: true, surface: true, horizontalPadding: 9))
                .disabled(!snapshot.canExport || snapshot.busy || snapshot.wordSessionActive)
            }
            .font(.system(size: 11.5, weight: .medium))
        }
    }
}

struct NumberingHelpPopoverButton: View {
    let title: String
    let helpTooltip: String
    let items: [(title: String, text: String)]
    let footnote: String?
    @State private var isPresented = false

    var body: some View {
        Button {
            isPresented.toggle()
        } label: {
            Image(systemName: "questionmark.circle")
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(.secondary)
                .frame(width: 20, height: 20)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(helpTooltip)
        .accessibilityLabel(helpTooltip)
        .popover(isPresented: $isPresented, arrowEdge: .leading) {
            VStack(alignment: .leading, spacing: 10) {
                Text(title)
                    .font(.headline)
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(item.title)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.primary)
                        Text(item.text)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                if let footnote {
                    Text(footnote)
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(14)
            .frame(width: 286, alignment: .leading)
        }
    }
}

private struct InspectorDisclosure<Content: View>: View {
    let title: String
    let badge: String?
    let language: InterfaceLanguage
    @Binding var isExpanded: Bool
    @ViewBuilder let content: () -> Content
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(
        _ title: String,
        badge: String? = nil,
        language: InterfaceLanguage,
        isExpanded: Binding<Bool>,
        @ViewBuilder content: @escaping () -> Content
    ) {
        self.title = title
        self.badge = badge
        self.language = language
        _isExpanded = isExpanded
        self.content = content
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                if reduceMotion {
                    isExpanded.toggle()
                } else {
                    withAnimation(.easeOut(duration: 0.14)) {
                        isExpanded.toggle()
                    }
                }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .rotationEffect(.degrees(isExpanded ? 90 : 0))
                        .frame(width: 12)
                    Text(language.text(title))
                        .font(.system(size: 11.5, weight: .medium))
                    Spacer(minLength: 4)
                    if let badge {
                        Text(badge)
                            .font(.system(size: 10, weight: .medium, design: .rounded))
                            .monospacedDigit()
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 5.5)
                            .padding(.vertical, 1)
                            .background(WorkbenchSurface.recessedFill(colorScheme), in: Capsule(style: .continuous))
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 26, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(WorkbenchButtonStyle(horizontalPadding: 6))
            .accessibilityLabel(language.text(title))
            .accessibilityValue(language.usesEnglish ? (isExpanded ? "Expanded" : "Collapsed") : (isExpanded ? "已展开" : "已折叠"))
            .accessibilityHint(language.text("展开或折叠设置"))
            if isExpanded { content() }
        }
    }
}

private struct InspectorSection<Content: View>: View {
    let title: String
    let icon: String?
    let tint: Color
    let lazy: Bool
    let card: Bool
    let language: InterfaceLanguage
    @ViewBuilder var content: Content

    init(
        _ title: String,
        icon: String? = nil,
        tint: Color = .accentColor,
        lazy: Bool = false,
        card: Bool = true,
        language: InterfaceLanguage,
        @ViewBuilder content: () -> Content
    ) {
        self.title = title
        self.icon = icon
        self.tint = tint
        self.lazy = lazy
        self.card = card
        self.language = language
        self.content = content()
    }

    private var resolvedSymbol: String {
        icon ?? (
            title.contains("字体") ? "textformat" :
            title.contains("字号") ? "textformat.size" :
            title.contains("Word") ? "doc.text" :
            title.contains("复制") ? "square.and.arrow.up" :
            title.contains("矩阵") ? "square.grid.2x2" :
            "arrow.left.and.right"
        )
    }

    private var header: some View {
        HStack(spacing: 7) {
            WorkbenchSectionBadgeIcon(systemName: resolvedSymbol, tint: tint, size: 20)
            Text(language.text(title))
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(.primary)
                .lineLimit(1)
            Spacer(minLength: 0)
        }
    }

    @ViewBuilder
    private var stackBody: some View {
        if lazy {
            LazyVStack(alignment: .leading, spacing: 9) {
                header.id(title)
                content
            }
            .scrollTargetLayout()
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            VStack(alignment: .leading, spacing: 9) {
                header
                content
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    var body: some View {
        if card {
            stackBody
                .padding(11)
                .workbenchCard(cornerRadius: WorkbenchMetrics.cardCornerRadius)
        } else {
            stackBody
        }
    }
}

extension EquationSelectionColor {
    static func swatch(_ hex: String?) -> Color {
        let rgb = hex.flatMap(Self.rgb) ?? 0
        return Color(.sRGB, red: Double(rgb >> 16) / 255, green: Double((rgb >> 8) & 255) / 255,
                     blue: Double(rgb & 255) / 255)
    }

    static func hex(_ color: Color) -> String? {
        guard let srgb = NSColor(color).usingColorSpace(.sRGB) else { return nil }
        func byte(_ value: CGFloat) -> Int { Int((min(1, max(0, value)) * 255).rounded()) }
        return String(format: "#%02x%02x%02x", byte(srgb.redComponent), byte(srgb.greenComponent), byte(srgb.blueComponent))
    }
}

@MainActor
final class SelectionColorCommitter: ObservableObject {
    @Published private(set) var pendingSelectionColor: String?
    private var task: Task<Void, Never>?
    private let isDragging: @MainActor () -> Bool

    init(isDragging: @escaping @MainActor () -> Bool = { NSEvent.pressedMouseButtons & 1 != 0 }) {
        self.isDragging = isDragging
    }

    func select(_ color: String, commit: @escaping @MainActor (String) -> Void) {
        // A stale WebKit echo can equal the final color in A → B → A.
        guard color != pendingSelectionColor else { return }
        task?.cancel()
        pendingSelectionColor = color
        task = Task { @MainActor [weak self] in
            // A pause while dragging the system color picker is still one edit.
            do {
                repeat { try await Task.sleep(for: .milliseconds(120)) }
                while self?.isDragging() == true
            } catch { return }
            guard let self, !Task.isCancelled else { return }
            self.pendingSelectionColor = nil
            self.task = nil
            commit(color)
        }
    }

    func cancel() {
        task?.cancel()
        task = nil
        if pendingSelectionColor != nil { pendingSelectionColor = nil }
    }
}

private struct SelectionStyleControls: View {
    let bridge: DesktopBridge
    @ObservedObject var store: SelectionStyleStore
    @StateObject private var colorCommitter = SelectionColorCommitter()
    let language: InterfaceLanguage
    @Environment(\.colorScheme) private var colorScheme

    private var fontLabel: String {
        let selection = store.snapshot
        if let family = selection.selectionFontFamily { return family }
        if let slot = selection.selectionSlot.flatMap(EquationSelectionSlot.init(rawValue:)) {
            return language.text(slot.titleKey)
        }
        if let style = selection.style, [.mathtt, .mathsf, .mixed].contains(style) {
            return language.text(style.titleKey)
        }
        return language.text(selection.style == .default ? "数学默认" : "样式槽位")
    }

    private var menus: some View {
        HStack(spacing: 6) {
            Menu {
                ForEach(SelectionCommand.fontChoices) { command in
                    Button(language.text(command.titleKey)) { command.perform(on: bridge) }
                }
            } label: {
                Text(fontLabel).lineLimit(1).truncationMode(.middle).frame(maxWidth: .infinity, alignment: .leading)
            }
            .accessibilityLabel(language.text("样式槽位"))
            .accessibilityValue(fontLabel)
            .help(fontLabel)
            .disabled(!store.snapshot.canStyleFont)

            Menu(language.text("标注")) {
                ForEach(SelectionCommand.annotations) { command in
                    Button(language.text(command.titleKey)) { command.perform(on: bridge) }
                }
            }
            .fixedSize()
            .help(language.text("标注选中内容"))
            .disabled(!store.snapshot.canWrapSelection)
        }
        .controlSize(.small)
    }

    private var colors: some View {
        let current = colorCommitter.pendingSelectionColor ?? store.snapshot.selectionColor
        return HStack(spacing: 3) {
            ForEach(EquationSelectionColor.allCases, id: \.self) { color in
                let selected = current == color.rawValue
                Button {
                    colorCommitter.cancel()
                    bridge.applySelectionColor(color.rawValue)
                } label: {
                    Circle()
                        .fill(EquationSelectionColor.swatch(color.rawValue))
                        .overlay(Circle().strokeBorder(.secondary.opacity(0.4), lineWidth: 0.6))
                        .frame(width: 14, height: 14)
                        .padding(2)
                        .overlay(Circle().strokeBorder(selected ? Color.accentColor : .clear, lineWidth: 1.5))
                        .frame(width: 21, height: 22)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel(language.text(color.titleKey))
                .accessibilityAddTraits(selected ? .isSelected : [])
                .help(language.text(color.titleKey))
            }
            Spacer(minLength: 0)
            ColorPicker(language.text("自定义颜色…"), selection: Binding(
                get: { EquationSelectionColor.swatch(colorCommitter.pendingSelectionColor ?? store.snapshot.selectionColor) },
                set: { color in
                    guard let hex = EquationSelectionColor.hex(color) else { return }
                    let revision = store.snapshot.selectionRevision
                    colorCommitter.select(hex) { [weak bridge = bridge, weak store = store] value in
                        guard let store, store.snapshot.selectionRevision == revision, store.snapshot.canStyleColor else { return }
                        bridge?.applySelectionColor(value)
                    }
                }
            ), supportsOpacity: false)
            .labelsHidden()
            .controlSize(.small)
            .help(language.text("自定义颜色…"))
            Button {
                colorCommitter.cancel()
                bridge.applySelectionColor(nil)
            } label: {
                Image(systemName: "arrow.counterclockwise").frame(width: 22, height: 22)
            }
            .accessibilityLabel(language.text("恢复默认颜色"))
            .help(language.text("恢复默认颜色"))
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(language.text("选中字符颜色"))
    }

    var body: some View {
        let current = store.snapshot.style
        let title = language.text("选中字符（局部）")
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(title)
                    .font(.system(size: 11.5, weight: .medium))
                Spacer(minLength: 2)
                if current == .mixed {
                    Text(language.text(EquationSelectionStyle.mixed.titleKey))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            // Mixed styles and empty selections have no active segment.
            HStack(spacing: 1) {
                ForEach(EquationSelectionStyle.choices, id: \.self) { style in
                    let selected = store.snapshot.selectionSlot == nil && current == style
                    Button {
                        bridge.applySelectionStyle(style)
                    } label: {
                        Text(language.compactStyleTitle(style))
                            .font(.system(size: 11, weight: selected ? .semibold : .regular))
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)
                            .frame(maxWidth: .infinity)
                    }
                    .accessibilityLabel(language.text(style.titleKey))
                    .help(language.text(style.titleKey))
                    .buttonStyle(WorkbenchButtonStyle(
                        selected: selected, horizontalPadding: 1,
                        cornerRadius: WorkbenchMetrics.compactCornerRadius
                    ))
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
            .padding(2)
            .background(WorkbenchSurface.recessedFill(colorScheme), in: RoundedRectangle(cornerRadius: WorkbenchMetrics.cornerRadius))
            .accessibilityElement(children: .contain)
            .accessibilityLabel(title)
            .disabled(!store.snapshot.canStyleFont)
            menus
            colors.disabled(!store.snapshot.canStyleColor)
        }
        .onChange(of: store.snapshot.selectionRevision) { _, _ in colorCommitter.cancel() }
        .onDisappear { colorCommitter.cancel() }
        .help(current == nil ? language.text("请先在画布中选中字符") : title)
    }
}

// Keep the sheet available when the inspector is hidden or showing another
// tab, without subscribing WorkbenchView to every selection update.
struct SelectionDialogPresenter: View {
    let bridge: DesktopBridge
    @ObservedObject var store: SelectionStyleStore

    var body: some View {
        Color.clear.frame(width: 0, height: 0)
            .sheet(item: $store.dialog, onDismiss: bridge.restoreCanvasFocusIfPossible) { dialog in
                SelectionDialog(bridge: bridge, dialog: dialog)
            }
    }
}

private struct SelectionDialog: View {
    let bridge: DesktopBridge
    let dialog: SelectionStyleStore.Dialog
    @Environment(\.dismiss) private var dismiss
    @State private var family: String
    @State private var invalidFamily = false
    @State private var bits: Int
    @State private var color: Color

    init(bridge: DesktopBridge, dialog: SelectionStyleStore.Dialog) {
        self.bridge = bridge
        self.dialog = dialog
        let selection = bridge.selectionStyleStore.snapshot
        // User 1/2 have editor IDs 10/11 and global font rows 9/10.
        let slot = selection.selectionSlot ?? 3
        let row = bridge.state.fonts.first { $0.id == "font-\(slot >= 10 ? slot - 1 : slot)" }
        let preset: String? = switch selection.style {
        case .mathsf: "Arial"
        case .mathtt: "Courier New"
        default: nil
        }
        let face = selection.style.flatMap { EquationSelectionStyle.faces.firstIndex(of: $0) }
        let defaultBits = selection.selectionSlot == nil ? (preset == nil ? face : 0) : nil
        let family = selection.selectionFontFamily ?? preset ?? row?.value ?? ""
        _family = State(initialValue: family.isEmpty ? "Times New Roman" : family)
        _bits = State(initialValue: selection.selectionFontBits ?? defaultBits ?? Int(row?.style ?? "") ?? 0)
        _color = State(initialValue: EquationSelectionColor.swatch(selection.selectionColor))
    }

    private func apply() {
        if dialog == .font {
            // Commit a typed family even when Return invokes the default button.
            NSApp.keyWindow?.makeFirstResponder(nil)
            guard !invalidFamily, SelectionStyleStore.validFamily(family) else { return }
            bridge.applySelectionFont(family: family, bits: bits)
        } else if let hex = EquationSelectionColor.hex(color) {
            bridge.applySelectionColor(hex)
        }
        dismiss()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if dialog == .font {
                Text(bridge.t("选中字符样式")).font(.headline)
                FontFamilyPicker(value: $family, placeholder: bridge.t("选择字体或输入名称搜索"),
                                 accessibilityLabel: bridge.t("字体名称"), invalidFamily: $invalidFamily, userFonts: bridge.userFonts).frame(height: 28)
                Picker(bridge.t("样式"), selection: $bits) {
                    ForEach(EquationSelectionStyle.faces.indices, id: \.self) { index in
                        Text(bridge.t(EquationSelectionStyle.faces[index].titleKey)).tag(index)
                    }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                if !invalidFamily, SelectionStyleStore.validFamily(family) {
                    Text("Aa Bb  αβ  123")
                        .font(FontEditorRow.sampleFont(family: family, style: bits))
                        .frame(maxWidth: .infinity, minHeight: 36)
                        .accessibilityLabel(bridge.t("字体预览"))
                } else {
                    Text(bridge.t("字体名称不能包含控制字符，且不能超过 128 个 UTF-8 字节。"))
                        .font(.caption).foregroundStyle(.red)
                }
            } else {
                ColorPicker(bridge.t("选中字符颜色"), selection: $color, supportsOpacity: false)
            }
            HStack {
                Spacer()
                Button(bridge.t("取消")) { dismiss() }.keyboardShortcut(.cancelAction)
                Button(bridge.t("应用")) { apply() }.keyboardShortcut(.defaultAction)
            }
        }
        .padding(22)
        .frame(width: 360)
    }
}

private struct FontEditorRow: View, Equatable {
    private static let samples: NSCache<NSString, NSFont> = {
        let cache = NSCache<NSString, NSFont>()
        cache.countLimit = 128
        return cache
    }()
    let bridge: DesktopBridge
    let field: EditorField
    let language: InterfaceLanguage
    var showLabel: Bool
    @State private var invalidFamily = false
    @Environment(\.colorScheme) private var colorScheme

    static func == (lhs: FontEditorRow, rhs: FontEditorRow) -> Bool {
        lhs.field == rhs.field && lhs.language == rhs.language && lhs.showLabel == rhs.showLabel
    }

    private var styleName: String {
        language.text(["正体", "粗体", "斜体", "粗斜体"][(Int(field.style) ?? 0) & 3])
    }

    static func sampleFont(family: String, style: Int) -> Font {
        let key = "\(family)\u{0}\(style)" as NSString
        if let font = Self.samples.object(forKey: key) { return Font(font) }
        let base = CTFontCreateWithName(family as CFString, 18, nil)
        let traits = CTFontSymbolicTraits(rawValue: (style & 1 != 0 ? CTFontSymbolicTraits.traitBold.rawValue : 0)
            | (style & 2 != 0 ? CTFontSymbolicTraits.traitItalic.rawValue : 0))
        let chosen = CTFontCreateCopyWithSymbolicTraits(base, 18, nil, traits, [.traitBold, .traitItalic]) ?? base
        Self.samples.setObject(chosen as NSFont, forKey: key)
        return Font(chosen as NSFont)
    }

    var body: some View {
        let specimenShape = RoundedRectangle(cornerRadius: WorkbenchMetrics.cornerRadius, style: .continuous)
        VStack(alignment: .leading, spacing: 7) {
            if showLabel {
                Text(language.text(field.label))
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(.secondary)
            }
            FontFamilyPicker(
                value: bridge.fieldBinding(field.id, fallback: field.value),
                placeholder: language.text("选择字体或输入名称搜索"),
                accessibilityLabel: language.text(field.label) + " · " + language.text("字体名称"),
                invalidFamily: $invalidFamily, userFonts: bridge.userFonts
            )
            .frame(height: 28)
            .onChange(of: field) { _, _ in invalidFamily = false }
            if invalidFamily {
                Text(language.text("字体名称不能包含控制字符，且不能超过 128 个 UTF-8 字节。"))
                    .font(.caption).foregroundStyle(.red)
            }

            Picker(language.text("样式"), selection: Binding(get: { field.style }, set: { bridge.action("fontStyle", ["id": field.id, "value": $0]) })) {
                ForEach(EquationSelectionStyle.faces.indices, id: \.self) { index in
                    let style = EquationSelectionStyle.faces[index]
                    Text(language.compactStyleTitle(style))
                        .accessibilityLabel(language.text(style.titleKey))
                        .tag(String(index))
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .controlSize(.small)

            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text("Aa Bb  αβ  123")
                    .font(Self.sampleFont(family: field.value, style: Int(field.style) ?? 0))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Text(styleName)
                    .font(.system(size: 9.5, weight: .medium))
                    .foregroundStyle(.tertiary)
                    .lineLimit(1)
                    .accessibilityHidden(true)
            }
            .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
            .padding(.horizontal, 10)
            .background(
                colorScheme == .dark
                    ? WorkbenchSurface.recessedFill(colorScheme)
                    : Color(nsColor: .textBackgroundColor).opacity(0.92),
                in: specimenShape
            )
            .overlay {
                specimenShape.strokeBorder(WorkbenchSurface.hairlineBorder(colorScheme), lineWidth: 0.55)
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel(language.text("字体预览"))
            .accessibilityValue(field.value + " · " + styleName)
        }
        .disabled(field.disabled)
    }
}

private struct DimensionEditorRow: View, Equatable {
    let bridge: DesktopBridge
    let field: EditorField
    let language: InterfaceLanguage
    static func == (lhs: DimensionEditorRow, rhs: DimensionEditorRow) -> Bool {
        lhs.field == rhs.field && lhs.language == rhs.language
    }
    var body: some View {
        HStack(spacing: 7) {
            Text(language.text(field.label))
                .font(.system(size: 11.2))
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.88)
                .frame(maxWidth: .infinity, alignment: .leading)
                .help(language.text(field.label))
            TextField(language.text("数值"), text: bridge.fieldBinding(field.id, fallback: field.value))
                .textFieldStyle(.roundedBorder)
                .frame(width: 64)
                .multilineTextAlignment(.trailing)
                .font(.system(size: 11.5, weight: .medium, design: .rounded))
                .monospacedDigit()
                .accessibilityLabel(language.text("\(field.label)数值"))
            Picker(language.text("单位"), selection: Binding(get: { field.unit }, set: { bridge.action("unit", ["id": field.id, "value": $0]) })) {
                ForEach(field.units, id: \.self) { Text($0).tag($0) }
            }
            .labelsHidden()
            .frame(width: 57)
            .controlSize(.small)
            .accessibilityLabel(language.text("\(field.label)单位"))
        }
        .disabled(field.disabled)
    }
}
