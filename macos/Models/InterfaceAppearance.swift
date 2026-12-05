import AppKit
import Combine
import Foundation

enum InterfaceAppearance: String, CaseIterable, Identifiable {
    case system
    case light
    case dark

    static let defaultsKey = "equationLab.interfaceAppearance"

    var id: String { rawValue }

    static func load(from defaults: UserDefaults = .standard) -> InterfaceAppearance {
        guard let raw = defaults.string(forKey: defaultsKey),
              let appearance = InterfaceAppearance(rawValue: raw) else {
            return .system
        }
        return appearance
    }

    func save(to defaults: UserDefaults = .standard) {
        defaults.set(rawValue, forKey: Self.defaultsKey)
    }

    var nsAppearance: NSAppearance? {
        switch self {
        case .system: nil
        case .light: NSAppearance(named: .aqua)
        case .dark: NSAppearance(named: .darkAqua)
        }
    }

    var titleKey: String {
        switch self {
        case .system: "跟随系统"
        case .light: "浅色"
        case .dark: "深色"
        }
    }

    var iconName: String {
        switch self {
        case .system: "circle.lefthalf.filled"
        case .light: "sun.max.fill"
        case .dark: "moon.fill"
        }
    }
}

@MainActor
final class InterfaceAppearanceState: ObservableObject {
    @Published var selection: InterfaceAppearance {
        didSet {
            guard oldValue != selection else { return }
            selection.save(to: defaults)
            onChange?(selection)
        }
    }

    private let defaults: UserDefaults
    var onChange: ((InterfaceAppearance) -> Void)?

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        self.selection = InterfaceAppearance.load(from: defaults)
    }
}
