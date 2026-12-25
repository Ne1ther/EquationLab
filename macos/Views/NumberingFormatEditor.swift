import SwiftUI

struct NumberingBadgeStyle: Equatable {
    let usesDarkAdaptiveSurface: Bool
    let fillOpacity: Double
    let borderOpacity: Double

    static func resolve(colorScheme: ColorScheme, emphasized: Bool = false) -> NumberingBadgeStyle {
        if colorScheme == .dark {
            return NumberingBadgeStyle(
                usesDarkAdaptiveSurface: true,
                fillOpacity: emphasized ? 0.24 : 0.16,
                borderOpacity: emphasized ? 0.42 : 0.28
            )
        }
        return NumberingBadgeStyle(
            usesDarkAdaptiveSurface: false,
            fillOpacity: emphasized ? 0.14 : 0.09,
            borderOpacity: emphasized ? 0.28 : 0.16
        )
    }
}

struct DocumentNumberingPresentation: Equatable {
    enum BadgeDisplay: Equatable {
        case current(String)
        case transition(from: String, to: String)
        case preview(String)
        case status(String)
    }

    let badge: BadgeDisplay
    let metadataLine: String?
    let originalFormat: String?
    let showsRestoreDefault: Bool
    let canRunBatchNumbering: Bool

    static func resolve(
        numbering: DocumentNumbering?,
        draft: String,
        preview: String,
        invalid: Bool,
        fieldDisabled: Bool,
        documentNumberFormat: String?,
        wordDocumentLoading: Bool,
        wordDocumentLoadFailed: Bool,
        english: Bool
    ) -> DocumentNumberingPresentation {
        let trimmedDraft = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedPreview = preview.trimmingCharacters(in: .whitespacesAndNewlines)
        let actual = numbering?.actualNumber?.trimmingCharacters(in: .whitespacesAndNewlines)

        let badge: BadgeDisplay
        if let actual, !actual.isEmpty {
            if !invalid && !fieldDisabled && !trimmedPreview.isEmpty && trimmedPreview != actual {
                badge = .transition(from: actual, to: trimmedPreview)
            } else {
                badge = .current(actual)
            }
        } else if fieldDisabled && (wordDocumentLoading || wordDocumentLoadFailed) {
            badge = .status(
                wordDocumentLoadFailed
                    ? (english ? "Reload to preview" : "重试载入后预览")
                    : (english ? "Loading…" : "正在读取…")
            )
        } else if !invalid && !trimmedPreview.isEmpty {
            badge = .preview(trimmedPreview)
        } else if let numbering {
            let status: String
            if numbering.mode != "unknown" {
                status = english ? "Unnumbered" : "未编号"
            } else if wordDocumentLoading {
                status = english ? "Loading" : "载入中"
            } else {
                status = english ? "Not read" : "未读取"
            }
            badge = .status(status)
        } else {
            badge = .status(english ? "Preview pending" : "待预览")
        }

        let metadataLine: String?
        if let numbering {
            if numbering.hasDocumentContext {
                var parts = [
                    english
                        ? "Eq. \(numbering.position) / \(numbering.total)"
                        : "第 \(numbering.position) / \(numbering.total) 个"
                ]
                if let refs = numbering.referenceCount {
                    parts.append(
                        english
                            ? "\(refs) \(refs == 1 ? "ref" : "refs")"
                            : "正文引用 \(refs) 处"
                    )
                }
                metadataLine = parts.joined(separator: " · ")
            } else if !wordDocumentLoading {
                metadataLine = english ? "Single-equation mode" : "未读取整篇文档信息"
            } else {
                metadataLine = nil
            }
        } else {
            metadataLine = nil
        }

        let originalFormat: String?
        if let actual, !actual.isEmpty, let fmt = numbering?.format, !fmt.isEmpty {
            originalFormat = fmt
        } else {
            originalFormat = nil
        }

        let showsRestoreDefault: Bool
        if let defaultFormat = documentNumberFormat, !defaultFormat.isEmpty, !fieldDisabled, draft != defaultFormat {
            showsRestoreDefault = true
        } else {
            showsRestoreDefault = false
        }

        return DocumentNumberingPresentation(
            badge: badge,
            metadataLine: metadataLine,
            originalFormat: originalFormat,
            showsRestoreDefault: showsRestoreDefault,
            canRunBatchNumbering: !invalid && !trimmedDraft.isEmpty
        )
    }
}

struct NumberingFormatEditor: View {
    let bridge: DesktopBridge
    @ObservedObject private var store: InspectorRenderStore
    let field: EditorField
    let documentTools: DocumentToolAvailability
    var modeField: EditorField? = nil
    var chapterField: EditorField? = nil
    var sectionField: EditorField? = nil
    @Binding var formatInvalid: Bool

    @Environment(\.colorScheme) private var colorScheme
    @State private var draft = ""
    @State private var preview = ""
    @State private var invalid = false
    @State private var requestID = UUID()
    @State private var lastPreviewKey = ""

    init(
        bridge: DesktopBridge,
        field: EditorField,
        documentTools: DocumentToolAvailability,
        modeField: EditorField? = nil,
        chapterField: EditorField? = nil,
        sectionField: EditorField? = nil,
        formatInvalid: Binding<Bool> = .constant(false)
    ) {
        self.bridge = bridge
        _store = ObservedObject(wrappedValue: bridge.inspectorStore)
        self.field = field
        self.documentTools = documentTools
        self.modeField = modeField
        self.chapterField = chapterField
        self.sectionField = sectionField
        self._formatInvalid = formatInvalid
    }

    private var snapshot: InspectorRenderSnapshot { store.snapshot }
    private func t(_ source: String) -> String { snapshot.language.text(source) }

    private let presets = [
        ("(#E1)", "(1)"), ("(#C1.#E1)", "(1.1)"),
        ("(#C1.#S1.#E1)", "(1.1.1)"), ("[#E1]", "[1]"),
        ("(#C1-#E1)", "(1-1)"), ("(#EI)", "(I)")
    ]
    private var english: Bool { snapshot.language.usesEnglish }
    private func label(_ zh: String, _ en: String) -> String { english ? en : zh }
    private var chapter: Int { counter("layout-chapter", fallback: snapshot.numbering?.chapter ?? 1) }
    private var section: Int { counter("layout-section", fallback: snapshot.numbering?.section ?? 1) }
    private var equation: Int { snapshot.wordNumberingRestarts ? 1 : snapshot.numbering?.equation ?? snapshot.wordInsertionEquation ?? 1 }
    private var hasPendingNumberingChange: Bool {
        guard snapshot.wordSessionActive, !snapshot.wordSessionIsInsertion, !field.disabled, let number = snapshot.numbering else { return false }
        return draft != (number.format ?? field.value) || snapshot.wordNumberingRestarts
    }
    private var previewKey: String { "\(draft)|\(chapter)|\(section)|\(equation)" }
    private func counter(_ id: String, fallback: Int) -> Int {
        guard let value = snapshot.layout.first(where: { $0.id == id })?.value, !value.isEmpty else { return fallback }
        return Int(value) ?? 0
    }

    private var presentation: DocumentNumberingPresentation {
        DocumentNumberingPresentation.resolve(
            numbering: snapshot.numbering,
            draft: draft,
            preview: preview,
            invalid: invalid,
            fieldDisabled: field.disabled,
            documentNumberFormat: snapshot.documentNumberFormat,
            wordDocumentLoading: snapshot.wordDocumentLoading,
            wordDocumentLoadFailed: snapshot.wordDocumentLoadFailed,
            english: english
        )
    }

    var body: some View {
        let model = presentation
        VStack(alignment: .leading, spacing: 12) {
            statusCard(model)
            placementAndNumberingCard(model)
        }
        .onAppear {
            let initial = field.value.isEmpty ? "(#E1)" : field.value
            if draft != initial { draft = initial }
            refreshPreview()
        }
        .onChange(of: field.value) { _, value in let next = value.isEmpty ? "(#E1)" : value; if next != draft { draft = next } }
        .onChange(of: previewKey) { _, _ in refreshPreview() }
        .onChange(of: invalid) { _, newValue in
            if formatInvalid != newValue { formatInvalid = newValue }
        }
    }

    private func statusCard(_ model: DocumentNumberingPresentation) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(alignment: .center, spacing: 7) {
                WorkbenchSectionBadgeIcon(systemName: "number.square", tint: .accentColor, size: 20)
                Text(label("当前公式编号", "Current equation"))
                    .font(.system(size: 12, weight: .semibold))
                Spacer(minLength: 4)
                if !field.disabled { scopeTag }
            }

            if invalid {
                Text(t("格式无效：包含一个 #E 序号，章、节和序号各用一次；数字需在 1–32767 之间。"))
                    .font(.caption)
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                badgeView(for: model.badge)
            }

            if model.metadataLine != nil || model.originalFormat != nil {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    if let metadata = model.metadataLine {
                        Text(metadata)
                            .font(.caption)
                            .monospacedDigit()
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .minimumScaleFactor(0.88)
                            .help(metadata)
                    }
                    Spacer(minLength: 4)
                    if let originalFormat = model.originalFormat {
                        Text(originalFormat)
                            .font(.caption2.monospaced().weight(.medium))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(
                                WorkbenchSurface.recessedFill(colorScheme),
                                in: RoundedRectangle(cornerRadius: WorkbenchMetrics.compactCornerRadius, style: .continuous)
                            )
                            .overlay {
                                RoundedRectangle(cornerRadius: WorkbenchMetrics.compactCornerRadius, style: .continuous)
                                    .strokeBorder(WorkbenchSurface.hairlineBorder(colorScheme), lineWidth: 0.5)
                            }
                            .textSelection(.enabled)
                            .help(t("原格式") + " · " + originalFormat)
                    }
                }
            }

            if hasPendingNumberingChange {
                Label(t("尚未写入 Word：请点击“更新公式”。"), systemImage: "exclamationmark.circle.fill")
                    .font(.caption2)
                    .foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let number = snapshot.numbering,
               snapshot.wordSessionActive && !snapshot.wordSessionIsInsertion && number.actualNumber == nil {
                Button(t("为当前公式添加编号")) { bridge.invoke("nativeApplyNumberingFormat") }
                    .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 9))
                    .font(.system(size: 11.5, weight: .medium))
                    .disabled(field.disabled)
            }

            if documentTools != .ready, let reason = documentTools.message(english: english) {
                HStack(alignment: .center, spacing: 8) {
                    Text(reason)
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 4)
                    if let action = documentTools.refreshAction {
                        Button(documentTools == .contextMissing
                            ? label("重新读取所属文档", "Read Document")
                            : documentTools == .loadFailed
                            ? label("重试载入", "Retry")
                            : label("刷新", "Refresh")) {
                            bridge.invoke(action)
                        }
                        .controlSize(.mini)
                    } else if documentTools == .noDocument && !snapshot.wordSessionActive {
                        Button(t("打开文件副本…")) { bridge.invoke("nativeOpen") }
                            .controlSize(.mini)
                    }
                }
            }
        }
        .padding(11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .workbenchCard(cornerRadius: WorkbenchMetrics.cardCornerRadius)
    }

    private func placementAndNumberingCard(_ model: DocumentNumberingPresentation) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 7) {
                WorkbenchSectionBadgeIcon(systemName: "list.number", tint: .blue, size: 20)
                Text(label("位置与编号", "Placement & numbering"))
                    .font(.system(size: 12, weight: .semibold))
                Spacer(minLength: 4)
                NumberingHelpPopoverButton(
                    title: label("编号与格式说明", "Numbering & format guide"),
                    helpTooltip: label("查看编号与格式说明", "Numbering & format guide"),
                    items: helpItems,
                    footnote: (snapshot.numbering?.equation == nil && snapshot.wordInsertionEquation == nil)
                        ? t("以上为示例计数，实际序号由 Word 更新。")
                        : nil
                )
            }

            if let modeField {
                placementRow(modeField)
            }

            compactInlineRow

            if chapterField != nil || sectionField != nil {
                HStack(spacing: 10) {
                    if let chapterField {
                        counterField(chapterField)
                    }
                    if let sectionField {
                        counterField(sectionField)
                    }
                }
            }

            VStack(alignment: .leading, spacing: 6) {
                Picker(bridge.t("常用编号"), selection: Binding(get: {
                    presets.contains(where: { $0.0 == draft }) ? draft : "custom"
                }, set: { value in if value != "custom" { editFormat(value) } })) {
                    ForEach(presets, id: \.0) { Text($0.1).tag($0.0) }
                    Text(t("自定义")).tag("custom")
                }
                .controlSize(.small)
                .disabled(field.disabled)

                TextField(t("自定义编号格式"), text: Binding(get: { draft }, set: editFormat), prompt: Text("(#C1.#E1)"))
                    .textFieldStyle(.roundedBorder)
                    .font(.system(.callout, design: .monospaced))
                    .accessibilityLabel(t("自定义编号格式"))
                    .disabled(field.disabled)

                if model.showsRestoreDefault, let defaultFormat = snapshot.documentNumberFormat {
                    HStack(spacing: 6) {
                        Text(label("文档默认", "Default") + " " + defaultFormat)
                            .font(.caption2.monospaced())
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                        Spacer(minLength: 4)
                        Button(label("恢复文档默认", "Use default")) {
                            bridge.invoke("nativeUseDocumentNumberFormat")
                        }
                        .controlSize(.mini)
                        .disabled(field.disabled)
                    }
                }
            }

            if snapshot.canArrange {
                Rectangle()
                    .fill(WorkbenchSurface.subtleSeparator(colorScheme))
                    .frame(height: 0.5)
                VStack(alignment: .leading, spacing: 6) {
                    Toggle(t("应用到文档全部独立公式"), isOn: Binding(get: { snapshot.arrangeAll }, set: { bridge.action("arrangeAll", ["value": $0]) }))
                        .font(.caption)
                        .toggleStyle(.checkbox)
                    Button(t("另存编排后的 Word 副本…")) { bridge.action("click", ["id": "arrange"]) }
                        .buttonStyle(WorkbenchButtonStyle(surface: true, horizontalPadding: 9))
                        .font(.system(size: 11.5, weight: .medium))
                        .disabled(snapshot.busy)
                }
            }
        }
        .padding(11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .workbenchCard(cornerRadius: WorkbenchMetrics.cardCornerRadius)
    }

    @ViewBuilder
    private func placementRow(_ modeField: EditorField) -> some View {
        if modeField.disabled && snapshot.wordSessionActive {
            let resolvedLabel = t(modeField.options.first(where: { $0.value == modeField.value })?.label ?? modeField.value)
            LabeledContent(t(modeField.label)) {
                Text(resolvedLabel)
                    .font(.system(.caption, design: .rounded).weight(.semibold))
                    .foregroundStyle(.primary)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 4)
                    .background(WorkbenchSurface.recessedFill(colorScheme), in: Capsule(style: .continuous))
                    .overlay {
                        Capsule(style: .continuous)
                            .strokeBorder(WorkbenchSurface.hairlineBorder(colorScheme), lineWidth: 0.5)
                    }
            }
            .font(.caption)
        } else if !modeField.options.isEmpty {
            Picker(t(modeField.label), selection: bridge.fieldBinding(modeField.id, fallback: modeField.value)) {
                ForEach(modeField.options) { Text(t($0.label)).tag($0.value) }
            }
            .controlSize(.small)
            .disabled(modeField.disabled)
        } else {
            LabeledContent(t(modeField.label)) {
                TextField(t(modeField.label), text: bridge.fieldBinding(modeField.id, fallback: modeField.value))
                    .textFieldStyle(.roundedBorder)
                    .monospacedDigit()
                    .frame(maxWidth: 140)
                    .disabled(modeField.disabled)
            }
            .font(.caption)
        }
    }

    private var compactInlineRow: some View {
        HStack(alignment: .center, spacing: 5) {
            Text(t("行内紧凑防撑行"))
                .font(.caption)
                .foregroundStyle(.primary)
            Image(systemName: "questionmark.circle")
                .font(.system(size: 11.5))
                .foregroundStyle(.secondary)
                .help(t("新建行内公式上下留白缩至 0.5 pt，减少 1.5 倍行距撑开"))
                .accessibilityLabel(t("新建行内公式上下留白缩至 0.5 pt，减少 1.5 倍行距撑开"))
            Spacer(minLength: 4)
            Toggle(t("行内紧凑防撑行"), isOn: Binding(
                get: { snapshot.compactInlineBox },
                set: { bridge.action("setCompactInlineBox", ["value": $0]) }
            ))
            .labelsHidden()
            .toggleStyle(.switch)
            .controlSize(.mini)
            .disabled(snapshot.busy)
            .help(t("新建行内公式上下留白缩至 0.5 pt，减少 1.5 倍行距撑开"))
        }
    }

    private func counterField(_ counter: EditorField) -> some View {
        HStack(spacing: 6) {
            Text(t(counter.label))
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize()
            TextField(t(counter.label), text: bridge.fieldBinding(counter.id, fallback: counter.value))
                .textFieldStyle(.roundedBorder)
                .font(.system(.callout, design: .rounded))
                .monospacedDigit()
                .multilineTextAlignment(.trailing)
                .disabled(counter.disabled)
                .accessibilityLabel(t(counter.label))
        }
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder
    private func badgeView(for badge: DocumentNumberingPresentation.BadgeDisplay) -> some View {
        switch badge {
        case .current(let value):
            adaptiveNumberCapsule(value, emphasized: false)
                .accessibilityLabel(t("文档中的编号"))
                .accessibilityValue(value)
        case .transition(let from, let to):
            HStack(spacing: 7) {
                adaptiveNumberCapsule(from, emphasized: false, muted: true)
                Image(systemName: "arrow.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
                adaptiveNumberCapsule(to, emphasized: true)
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel(t("格式预览"))
            .accessibilityValue("\(from) → \(to)")
        case .preview(let value):
            adaptiveNumberCapsule(value, emphasized: true)
                .accessibilityLabel(t("格式预览"))
                .accessibilityValue(value)
        case .status(let text):
            Text(text)
                .font(.callout.weight(.medium))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .background(WorkbenchSurface.recessedFill(colorScheme), in: Capsule(style: .continuous))
                .overlay {
                    Capsule(style: .continuous)
                        .strokeBorder(WorkbenchSurface.hairlineBorder(colorScheme), lineWidth: 0.5)
                }
        }
    }

    private func adaptiveNumberCapsule(_ value: String, emphasized: Bool, muted: Bool = false) -> some View {
        let style = NumberingBadgeStyle.resolve(colorScheme: colorScheme, emphasized: emphasized)
        let fill: Color = muted
            ? WorkbenchSurface.recessedFill(colorScheme)
            : Color.accentColor.opacity(style.fillOpacity)
        let border: Color = muted
            ? WorkbenchSurface.hairlineBorder(colorScheme)
            : Color.accentColor.opacity(style.borderOpacity)
        return Text(value)
            .font(.system(size: muted ? 16 : 19, weight: .semibold, design: .rounded).monospacedDigit())
            .foregroundStyle(muted ? .secondary : .primary)
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .background(fill, in: Capsule(style: .continuous))
            .overlay {
                Capsule(style: .continuous)
                    .strokeBorder(border, lineWidth: 0.75)
                    .allowsHitTesting(false)
            }
            .textSelection(.enabled)
    }

    private var helpItems: [(title: String, text: String)] {
        var result: [(title: String, text: String)] = []
        if !field.disabled {
            result.append((label("生效范围", "Scope"), scopeConsequenceText))
        }
        result.append((
            t("行内紧凑防撑行"),
            t("新建行内公式上下留白缩至 0.5 pt，减少 1.5 倍行距撑开")
        ))
        result.append((
            label("章与节计数", "Chapter & section"),
            t("章、节来自当前位置的编号字段；修改后从当前公式重新起号，无需先给 Word 标题分章。")
        ))
        result.append((
            label("格式占位符", "Format tokens"),
            t("#C 为章、#S 为节、#E 为公式；1 为数字，A/a 为字母，I/i 为罗马数字。")
        ))
        if let defaultFormat = snapshot.documentNumberFormat {
            result.append((
                t("文档默认格式") + "  " + defaultFormat,
                label("仅用于本篇后续新增的编号公式。", "Used for new numbered equations in this document.")
            ))
        }
        return result
    }

    private var scopeConsequenceText: String {
        if snapshot.wordSessionIsInsertion {
            return label(
                "带编号的公式使用此格式，并将其设为本文档后续新增编号的默认格式。",
                "A numbered insertion uses this format and sets it as the default for future numbered equations in this document."
            )
        } else if snapshot.wordSessionActive {
            if field.disabled && !snapshot.wordDocumentLoading {
                return t("文档编号信息尚不可用，暂不能更改编号格式。")
            }
            return snapshot.wordNumberingMayMigrate ? label(
                "保存编号修改前，Word 会将整篇文档的旧 Equation Lab 编号转换为共享 MathType 编号。现有引用仍指向原公式。",
                "Saving a numbering change converts legacy Equation Lab numbering throughout the document to shared MathType numbering. Existing references keep their original targets."
            ) : label(
                "点击“更新公式”仅改当前公式，并将此格式设为后续新增公式默认；不会自动重编文档中其他已有编号。",
                "Update Equation changes only this equation and sets the default for future equations. Other existing numbers in Word are not renumbered."
            )
        } else if snapshot.canArrange {
            return t("更改格式后，另存编排后的 Word 副本即可应用。")
        }
        return t("这里可试用格式；保存公式会保留 Word 中现有的编号。")
    }

    private func editFormat(_ value: String) {
        guard !field.disabled, value != draft else { return }
        draft = value
        // The view's field snapshot can still contain the value the user
        // just reverted to. Send the new edit even in that case.
        bridge.fieldBinding(field.id, fallback: field.value).wrappedValue = value
    }

    @ViewBuilder
    private var scopeTag: some View {
        if snapshot.wordSessionIsInsertion {
            statusPill(label("本次插入", "This insertion"), tint: .blue)
        } else if snapshot.wordSessionActive {
            statusPill(label("当前公式 + 后续默认", "This eq. + new default"), tint: .blue)
        } else if snapshot.canArrange {
            statusPill(label("副本编排", "Copy layout"), tint: .secondary)
        }
    }

    private func statusPill(_ text: String, tint: Color) -> some View {
        Text(text)
            .font(.system(size: 10, weight: .medium))
            .foregroundStyle(tint)
            .padding(.horizontal, 6.5)
            .padding(.vertical, 2)
            .background(tint.opacity(colorScheme == .dark ? 0.18 : 0.11), in: Capsule(style: .continuous))
    }

    private func refreshPreview() {
        let key = previewKey
        guard key != lastPreviewKey else { return }
        lastPreviewKey = key
        let current = UUID(); requestID = current
        preview = ""; invalid = false
        bridge.previewNumbering(draft, chapter: chapter, section: section, equation: equation) { value in
            guard requestID == current else { return }
            preview = value ?? ""; invalid = value == nil
        }
    }
}
