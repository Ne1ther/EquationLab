import SwiftUI
import AppKit

/// Keep the system catalog stable. Only the helper registers private fonts.
struct FontFamilyPicker: NSViewRepresentable {
    @Binding var value: String
    var placeholder: String
    var accessibilityLabel: String
    var invalidFamily: Binding<Bool> = .constant(false)
    @ObservedObject var userFonts: RenderStore<UserFontsStatus?>
    private static let systemFamilies = NSFontManager.shared.availableFontFamilies
        .filter(SelectionStyleStore.validFamily)
        .sorted { $0.localizedStandardCompare($1) == .orderedAscending }

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeNSView(context: Context) -> NSComboBox {
        let view = NSComboBox()
        view.usesDataSource = true
        view.dataSource = context.coordinator
        view.delegate = context.coordinator
        view.isEditable = true
        view.completes = true
        view.numberOfVisibleItems = 11
        view.controlSize = .regular
        view.font = .systemFont(ofSize: 12)
        view.bezelStyle = .roundedBezel
        view.stringValue = value
        view.placeholderString = placeholder
        view.setAccessibilityLabel(accessibilityLabel)
        return view
    }
    func updateNSView(_ view: NSComboBox, context: Context) {
        context.coordinator.parent = self
        context.coordinator.updateFamilies(in: view)
        if context.coordinator.committedValue != value {
            view.stringValue = value
            context.coordinator.committedValue = value
        }
        if view.isEnabled != context.environment.isEnabled {
            view.isEnabled = context.environment.isEnabled
        }
        if view.placeholderString != placeholder {
            view.placeholderString = placeholder
        }
        if view.accessibilityLabel() != accessibilityLabel {
            view.setAccessibilityLabel(accessibilityLabel)
        }
    }
    @MainActor final class Coordinator: NSObject, NSComboBoxDataSource, NSComboBoxDelegate {
        var parent: FontFamilyPicker
        var committedValue: String
        private var additional: [String] = []
        private var families = FontFamilyPicker.systemFamilies
        private var visible = FontFamilyPicker.systemFamilies
        init(_ parent: FontFamilyPicker) {
            self.parent = parent
            committedValue = parent.value
            super.init()
            updateFamilies(in: nil)
        }
        func updateFamilies(in view: NSComboBox?) {
            let local = parent.userFonts.snapshot?.pickerFamilies ?? []
            guard local != additional else { return }
            additional = local
            families = FontFamilyPicker.systemFamilies
            if !local.isEmpty {
                var seen = Set(families.map { $0.lowercased() })
                families += local.filter { SelectionStyleStore.validFamily($0) && seen.insert($0.lowercased()).inserted }
                families.sort { $0.localizedStandardCompare($1) == .orderedAscending }
            }
            visible = families
            view?.reloadData()
        }
        func numberOfItems(in comboBox: NSComboBox) -> Int { visible.count }
        func comboBox(_ comboBox: NSComboBox, objectValueForItemAt index: Int) -> Any? {
            visible.indices.contains(index) ? visible[index] : nil
        }
        func comboBox(_ comboBox: NSComboBox, completedString string: String) -> String? {
            families.first { $0.range(of: string, options: [.anchored, .caseInsensitive]) != nil }
        }
        func controlTextDidBeginEditing(_ notification: Notification) {
            visible = families
            (notification.object as? NSComboBox)?.reloadData()
        }
        func controlTextDidChange(_ notification: Notification) {
            guard let view = notification.object as? NSComboBox else { return }
            let query = view.stringValue
            visible = query.isEmpty ? families : families.filter { $0.localizedCaseInsensitiveContains(query) }
            view.reloadData()
        }
        func controlTextDidEndEditing(_ notification: Notification) {
            guard let view = notification.object as? NSComboBox else { return }
            commit(view.stringValue, in: view)
        }
        private func commit(_ text: String, in view: NSComboBox) {
            // Validate raw input first. Trimming must not turn a trailing
            // control character or an oversized FONT_DEF into an accepted name.
            let valid = SelectionStyleStore.validFamily(text)
            parent.invalidFamily.wrappedValue = !valid && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            guard valid else {
                view.stringValue = committedValue
                return
            }
            let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
            let chosen = families.first { $0.caseInsensitiveCompare(text) == .orderedSame } ?? text
            if view.stringValue != chosen { view.stringValue = chosen }
            guard chosen != committedValue else { return }
            committedValue = chosen
            parent.value = chosen
        }
        func comboBoxSelectionDidChange(_ notification: Notification) {
            guard let view = notification.object as? NSComboBox, visible.indices.contains(view.indexOfSelectedItem) else { return }
            commit(visible[view.indexOfSelectedItem], in: view)
        }
    }
}
