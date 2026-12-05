import AppKit
import Combine
import SwiftUI
import XCTest
@testable import EquationLab

@MainActor
final class InterfaceAppearanceAndInspectorTests: XCTestCase {
    func testInterfaceAppearanceDefaultsPersistenceAndInvalidFallback() throws {
        let suiteName = "app.equationlab.tests.appearance.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        XCTAssertEqual(InterfaceAppearance.load(from: defaults), .system)

        for option in InterfaceAppearance.allCases {
            option.save(to: defaults)
            XCTAssertEqual(defaults.string(forKey: InterfaceAppearance.defaultsKey), option.rawValue)
            XCTAssertEqual(InterfaceAppearance.load(from: defaults), option)
        }

        defaults.set("sepia-unknown", forKey: InterfaceAppearance.defaultsKey)
        XCTAssertEqual(InterfaceAppearance.load(from: defaults), .system)

        defaults.removeObject(forKey: InterfaceAppearance.defaultsKey)
        XCTAssertEqual(InterfaceAppearance.load(from: defaults), .system)
    }

    func testInterfaceAppearanceMappingsAndLocalization() {
        XCTAssertNil(InterfaceAppearance.system.nsAppearance)
        XCTAssertEqual(InterfaceAppearance.system.iconName, "circle.lefthalf.filled")

        XCTAssertEqual(InterfaceAppearance.light.nsAppearance?.name, .aqua)
        XCTAssertEqual(InterfaceAppearance.light.iconName, "sun.max.fill")

        XCTAssertEqual(InterfaceAppearance.dark.nsAppearance?.name, .darkAqua)
        XCTAssertEqual(InterfaceAppearance.dark.iconName, "moon.fill")

        XCTAssertEqual(InterfaceLanguage.simplifiedChinese.text("外观"), "外观")
        XCTAssertEqual(InterfaceLanguage.english.text("外观"), "Appearance")
        XCTAssertEqual(InterfaceLanguage.english.text(InterfaceAppearance.system.titleKey), "System")
        XCTAssertEqual(InterfaceLanguage.english.text(InterfaceAppearance.light.titleKey), "Light")
        XCTAssertEqual(InterfaceLanguage.english.text(InterfaceAppearance.dark.titleKey), "Dark")
    }

    func testAppearanceChangesNotifyAppearanceStateWithoutTriggeringBridgeRedraw() {
        let originalSaved = UserDefaults.standard.object(forKey: InterfaceAppearance.defaultsKey)
        defer {
            if let originalSaved {
                UserDefaults.standard.set(originalSaved, forKey: InterfaceAppearance.defaultsKey)
            } else {
                UserDefaults.standard.removeObject(forKey: InterfaceAppearance.defaultsKey)
            }
        }
        UserDefaults.standard.removeObject(forKey: InterfaceAppearance.defaultsKey)

        let bridge = DesktopBridge()
        var bridgeChanges = 0
        var appearanceChanges = 0
        let bridgeSub = bridge.objectWillChange.sink { _ in bridgeChanges += 1 }
        let appearanceSub = bridge.appearanceState.objectWillChange.sink { _ in appearanceChanges += 1 }
        defer {
            bridgeSub.cancel()
            appearanceSub.cancel()
        }

        XCTAssertEqual(bridge.appearance, .system)

        bridge.appearance = .light
        XCTAssertEqual(bridge.appearance, .light)
        XCTAssertEqual(bridge.appearanceState.selection, .light)
        XCTAssertEqual(appearanceChanges, 1)
        XCTAssertEqual(bridgeChanges, 0)

        // Re-selecting the same value is a no-op.
        bridge.appearance = .light
        XCTAssertEqual(appearanceChanges, 1)
        XCTAssertEqual(bridgeChanges, 0)

        // Switching back to system clears nsAppearance cleanly without redrawing bridge.
        bridge.appearanceState.selection = .system
        XCTAssertEqual(bridge.appearance, .system)
        XCTAssertNil(bridge.appearance.nsAppearance)
        XCTAssertEqual(appearanceChanges, 2)
        XCTAssertEqual(bridgeChanges, 0)

        bridge.appearance = .dark
        XCTAssertEqual(bridge.appearance, .dark)
        XCTAssertEqual(appearanceChanges, 3)
        XCTAssertEqual(bridgeChanges, 0)
    }

    func testOfficePluginPresentationDoesNotTriggerBridgeRedraw() {
        let bridge = DesktopBridge()
        var bridgeChanges = 0
        var presentationChanges = 0
        let bridgeSub = bridge.objectWillChange.sink { _ in bridgeChanges += 1 }
        let presentationSub = bridge.officePluginPresentation.objectWillChange.sink { _ in presentationChanges += 1 }
        defer {
            bridgeSub.cancel()
            presentationSub.cancel()
        }

        XCTAssertFalse(bridge.showOfficePlugins)

        bridge.officePluginPresentation.present(showsSkillFirst: false, preferredHost: .powerpoint)
        XCTAssertTrue(bridge.showOfficePlugins)
        XCTAssertEqual(bridge.officePluginPresentation.preferredHost, .powerpoint)
        XCTAssertFalse(bridge.officePluginPresentation.showsSkillFirst)
        XCTAssertGreaterThan(presentationChanges, 0)
        XCTAssertEqual(bridgeChanges, 0)

        let countBeforeSameAssign = presentationChanges
        bridge.showOfficePlugins = true
        XCTAssertEqual(presentationChanges, countBeforeSameAssign)
        XCTAssertEqual(bridgeChanges, 0)

        bridge.showOfficePlugins = false
        bridge.officePluginPresentation.resetContext()
        XCTAssertFalse(bridge.showOfficePlugins)
        XCTAssertNil(bridge.officePluginPresentation.preferredHost)
        XCTAssertFalse(bridge.officePluginPresentation.showsSkillFirst)
        XCTAssertEqual(bridgeChanges, 0)
    }

    func testInspectorTabChangesNotifyNavigationWithoutTriggeringBridgeRedraw() {
        let bridge = DesktopBridge()
        var bridgeChanges = 0
        var navigationChanges = 0
        let bridgeSub = bridge.objectWillChange.sink { _ in bridgeChanges += 1 }
        let navSub = bridge.inspectorNavigation.objectWillChange.sink { _ in navigationChanges += 1 }
        defer {
            bridgeSub.cancel()
            navSub.cancel()
        }

        XCTAssertEqual(bridge.inspectorTab, .style)
        XCTAssertEqual(bridge.inspectorNavigation.selectedTab, .style)

        bridge.inspectorTab = .spacing
        XCTAssertEqual(bridge.inspectorTab, .spacing)
        XCTAssertEqual(bridge.inspectorNavigation.selectedTab, .spacing)
        XCTAssertEqual(navigationChanges, 1)
        XCTAssertEqual(bridgeChanges, 0)

        // Assigning the same tab should be a no-op.
        bridge.inspectorTab = .spacing
        XCTAssertEqual(navigationChanges, 1)
        XCTAssertEqual(bridgeChanges, 0)

        bridge.inspectorTab = .document
        XCTAssertEqual(bridge.inspectorTab, .document)
        XCTAssertEqual(bridge.inspectorNavigation.selectedTab, .document)
        XCTAssertEqual(navigationChanges, 2)
        XCTAssertEqual(bridgeChanges, 0)

        bridge.inspectorNavigation.selectedTab = .style
        XCTAssertEqual(bridge.inspectorTab, .style)
        XCTAssertEqual(navigationChanges, 3)
        XCTAssertEqual(bridgeChanges, 0)
    }

    func testWorkbenchStateCachesStaleNumberFlag() throws {
        var state = WorkbenchState()
        XCTAssertFalse(state.hasStaleNumbers)

        state.objects = [
            try JSONDecoder().decode(SidebarFormula.self, from: Data(#"{"id":0,"numberStatus":"snapshot"}"#.utf8)),
            try JSONDecoder().decode(SidebarFormula.self, from: Data(#"{"id":1,"numberStatus":"stale"}"#.utf8))
        ]
        XCTAssertTrue(state.hasStaleNumbers)

        state.objects[1].numberStatus = "snapshot"
        XCTAssertFalse(state.hasStaleNumbers)
    }
}
