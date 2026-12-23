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

    static func detect(preferredURL: URL? = nil, runningBundleURLs: [URL]? = nil) -> PowerPointHostInstallation? {
        let running = runningBundleURLs ?? NSRunningApplication.runningApplications(withBundleIdentifier: bundleIdentifier)
            .compactMap(\.bundleURL)
        let registered = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleIdentifier)
        let candidates = running + [preferredURL, registered].compactMap { $0 }
        return candidates.lazy.compactMap { at($0) }.first
    }
}

extension DesktopBridge {
    func continuePowerPointAfterOfficeAccess() {
        powerPointOfficeAccessRequired = false
        // Directory access authorizes a check. Installation has its own confirmation.
        verifyPowerPointPlugin(showResult: true)
    }

    @discardableResult
    func refreshPowerPointApplication() -> Bool {
        let generation = invalidatePowerPointHostProbes()
        let preferred = UserDefaults.standard.string(forKey: "EquationLab.PowerPointApplicationPath")
            .map { URL(fileURLWithPath: $0) }
        let host = PowerPointHostInstallation.detect(preferredURL: preferred)
        let registryInstalled = FileManager.default.fileExists(atPath: PowerPointHostInstallation.registryPath)
        return applyPowerPointHostInstallation(host, registryInstalled: registryInstalled, expectedGeneration: generation)
    }

    func refreshPowerPointApplicationAsync(
        expectedGeneration: UInt64? = nil,
        detect: @escaping @Sendable (URL?, [URL]) -> (PowerPointHostInstallation?, Bool) = { preferred, running in
            let host = PowerPointHostInstallation.detect(preferredURL: preferred, runningBundleURLs: running)
            let registryInstalled = FileManager.default.fileExists(atPath: PowerPointHostInstallation.registryPath)
            return (host, registryInstalled)
        },
        completion: @escaping @MainActor (Bool) -> Void
    ) {
        let generation = expectedGeneration ?? invalidatePowerPointHostProbes()
        let preferred = UserDefaults.standard.string(forKey: "EquationLab.PowerPointApplicationPath")
            .map { URL(fileURLWithPath: $0) }
        let runningApps = NSRunningApplication.runningApplications(withBundleIdentifier: PowerPointHostInstallation.bundleIdentifier)
        let running = runningApps.compactMap(\.bundleURL)
        let startedPID = runningApps.first?.processIdentifier
        lastObservedPowerPointPID = startedPID
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let (host, registryInstalled) = detect(preferred, running)
            DispatchQueue.main.async {
                guard let self, self.powerPointHostProbeGeneration == generation else { return }
                let currentPID = NSRunningApplication.runningApplications(withBundleIdentifier: PowerPointHostInstallation.bundleIdentifier).first?.processIdentifier
                guard currentPID == startedPID else {
                    self.lastObservedPowerPointPID = currentPID
                    self.invalidatePowerPointHostProbes()
                    return
                }
                completion(self.applyPowerPointHostInstallation(host, registryInstalled: registryInstalled, expectedGeneration: generation))
            }
        }
    }

    @discardableResult
    func applyPowerPointHostInstallation(_ host: PowerPointHostInstallation?, registryInstalled: Bool, expectedGeneration: UInt64) -> Bool {
        guard powerPointHostProbeGeneration == expectedGeneration else { return false }
        let nextPath = host?.applicationURL.path ?? ""
        let nextVersion = host?.version ?? ""
        if powerPointApplicationPath != nextPath { powerPointApplicationPath = nextPath }
        if powerPointApplicationVersion != nextVersion { powerPointApplicationVersion = nextVersion }
        if powerPointRegistryInstalled != registryInstalled { powerPointRegistryInstalled = registryInstalled }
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
        lastPowerPointPluginVerification = nil
        refreshPowerPointApplication()
        verifyPowerPointPlugin()
    }
}
