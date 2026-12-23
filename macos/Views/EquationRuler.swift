import SwiftUI
import AppKit

struct EquationRuler: View {
    let bridge: DesktopBridge
    @ObservedObject private var store: RenderStore<RulerSnapshot>

    init(bridge: DesktopBridge) {
        self.bridge = bridge
        _store = ObservedObject(wrappedValue: bridge.rulerStore)
    }
    @State private var tabType = 0
    @State private var dragging: Int?
    @State private var dragX: CGFloat = 0
    @State private var showingHelp = false
    @Environment(\.colorScheme) private var colorScheme
    private let names = ["左对齐", "居中", "右对齐", "关系对齐", "小数点对齐"]
    private let marks = ["└", "┴", "┘", "=", "·"]
    private static let unitsPerPoint = 32
    static let trailingLabelClearance: CGFloat = 26

    static func shouldDrawMajorLabel(at x: CGFloat, canvasWidth: CGFloat) -> Bool {
        x.isFinite && canvasWidth.isFinite && x >= 0 && x + trailingLabelClearance <= canvasWidth
    }
    private var scale: CGFloat {
        let full = Double(store.snapshot.fullSize ?? "12") ?? 12
        let points = full.isFinite ? max(2, full) : 12
        return CGFloat(Double(max(1, store.snapshot.effectiveZoom)) * 0.29 / points)
    }
    private func save(_ tabs: [RulerTab]) {
        bridge.action("ruler", ["tabs": tabs.sorted { $0.position < $1.position }.map { ["position": $0.position, "type": $0.type] }])
    }
    static func tabPosition(at x: CGFloat, scale: CGFloat) -> Int? {
        guard x.isFinite, scale.isFinite, scale > 0 else { return nil }
        let points = (max(0, x) / scale).rounded()
        guard points <= CGFloat(Int16.max) / CGFloat(unitsPerPoint) else { return nil }
        return Int(points) * unitsPerPoint
    }

    private static func markerX(for tab: RulerTab, scale: CGFloat) -> CGFloat {
        CGFloat(tab.position) / CGFloat(unitsPerPoint) * scale
    }

    private static func draggedMarkerX(for tab: RulerTab, by offset: CGFloat, width: CGFloat, scale: CGFloat) -> CGFloat {
        min(width, max(0, markerX(for: tab, scale: scale) + offset))
    }

    static func tabsAfterDrag(
        _ current: [RulerTab],
        dragging tab: RulerTab,
        location: CGPoint,
        horizontalTranslation: CGFloat,
        width: CGFloat,
        scale: CGFloat
    ) -> [RulerTab]? {
        guard current.contains(tab), width.isFinite, width > 0,
              location.x.isFinite, location.y.isFinite, horizontalTranslation.isFinite else { return nil }
        let remaining = current.filter { $0.id != tab.id }
        let inBounds = location.y >= -12 && location.y <= 52 && location.x >= 0 && location.x <= width
        guard inBounds else { return remaining }
        let x = draggedMarkerX(for: tab, by: horizontalTranslation, width: width, scale: scale)
        guard horizontalTranslation != 0, let position = tabPosition(at: x, scale: scale),
              position != tab.position, !remaining.contains(where: { $0.position == position }) else {
            return nil
        }
        return remaining + [RulerTab(position: position, type: tab.type)]
    }
    private var helpText: String {
        bridge.language.usesEnglish
            ? "Choose an alignment and click the ruler to set a tab stop. Put the cursor in the equation, then choose Insert Tab to jump to the next stop. Use Word Layout Preview to check the alignment."
            : "先选对齐方式，再点击刻度设定制表位。把光标放到公式要分隔的位置，再选「插入制表符」，后面的内容就会按下一个制表位对齐。效果可在「Word 排版预览」里查看。"
    }
    var body: some View {
        HStack(spacing: 4) {
            Menu {
                ForEach(0..<names.count, id: \.self) { i in
                    Button { tabType = i } label: {
                        if tabType == i { Label(bridge.t(names[i]), systemImage: "checkmark") }
                        else { Text(bridge.t(names[i])) }
                    }
                }
                Divider()
                Button(bridge.t("插入制表符")) { bridge.action("editorCommand", ["command": "insertTab"]) }
                Button(bridge.language.usesEnglish ? "Revert Tab Stop Changes" : "还原制表位") {
                    bridge.action("restoreRuler", [:])
                }.disabled(!store.snapshot.rulerChanged)
                Button(bridge.t("清除制表位")) { save([]) }.disabled(store.snapshot.ruler.isEmpty)
            } label: {
                Text(marks[tabType])
                    .font(.system(size: 15, weight: .semibold, design: .rounded))
                    .frame(width: 24, height: 24)
                    .background(
                        WorkbenchSurface.cardFill(colorScheme),
                        in: RoundedRectangle(cornerRadius: WorkbenchMetrics.compactCornerRadius, style: .continuous)
                    )
                    .overlay {
                        RoundedRectangle(cornerRadius: WorkbenchMetrics.compactCornerRadius, style: .continuous)
                            .strokeBorder(WorkbenchSurface.hairlineBorder(colorScheme), lineWidth: 0.5)
                    }
            }
                .menuStyle(.borderlessButton).fixedSize()
                .accessibilityLabel(bridge.language.usesEnglish ? "Tab stop alignment" : "制表位对齐方式")
                .accessibilityValue(bridge.t(names[tabType]))
                .help(bridge.t("选择制表位类型；点击标尺添加，拖动移动，拖出删除"))
            GeometryReader { geometry in
                ZStack(alignment: .topLeading) {
                    Canvas { context, size in
                        var baseline = Path(); baseline.move(to: CGPoint(x: 0, y: 29)); baseline.addLine(to: CGPoint(x: size.width, y: 29))
                        context.stroke(baseline, with: .color(.secondary.opacity(0.35)), lineWidth: 0.5)
                        let majorStep = [10, 20, 50, 100, 200, 500].first { CGFloat($0) * scale >= 40 } ?? 500
                        let minorStep = majorStep / 5
                        let count = max(0, Int(size.width / max(1, scale * CGFloat(minorStep))))
                        for tick in 0...count {
                            let x = CGFloat(tick * minorStep) * scale, major = tick % 5 == 0
                            var path = Path(); path.move(to: CGPoint(x: x, y: major ? 19 : 24)); path.addLine(to: CGPoint(x: x, y: 29))
                            context.stroke(path, with: .color(.secondary.opacity(0.6)), lineWidth: 0.5)
                            if major && Self.shouldDrawMajorLabel(at: x, canvasWidth: size.width) {
                                context.draw(Text("\(tick * minorStep)").font(.system(size: 9).monospacedDigit()).foregroundColor(.secondary), at: CGPoint(x: x + 2, y: 9), anchor: .leading)
                            }
                        }
                    }.contentShape(Rectangle()).onTapGesture { location in
                        guard let position = Self.tabPosition(at: location.x, scale: scale),
                              !store.snapshot.ruler.contains(where: { $0.position == position }) else { return }
                        save(store.snapshot.ruler + [RulerTab(position: position, type: tabType)])
                    }
                    ForEach(store.snapshot.ruler) { tab in
                        Text(marks[min(4, max(0, tab.type))]).font(.system(size: 17, weight: .semibold)).foregroundStyle(.blue)
                            .frame(width: 20, height: 24)
                            .position(x: dragging == tab.id ? dragX : Self.markerX(for: tab, scale: scale), y: 25)
                            .help("\(bridge.t(names[min(4, max(0, tab.type))])) · \(String(format: "%.2f", Double(tab.position) / Double(Self.unitsPerPoint))) pt")
                            .gesture(DragGesture(minimumDistance: 2, coordinateSpace: .named("ruler"))
                                .onChanged { value in
                                    dragging = tab.id
                                    dragX = Self.draggedMarkerX(for: tab, by: value.translation.width, width: geometry.size.width, scale: scale)
                                }
                                .onEnded { value in
                                    let updated = Self.tabsAfterDrag(
                                        store.snapshot.ruler,
                                        dragging: tab,
                                        location: value.location,
                                        horizontalTranslation: value.translation.width,
                                        width: geometry.size.width,
                                        scale: scale
                                    )
                                    dragging = nil
                                    if let updated { save(updated) }
                                })
                            .contextMenu { Button(bridge.t("删除制表位")) { save(store.snapshot.ruler.filter { $0.id != tab.id }) } }
                    }
                }.coordinateSpace(name: "ruler")
            }
            Text("pt").font(.system(size: 9)).foregroundStyle(.secondary).frame(width: 16)
            Button { showingHelp.toggle() } label: { Image(systemName: "questionmark.circle") }
                .buttonStyle(.plain).foregroundStyle(.secondary)
                .accessibilityLabel(bridge.language.usesEnglish ? "Tab stop help" : "制表位用法")
                .popover(isPresented: $showingHelp) {
                    Text(helpText).font(.callout).frame(width: 240, alignment: .leading).padding(12)
                }
        }.disabled(store.snapshot.disabled)
            .padding(.horizontal, 8)
            .background(
                WorkbenchSurface.recessedFill(colorScheme),
                in: RoundedRectangle(cornerRadius: WorkbenchMetrics.cardCornerRadius, style: .continuous)
            )
            .overlay {
                RoundedRectangle(cornerRadius: WorkbenchMetrics.cardCornerRadius, style: .continuous)
                    .strokeBorder(WorkbenchSurface.hairlineBorder(colorScheme), lineWidth: 0.6)
                    .allowsHitTesting(false)
            }
            .onExitCommand { dragging = nil }
    }
}

extension DesktopBridge {
    func showEditorMenu(atWebPoint point: NSPoint? = nil) {
        let menu = NSMenu(); menu.autoenablesItems = false
        func item(_ title: String, _ command: String, _ symbol: String? = nil, key: String = "", enabled: Bool = true) {
            let entry = NSMenuItem(title: t(title), action: #selector(editorMenuAction(_:)), keyEquivalent: key)
            entry.target = self; entry.representedObject = command; entry.isEnabled = enabled
            if let symbol { entry.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil) }
            menu.addItem(entry)
        }
        let editable = !state.readOnly && !state.busy
        item("撤销", "undo", "arrow.uturn.backward", key: "z", enabled: editable && state.canUndo)
        item("重做", "redo", "arrow.uturn.forward", enabled: editable && state.canRedo)
        menu.addItem(.separator())
        item("剪切", "cutToClipboard", "scissors", key: "x", enabled: editable)
        item("复制", "copyToClipboard", "doc.on.doc", key: "c", enabled: !state.latex.isEmpty)
        item("粘贴", "pasteFromClipboard", "doc.on.clipboard", key: "v", enabled: editable)
        item("全选", "selectAll", enabled: !state.latex.isEmpty)
        menu.addItem(.separator())
        item("自定义矩阵…", "matrix", "square.grid.3x3.fill", enabled: editable)
        for (title, command) in [("上方插入行", "addRowBefore"), ("下方插入行", "addRowAfter"), ("左侧插入列", "addColumnBefore"), ("右侧插入列", "addColumnAfter"), ("删除当前行", "removeRow"), ("删除当前列", "removeColumn")] {
            let shape = state.matrix
            let bounded = command.hasPrefix("addRow") ? (shape?.rows ?? 31) < 31 : command.hasPrefix("addColumn") ? (shape?.columns ?? 31) < 31 : command == "removeRow" ? (shape?.rows ?? 0) > 1 : (shape?.columns ?? 0) > 1
            item(title, command, enabled: editable && bounded)
        }
        menu.addItem(.separator())
        item("全部符号与模板…", "library", "square.grid.3x3")
        item(showRuler ? "隐藏标尺" : "显示标尺", "ruler", "ruler")
        item("插入制表符", "insertTab", enabled: editable)
        // Context coordinates come from the web view, so the menu also stays
        // in the requested window when an accessibility click does not move
        // the physical pointer. The header button uses a stable canvas anchor.
        guard let view = webView else { return }
        let x = min(max(0, point?.x ?? view.bounds.width - 18), view.bounds.width)
        let top = min(max(0, point?.y ?? 2), view.bounds.height)
        let anchor = NSPoint(x: x, y: view.isFlipped ? top : view.bounds.height - top)
        DispatchQueue.main.async { menu.popUp(positioning: nil, at: anchor, in: view) }
    }
    @objc private func editorMenuAction(_ sender: NSMenuItem) {
        guard let command = sender.representedObject as? String else { return }
        switch command {
        case "matrix": openMatrixBuilder()
        case "library": if state.activeCategory == "希腊字母" { showLetterLibrary = true } else { showFeatureLibrary = true }
        case "ruler": showRuler.toggle()
        default: action("editorCommand", ["command": command])
        }
    }
}
