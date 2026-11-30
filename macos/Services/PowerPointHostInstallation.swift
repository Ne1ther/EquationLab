import AppKit
import Foundation

struct PowerPointHostInstallation {
    static let bundleIdentifier = "com.microsoft.Powerpoint"
    static let registryPath = "/Library/Application Support/Microsoft/Registries/com.microsoft.PowerPoint/EquationLab.reg"
    let applicationURL: URL
    let version: String

    static func at(_ url: URL) -> PowerPointHostInstallation? {
        guard let bundle = Bundle(url: url),
              bundle.bundleIdentifier?.caseInsensitiveCompare(bundleIdentifier) == .orderedSame,
              let executable = bundle.executableURL,
              FileManager.default.isExecutableFile(atPath: executable.path) else { return nil }
        return PowerPointHostInstallation(
            applicationURL: url.standardizedFileURL,
            version: bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        )
    }

    static func detect(preferredURL: URL? = nil) -> PowerPointHostInstallation? {
        let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundleIdentifier)
            .compactMap(\.bundleURL)
        let registered = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleIdentifier)
        let candidates = running + [preferredURL, registered].compactMap { $0 }
        return candidates.lazy.compactMap { at($0) }.first
    }
}

extension DesktopBridge {
    @discardableResult
    func refreshPowerPointApplication() -> Bool {
        let preferred = UserDefaults.standard.string(forKey: "EquationLab.PowerPointApplicationPath")
            .map { URL(fileURLWithPath: $0) }
        let host = PowerPointHostInstallation.detect(preferredURL: preferred)
        powerPointApplicationPath = host?.applicationURL.path ?? ""
        powerPointApplicationVersion = host?.version ?? ""
        powerPointRegistryInstalled = FileManager.default.fileExists(
            atPath: PowerPointHostInstallation.registryPath
        )
        return host != nil
    }

    func choosePowerPointApplication() {
        let panel = NSOpenPanel()
        panel.title = t("选择 Microsoft PowerPoint")
        panel.message = t("请选择桌面版 Microsoft PowerPoint 应用。")
        panel.prompt = t("选择 PowerPoint")
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        panel.treatsFilePackagesAsDirectories = false
        panel.directoryURL = URL(fileURLWithPath: "/Applications", isDirectory: true)
        guard panel.runModal() == .OK, let url = panel.url else { return }
        guard let host = PowerPointHostInstallation.at(url) else {
            installationMessage = "所选应用不是可用的桌面版 Microsoft PowerPoint。"
            return
        }
        UserDefaults.standard.set(host.applicationURL.path, forKey: "EquationLab.PowerPointApplicationPath")
        refreshPowerPointApplication()
        verifyPowerPointPlugin()
    }
}
