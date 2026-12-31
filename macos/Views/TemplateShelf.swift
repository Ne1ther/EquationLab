import SwiftUI
import AppKit

private struct ShelfCategory: Identifiable { let id: String }

private enum TemplateArtwork {
    private static let root: URL? = Bundle.main.resourceURL?.appendingPathComponent("template-previews")
    private static let manifest: [String: String] = {
        guard let root,
              let data = try? Data(contentsOf: root.appendingPathComponent("index.json")),
              let names = try? JSONDecoder().decode([String: String].self, from: data) else { return [:] }
        return names
    }()
    private static let cache: NSCache<NSString, NSImage> = {
        let cache = NSCache<NSString, NSImage>()
        cache.countLimit = 96
        return cache
    }()

    static func image(for id: String) -> NSImage? {
        let key = id as NSString
        if let cached = cache.object(forKey: key) { return cached }
        guard let root, let filename = manifest[id],
              let image = NSImage(contentsOf: root.appendingPathComponent(filename)) else { return nil }
        cache.setObject(image, forKey: key)
        return image
    }
}

enum TemplateShelfOrder {
    static func isWordInlineInsertion(
        wordSessionActive: Bool,
        wordSessionIsInsertion: Bool,
        layout: [EditorField]
    ) -> Bool {
        wordSessionActive
            && wordSessionIsInsertion
            && layout.first(where: { $0.id == "layout-mode" })?.value == "inline"
    }

    static func isSmallFraction(_ item: FormulaTemplate) -> Bool {
        item.category == "常用结构" && (item.latex.hasPrefix("\\tfrac") || item.hint == "小分式")
    }

    static func isRegularFraction(_ item: FormulaTemplate) -> Bool {
        item.category == "常用结构" && (item.latex.hasPrefix("\\frac") || item.hint == "分式")
    }

    static func templates(
        for category: String,
        from allTemplates: [FormulaTemplate],
        prioritizeInlineSmallFraction: Bool
    ) -> [FormulaTemplate] {
        var items = allTemplates.filter { $0.category == category }
        if category == "矩阵" {
            return [FormulaTemplate(id: "matrix:custom", label: "", hint: "自定义矩阵", category: "矩阵", latex: "")] + items
        }
        guard prioritizeInlineSmallFraction,
              category == "常用结构",
              let smallIndex = items.firstIndex(where: isSmallFraction) else {
            return items
        }
        let targetIndex = items.firstIndex(where: isRegularFraction) ?? 0
        guard smallIndex > targetIndex else { return items }
        let smallFraction = items.remove(at: smallIndex)
        items.insert(smallFraction, at: targetIndex)
        return items
    }
}

// Both the sidebar and template shelf use this field. Count Unicode scalars
// like the JavaScript storage layer and leave marked IME text untouched.
final class FavoriteTitleField: NSTextField {
    static let limit = 128
    private static let whitespace = CharacterSet.equationEditorWhitespace

    static func normalized(_ value: String) -> String {
        let trimmed = value.trimmingCharacters(in: whitespace)
        return String(trimmed.unicodeScalars.prefix(limit)).trimmingCharacters(in: whitespace)
    }

    override func textDidChange(_ notification: Notification) {
        if let editor = currentEditor() as? NSTextView, !editor.hasMarkedText(),
           editor.string.trimmingCharacters(in: Self.whitespace).unicodeScalars.count > Self.limit {
            editor.string = Self.normalized(editor.string)
            editor.setSelectedRange(NSRange(location: editor.string.utf16.count, length: 0))
        }
        super.textDidChange(notification)
    }
}

struct FavoriteManagementMenu: View {
    let bridge: DesktopBridge
    let item: SidebarFormula
    let english: Bool

    var body: some View {
        Button(english ? "Rename…" : "重命名…") {
            guard let window = NSApp.keyWindow else { return }
            let alert = NSAlert()
            alert.messageText = english ? "Rename favorite" : "重命名收藏"
            let limit = FavoriteTitleField.limit
            alert.informativeText = english ? "Up to \(limit) characters." : "最多 \(limit) 个字符。"
            let field = FavoriteTitleField(string: FavoriteTitleField.normalized(item.title ?? ""))
            field.placeholderString = english ? "Leave blank for the default name" : "留空恢复默认名称"
            field.frame.size = NSSize(width: 280, height: 24)
            alert.accessoryView = field
            alert.window.initialFirstResponder = field
            alert.addButton(withTitle: english ? "Save" : "保存")
            alert.addButton(withTitle: english ? "Cancel" : "取消")
            alert.beginSheetModal(for: window) { response in
                guard response == .alertFirstButtonReturn else { return }
                // The list can reorder while the sheet is open.
                bridge.action("renameFavorite", ["latex": item.latex, "title": FavoriteTitleField.normalized(field.stringValue)])
            }
        }
        Button(english ? "Remove from favorites" : "取消收藏", role: .destructive) {
            bridge.action("removeFavorite", ["latex": item.latex])
        }
    }
}

private struct FavoriteToggleButton: View {
    let bridge: DesktopBridge
    @ObservedObject var store: FavoriteToggleRenderStore
    let language: InterfaceLanguage
    let showActionLabels: Bool
    let iconWidth: CGFloat
    let actionPadding: CGFloat
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let snapshot = store.snapshot
        let favorited = snapshot.currentEquationFavorited
        let favoriteTint = WorkbenchIconPalette.color(for: .favorite, colorScheme: colorScheme)
        let favoriteAction = language.text(snapshot.favoriteActionTitle)
        Button { bridge.toggleCurrentFavorite(snapshot) } label: {
            HStack(spacing: 5) {
                WorkbenchIcon(kind: .favorite, tint: favoriteTint, size: 14, filled: favorited)
                    .frame(width: showActionLabels ? nil : iconWidth)
                    .workbenchIconBounce(trigger: snapshot.favoriteSuccessCount)
                if showActionLabels {
                    // Keep the star under the pointer when the shorter saved label appears.
                    Text(language.text("收藏公式")).hidden().overlay {
                        Text(language.text(favorited ? "已收藏" : "收藏公式")).lineLimit(1)
                    }
                }
            }
        }
        .font(.system(size: 11, weight: .medium))
        .buttonStyle(WorkbenchButtonStyle(tint: favoriteTint, selected: favorited, surface: true, horizontalPadding: actionPadding))
        .workbenchConfirmationFlash(trigger: snapshot.favoriteSuccessCount, tint: favoriteTint)
        .fixedSize()
        .disabled(!snapshot.canToggleFavorite)
        .help(favoriteAction)
        .accessibilityLabel(favoriteAction)
        .accessibilityAddTraits(favorited ? .isSelected : [])
    }
}

private struct FavoriteShelf: View {
    let bridge: DesktopBridge
    @ObservedObject var store: FavoriteListRenderStore
    let language: InterfaceLanguage
    let disabled: Bool
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AppStorage(SidebarThumbnailSurface.defaultsKey) private var thumbnailSurfaceRaw = SidebarThumbnailSurface.soft.rawValue

    private func t(_ source: String) -> String { language.text(source) }

    var body: some View {
        if store.favorites.isEmpty {
            let amberTint = WorkbenchIconPalette.color(for: .favorite, colorScheme: colorScheme)
            let emptyShape = RoundedRectangle(cornerRadius: WorkbenchMetrics.cardCornerRadius, style: .continuous)
            HStack(spacing: 10) {
                ZStack {
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(amberTint.opacity(colorScheme == .dark ? 0.18 : 0.11))
                        .overlay {
                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                .strokeBorder(amberTint.opacity(colorScheme == .dark ? 0.28 : 0.18), lineWidth: 0.6)
                        }
                    Image(systemName: "star")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(amberTint)
                }
                .frame(width: 32, height: 32)
                .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 2) {
                    Text(t("暂无收藏"))
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(.primary)
                    Text(t("收藏常用公式后，可在这里快速插入。"))
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 14)
            .frame(maxWidth: .infinity)
            .frame(height: 86)
            .background(WorkbenchSurface.recessedFill(colorScheme), in: emptyShape)
            .overlay {
                emptyShape.strokeBorder(WorkbenchSurface.hairlineBorder(colorScheme), lineWidth: 0.5)
            }
            .frame(height: 100)
        } else {
            HorizontalToolStrip(title: t("收藏"), items: store.favorites, height: 100, itemWidth: 117,
                                previousLabel: t("向左翻页"), nextLabel: t("向右翻页")) { item in
                    Button { bridge.invoke("nativeFavorite", argument: item.id) } label: {
                        VStack(spacing: 6) {
                            if let uri = item.image, let key = item.resolvedImageCacheKey {
                                FormulaThumbnailAsyncView(
                                    dataURI: uri, cacheKey: key, latex: item.latex, placeholderText: t("正在生成预览"),
                                    colorScheme: colorScheme,
                                    surfacePreference: SidebarThumbnailSurface(rawValue: thumbnailSurfaceRaw) ?? .soft,
                                    selected: false, reduceMotion: reduceMotion
                                ).frame(width: 87, height: 46)
                            } else {
                                Image(systemName: "function")
                                    .font(.title3)
                                    .foregroundStyle(.secondary)
                                    .frame(width: 87, height: 46)
                                    .background(
                                        WorkbenchSurface.recessedFill(colorScheme),
                                        in: RoundedRectangle(cornerRadius: WorkbenchMetrics.cornerRadius, style: .continuous)
                                    )
                            }
                            Text(item.title ?? t("收藏 \(item.id + 1)"))
                                .font(.system(size: 10.5, weight: .medium))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                                .frame(width: 87)
                        }
                        .padding(.horizontal, 9)
                        .padding(.vertical, 8)
                    }
                    .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 0, cornerRadius: WorkbenchMetrics.cardCornerRadius))
                    .disabled(disabled)
                    .help(item.title ?? item.latex)
                    .contextMenu {
                        FavoriteManagementMenu(bridge: bridge, item: item, english: language.usesEnglish)
                    }
            }
        }
    }
}

struct TemplateShelf: View, Equatable {
    static func == (lhs: TemplateShelf, rhs: TemplateShelf) -> Bool {
        lhs.bridge === rhs.bridge
    }

    let bridge: DesktopBridge
    @ObservedObject private var store: TemplateShelfRenderStore
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shelf = "模板"
    @State private var categoryTapCounts: [String: Int] = [:]

    init(bridge: DesktopBridge) {
        self.bridge = bridge
        _store = ObservedObject(wrappedValue: bridge.templateShelfStore)
    }

    private var snapshot: TemplateShelfRenderSnapshot { store.snapshot }
    private func t(_ source: String) -> String { snapshot.language.text(source) }
    private var isWordInlineInsertion: Bool { snapshot.isWordInlineInsertion }
    private var visibleCategories: [String] {
        shelf == "符号" ? snapshot.categories.filter { ["希腊字母", "运算与关系", "标记与函数"].contains($0) } : snapshot.categories
    }
    private var currentTemplates: [FormulaTemplate] {
        TemplateShelfOrder.templates(
            for: snapshot.activeCategory,
            from: snapshot.templates,
            prioritizeInlineSmallFraction: isWordInlineInsertion
        )
    }
    private func templateHelp(_ item: FormulaTemplate) -> String {
        let title = templateDescription(item)
        guard let shortcut = ClassicShortcut.template(item) else { return title }
        return title + "  " + shortcut.hint
    }

    private func templateDescription(_ item: FormulaTemplate) -> String {
        if isWordInlineInsertion {
            if TemplateShelfOrder.isSmallFraction(item) {
                return snapshot.language.usesEnglish
                    ? "Small fraction · Compact height for inline Word text"
                    : "小分式 · 紧凑高度，行内插入不易撑开行距"
            }
            if TemplateShelfOrder.isRegularFraction(item) {
                return snapshot.language.usesEnglish
                    ? "Fraction · Standard full height"
                    : "分式 · 标准完整高度"
            }
        }
        return t(item.hint.isEmpty ? item.label : item.hint)
    }
    private func templateAccessibilityHint(_ item: FormulaTemplate) -> String {
        guard isWordInlineInsertion, TemplateShelfOrder.isSmallFraction(item) else { return "" }
        return snapshot.language.usesEnglish
            ? "Compact height for inline Word text"
            : "紧凑高度，行内插入不易撑开行距"
    }
    private enum ShelfTopBarDensity {
        case full
        case compactActions
        case tight
    }

    @ViewBuilder
    private func shelfTopBar(_ density: ShelfTopBarDensity) -> some View {
        let catalogTitle = t(FeatureCatalog.title(snapshot.activeCategory))
        let catalogIconKind: WorkbenchIconKind = snapshot.activeCategory == "希腊字母" ? .letterCatalog : .featureCatalog
        let showActionLabels = density == .full
        let actionPadding: CGFloat = showActionLabels ? 8 : (density == .tight ? 4 : 5)
        let iconPadding: CGFloat = density == .tight ? 3 : 4
        let iconWidth: CGFloat = density == .tight ? 16 : 18

        let catalogTint = WorkbenchIconPalette.color(for: catalogIconKind, colorScheme: colorScheme)
        let rulerTint = WorkbenchIconPalette.color(for: .ruler, colorScheme: colorScheme)
        let formulaMenuTint = WorkbenchIconPalette.color(for: .formulaMenu, colorScheme: colorScheme)

        HStack(spacing: density == .tight ? 3 : (density == .compactActions ? 5 : 6)) {
            Picker(t("工具类型"), selection: $shelf) {
                Text(t("符号")).tag("符号")
                Text(t("模板")).tag("模板")
                Text(t("收藏")).tag("收藏")
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .controlSize(.small)
            .fixedSize()

            Spacer(minLength: density == .tight ? 2 : 4)

            FavoriteToggleButton(bridge: bridge, store: bridge.favoriteToggleStore, language: snapshot.language,
                                 showActionLabels: showActionLabels, iconWidth: iconWidth, actionPadding: actionPadding)

            Button {
                if snapshot.activeCategory == "希腊字母" { bridge.showLetterLibrary.toggle() }
                else { bridge.showFeatureLibrary.toggle() }
            } label: {
                if showActionLabels {
                    HStack(spacing: 5) {
                        WorkbenchIcon(kind: catalogIconKind, tint: catalogTint, size: 14)
                        Text(catalogTitle).lineLimit(1)
                    }
                } else {
                    WorkbenchIcon(kind: catalogIconKind, tint: catalogTint, size: 14)
                        .frame(width: iconWidth)
                }
            }
            .font(.system(size: 11, weight: .medium))
            .buttonStyle(WorkbenchButtonStyle(tint: catalogTint, selected: snapshot.showLetterLibrary || snapshot.showFeatureLibrary, surface: true, horizontalPadding: actionPadding))
            .fixedSize()
            .help(snapshot.activeCategory == "希腊字母" ? catalogTitle + " · " + t("希腊字母前缀") + " ⌃G" : catalogTitle)
            .accessibilityLabel(catalogTitle)

            Rectangle()
                .fill(WorkbenchSurface.subtleSeparator(colorScheme))
                .frame(width: 1, height: 15)
                .padding(.horizontal, density == .tight ? 1 : (density == .compactActions ? 2 : 3))
                .accessibilityHidden(true)

            HStack(spacing: density == .tight ? 1 : 2) {
                Button { bridge.showRuler.toggle() } label: {
                    WorkbenchIcon(kind: .ruler, tint: rulerTint, size: 14, muted: !snapshot.showRuler)
                        .frame(width: iconWidth)
                }
                .buttonStyle(WorkbenchButtonStyle(tint: rulerTint, selected: snapshot.showRuler, horizontalPadding: iconPadding))
                .help(t("显示或隐藏标尺"))
                .accessibilityLabel(t("显示或隐藏标尺"))

                Button { bridge.showEditorMenu() } label: {
                    WorkbenchIcon(kind: .formulaMenu, tint: formulaMenuTint, size: 14)
                        .frame(width: iconWidth)
                }
                .buttonStyle(WorkbenchButtonStyle(tint: formulaMenuTint, horizontalPadding: iconPadding))
                .help(t("公式菜单"))
                .accessibilityLabel(t("公式菜单"))

                Button { bridge.action("editorCommand", ["command": "undo"]) } label: {
                    Image(systemName: "arrow.uturn.backward")
                        .font(.system(size: 12, weight: .medium))
                        .frame(width: iconWidth)
                }
                .buttonStyle(WorkbenchButtonStyle(horizontalPadding: iconPadding))
                .help(t("撤销"))
                .accessibilityLabel(t("撤销"))
                .disabled(snapshot.busy || !snapshot.canUndo)

                Button { bridge.action("editorCommand", ["command": "redo"]) } label: {
                    Image(systemName: "arrow.uturn.forward")
                        .font(.system(size: 12, weight: .medium))
                        .frame(width: iconWidth)
                }
                .buttonStyle(WorkbenchButtonStyle(horizontalPadding: iconPadding))
                .help(t("重做"))
                .accessibilityLabel(t("重做"))
                .disabled(snapshot.busy || !snapshot.canRedo)
            }
            .foregroundStyle(.secondary)
            .fixedSize()

            Picker(t("缩放"), selection: Binding(get: { snapshot.zoom }, set: { bridge.action("zoom", ["value": $0]) })) {
                Text(t("适合窗口")).tag(0)
                ForEach([50, 75, 100, 125, 150, 200, 250, 300], id: \.self) { Text("\($0)%").tag($0) }
            }
            .labelsHidden()
            .controlSize(.small)
            .frame(minWidth: snapshot.language.usesEnglish ? 106 : 82, alignment: .trailing)
            .fixedSize()
            .layoutPriority(1)
            .help(t("画布缩放"))
            .accessibilityLabel(t("画布缩放"))
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            ViewThatFits(in: .horizontal) {
                shelfTopBar(.full)
                shelfTopBar(.compactActions)
                shelfTopBar(.tight)
            }
            .onChange(of: shelf) { _, value in
                if value == "符号" && !["希腊字母", "运算与关系", "标记与函数"].contains(snapshot.activeCategory) {
                    bridge.action("category", ["name": "希腊字母"])
                }
            }
            .onChange(of: snapshot.activeCategory) { _, category in
                if shelf == "符号" && !["希腊字母", "运算与关系", "标记与函数"].contains(category) { shelf = "模板" }
            }
            .popover(isPresented: Binding(get: { snapshot.showLetterLibrary }, set: { bridge.showLetterLibrary = $0 }), arrowEdge: .bottom) { LetterLibrary(bridge: bridge) }
            .popover(isPresented: Binding(get: { snapshot.showFeatureLibrary }, set: { bridge.showFeatureLibrary = $0 }), arrowEdge: .bottom) { FeatureLibrary(bridge: bridge) }
            .onChange(of: snapshot.showLetterLibrary) { _, shown in
                if !shown { bridge.restoreCanvasFocusIfPossible() }
            }
            .onChange(of: snapshot.showFeatureLibrary) { _, shown in
                if !shown { bridge.restoreCanvasFocusIfPossible() }
            }
            if shelf == "收藏" {
                FavoriteShelf(bridge: bridge, store: bridge.favoriteListStore, language: snapshot.language,
                              disabled: snapshot.favoritesDisabled)
            } else {
                HorizontalToolStrip(title: t("工具分类"), items: visibleCategories.map { ShelfCategory(id: $0) }, height: 30, itemWidth: 92, spacing: 4, revealID: snapshot.activeCategory,
                                    previousLabel: t("向左翻页"), nextLabel: t("向右翻页")) { item in
                            let category = item.id
                            let isSelected = snapshot.activeCategory == category
                            let tapCount = categoryTapCounts[category] ?? 0
                            let iconKind = WorkbenchIconKind.forCategory(category)
                            let categoryTint = WorkbenchIconPalette.color(for: iconKind, colorScheme: colorScheme)
                            let categoryTitle = t(category)
                            Button {
                                if !isSelected {
                                    categoryTapCounts[category, default: 0] += 1
                                }
                                bridge.action("category", ["name": category])
                            } label: {
                                HStack(spacing: 5.5) {
                                    WorkbenchIcon(
                                        kind: iconKind,
                                        tint: categoryTint,
                                        size: 14,
                                        inverted: isSelected
                                    )
                                    .workbenchIconBounce(trigger: tapCount)
                                    // Reserve semibold width so selecting a category never shifts adjacent pills.
                                    Text(categoryTitle)
                                        .font(.system(size: 11.5, weight: .semibold))
                                        .lineLimit(1)
                                        .hidden()
                                        .overlay {
                                            Text(categoryTitle)
                                                .font(.system(size: 11.5, weight: isSelected ? .semibold : .medium))
                                                .lineLimit(1)
                                        }
                                }
                                .padding(.horizontal, 5)
                                .fixedSize()
                            }
                            .buttonStyle(WorkbenchButtonStyle(
                                tint: isSelected ? .accentColor : categoryTint,
                                selected: isSelected,
                                filledSelection: true,
                                cornerRadius: WorkbenchMetrics.cornerRadius
                            ))
                            .workbenchOneShotSheen(trigger: reduceMotion ? 0 : tapCount, tint: .white, cornerRadius: WorkbenchMetrics.cornerRadius)
                            .foregroundStyle(isSelected ? Color.white : Color.primary.opacity(0.88))
                            .accessibilityAddTraits(isSelected ? .isSelected : [])
                }
                if snapshot.activeCategory == "希腊字母" {
                    CommonLetters(
                        bridge: bridge,
                        readOnly: snapshot.readOnly,
                        lowercaseGreekFont: snapshot.lowercaseGreekFont,
                        language: snapshot.language
                    )
                    .equatable()
                } else {
                    HorizontalToolStrip(title: t("模板"), items: currentTemplates, height: 82, itemWidth: 72,
                                        previousLabel: t("向左翻页"), nextLabel: t("向右翻页")) { item in
                            let prioritizedInlineFraction = isWordInlineInsertion && TemplateShelfOrder.isSmallFraction(item)
                            Button {
                                bridge.runTemplate(item)
                            } label: {
                                VStack(spacing: 0) {
                                    Group {
                                        if item.id == "matrix:custom" {
                                            CustomMatrixTileGlyph()
                                        } else {
                                            TemplateGlyph(item: item)
                                        }
                                    }
                                    .frame(width: 64, height: 44, alignment: .center)
                                    .padding(.top, 5)

                                    Text(snapshot.language.compactTemplateTitle(item.hint.isEmpty ? item.label : item.hint))
                                        .font(.system(size: 10.8, weight: prioritizedInlineFraction ? .semibold : .regular))
                                        .foregroundStyle(prioritizedInlineFraction ? Color.accentColor : Color.primary.opacity(colorScheme == .dark ? 0.78 : 0.72))
                                        .lineLimit(1)
                                        .minimumScaleFactor(0.85)
                                        .allowsTightening(true)
                                        .padding(.horizontal, 4)
                                        .frame(width: 68, height: 18, alignment: .center)
                                        .padding(.bottom, 5)
                                }
                                .frame(width: 72, height: 76)
                            }
                            .buttonStyle(WorkbenchButtonStyle(
                                tint: .accentColor,
                                selected: prioritizedInlineFraction,
                                surface: true,
                                horizontalPadding: 0,
                                cornerRadius: WorkbenchMetrics.cardCornerRadius
                            ))
                            .disabled(snapshot.readOnly)
                            .help(templateHelp(item))
                            .accessibilityHint(templateAccessibilityHint(item))
                    }
                }
            }
        }
        .padding(.horizontal, 18)
        .padding(.top, 10)
        .padding(.bottom, 10)
        .background(Color(nsColor: .windowBackgroundColor))
        .overlay(alignment: .bottom) {
            Rectangle()
                .fill(WorkbenchSurface.subtleSeparator(colorScheme))
                .frame(height: 0.5)
        }
    }
}

struct TemplateGlyph: View {
    let item: FormulaTemplate
    var body: some View {
        Group {
            if let image = TemplateArtwork.image(for: item.id) {
                // Keep the same point scale for single-letter accents. Fitting
                // each image to the same height makes a vector's x much smaller
                // than a dotted x and exaggerates the accents.
                let scale = min(2.7, 58 / max(1, image.size.width), 32 / max(1, image.size.height))
                if item.category == "标记与函数" {
                    Image(nsImage: image).resizable().renderingMode(.template)
                        .frame(width: image.size.width * scale, height: image.size.height * scale)
                        .frame(width: 58, height: 32, alignment: .bottom)
                        .frame(width: 58, height: 37, alignment: .center)
                } else {
                    Image(nsImage: image).resizable().renderingMode(.template)
                        .frame(width: image.size.width * scale, height: image.size.height * scale)
                        .frame(width: 58, height: 37, alignment: .center)
                }
            } else if item.hint == "分式" {
                VStack(spacing: 1) {
                    Text("a").italic(); Rectangle().frame(width: 23, height: 1); Text("b").italic()
                }.font(.custom("Times New Roman", size: 17))
            } else if item.hint == "小分式" {
                VStack(spacing: 0.5) {
                    Text("a").italic(); Rectangle().frame(width: 15, height: 0.75); Text("b").italic()
                }.font(.custom("Times New Roman", size: 12))
            } else if item.hint == "上标" || item.hint == "下标" {
                HStack(alignment: item.hint == "上标" ? .top : .bottom, spacing: 1) {
                    Text("a").font(.custom("Times New Roman", size: 28)).italic()
                    Text("b").font(.custom("Times New Roman", size: 15)).italic()
                }
            } else if item.label.count <= 5 {
                Text(item.label).font(.custom("Times New Roman", size: item.label.count > 5 ? 20 : 26))
            } else {
                Image(systemName: "function").font(.system(size: 25))
            }
        }.foregroundStyle(.primary)
    }
}
