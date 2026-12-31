import SwiftUI

enum SidebarFormulaPresentation {
    static func rowContent(_ item: SidebarFormula) -> SidebarFormula {
        // The enclosing context menu needs a current Word snapshot token.
        // The equatable row label must not redraw for token-only changes.
        var content = item
        content.revealToken = nil
        return content
    }

    static func ommlNotice(_ snapshot: SidebarRenderSnapshot) -> String? {
        guard snapshot.activeHost != "powerpoint", snapshot.objects.isEmpty, snapshot.wordDocumentTotal == 0,
              !snapshot.wordDocumentUnavailable, !snapshot.wordDocumentLoading, !snapshot.wordDocumentLoadFailed,
              snapshot.wordDocumentReadState != .failed, snapshot.wordDocumentReadState != .loading,
              snapshot.ommlCount > 0 else { return nil }
        let count = snapshot.ommlCount
        return snapshot.language.usesEnglish
            ? "Found 0 MathType equations and \(count) native Word (OMML) \(count == 1 ? "equation" : "equations")."
            : "检测到 0 个 MathType 公式，另有 \(count) 个 Word 原生 OMML 公式。"
    }

    static func documentTitle(documentName: String, isPowerPoint: Bool, english: Bool) -> String {
        let trimmed = documentName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isPowerPoint else {
            if english && (trimmed.isEmpty || trimmed == "新建公式") {
                return "New equation"
            }
            return documentName
        }
        if trimmed.isEmpty || trimmed == "未命名" || trimmed == "PowerPoint 公式" || trimmed == "PowerPoint 演示文稿" || trimmed == "PowerPoint Presentation" {
            return english ? "PowerPoint Presentation" : "PowerPoint 演示文稿"
        }
        return trimmed
    }

    static func rowBadgeText(for item: SidebarFormula, isPowerPoint: Bool, localize: (String) -> String, english: Bool) -> String {
        if isPowerPoint {
            if let slideIndex = item.slideIndex, slideIndex > 0 {
                let base = english ? "Slide \(slideIndex)" : "幻灯片 \(slideIndex)"
                if let ordinal = item.slideOrdinal, (item.slideEquationCount ?? 1) > 1 {
                    return "\(base) · #\(ordinal)"
                }
                return base
            }
            if let number = item.numberText?.trimmingCharacters(in: .whitespacesAndNewlines), !number.isEmpty {
                return number
            }
            return english ? "PowerPoint equation" : "PowerPoint 公式"
        }
        let waiting = item.numberStatus == "pending" || item.numberStatus == "catalogue"
        return item.numberText ?? localize(waiting ? "编号待载入" : "无已读编号")
    }
}

/// Local hover surface for the Word/PowerPoint document switcher so pointer
/// hover never invalidates the 150-row formula List below it.
private struct SidebarDocumentSwitcherLabel: View {
    let product: OfficeHostProduct
    let title: String
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var hovering = false

    var body: some View {
        let capsuleShape = RoundedRectangle(cornerRadius: WorkbenchMetrics.cornerRadius, style: .continuous)
        HStack(alignment: .center, spacing: 8) {
            OfficeProductIcon(product: product)
                .equatable()
                .frame(width: 22, height: 22)
                .fixedSize()
            Text(title)
                .font(.system(size: 12.5, weight: .semibold))
                .foregroundStyle(.primary)
                .lineLimit(1)
                .truncationMode(.middle)
                .frame(maxWidth: .infinity, alignment: .leading)
            ZStack {
                Circle()
                    .fill(Color.primary.opacity(hovering ? (colorScheme == .dark ? 0.14 : 0.09) : (colorScheme == .dark ? 0.07 : 0.045)))
                Image(systemName: "chevron.up.chevron.down")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(hovering ? .primary : .secondary)
            }
            .frame(width: 18, height: 18)
            .fixedSize()
            .accessibilityHidden(true)
        }
        .padding(.horizontal, 7)
        .padding(.vertical, 5)
        .frame(maxWidth: .infinity, minHeight: 30, alignment: .leading)
        .background(
            hovering
                ? (colorScheme == .dark ? Color.white.opacity(0.065) : Color.primary.opacity(0.045))
                : Color.clear,
            in: capsuleShape
        )
        .overlay {
            if hovering {
                capsuleShape.strokeBorder(WorkbenchSurface.hairlineBorder(colorScheme), lineWidth: 0.5)
            }
        }
        .contentShape(capsuleShape)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.11), value: hovering)
        .onHover { hovering = $0 }
    }
}

enum SidebarMotion {
    static func fade(reduceMotion: Bool) -> Animation? {
        reduceMotion ? nil : .easeOut(duration: 0.18)
    }
}

/// One quiet pulse for the empty document. Rows that already have readable
/// content always keep that content in place while their images load.
private struct SidebarSkeleton: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var visible = false

    var body: some View {
        GeometryReader { geometry in
            let count = min(8, max(1, Int(geometry.size.height / 76)))
            VStack(spacing: 8) {
                ForEach(0..<count, id: \.self) { index in
                    HStack(spacing: 8) {
                        Capsule().frame(width: 20, height: 8)
                        VStack(alignment: .leading, spacing: 8) {
                            Capsule().frame(width: index.isMultiple(of: 2) ? 45 : 62, height: 10)
                            RoundedRectangle(cornerRadius: WorkbenchMetrics.cornerRadius, style: .continuous)
                                .frame(height: 45)
                        }
                    }
                    .frame(height: 68)
                }
            }
            .padding(.horizontal, 16)
            .foregroundStyle(.secondary.opacity(0.15))
            .opacity(visible ? 1 : 0)
            .modifier(SidebarPulse(active: visible && !reduceMotion))
        }
        .clipped()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .task {
            do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
            withAnimation(SidebarMotion.fade(reduceMotion: reduceMotion)) { visible = true }
        }
    }
}

private struct SidebarPulse: ViewModifier {
    let active: Bool
    func body(content: Content) -> some View {
        if active {
            content.phaseAnimator([false, true]) { view, bright in
                view.opacity(bright ? 1 : 0.60)
            } animation: { _ in .easeInOut(duration: 0.95) }
        } else {
            content
        }
    }
}

/// Tactile 24×24 refresh button with local hover/press state isolated from the sidebar list.
private struct SidebarRefreshButton: View {
    let emphasizeWarning: Bool
    let disabled: Bool
    let refreshing: Bool
    let action: () -> Void
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var hovering = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 6, style: .continuous)
        let activeHover = !disabled && hovering
        let fill: Color = {
            if emphasizeWarning {
                return Color.orange.opacity(activeHover ? (colorScheme == .dark ? 0.24 : 0.17) : (colorScheme == .dark ? 0.16 : 0.10))
            }
            if activeHover {
                return colorScheme == .dark ? Color.white.opacity(0.09) : Color.primary.opacity(0.06)
            }
            return colorScheme == .dark ? Color.white.opacity(0.04) : Color.primary.opacity(0.028)
        }()
        let border: Color = {
            if emphasizeWarning {
                return Color.orange.opacity(colorScheme == .dark ? 0.36 : 0.26)
            }
            return activeHover ? WorkbenchSurface.strongBorder(colorScheme) : WorkbenchSurface.hairlineBorder(colorScheme)
        }()

        Button(action: action) {
            Image(systemName: refreshing ? "hourglass" : "arrow.clockwise")
                .contentTransition(reduceMotion ? .identity : .opacity)
                .animation(SidebarMotion.fade(reduceMotion: reduceMotion), value: refreshing)
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(emphasizeWarning ? Color.orange : (activeHover ? Color.primary : Color.secondary))
                .frame(width: 24, height: 22)
                .background(fill, in: shape)
                .overlay {
                    shape.strokeBorder(border, lineWidth: 0.55)
                }
                .contentShape(shape)
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled && !refreshing ? 0.42 : 1)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.11), value: hovering)
        .onHover { hovering = $0 }
    }
}

struct FormulaSidebar: View {
    private enum SelectionDocumentKey: Hashable {
        case word(String)
        case powerpoint(String)
        case standalone(String)
    }

    private struct PendingRowSelection: Equatable {
        let id: Int
        let document: SelectionDocumentKey
    }

    private struct SelectionMarkFrame {
        var scaleY: CGFloat = 1
        var opacity: Double = 1
        var fillBoost: Double = 0
    }

    private struct ActiveSelectionRowBackground: View {
        let pulseToken: Int
        @Binding var consumedPulseToken: Int
        let colorScheme: ColorScheme
        @State private var trigger = 0

        var body: some View {
            let rowShape = RoundedRectangle(cornerRadius: WorkbenchMetrics.cardCornerRadius, style: .continuous)
            let baseOpacity = colorScheme == .dark ? 0.16 : 0.11
            let borderOpacity = colorScheme == .dark ? 0.28 : 0.18
            Color.clear
                .keyframeAnimator(initialValue: SelectionMarkFrame(), trigger: trigger) { _, frame in
                    ZStack(alignment: .leading) {
                        rowShape
                            .fill(Color.accentColor.opacity(baseOpacity + frame.fillBoost))
                            .overlay {
                                rowShape.strokeBorder(Color.accentColor.opacity(borderOpacity), lineWidth: 0.6)
                            }
                        Capsule(style: .continuous)
                            .fill(Color.accentColor)
                            .frame(width: 3, height: 22)
                            .padding(.leading, 4)
                            .scaleEffect(y: frame.scaleY, anchor: .center)
                            .opacity(frame.opacity)
                    }
                    .padding(.horizontal, 4)
                    .padding(.vertical, 1.5)
                } keyframes: { _ in
                    KeyframeTrack(\.scaleY) {
                        MoveKeyframe(0.38)
                        SpringKeyframe(1.06, duration: 0.13, spring: .snappy(duration: 0.13))
                        SpringKeyframe(1.0, duration: 0.13, spring: .smooth(duration: 0.13))
                    }
                    KeyframeTrack(\.opacity) {
                        MoveKeyframe(0.25)
                        LinearKeyframe(1.0, duration: 0.10)
                    }
                    KeyframeTrack(\.fillBoost) {
                        MoveKeyframe(0.08)
                        CubicKeyframe(0.0, duration: 0.24)
                    }
                }
                .onAppear {
                    consumePulseIfNeeded(pulseToken)
                }
                .onChange(of: pulseToken) { _, newValue in
                    consumePulseIfNeeded(newValue)
                }
        }

        private func consumePulseIfNeeded(_ token: Int) {
            guard token > 0, token > consumedPulseToken else { return }
            consumedPulseToken = token
            trigger = token
        }
    }

    let bridge: DesktopBridge
    @ObservedObject private var store: SidebarRenderStore
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AppStorage(SidebarThumbnailSurface.defaultsKey) private var thumbnailSurfaceRaw: String = SidebarThumbnailSurface.soft.rawValue
    @State private var showingFavorites = false
    @State private var documentQuery = ""
    @State private var favoritesQuery = ""
    @FocusState private var searchFocused: Bool
    @State private var pendingSelection: PendingRowSelection?
    @State private var activeSelectionPulseID: Int?
    @State private var activeSelectionPulseCount = 0
    @State private var consumedSelectionPulseCount = 0

    init(bridge: DesktopBridge) {
        self.bridge = bridge
        _store = ObservedObject(wrappedValue: bridge.sidebarStore)
    }

    private var snapshot: SidebarRenderSnapshot { store.snapshot }
    private func t(_ source: String) -> String { snapshot.language.text(source) }

    private var thumbnailSurface: SidebarThumbnailSurface {
        SidebarThumbnailSurface(rawValue: thumbnailSurfaceRaw) ?? .soft
    }

    private var currentSelectionDocumentKey: SelectionDocumentKey? {
        if isPowerPointDocument, let identity = snapshot.powerPointDocumentIdentity, !identity.isEmpty {
            return .powerpoint(identity)
        }
        if snapshot.fileCopyGeneration == nil, let identity = snapshot.wordDocumentIdentity, !identity.isEmpty {
            return .word(identity)
        }
        if !snapshot.documentPath.isEmpty {
            return .standalone(snapshot.documentPath)
        }
        return nil
    }

    private var english: Bool { snapshot.language.usesEnglish }
    private func label(_ zh: String, _ en: String) -> String { english ? en : zh }
    private var isPowerPointDocument: Bool {
        (snapshot.wordSessionActive && snapshot.activeNativeHost == "powerpoint") || snapshot.activeHost == "powerpoint"
    }
    private var sidebarDocumentTitle: String {
        SidebarFormulaPresentation.documentTitle(documentName: snapshot.documentName, isPowerPoint: isPowerPointDocument, english: english)
    }
    private var allItems: [SidebarFormula] { showingFavorites ? snapshot.favorites : snapshot.objects }
    private var searchQuery: Binding<String> { showingFavorites ? $favoritesQuery : $documentQuery }
    private var canRefreshWorkspace: Bool {
        !snapshot.busy && !snapshot.wordDocumentLoading && !snapshot.wordOutcomeUnknown && !snapshot.wordDocumentUnavailable
    }
    private var selectionUnavailable: Bool {
        snapshot.busy || showingFavorites && snapshot.wordSessionActive && (snapshot.readOnly || snapshot.wordOutcomeUnknown || snapshot.wordDocumentUnavailable) ||
            !showingFavorites && (snapshot.wordDocumentUnavailable || snapshot.wordOutcomeUnknown ||
                !snapshot.wordCatalogAvailable && (snapshot.wordDocumentLoading || snapshot.wordDocumentLoadFailed))
    }
    private var documentSwitchUnavailable: Bool { snapshot.busy || snapshot.wordOutcomeUnknown }
    private var wordListLoading: Bool {
        !showingFavorites && !snapshot.wordDocumentUnavailable &&
            (snapshot.wordDocumentLoading || snapshot.wordDocumentReadState == .loading)
    }
    private var documentOrdinals: [String: Int] {
        var counts: [String: Int] = [:]
        var ordinals: [String: Int] = [:]
        for document in snapshot.openWordDocuments {
            counts[document.name, default: 0] += 1
            ordinals[document.identity] = counts[document.name]
        }
        return ordinals
    }

    private var presentationOrdinals: [String: Int] {
        var counts: [String: Int] = [:]
        var ordinals: [String: Int] = [:]
        for presentation in snapshot.openPowerPointPresentations {
            counts[presentation.name, default: 0] += 1
            ordinals[presentation.identity] = counts[presentation.name]
        }
        return ordinals
    }

    var body: some View {
        let allItems = self.allItems
        let terms = SidebarFormula.searchTerms(in: searchQuery.wrappedValue)
        let isFiltering = !terms.isEmpty
        let items = isFiltering ? allItems.filter { $0.matchesSearch(terms: terms) } : allItems
        let totalCount = showingFavorites ? allItems.count : max(allItems.count, snapshot.wordDocumentTotal)
        let countLabel = isFiltering ? "\(items.count) / \(totalCount)" : "\(totalCount)"
        let hasStaleNumbers = !showingFavorites && snapshot.hasStaleNumbers
        let listComplete = !showingFavorites && !wordListLoading && !snapshot.wordDocumentUnavailable &&
            !snapshot.wordDocumentLoadFailed && snapshot.wordDocumentReadState == nil &&
            !snapshot.wordCatalogAvailable && snapshot.wordDocumentIdentity != nil &&
            snapshot.fileCopyGeneration == nil && !hasStaleNumbers && allItems.count == totalCount && totalCount > 0
        // Word can publish one clickable placeholder for every position before
        // reading its contents. Only use rows with data in the progress count.
        let availableCount = wordListLoading ? allItems.lazy.filter { item in
            item.numberStatus == "catalogue" || item.numberStatus == "snapshot" ||
                item.readOnly || !item.latex.isEmpty || item.numberText != nil || item.image != nil
        }.count : allItems.count
        let selectedID = showingFavorites ? nil : snapshot.selected
        let selectionIsLoaded = selectedID.map { id in
            (allItems.indices.contains(id) && allItems[id].id == id) || allItems.contains { $0.id == id }
        } ?? false
        let selectionIsInResults = isFiltering ? (selectedID.map { id in items.contains { $0.id == id } } ?? false) : selectionIsLoaded

        VStack(spacing: 0) {
            Picker(t("公式来源"), selection: $showingFavorites) {
                Text(t("文档")).tag(false)
                Text(t("收藏夹")).tag(true)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .padding(.horizontal, 14)
            .padding(.top, 12)
            .padding(.bottom, 10)

            if !showingFavorites {
                VStack(alignment: .leading, spacing: 5) {
                    Menu {
                        Section("Word") {
                            wordDocumentMenuItems
                        }
                        Section("PowerPoint") {
                            powerPointPresentationMenuItems
                        }
                        Divider()
                        Button(t("刷新文档列表")) {
                            bridge.invoke("nativeRefreshWordDocumentList")
                        }
                    } label: {
                        SidebarDocumentSwitcherLabel(
                            product: isPowerPointDocument ? .powerpoint : .word,
                            title: sidebarDocumentTitle
                        )
                    }
                    .menuStyle(.button)
                    .buttonStyle(.plain)
                    .menuIndicator(.hidden)
                    .help(sidebarDocumentTitle)
                    .accessibilityLabel(t(isPowerPointDocument ? "切换文档" : "切换 Word 文档"))
                    .accessibilityValue(sidebarDocumentTitle)

                    if snapshot.fileCopyGeneration != nil {
                        fileCopyConnection
                            .padding(.horizontal, 6)
                            .padding(.bottom, 2)
                    }
                    if isPowerPointDocument && snapshot.powerPointRefreshFailed {
                        Button {
                            bridge.invoke("nativeRefreshPowerPointPresentation")
                        } label: {
                            Label(label("目录更新失败，仍显示上次的列表。点击重试", "Refresh failed. Showing the previous list. Retry"), systemImage: "arrow.clockwise")
                                .font(.caption)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .buttonStyle(.link)
                        .disabled(!canRefreshWorkspace)
                        .padding(.horizontal, 6)
                        .padding(.bottom, 2)
                    } else if isPowerPointDocument && snapshot.powerPointSnapshotSource == "disk-fallback" {
                        Label(label("当前显示上次保存版本", "Showing the last saved version"), systemImage: "clock.arrow.circlepath")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.horizontal, 6)
                            .padding(.bottom, 2)
                    }
                    if !isPowerPointDocument && snapshot.wordDocumentUnavailable {
                        Label(t("文档连接已结束，草稿已保留。"), systemImage: "exclamationmark.circle.fill")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .labelStyle(.titleAndIcon)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.horizontal, 6)
                            .padding(.bottom, 2)
                            .accessibilityLabel(t("文档连接已结束，草稿已保留。"))
                    }
                }
                .padding(5)
                .frame(maxWidth: .infinity, alignment: .leading)
                .workbenchCard(cornerRadius: WorkbenchMetrics.cardCornerRadius)
                .padding(.horizontal, 14)
                .padding(.bottom, 6)
            }

            HStack(spacing: 6) {
                Text(t(showingFavorites ? "模板收藏" : "当前文档的公式"))
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(.primary.opacity(0.88))
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
                Spacer(minLength: 4)
                Text(countLabel)
                    .font(.system(size: 10.5, weight: .medium, design: .rounded))
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
                    .padding(.horizontal, 6.5)
                    .padding(.vertical, 2)
                    .background(WorkbenchSurface.recessedFill(colorScheme), in: Capsule(style: .continuous))
                    .overlay {
                        Capsule(style: .continuous)
                            .strokeBorder(WorkbenchSurface.hairlineBorder(colorScheme), lineWidth: 0.5)
                    }
                    .fixedSize()
                    .accessibilityLabel(isFiltering
                        ? label("\(items.count) 项匹配，共 \(totalCount) 项", "\(items.count) \(items.count == 1 ? "match" : "matches") out of \(totalCount)")
                        : countLabel)

                if !showingFavorites && snapshot.fileCopyGeneration == nil && (!isPowerPointDocument || snapshot.powerPointDocumentIdentity != nil) {
                    let staleWarning = !isPowerPointDocument && hasStaleNumbers && !snapshot.wordDocumentLoading
                    SidebarRefreshButton(
                        emphasizeWarning: staleWarning,
                        disabled: !canRefreshWorkspace,
                        refreshing: wordListLoading || snapshot.wordDocumentRebinding
                    ) {
                        if isPowerPointDocument {
                            bridge.invoke("nativeRefreshPowerPointPresentation")
                        } else {
                            bridge.invoke("nativeRefreshWordWorkspace")
                        }
                    }
                    .fixedSize()
                    .accessibilityLabel(t(isPowerPointDocument ? "刷新当前 PowerPoint 演示文稿" : "刷新当前 Word 文档"))
                    .help(isPowerPointDocument
                        ? t("刷新当前 PowerPoint 演示文稿")
                        : hasStaleNumbers
                        ? label("Word 中的编号已更新；点击重新读取文档快照。", "Numbers changed in Word. Click to reload the document snapshot.")
                        : t(allItems.isEmpty ? "刷新当前 Word 文档" : "编号来自文档快照；在 Word 更新后请刷新。"))
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 7)

            if !isPowerPointDocument && (wordListLoading || listComplete) {
                wordListProgress(availableCount: availableCount, totalCount: totalCount, complete: listComplete)
                    .id(currentSelectionDocumentKey)
            } else if !showingFavorites && !isPowerPointDocument && (!allItems.isEmpty || snapshot.wordDocumentContextMissing) {
                freshnessBanner(allItems: allItems, hasStaleNumbers: hasStaleNumbers)
            }
            if !allItems.isEmpty || isFiltering || wordListLoading {
                searchField(isFiltering: isFiltering)
            }
            if items.isEmpty {
                emptyStateArea(allItems: allItems, isFiltering: isFiltering)
            } else {
                ScrollViewReader { scroll in
                List {
                    ForEach(items) { item in
                        let catalogPlaceholder = !showingFavorites && snapshot.wordCatalogAvailable &&
                            item.latex.isEmpty && item.image == nil && item.numberText == nil &&
                            item.numberStatus == "pending" && !item.readOnly
                        let isSelected = selectedID == item.id
                        let alreadyOpen = !showingFavorites && isSelected && snapshot.wordSessionActive && !snapshot.wordSessionIsInsertion
                        Button {
                            guard !alreadyOpen else { return }
                            if !showingFavorites, !item.needsRefresh,
                               (snapshot.selected != item.id || !snapshot.wordSessionActive),
                               let document = currentSelectionDocumentKey {
                                pendingSelection = PendingRowSelection(id: item.id, document: document)
                            }
                            bridge.invoke(showingFavorites ? "nativeFavorite" : "nativeSelectObject", argument: item.id)
                        } label: {
                            SidebarFormulaRowView(
                                thumbnailIdentity: ObjectIdentifier(item.thumbnailStore),
                                item: SidebarFormulaPresentation.rowContent(item),
                                showingFavorites: showingFavorites,
                                isPowerPointDocument: isPowerPointDocument,
                                catalogPlaceholder: catalogPlaceholder,
                                selected: isSelected,
                                selectionUnavailable: selectionUnavailable,
                                wordSessionActive: snapshot.wordSessionActive,
                                language: snapshot.language,
                                colorScheme: colorScheme,
                                thumbnailSurface: thumbnailSurface,
                                reduceMotion: reduceMotion
                            )
                            .equatable()
                        }
                        .buttonStyle(.plain)
                        .disabled(selectionUnavailable)
                        .accessibilityLabel(rowAccessibilityLabel(item, selected: isSelected))
                        .accessibilityValue(item.latex)
                        .accessibilityHint(item.readOnly || item.needsRefresh ? rowDetail(item) : "")
                        .accessibilityAddTraits(isSelected ? .isSelected : [])
                        .background {
                            let thumbnailDocument = snapshot.documentPath
                            let fileCopyGeneration = snapshot.fileCopyGeneration
                            let documentIdentity = fileCopyGeneration == nil ? (isPowerPointDocument ? snapshot.powerPointDocumentIdentity : snapshot.wordDocumentIdentity) : nil
                            let deckRevision = isPowerPointDocument ? snapshot.powerPointSnapshotRevision : nil
                            let canRequest = fileCopyGeneration != nil || snapshot.wordSessionActive || documentIdentity != nil
                            SidebarThumbnailObserver(store: item.thumbnailStore) {
                                FormulaThumbnailVisibility(key: "\(thumbnailDocument):\(documentIdentity ?? ""):\(fileCopyGeneration ?? 0):\(deckRevision ?? 0):\(item.id)", enabled: canRequest && !item.needsRefresh && !showingFavorites && !snapshot.wordCatalogAvailable && item.image == nil && (item.imageDeferred || !item.readOnly || !item.latex.isEmpty)) {
                                    thumbnailVisibility(item.id, document: thumbnailDocument, documentIdentity: documentIdentity, fileCopyGeneration: fileCopyGeneration, deckRevision: deckRevision, visible: true)
                                } onHidden: {
                                    thumbnailVisibility(item.id, document: thumbnailDocument, documentIdentity: documentIdentity, fileCopyGeneration: fileCopyGeneration, deckRevision: deckRevision, visible: false)
                                }
                            }
                        }
                        .listRowBackground(
                            rowSelectionBackground(for: item.id)
                                .animation(SidebarMotion.fade(reduceMotion: reduceMotion), value: isSelected)
                        )
                        .contextMenu {
                            Button(t(showingFavorites ? "使用此收藏" : item.readOnly ? "查看公式" : "编辑公式")) {
                                guard !alreadyOpen else { return }
                                bridge.invoke(showingFavorites ? "nativeFavorite" : "nativeSelectObject", argument: item.id)
                            }.disabled(selectionUnavailable)
                            Button(t("复制 LaTeX")) {
                                bridge.invoke("nativeCopyEquationLatex", argument: item.latex)
                            }.disabled(item.latex.isEmpty)
                            if showingFavorites {
                                FavoriteManagementMenu(bridge: bridge, item: item, english: english)
                            } else {
                                if !isPowerPointDocument, snapshot.fileCopyGeneration == nil, let documentIdentity = snapshot.wordDocumentIdentity {
                                    Button(bridge.t("定位原文位置")) {
                                        bridge.revealWordFormula(item.id, documentIdentity: documentIdentity, revealToken: item.revealToken)
                                    }
                                    .disabled(!snapshot.canRevealWordFormula)
                                }
                                Button(t("查看原生设置")) {
                                    if !alreadyOpen { bridge.invoke("nativeSelectObject", argument: item.id) }
                                    bridge.inspectorTab = .style
                                    bridge.showInspector = true
                                }.disabled(selectionUnavailable)
                            }
                        }
                        .help(rowDetail(item))
                        .id(item.id)
                    }
                }
                .listStyle(.sidebar)
                .scrollContentBackground(.hidden)
                .onAppear {
                    if !isFiltering { revealSelection(using: scroll, selectionIsInResults: selectionIsInResults) }
                }
                .onChange(of: snapshot.selected) { _, selected in
                    if !showingFavorites,
                       let selected,
                       let pending = pendingSelection,
                       pending.id == selected,
                       pending.document == currentSelectionDocumentKey {
                        pendingSelection = nil
                        if !reduceMotion {
                            activeSelectionPulseID = selected
                            activeSelectionPulseCount += 1
                        }
                    } else if let selected, selected != pendingSelection?.id {
                        pendingSelection = nil
                        if selected != activeSelectionPulseID {
                            activeSelectionPulseID = nil
                        }
                    }
                    revealSelection(using: scroll, selectionIsInResults: selectionIsInResults)
                }
                .onChange(of: selectionIsLoaded) { _, isLoaded in
                    if isLoaded { revealSelection(using: scroll, selectionIsInResults: selectionIsInResults) }
                }
                .onChange(of: currentSelectionDocumentKey) { _, _ in
                    revealSelection(using: scroll, selectionIsInResults: selectionIsInResults)
                }
                .onChange(of: showingFavorites) { _, favorites in
                    if !favorites && !isFiltering { revealSelection(using: scroll, selectionIsInResults: selectionIsInResults) }
                }
                .onChange(of: snapshot.wordPresentationRevision) { _, _ in
                    // A retained window can be hidden while its list is being
                    // populated. Retry after it has had a layout pass, even if
                    // the selected id is the same as in the previous session.
                    revealSelection(using: scroll, selectionIsInResults: selectionIsInResults, after: .milliseconds(150))
                }
                }
            }
            HStack(spacing: 6) {
                WordInsertionMenu(bridge: bridge)
                    .menuStyle(.borderlessButton)
                    .modifier(WorkbenchMenuSurface())
            }
            .font(.system(size: 11.5, weight: .medium))
            .disabled(snapshot.busy || snapshot.wordOutcomeUnknown)
            .padding(.horizontal, 12)
            .modifier(WorkbenchFooter())
        }
        .onChange(of: showingFavorites) { _, _ in
            pendingSelection = nil
        }
        .onChange(of: currentSelectionDocumentKey) { _, _ in
            pendingSelection = nil
            activeSelectionPulseID = nil
        }
        .onChange(of: snapshot.messageError) { _, isError in
            if isError { pendingSelection = nil }
        }
        .onChange(of: snapshot.wordDocumentUnavailable) { _, unavailable in
            if unavailable { pendingSelection = nil }
        }
        .onChange(of: snapshot.wordOutcomeUnknown) { _, unknown in
            if unknown { pendingSelection = nil }
        }
        .onChange(of: snapshot.wordSessionIsInsertion) { _, isInsertion in
            if isInsertion { pendingSelection = nil }
        }
    }

    @ViewBuilder
    private func emptyStateArea(allItems: [SidebarFormula], isFiltering: Bool) -> some View {
        if allItems.isEmpty && wordListLoading {
            SidebarSkeleton()
        } else {
            VStack(spacing: 0) {
                Spacer(minLength: 12)
                if !showingFavorites && allItems.isEmpty && !snapshot.wordDocumentUnavailable &&
                    (snapshot.wordDocumentReadState == .failed || snapshot.wordDocumentLoadFailed) {
                    WorkbenchEmptyStateCard(
                        icon: "exclamationmark.triangle",
                        tint: .orange,
                        title: label("未能读取当前文档", "Couldn't Read This Document"),
                        subtitle: label("文档公式列表暂未载入，当前草稿不受影响。", "The equation list could not load. Your current draft is safe.")
                    ) {
                        Button {
                            bridge.invoke("nativeRetryWordDocumentRead")
                        } label: {
                            Label(label("重试载入", "Retry"), systemImage: "arrow.clockwise")
                                .font(.system(size: 11.5, weight: .medium))
                        }
                        .buttonStyle(WorkbenchButtonStyle(tint: .orange, surface: true, horizontalPadding: 12))
                        .disabled(!canRefreshWorkspace)
                    }
                } else if !showingFavorites, !isPowerPointDocument, let notice = SidebarFormulaPresentation.ommlNotice(snapshot) {
                    WorkbenchEmptyStateCard(
                        icon: "doc.text",
                        tint: .secondary,
                        title: label("文档含 Word 原生公式", "Native Word Equations"),
                        subtitle: notice
                    )
                } else if !showingFavorites && allItems.isEmpty && snapshot.wordDocumentReadState == .empty {
                    WorkbenchEmptyStateCard(
                        icon: "function",
                        tint: .secondary,
                        title: label("当前文档暂无公式", "No Equations in This Document"),
                        subtitle: label("可从底部「插入到 Word」或 Word 顶栏插入第一条公式。", "Use Insert into Word below or the Word ribbon to add your first equation.")
                    )
                } else if isFiltering {
                    WorkbenchEmptyStateCard(
                        icon: "magnifyingglass",
                        tint: .accentColor,
                        title: wordListLoading
                            ? label("已读取内容中没有匹配", "No matches in loaded content")
                            : t("没有匹配的公式"),
                        subtitle: showingFavorites
                            ? label("试试公式中的 LaTeX，可用空格组合搜索。", "Search within the LaTeX. Use spaces to combine terms.")
                            : t("试试正文编号、LaTeX 或位置序号；空格可组合搜索。")
                    ) {
                        Button(action: clearSearch) {
                            Text(t("清除搜索"))
                                .font(.system(size: 11.5, weight: .medium))
                        }
                        .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 12))
                    }
                } else if !showingFavorites && isPowerPointDocument && snapshot.wordSessionIsInsertion {
                    WorkbenchEmptyStateCard(
                        icon: "play.rectangle",
                        tint: WorkbenchIconPalette.color(for: .presetSlide, colorScheme: colorScheme),
                        title: label("新建 PowerPoint 公式", "New PowerPoint Equation"),
                        subtitle: label("输入公式后点击“完成并插入”，即可插入到当前幻灯片。", "Type an equation and click Finish and Insert to add it to the current slide.")
                    )
                } else if showingFavorites {
                    WorkbenchEmptyStateCard(
                        icon: "star",
                        tint: WorkbenchIconPalette.color(for: .favorite, colorScheme: colorScheme),
                        title: t("暂无收藏"),
                        subtitle: label("点击上方模板栏的星标，将常用公式收入收藏夹。", "Click the star in the template bar to save frequent equations here.")
                    )
                } else {
                    WorkbenchEmptyStateCard(
                        icon: "doc.text",
                        tint: .accentColor,
                        title: t("打开 Word 或 PowerPoint 公式"),
                        subtitle: t("文档或幻灯片中的 MathType 公式会显示在这里。")
                    ) {
                        if !snapshot.wordSessionActive {
                            VStack(spacing: 8) {
                                Button {
                                    bridge.invoke("nativeOpen")
                                } label: {
                                    Label(label("打开 Word 副本…", "Open Word Copy…"), systemImage: "folder")
                                        .font(.system(size: 11.5, weight: .medium))
                                }
                                .buttonStyle(WorkbenchButtonStyle(tint: .accentColor, surface: true, horizontalPadding: 12))
                                .disabled(snapshot.busy || snapshot.wordOutcomeUnknown)

                                if !snapshot.wordWorkspaceConnected && !snapshot.powerPointWorkspaceConnected {
                                    Button {
                                        bridge.officePluginPresentation.present(showsSkillFirst: false, preferredHost: nil)
                                    } label: {
                                        Text(label("配置 Office 插件…", "Set Up Office Add-ins…"))
                                            .font(.system(size: 11, weight: .medium))
                                            .foregroundStyle(.secondary)
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                        }
                    }
                }
                Spacer(minLength: 24)
            }
        }
    }

    private func searchField(isFiltering: Bool) -> some View {
        let fieldShape = RoundedRectangle(cornerRadius: WorkbenchMetrics.cornerRadius, style: .continuous)
        return HStack(spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(searchFocused ? Color.accentColor : Color.secondary)
                    .accessibilityHidden(true)
                TextField(showingFavorites ? label("搜索收藏", "Find favorites") : label("搜索公式", "Find equations"), text: searchQuery)
                    .textFieldStyle(.plain)
                    .focused($searchFocused)
                    .accessibilityLabel(showingFavorites ? label("搜索收藏", "Search favorites") : t("搜索编号、公式或 LaTeX"))
                if isFiltering {
                    Button(action: clearSearch) {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(.secondary)
                            .frame(width: 20, height: 20)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help(t("清除搜索"))
                    .accessibilityLabel(t("清除搜索"))
                }
            }
            .font(.callout)
            .frame(height: 28)
            .padding(.horizontal, 8)
            .background(WorkbenchSurface.recessedFill(colorScheme), in: fieldShape)
            .overlay {
                fieldShape
                    .strokeBorder(
                        searchFocused ? Color.accentColor.opacity(0.75) : WorkbenchSurface.hairlineBorder(colorScheme),
                        lineWidth: searchFocused ? 0.75 : 0.6
                    )
                    .allowsHitTesting(false)
            }
            .overlay {
                if !searchFocused {
                    fieldShape.strokeBorder(
                        LinearGradient(colors: [WorkbenchSurface.topSpecular(colorScheme), .clear],
                                       startPoint: .top, endPoint: .center),
                        lineWidth: 0.5
                    )
                    .allowsHitTesting(false)
                }
            }

            if colorScheme == .dark {
                let isSoft = thumbnailSurface == .soft
                Button {
                    thumbnailSurfaceRaw = thumbnailSurface.toggled().rawValue
                } label: {
                    HStack(spacing: 4) {
                        Circle()
                            .fill(isSoft ? Color(red: 0.16, green: 0.17, blue: 0.20) : Color(red: 0.94, green: 0.94, blue: 0.93))
                            .overlay {
                                Circle().strokeBorder(Color.white.opacity(isSoft ? 0.35 : 0.15), lineWidth: 0.75)
                            }
                            .frame(width: 8, height: 8)
                            .accessibilityHidden(true)
                        Text(isSoft ? label("柔底", "Soft") : label("纸面", "Paper"))
                            .font(.system(size: 10.5, weight: .medium))
                            .lineLimit(1)
                    }
                }
                .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 7, cornerRadius: WorkbenchMetrics.cornerRadius))
                .fixedSize()
                .help(label(
                    "切换深色模式下缩略图卡片底面（柔底 / 纸面），仅影响目录预览显示，不改变公式导出颜色。",
                    "Switch dark-mode thumbnail card surface (Soft / Paper). Affects sidebar preview only; exported colors stay unchanged."
                ))
                .accessibilityLabel(label("深色目录卡片底面", "Dark sidebar card surface"))
                .accessibilityValue(isSoft ? label("柔底", "Soft") : label("纸面", "Paper"))
            }
        }
        .padding(.horizontal, 14)
        .padding(.bottom, 8)
    }

    private func clearSearch() {
        searchQuery.wrappedValue = ""
        searchFocused = !allItems.isEmpty
    }

    @ViewBuilder
    private var fileCopyConnection: some View {
        let writable = snapshot.openWordDocuments.filter { !$0.readOnly }
        let connect = label("连接到 Word 中的文档", "Connect to a document in Word")
        Label(label("文件副本 · 编辑后需另存", "File copy · Save edits as a copy"), systemImage: "doc.on.doc")
            .font(.caption)
            .foregroundStyle(.secondary)
        if snapshot.wordWorkspaceConnected, let target = writable.first {
            Group {
                if writable.count == 1 {
                    Button(connect) {
                        bridge.invoke("nativeChooseWordDocument", argument: target.identity)
                    }
                    .help(target.name)
                } else {
                    Menu(connect) { wordDocumentMenuItems }
                }
            }
            .controlSize(.small)
            .disabled(documentSwitchUnavailable)
        }
    }

    @ViewBuilder
    private var wordDocumentMenuItems: some View {
        if snapshot.openWordDocuments.isEmpty {
            Text(t(snapshot.wordWorkspaceConnected ? "没有打开的 Word 文档" : "尚未连接 Word"))
                .foregroundStyle(.secondary)
        } else {
            ForEach(snapshot.openWordDocuments) { document in
                let selected = !isPowerPointDocument && snapshot.isCurrentWordDocument(document.identity)
                let duplicate = snapshot.openWordDocuments.filter { $0.name == document.name }.count > 1
                let title = duplicate ? "\(document.name) (\(documentOrdinals[document.identity] ?? 1))" : document.name
                Button {
                    bridge.invoke("nativeChooseWordDocument", argument: document.identity)
                } label: {
                    HStack {
                        Text(title)
                        if document.readOnly { Text("· " + t("只读")) }
                        Spacer()
                        if selected { Image(systemName: "checkmark") }
                    }
                }
                .disabled(documentSwitchUnavailable || document.readOnly || selected)
            }
        }
    }

    @ViewBuilder
    private var powerPointPresentationMenuItems: some View {
        if snapshot.openPowerPointPresentations.isEmpty {
            if isPowerPointDocument {
                Button {} label: {
                    HStack {
                        Text(sidebarDocumentTitle)
                        Spacer()
                        Image(systemName: "checkmark")
                    }
                }
                .disabled(true)
            } else {
                Text(t(snapshot.powerPointWorkspaceConnected ? "没有打开的 PowerPoint 演示文稿" : "尚未连接 PowerPoint"))
                    .foregroundStyle(.secondary)
            }
        } else {
            ForEach(snapshot.openPowerPointPresentations) { presentation in
                let selected = isPowerPointDocument && presentation.identity == snapshot.powerPointDocumentIdentity
                let duplicate = snapshot.openPowerPointPresentations.filter { $0.name == presentation.name }.count > 1
                let title = duplicate ? "\(presentation.name) (\(presentationOrdinals[presentation.identity] ?? 1))" : presentation.name
                Button {
                    bridge.invoke("nativeChoosePowerPointPresentation", argument: presentation.identity)
                } label: {
                    HStack {
                        Text(title)
                        if presentation.readOnly { Text("· " + t("只读")) }
                        Spacer()
                        if selected { Image(systemName: "checkmark") }
                    }
                }
                .disabled(documentSwitchUnavailable || selected)
            }
        }
    }

    private func numberText(for item: SidebarFormula) -> String {
        SidebarFormulaPresentation.rowBadgeText(for: item, isPowerPoint: isPowerPointDocument, localize: t, english: english)
    }

    private func rowDetail(_ item: SidebarFormula) -> String {
        if snapshot.language.usesEnglish, let detailEnglish = item.detailEnglish { return detailEnglish }
        return t(item.detail)
    }

    private func rowAccessibilityLabel(_ item: SidebarFormula, selected: Bool) -> String {
        let position = item.position ?? item.id + 1
        if showingFavorites { return item.title ?? label("收藏公式 \(position)", "Favorite equation \(position)") }

        var parts = [label("文档位置 \(position)", "Equation at position \(position)")]
        if let number = item.numberText {
            parts.append(label("编号 \(number)", "Number \(number)"))
        } else {
            parts.append(numberText(for: item))
        }
        if item.needsRefresh || item.numberStatus == "stale" { parts.append(t("待刷新")) }
        if item.readOnly { parts.append(t("只读")) }
        if selected { parts.append(label("已选中", "Selected")) }
        return parts.joined(separator: label("，", ", "))
    }

    private func wordListProgress(availableCount: Int, totalCount: Int, complete: Bool) -> some View {
        let title = complete
            ? label("载入完成", "Equations loaded")
            : availableCount == totalCount && totalCount > 0
            ? label("正在核对全文", "Checking document")
            : label("正在载入公式", "Loading equations")
        return SidebarLoadProgressBanner(
            title: title,
            availableCount: availableCount,
            totalCount: totalCount,
            complete: complete,
            reduceMotion: reduceMotion
        )
    }

    @ViewBuilder
    private func freshnessBanner(allItems: [SidebarFormula], hasStaleNumbers: Bool) -> some View {
        let pendingCount = allItems.lazy.filter { $0.numberStatus == "pending" }.count
        let bannerShape = RoundedRectangle(cornerRadius: WorkbenchMetrics.cardCornerRadius, style: .continuous)
        if snapshot.wordDocumentContextMissing {
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .top, spacing: 6) {
                    Image(systemName: "link.badge.plus")
                        .font(.caption).foregroundStyle(.orange).padding(.top, 1)
                    Text(snapshot.wordDocumentRebinding
                        ? label("正在重新读取此公式所属文档… 当前草稿已保留。", "Reading the Word document for this equation… Your draft is kept.")
                        : snapshot.wordDocumentRebindFailed
                        ? snapshot.language.rebindFailureMessage(snapshot.wordDocumentRebindFailureReason)
                        : label("未读取此公式所属文档，当前仅编辑单条公式；重新读取不会丢失草稿。", "Document context was not captured; editing this equation only. Re-reading keeps your draft."))
                        .font(.caption).foregroundStyle(.primary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                HStack {
                    Spacer()
                    Button(snapshot.wordDocumentRebinding
                        ? label("正在读取…", "Reading…")
                        : label("重新读取所属文档", "Read Document")) {
                        bridge.invoke("nativeRebindWordDocument")
                    }
                    .controlSize(.mini)
                    .disabled(!canRefreshWorkspace || snapshot.wordDocumentRebinding)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 10).padding(.vertical, 8)
            .background(WorkbenchSurface.bannerFill(tint: .orange, colorScheme), in: bannerShape)
            .overlay {
                bannerShape
                    .strokeBorder(WorkbenchSurface.bannerBorder(tint: .orange, colorScheme), lineWidth: 0.6)
                    .allowsHitTesting(false)
            }
            .padding(.horizontal, 14).padding(.bottom, 8)
        } else if snapshot.wordDocumentLoadFailed {
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .top, spacing: 6) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.caption).foregroundStyle(.orange).padding(.top, 1)
                    Text(snapshot.wordCatalogAvailable
                        ? label("全文数据未能载入，仍可按位置打开公式。", "Full document data could not load. Open equations by position.")
                        : t("列表未能载入，当前公式仍可编辑。"))
                        .font(.caption).foregroundStyle(.primary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                HStack {
                    Spacer()
                    Button(label("重试载入", "Retry")) {
                        bridge.invoke("nativeRefreshWordWorkspace")
                    }
                    .controlSize(.mini)
                    .disabled(!canRefreshWorkspace)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 10).padding(.vertical, 8)
            .background(WorkbenchSurface.bannerFill(tint: .orange, colorScheme), in: bannerShape)
            .overlay {
                bannerShape
                    .strokeBorder(WorkbenchSurface.bannerBorder(tint: .orange, colorScheme), lineWidth: 0.6)
                    .allowsHitTesting(false)
            }
            .padding(.horizontal, 14).padding(.bottom, 8)
        } else if hasStaleNumbers {
            VStack(alignment: .leading, spacing: 5) {
                HStack(alignment: .center, spacing: 6) {
                    Image(systemName: "arrow.triangle.2.circlepath")
                        .font(.caption.weight(.semibold)).foregroundStyle(.orange)
                    Text(label("编号快照待刷新", "Number snapshot outdated"))
                        .font(.caption.weight(.semibold))
                    Spacer(minLength: 4)
                    Button(label("刷新", "Refresh")) {
                        bridge.invoke("nativeRefreshWordWorkspace")
                    }
                    .controlSize(.mini)
                    .disabled(!canRefreshWorkspace)
                }
                Text(
                    snapshot.wordSessionActive
                        ? label("Word 中已有编号更新；列表暂留旧快照。保存或取消当前编辑后会自动同步，草稿无改动时可直接刷新。", "Numbers changed in Word; previous rows stay visible. Syncs after this edit, or refresh when clean.")
                        : label("Word 中已有编号更新；列表暂留旧快照，点击刷新可重新同步。", "Numbers changed in Word; previous rows stay visible until refreshed.")
                )
                .font(.caption2).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 10).padding(.vertical, 8)
            .background(WorkbenchSurface.bannerFill(tint: .orange, colorScheme), in: bannerShape)
            .overlay {
                bannerShape
                    .strokeBorder(WorkbenchSurface.bannerBorder(tint: .orange, colorScheme), lineWidth: 0.6)
                    .allowsHitTesting(false)
            }
            .padding(.horizontal, 14).padding(.bottom, 8)
        } else if pendingCount > 0 {
            Text(label("部分编号待载入（\(pendingCount) 项）；当前可继续编辑。", "\(pendingCount) equation numbers pending; editing stays available."))
                .monospacedDigit()
                .font(.caption2).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 14).padding(.bottom, 6)
        }
    }

    private var staticSelectionBackground: some View {
        let rowShape = RoundedRectangle(cornerRadius: WorkbenchMetrics.cardCornerRadius, style: .continuous)
        return ZStack(alignment: .leading) {
            rowShape
                .fill(Color.accentColor.opacity(colorScheme == .dark ? 0.16 : 0.11))
                .overlay {
                    rowShape.strokeBorder(Color.accentColor.opacity(colorScheme == .dark ? 0.28 : 0.18), lineWidth: 0.6)
                }
            Capsule(style: .continuous)
                .fill(Color.accentColor)
                .frame(width: 3, height: 22)
                .padding(.leading, 4)
        }
        .padding(.horizontal, 4)
        .padding(.vertical, 1.5)
    }

    @ViewBuilder
    private func rowSelectionBackground(for itemID: Int) -> some View {
        if !showingFavorites && snapshot.selected == itemID {
            if reduceMotion {
                staticSelectionBackground
            } else {
                ActiveSelectionRowBackground(
                    pulseToken: activeSelectionPulseID == itemID ? activeSelectionPulseCount : 0,
                    consumedPulseToken: $consumedSelectionPulseCount,
                    colorScheme: colorScheme
                )
            }
        } else {
            Color.clear
        }
    }

    private func revealSelection(using scroll: ScrollViewProxy, selectionIsInResults: Bool, after delay: DispatchTimeInterval = .milliseconds(0)) {
        guard !showingFavorites, selectionIsInResults, let selected = snapshot.selected else { return }
        let document = currentSelectionDocumentKey, path = snapshot.documentPath
        let query = documentQuery, revision = snapshot.wordPresentationRevision
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
            guard !showingFavorites, currentSelectionDocumentKey == document, documentQuery == query,
                  snapshot.documentPath == path, snapshot.wordPresentationRevision == revision,
                  snapshot.selected == selected else { return }
            scroll.scrollTo(selected, anchor: .center)
        }
    }
    private func thumbnailVisibility(_ index: Int, document: String, documentIdentity: String?, fileCopyGeneration: Int?, deckRevision: Int?, visible: Bool) {
        let target = DesktopBridge.ThumbnailTarget(index: index, path: document, identity: documentIdentity,
                                                   generation: fileCopyGeneration, deckRevision: deckRevision)
        bridge.reportThumbnail(target, visible: visible)
    }
}

private struct SidebarThumbnailObserver<Content: View>: View {
    @ObservedObject var store: SidebarThumbnailStore
    @ViewBuilder let content: () -> Content
    var body: some View { content() }
}

private struct SidebarFormulaRowView: View, Equatable {
    let thumbnailIdentity: ObjectIdentifier
    let item: SidebarFormula
    let showingFavorites: Bool
    let isPowerPointDocument: Bool
    let catalogPlaceholder: Bool
    let selected: Bool
    let selectionUnavailable: Bool
    let wordSessionActive: Bool
    let language: InterfaceLanguage
    let colorScheme: ColorScheme
    let thumbnailSurface: SidebarThumbnailSurface
    let reduceMotion: Bool

    private var english: Bool { language.usesEnglish }
    private func label(_ zh: String, _ en: String) -> String { english ? en : zh }
    private func t(_ source: String) -> String { language.text(source) }

    private var hasStructuredBadge: Bool {
        if isPowerPointDocument {
            if let slideIndex = item.slideIndex, slideIndex > 0 { return true }
            if let number = item.numberText?.trimmingCharacters(in: .whitespacesAndNewlines), !number.isEmpty { return true }
            return false
        }
        return item.numberText != nil
    }

    var body: some View {
        HStack(spacing: 8) {
            if !showingFavorites {
                Text("\(item.position ?? item.id + 1)")
                    .font(.system(size: 11, weight: selected ? .semibold : .regular, design: .rounded))
                    .monospacedDigit()
                    .foregroundStyle(selected ? Color.accentColor : Color.secondary)
                    .fixedSize()
                    .frame(minWidth: 22, alignment: .trailing)
                    .help(t("文档位置序号"))
            }
            if catalogPlaceholder {
                Text(label("打开公式", "Open equation"))
                    .font(.callout)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
            } else {
                VStack(alignment: .leading, spacing: 4) {
                    if showingFavorites, let title = item.title {
                        Text(title)
                            .font(.system(size: 11.5, weight: .semibold))
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    if !showingFavorites {
                        HStack(spacing: 5) {
                            let isStale = item.needsRefresh || (!isPowerPointDocument && item.numberStatus == "stale")
                            let badgeText = SidebarFormulaPresentation.rowBadgeText(for: item, isPowerPoint: isPowerPointDocument, localize: t, english: english)
                            if hasStructuredBadge {
                                Text(badgeText)
                                    .font(.system(size: 10.5, weight: .semibold, design: .rounded))
                                    .monospacedDigit()
                                    .foregroundStyle(isStale ? Color.secondary : (selected ? Color.accentColor : Color.primary.opacity(0.88)))
                                    .lineLimit(1)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 1.5)
                                    .background(
                                        selected
                                            ? Color.accentColor.opacity(colorScheme == .dark ? 0.22 : 0.13)
                                            : WorkbenchSurface.recessedFill(colorScheme),
                                        in: Capsule(style: .continuous)
                                    )
                                    .overlay {
                                        Capsule(style: .continuous)
                                            .strokeBorder(
                                                selected
                                                    ? Color.accentColor.opacity(colorScheme == .dark ? 0.34 : 0.22)
                                                    : WorkbenchSurface.hairlineBorder(colorScheme),
                                                lineWidth: 0.5
                                            )
                                    }
                            } else {
                                Text(badgeText)
                                    .font(.system(size: 10.5, weight: .regular))
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            if isStale {
                                Text(t("待刷新"))
                                    .font(.system(size: 10, weight: .medium))
                                    .foregroundStyle(.orange)
                                    .lineLimit(1)
                                    .padding(.horizontal, 5.5)
                                    .padding(.vertical, 1.5)
                                    .background(Color.orange.opacity(colorScheme == .dark ? 0.18 : 0.11), in: Capsule(style: .continuous))
                            }
                            Spacer(minLength: 0)
                            if item.readOnly {
                                Image(systemName: "lock.fill")
                                    .font(.system(size: 9.5))
                                    .foregroundStyle(.secondary)
                                    .accessibilityHidden(true)
                            } else if item.numberStatus == "catalogue" && !selectionUnavailable {
                                Image(systemName: "chevron.right")
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(.secondary)
                                    .accessibilityHidden(true)
                            }
                        }
                    }
                    SidebarThumbnailObserver(store: item.thumbnailStore) {
                        let placeholder = item.numberStatus == "catalogue"
                            ? label("打开公式", "Open equation")
                            : t(item.readOnly || !wordSessionActive ? "未能预览" : "正在生成预览")
                        if let imageDataURI = item.image, let cacheKey = item.resolvedImageCacheKey {
                            FormulaThumbnailAsyncView(
                                dataURI: imageDataURI,
                                cacheKey: cacheKey,
                                latex: item.latex,
                                placeholderText: placeholder,
                                colorScheme: colorScheme,
                                surfacePreference: thumbnailSurface,
                                selected: selected,
                                reduceMotion: reduceMotion
                            )
                            // A row id alone can be recycled by another document.
                            .id(thumbnailIdentity)
                        } else {
                            SidebarThumbnailPlaceholder(latex: item.latex, title: placeholder,
                                                        loading: item.imageDeferred && !item.needsRefresh)
                        }
                    }
                }
            }
        }
        .padding(.vertical, 2)
        .frame(maxWidth: .infinity, minHeight: showingFavorites ? 52 : 68, alignment: .leading)
        .contentShape(Rectangle())
    }
}

private struct SidebarThumbnailPlaceholder: View {
    let latex: String
    let title: String
    let loading: Bool
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: WorkbenchMetrics.cornerRadius, style: .continuous)
        HStack(spacing: 6) {
            Image(systemName: "function")
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(.tertiary)
            if !latex.isEmpty {
                Text(latex)
                    .font(.system(size: 11, design: .monospaced))
                    .lineLimit(2)
                    .truncationMode(.tail)
            } else if loading {
                Capsule()
                    .fill(.secondary.opacity(0.16))
                    .frame(maxWidth: 88, maxHeight: 8)
                    .modifier(SidebarPulse(active: !reduceMotion))
                    .accessibilityHidden(true)
            } else {
                Text(title).font(.caption).lineLimit(1)
            }
        }
        .padding(.horizontal, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .frame(height: 45)
        .foregroundStyle(.secondary)
        .background(WorkbenchSurface.recessedFill(colorScheme), in: shape)
        .overlay {
            shape.strokeBorder(WorkbenchSurface.hairlineBorder(colorScheme), lineWidth: 0.5)
        }
    }
}

enum SidebarProgressSmoother {
    /// Computes the next monotonic displayed progress in [0, 1].
    /// While loading between discrete batches, applies bounded asymptotic creep
    /// so the progress bar glides smoothly without ever overshooting 1.0 or moving backward.
    static func nextDisplayed(current: Double, availableCount: Int, totalCount: Int, complete: Bool, tickDelta: Double = 0.08) -> Double {
        if complete { return 1.0 }
        let clampedCurrent = min(max(current, 0.0), 0.96)
        let rawTarget: Double
        let creepCeiling: Double
        if totalCount <= 0 {
            rawTarget = 0.08
            creepCeiling = 0.32
        } else {
            let ratio = min(1.0, max(0.0, Double(availableCount) / Double(totalCount)))
            if availableCount >= totalCount {
                // Waiting for final document verification ("Checking document").
                rawTarget = 0.90
                creepCeiling = 0.96
            } else {
                rawTarget = ratio * 0.90
                let oneStep = max(0.03, 0.90 / Double(totalCount))
                creepCeiling = min(0.92, rawTarget + min(0.08, oneStep * 0.65))
            }
        }
        let baseline = max(clampedCurrent, rawTarget)
        guard baseline < creepCeiling else { return baseline }
        let step = (creepCeiling - baseline) * min(max(tickDelta, 0.01), 0.5)
        return min(creepCeiling, baseline + step)
    }
}

private struct SidebarProgressSheen: View {
    @State private var phase: CGFloat = -0.7

    var body: some View {
        GeometryReader { geometry in
            LinearGradient(colors: [.clear, Color.white.opacity(0.36), .clear],
                           startPoint: .leading, endPoint: .trailing)
                .frame(width: max(24, geometry.size.width * 0.28))
                .offset(x: phase * geometry.size.width)
        }
        .onAppear {
            withAnimation(.linear(duration: 1.35).repeatForever(autoreverses: false)) {
                phase = 1.1
            }
        }
    }
}

private struct SidebarLoadProgressBanner: View {
    let title: String
    let availableCount: Int
    let totalCount: Int
    let complete: Bool
    let reduceMotion: Bool

    @Environment(\.colorScheme) private var colorScheme
    @State private var displayedProgress: Double = 0
    private struct Progress: Equatable {
        let available, total: Int
        let complete, reduceMotion: Bool
    }

    private var countText: String { "\(availableCount) / \(totalCount)" }

    var body: some View {
        let bannerShape = RoundedRectangle(cornerRadius: WorkbenchMetrics.cornerRadius, style: .continuous)
        VStack(spacing: 0) {
            HStack(spacing: 7) {
                ZStack {
                    if complete {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(.green)
                            .transition(reduceMotion ? .identity : .scale(scale: 0.90).combined(with: .opacity))
                    } else {
                        Circle().strokeBorder(.quaternary, lineWidth: 2)
                        Circle()
                            .trim(from: 0, to: CGFloat(max(0.04, displayedProgress)))
                            .stroke(Color.accentColor, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                            .rotationEffect(.degrees(-90))
                            .padding(1)
                    }
                }
                .frame(width: 15, height: 15)
                .animation(reduceMotion ? nil : .interpolatingSpring(stiffness: 170, damping: 24), value: displayedProgress)
                .animation(complete && !reduceMotion ? .easeOut(duration: 0.22) : nil, value: complete)
                .accessibilityHidden(true)

                Text(title)
                    .lineLimit(1)
                    .contentTransition(reduceMotion ? .identity : .opacity)
                    .animation(SidebarMotion.fade(reduceMotion: reduceMotion), value: title)
                Spacer(minLength: 3)
                if totalCount > 0 {
                    Text(countText)
                        .monospacedDigit()
                        .fixedSize()
                        .contentTransition(reduceMotion ? .identity : .numericText(value: Double(availableCount)))
                        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: availableCount)
                }
            }
            .font(.caption)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 8)
            .frame(height: 24)

            ZStack(alignment: .leading) {
                Capsule().fill(Color.primary.opacity(0.06))
                Capsule()
                    .fill(complete ? Color.green.opacity(0.85) : Color.accentColor.opacity(0.85))
                    .overlay {
                        if !complete && !reduceMotion { SidebarProgressSheen() }
                    }
                    .clipShape(Capsule())
                    .scaleEffect(x: complete ? 1 : max(0.025, displayedProgress), anchor: .leading)
            }
            .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: complete)
            .frame(height: 2.5)
            .padding(.horizontal, 7)
            .padding(.bottom, 4)
        }
        .background(WorkbenchSurface.cardFill(colorScheme), in: bannerShape)
        .overlay {
            bannerShape.strokeBorder(WorkbenchSurface.hairlineBorder(colorScheme), lineWidth: 0.5)
        }
        .padding(.horizontal, 14)
        .padding(.bottom, 8)
        .task(id: Progress(available: availableCount, total: totalCount, complete: complete, reduceMotion: reduceMotion)) {
            // Restart with the latest counts. A refresh can reuse a completed
            // banner, so the previous 100% must not become the new baseline.
            syncProgress(immediate: displayedProgress == 0 || (!complete && displayedProgress == 1))
            guard !complete && !reduceMotion else { return }
            while !Task.isCancelled {
                do { try await Task.sleep(for: .milliseconds(160)) } catch { return }
                let next = SidebarProgressSmoother.nextDisplayed(
                    current: displayedProgress,
                    availableCount: availableCount,
                    totalCount: totalCount,
                    complete: false,
                    tickDelta: 0.12
                )
                guard next > displayedProgress + 0.0005 else { return }
                withAnimation(.easeOut(duration: 0.22)) { displayedProgress = next }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityValue(totalCount > 0 ? countText : "")
    }

    private func syncProgress(immediate: Bool) {
        let next = SidebarProgressSmoother.nextDisplayed(
            current: immediate ? 0 : displayedProgress,
            availableCount: availableCount,
            totalCount: totalCount,
            complete: complete,
            tickDelta: immediate ? 0.0 : 0.10
        )
        if immediate || reduceMotion {
            displayedProgress = next
        } else {
            withAnimation(.interpolatingSpring(stiffness: 170, damping: 24)) {
                displayedProgress = next
            }
        }
    }
}

/// Renders a cached formula thumbnail immediately without main-thread lock contention.
/// Only rows inside the clip view hold a subscription to an uncached decode.
struct FormulaThumbnailAsyncView: View {
    let dataURI: String
    let cacheKey: NSString
    let latex: String
    let placeholderText: String
    let colorScheme: ColorScheme
    let surfacePreference: SidebarThumbnailSurface
    let selected: Bool
    let reduceMotion: Bool

    private struct Frame {
        let key: NSString
        let thumbnail: FormulaThumbnail
    }
    @State private var decoded: Frame?
    @State private var invalidKey: NSString?
    @State private var visible = false
    @Environment(\.locale) private var locale
    @State private var hovering = false

    private var activeFrame: Frame? {
        guard invalidKey != cacheKey else { return nil }
        // Hold the visible row's previous image until its replacement decodes.
        // A different document or formula gets a new view identity above.
        if let decoded { return decoded }
        return FormulaImageCache.shared.cachedThumbnail(for: dataURI, cacheKey: cacheKey)
            .map { Frame(key: cacheKey, thumbnail: $0) }
    }

    private func cardFill(for backdrop: FormulaThumbnailCardBackdrop) -> Color {
        switch backdrop {
        case .lightPaper:
            return .white
        case .darkPaper:
            return Color(red: 0.94, green: 0.94, blue: 0.93)
        case .softDark:
            return hovering
                ? Color(red: 0.175, green: 0.184, blue: 0.206)
                : Color(red: 0.145, green: 0.153, blue: 0.172)
        case .softChromaticGray:
            return hovering
                ? Color(red: 0.81, green: 0.83, blue: 0.86)
                : Color(red: 0.77, green: 0.79, blue: 0.82)
        case .neutralMixed:
            return hovering ? Color(white: 0.50) : Color(white: 0.467)
        }
    }

    private func cardBorder(for backdrop: FormulaThumbnailCardBackdrop) -> Color {
        switch backdrop {
        case .softDark:
            if selected { return Color.accentColor.opacity(0.36) }
            return Color.white.opacity(hovering ? 0.16 : 0.085)
        case .softChromaticGray, .neutralMixed:
            if selected { return Color.accentColor.opacity(0.42) }
            return Color.white.opacity(hovering ? 0.22 : 0.12)
        case .lightPaper, .darkPaper:
            if selected { return Color.accentColor.opacity(0.34) }
            return Color.black.opacity(hovering ? 0.14 : 0.09)
        }
    }

    func cardStyle(for thumbnail: FormulaThumbnail) -> FormulaThumbnailCardStyle {
        FormulaThumbnailCardStyle.resolve(
            backdrop: thumbnail.backdrop,
            inkClassification: thumbnail.inkClassification,
            darkMode: colorScheme == .dark,
            surfacePreference: surfacePreference
        )
    }

    var body: some View {
        ZStack {
            if let frame = activeFrame {
                let thumbnail = frame.thumbnail
                let style = cardStyle(for: thumbnail)
                let cardShape = RoundedRectangle(cornerRadius: WorkbenchMetrics.cornerRadius, style: .continuous)
                Group {
                    if style.invertInk {
                        Image(nsImage: thumbnail.image)
                            .resizable()
                            .interpolation(.high)
                            .scaledToFit()
                            .colorInvert()
                            .hueRotation(.degrees(180))
                            .opacity(0.92)
                    } else {
                        Image(nsImage: thumbnail.image)
                            .resizable()
                            .interpolation(.high)
                            .scaledToFit()
                    }
                }
                .frame(maxWidth: thumbnail.pixelSize.width * 2, maxHeight: min(39, thumbnail.pixelSize.height * 2))
                .frame(maxWidth: .infinity)
                .frame(height: 39)
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(cardFill(for: style.cardBackdrop), in: cardShape)
                .overlay {
                    cardShape.strokeBorder(cardBorder(for: style.cardBackdrop), lineWidth: selected ? 0.75 : 0.5)
                }
                .animation(reduceMotion ? nil : .easeOut(duration: 0.14), value: hovering)
                .onHover { hovering = $0 }
                .opacity(frame.key == cacheKey ? 1 : 0.80)
                .id(frame.key)
                .transition(reduceMotion ? .identity : .opacity)
                .accessibilityHidden(true)
            } else {
                let failed = invalidKey == cacheKey
                SidebarThumbnailPlaceholder(
                    latex: latex,
                    title: failed ? (locale.identifier.hasPrefix("zh") ? "未能预览" : "Preview unavailable") : placeholderText,
                    loading: !failed
                )
                .transition(reduceMotion ? .identity : .opacity)
            }
        }
        .background {
            FormulaThumbnailVisibility(key: "local-preview", enabled: true) {
                visible = true
            } onHidden: {
                visible = false
                decoded = nil
            }
        }
        .task(id: visible ? cacheKey : nil) {
            guard visible, decoded?.key != cacheKey, invalidKey != cacheKey else { return }
            let result = await FormulaImageCache.shared.visibleThumbnail(for: dataURI, key: cacheKey as String)
            guard !Task.isCancelled, visible else { return }
            switch result {
            case .cancelled, .busy: break
            case .invalid:
                decoded = nil
                invalidKey = cacheKey
            case .ready(let ready):
                withAnimation(SidebarMotion.fade(reduceMotion: reduceMotion)) {
                    decoded = Frame(key: cacheKey, thumbnail: ready)
                }
            }
        }
    }
}
