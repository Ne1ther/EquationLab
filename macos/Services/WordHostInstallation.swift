import AppKit
import Foundation

struct WordHostInstallation {
    let applicationURL: URL
    let version: String

    static func at(_ url: URL) -> WordHostInstallation? {
        guard let bundle = Bundle(url: url), bundle.bundleIdentifier == "com.microsoft.Word",
              let executable = bundle.executableURL,
              FileManager.default.isExecutableFile(atPath: executable.path) else { return nil }
        return WordHostInstallation(applicationURL: url.standardizedFileURL,
            version: bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")
    }

    static func detect(preferredURL: URL? = nil, runningBundleURLs: [URL]? = nil) -> WordHostInstallation? {
        // Resolve by application identity, including Word outside /Applications.
        // Prefer the actual host when Word is running, then an explicit choice.
        let running = runningBundleURLs ?? NSRunningApplication.runningApplications(withBundleIdentifier: "com.microsoft.Word")
            .compactMap(\.bundleURL)
        let registered = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.microsoft.Word")
        let candidates = running + [preferredURL, registered].compactMap { $0 }
        return candidates.lazy.compactMap { at($0) }.first
    }
}

enum OfficeDirectoryHost {
    case word, powerpoint
}

extension DesktopBridge {
    func restoreWordOfficeAccess() {
        guard wordOfficeAccessURL == nil,
              let data = UserDefaults.standard.data(forKey: "EquationLab.WordOfficeBookmark") else { return }
        var stale = false
        guard let url = try? URL(resolvingBookmarkData: data, options: [.withSecurityScope],
                                relativeTo: nil, bookmarkDataIsStale: &stale), !stale else { return }
        _ = url.startAccessingSecurityScopedResource()
        wordOfficeAccessURL = url
    }

    // Both hosts use the same security-scoped directory and existing bookmark.
    // Keep the requesting host explicit across the nested open-panel event loop.
    func chooseOfficeDirectory(for host: OfficeDirectoryHost) {
        let expected = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Group Containers/UBF8T346G9.Office", isDirectory: true)
        let panel = NSOpenPanel()
        switch host {
        case .word:
            panel.title = t("允许访问 Word 文件夹")
            panel.message = t("请选择已定位的 UBF8T346G9.Office 文件夹，用于读取启动位置和管理 Equation Lab 插件。不会修改 Word 设置或其他插件。")
        case .powerpoint:
            panel.title = language.usesEnglish ? "Allow access to the PowerPoint folder" : "允许访问 PowerPoint 文件夹"
            panel.message = language.usesEnglish
                ? "Select the UBF8T346G9.Office folder shown here to check the PowerPoint add-in."
                : "请选择已定位的 UBF8T346G9.Office 文件夹，用于检查 PowerPoint 插件。"
        }
        panel.prompt = t("允许访问此文件夹")
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.canCreateDirectories = false
        panel.directoryURL = expected
        guard panel.runModal() == .OK, let url = panel.url else { return }
        guard url.resolvingSymlinksInPath().standardizedFileURL == expected.resolvingSymlinksInPath().standardizedFileURL else {
            installationMessage = panel.message
            return
        }
        wordOfficeAccessURL?.stopAccessingSecurityScopedResource()
        _ = url.startAccessingSecurityScopedResource()
        wordOfficeAccessURL = url
        if let data = try? url.bookmarkData(options: [.withSecurityScope],
                                            includingResourceValuesForKeys: nil, relativeTo: nil) {
            UserDefaults.standard.set(data, forKey: "EquationLab.WordOfficeBookmark")
        }
        didGrantOfficeAccess(for: host)
    }

    func didGrantOfficeAccess(for host: OfficeDirectoryHost) {
        switch host {
        case .word:
            wordOfficeAccessRequired = false
            continueWordPluginInstallationAfterOfficeAccess()
        case .powerpoint:
            continuePowerPointAfterOfficeAccess()
        }
    }

    func restoreWordOfficeAccessAsync(completion: @escaping @MainActor () -> Void) {
        guard wordOfficeAccessURL == nil,
              let data = UserDefaults.standard.data(forKey: "EquationLab.WordOfficeBookmark") else {
            completion()
            return
        }
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            var stale = false
            let resolved = try? URL(resolvingBookmarkData: data, options: [.withSecurityScope],
                                    relativeTo: nil, bookmarkDataIsStale: &stale)
            let validURL = stale ? nil : resolved
            DispatchQueue.main.async {
                guard let self else { return }
                if self.wordOfficeAccessURL == nil, let url = validURL {
                    _ = url.startAccessingSecurityScopedResource()
                    self.wordOfficeAccessURL = url
                }
                completion()
            }
        }
    }

    @discardableResult
    func refreshWordApplication() -> Bool {
        let generation = invalidateWordHostProbes()
        let preferred = UserDefaults.standard.string(forKey: "EquationLab.WordApplicationPath")
            .map { URL(fileURLWithPath: $0) }
        return applyWordHostInstallation(WordHostInstallation.detect(preferredURL: preferred), expectedGeneration: generation)
    }

    func refreshWordApplicationAsync(
        expectedGeneration: UInt64? = nil,
        detect: @escaping @Sendable (URL?, [URL]) -> WordHostInstallation? = { preferred, running in
            WordHostInstallation.detect(preferredURL: preferred, runningBundleURLs: running)
        },
        completion: @escaping @MainActor (Bool) -> Void
    ) {
        let generation = expectedGeneration ?? invalidateWordHostProbes()
        let preferred = UserDefaults.standard.string(forKey: "EquationLab.WordApplicationPath")
            .map { URL(fileURLWithPath: $0) }
        let runningApps = NSRunningApplication.runningApplications(withBundleIdentifier: "com.microsoft.Word")
        let running = runningApps.compactMap(\.bundleURL)
        let startedPID = runningApps.first?.processIdentifier
        lastObservedWordPID = startedPID
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let host = detect(preferred, running)
            DispatchQueue.main.async {
                guard let self, self.wordHostProbeGeneration == generation else { return }
                let currentPID = NSRunningApplication.runningApplications(withBundleIdentifier: "com.microsoft.Word").first?.processIdentifier
                guard currentPID == startedPID else {
                    self.lastObservedWordPID = currentPID
                    self.invalidateWordHostProbes()
                    return
                }
                completion(self.applyWordHostInstallation(host, expectedGeneration: generation))
            }
        }
    }

    @discardableResult
    func applyWordHostInstallation(_ host: WordHostInstallation?, expectedGeneration: UInt64) -> Bool {
        guard wordHostProbeGeneration == expectedGeneration else { return false }
        let nextPath = host?.applicationURL.path ?? ""
        let nextVersion = host?.version ?? ""
        if wordApplicationPath != nextPath { wordApplicationPath = nextPath }
        if wordApplicationVersion != nextVersion { wordApplicationVersion = nextVersion }
        return host != nil
    }

    func chooseWordApplication() {
        let panel = NSOpenPanel()
        panel.title = t("选择 Microsoft Word")
        panel.message = t("请选择桌面版 Microsoft Word 应用。")
        panel.prompt = t("选择 Word")
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        panel.treatsFilePackagesAsDirectories = false
        panel.directoryURL = URL(fileURLWithPath: "/Applications", isDirectory: true)
        guard panel.runModal() == .OK, let url = panel.url else { return }
        guard let host = WordHostInstallation.at(url) else {
            installationMessage = "所选应用不是可用的桌面版 Microsoft Word。"
            return
        }
        UserDefaults.standard.set(host.applicationURL.path, forKey: "EquationLab.WordApplicationPath")
        lastWordPluginVerification = nil
        refreshWordApplication()
        verifyWordPlugin()
    }
}
