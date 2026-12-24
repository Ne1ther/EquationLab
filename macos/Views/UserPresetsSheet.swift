import SwiftUI

// Feedback while typing is local to the sheet. The engine checks again on save.
struct UserPresetNameCheck {
    let issue: String?
    let existing: Bool

    init(input: String, kind: UserPresetKind, catalog: UserPresetCatalog) {
        let name = input.trimmingCharacters(in: .equationEditorWhitespace).precomposedStringWithCanonicalMapping
        let key = name.lowercased()
        existing = catalog[kind].contains { $0.name == name }
        if name.isEmpty || input.unicodeScalars.count > 80 || input.unicodeScalars.contains(where: {
            switch $0.properties.generalCategory {
            case .control, .format, .lineSeparator, .paragraphSeparator: true
            default: false
            }
        }) {
            issue = "名称限 1–80 个字符，不能含控制字符。"
        } else if ["mathtype", "mathtype 原版", "mathtype 7.8", "gb-thesis", "cjk-5", "ieee", "ppt"].contains(key) || SceneSizePreset.allCases.contains(where: {
            $0.titleKey.lowercased() == key || $0.title(english: true).lowercased() == key
        }) {
            issue = "此名称已用于内置预设，请换一个名称。"
        } else if !existing && catalog[kind].count >= 100 {
            issue = "每类最多保存 100 个预设。"
        } else {
            issue = nil
        }
    }

    func canSave(overwrite: Bool) -> Bool { issue == nil && (!existing || overwrite) }
}

struct UserPresetsSheet: View {
    enum Mode: Identifiable {
        case save, manage
        var id: Self { self }
    }

    let bridge: DesktopBridge
    @ObservedObject var store: InspectorRenderStore
    let mode: Mode
    let kind: UserPresetKind
    let requestPlan: (UserPresetReference) -> Void
    @Environment(\.dismiss) private var dismiss
    @FocusState private var nameFocused: Bool
    @State private var name = ""
    @State private var overwrite = false
    @State private var deleting: UserPresetReference?
    @State private var submitting = false
    @State private var problem: String?
    @State private var confirmation: String?

    private var snapshot: InspectorRenderSnapshot { store.snapshot }
    private var busy: Bool { submitting || snapshot.busy }
    // A DOCX copy remains a Word target even if only PowerPoint is running.
    private var canPlan: Bool { snapshot.documentToolAvailability == .ready && bridge.state.activeHost != "powerpoint" }
    private var check: UserPresetNameCheck { .init(input: name, kind: kind, catalog: snapshot.userPresets) }
    private func t(_ key: String) -> String { snapshot.language.text(key) }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if mode == .save {
                saveForm
            } else {
                management
            }
        }
        .frame(width: mode == .save ? 360 : 520, alignment: .leading)
        .padding(22)
        .disabled(busy)
        .interactiveDismissDisabled(busy)
        .alert(
            String(format: t("删除预设“%@”？"), deleting?.name ?? ""),
            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
            presenting: deleting
        ) { preset in
            Button(t("删除预设"), role: .destructive) {
                submit("userPresetsDelete", preset.payload)
            }
            Button(t("取消"), role: .cancel) {}
        } message: { _ in
            Text(t("已应用此预设的公式不会改变。"))
        }
    }

    private var saveForm: some View {
        Group {
            Text(t(kind == .style ? "保存样式预设" : "保存排版预设")).font(.title3.bold())
            Text(t(kind == .style ? "保存当前公式的字体、字形与字号。" : "只保存当前公式的原生间距设置。"))
                .foregroundStyle(.secondary)
            TextField(t("预设名称"), text: $name)
                .textFieldStyle(.roundedBorder)
                .focused($nameFocused)
                .onAppear { nameFocused = true }
                .onChange(of: name) { _, _ in
                    overwrite = false
                    problem = nil
                }
                .onSubmit { save() }
            if check.existing {
                Toggle(t("覆盖已有同名预设"), isOn: $overwrite)
                    .toggleStyle(.checkbox)
            }
            if !name.isEmpty, let issue = check.issue {
                Text(t(issue)).font(.callout).foregroundStyle(.red)
            }
            status
            HStack {
                Spacer()
                Button(t("取消")) { dismiss() }.keyboardShortcut(.cancelAction)
                Button(t("保存预设")) { save() }
                    .keyboardShortcut(.defaultAction)
                    .disabled(snapshot.readOnly || !check.canSave(overwrite: overwrite))
            }
        }
    }

    private func save() {
        guard !snapshot.readOnly, check.canSave(overwrite: overwrite) else { return }
        submit("userPresetsSave", ["kind": kind.rawValue, "name": name, "overwrite": check.existing && overwrite], close: true)
    }

    private var management: some View {
        Group {
            Text(t("管理自定义预设")).font(.title3.bold())
            List {
                presetSection(kind)
                presetSection(kind == .style ? .layout : .style)
            }
            .listStyle(.inset)
            .frame(height: 280)
            .overlay {
                if snapshot.userPresets.isEmpty {
                    ContentUnavailableView(t("尚无自定义预设"), systemImage: "bookmark")
                }
            }
            Text(canPlan ? t("仅更改副本，原文档保持不变。") :
                (snapshot.documentToolAvailability.message(english: snapshot.language.usesEnglish) ?? t("请先打开 Word 文档。")))
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            status
            HStack {
                Menu(t("导入预设包…")) {
                    Button(t("合并，保留本机同名预设…")) { submit("userPresetsImport", ["mode": "merge"]) }
                    Button(t("覆盖本机同名预设…")) { submit("userPresetsImport", ["mode": "replace"]) }
                }
                .fixedSize()
                Button(t("导出预设包…")) { submit("userPresetsExport", [:]) }
                    .disabled(snapshot.userPresets.isEmpty)
                Spacer()
                Button(t("完成")) { dismiss() }.keyboardShortcut(.cancelAction)
            }
        }
    }

    @ViewBuilder
    private func presetSection(_ category: UserPresetKind) -> some View {
        let entries = snapshot.userPresets[category]
        if !entries.isEmpty {
            Section(t(category.menuTitle)) {
                ForEach(entries) { preset in
                    HStack(spacing: 10) {
                        if preset == snapshot.activeCustomPreset {
                            Image(systemName: "checkmark").foregroundStyle(Color.accentColor)
                        }
                        Text(verbatim: preset.name)
                            .lineLimit(1).truncationMode(.middle)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .help(preset.name)
                        Button(t("载入当前公式")) { submit("userPresetsLoad", preset.payload, close: true) }
                            .disabled(snapshot.readOnly)
                        Button(t("预检并应用到全文副本…"), systemImage: "doc.on.doc") {
                            guard !busy, canPlan else { return }
                            requestPlan(preset)
                            dismiss()
                        }
                        .labelStyle(.iconOnly)
                        .help(t("预检并应用到全文副本…"))
                        .disabled(!canPlan)
                        Button(role: .destructive) { deleting = preset } label: {
                            Label(t("删除预设"), systemImage: "trash")
                        }
                        .labelStyle(.iconOnly)
                        .help(t("删除预设"))
                    }
                    .buttonStyle(.borderless)
                    .padding(.vertical, 4)
                }
            }
        }
    }

    @ViewBuilder
    private var status: some View {
        if busy {
            ProgressView().controlSize(.small)
        } else if let problem {
            Text(verbatim: problem).font(.callout).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
        } else if let confirmation {
            Label(confirmation, systemImage: "checkmark.circle").font(.callout).foregroundStyle(.secondary)
        }
    }

    private func submit(_ action: String, _ payload: [String: Any], close: Bool = false) {
        guard !busy else { return }
        submitting = true
        problem = nil
        confirmation = nil
        bridge.action(action, payload) { reply in
            submitting = false
            guard reply?["cancelled"] as? Bool != true else { return }
            guard reply?["ok"] as? Bool == true else {
                problem = reply?["error"] as? String ?? t("预设操作未完成，请稍后重试。")
                return
            }
            if close { dismiss() }
            else if action == "userPresetsImport" { confirmation = t("已导入预设包。") }
            else if action == "userPresetsExport" { confirmation = t("已导出预设包。") }
        }
    }
}
