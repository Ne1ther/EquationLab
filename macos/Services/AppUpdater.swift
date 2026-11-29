import AppKit
import SwiftUI
import EquationUpdates

@MainActor
final class AppUpdater: ObservableObject {
    typealias Fetcher = @Sendable (URL, Int64, Int64?, @escaping @Sendable (UpdateDownloadProgress) -> Void) async throws -> URL
    enum Phase: Equatable { case idle, checking, current, available, downloading, verifying, ready, installing, failed }
    enum InstallBlocker: String, Error {
        case editing = "请先保存或结束当前的 Word 公式编辑，再安装更新。"
        case wordRunning = "请先保存文档并完全退出 Word（⌘Q），再安装更新。"
        case busy = "Equation Lab 正在处理，请完成当前操作后再安装更新。"
        case installingPlugin = "请等 Word 插件安装完成，再安装更新。"
    }
    @Published var phase: Phase = .idle
    @Published var showPanel = false
    @Published var manifest: UpdateManifest?
    @Published private(set) var downloadProgress: UpdateDownloadProgress?
    @Published private(set) var failure: UpdateFailure?
    @Published private(set) var blockedInstallation: InstallBlocker?
    @Published var lastChecked: Date?
    @Published var automaticChecks: Bool { didSet { defaults.set(automaticChecks, forKey: "updates.automaticChecks") } }
    @Published var automaticDownloads: Bool { didSet { defaults.set(automaticDownloads, forKey: "updates.automaticDownloads") } }
    let currentVersion: String
    let currentBuild: Int
    private let defaults: UserDefaults
    private(set) var operation: Task<Void, Never>?
    private let fetcher: Fetcher
    private let verificationKey: String
    private let downloadDirectory: URL?
    private let wordIsRunning: @MainActor () -> Bool
    private var timer: Timer?
    private var started = false
    private var installedUpdate: UpdateManifest?
    private(set) var packageURL: URL?
    private enum RetryAction { case check, download, install }
    private var retryAction: RetryAction?
    private var downloadID: UUID?
    var quitAndInstall: (@MainActor (UpdateManifest, URL) async throws -> Bool)?
    var working: Bool { [.checking, .downloading, .verifying, .installing].contains(phase) }
    var hasUpdate: Bool { manifest != nil }
    var releaseURL: URL { manifest?.releaseURL ?? URL(string: "https://github.com/Ne1ther/EquationLab/releases/latest")! }

    init(bundle: Bundle = .main, defaults: UserDefaults = .standard, installed: (version: String, build: Int)? = nil, fetcher: Fetcher? = nil, verificationKey: String = UpdateTrust.publicKey, downloadDirectory: URL? = nil, wordIsRunning: @escaping @MainActor () -> Bool = { AppUpdater.isWordRunning }) {
        self.defaults = defaults
        self.fetcher = fetcher ?? { url, limit, exactSize, progress in
            try await UpdateTransfer.fetch(url, limit: limit, exactSize: exactSize, progress: progress)
        }
        self.verificationKey = verificationKey
        self.downloadDirectory = downloadDirectory
        self.wordIsRunning = wordIsRunning
        currentVersion = installed?.version ?? bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0.0"
        currentBuild = installed?.build ?? Int(bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "0") ?? 0
        automaticChecks = defaults.object(forKey: "updates.automaticChecks") as? Bool ?? true
        automaticDownloads = defaults.bool(forKey: "updates.automaticDownloads")
        lastChecked = defaults.object(forKey: "updates.lastSuccess") as? Date
        if let cached = defaults.data(forKey: "updates.signedManifest") {
            if let update = try? UpdateManifest.verified(cached, publicKey: verificationKey) {
                if (try? update.isNewer(than: currentVersion, build: currentBuild)) == false {
                    installedUpdate = update
                } else if (try? update.supports(os: ProcessInfo.processInfo.operatingSystemVersion)) == true {
                    manifest = update; phase = .available
                }
            }
            if manifest == nil {
                defaults.removeObject(forKey: "updates.signedManifest")
            }
        }
    }
    deinit { timer?.invalidate(); operation?.cancel() }
    func start() {
        guard !started else { return }; started = true
        UpdateTransfer.pruneExpiredTemporaryDownloads()
        UpdateInstallPackage.pruneExpired()
        pruneInstalledDownloads(installedUpdate)
        installedUpdate = nil
        restorePendingDownload()
        checkAutomaticallyIfDue()
        timer = Timer.scheduledTimer(withTimeInterval: 60 * 60, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.checkAutomaticallyIfDue() }
        }
        timer?.tolerance = 60
    }
    private func restorePendingDownload() {
        guard let update = manifest else { return }
        if let cache = try? downloadDirectory ?? Self.cacheDirectory() {
            let file = cache.appendingPathComponent(update.sha256 + "-" + update.filename)
            if FileManager.default.fileExists(atPath: file.path) {
                phase = .verifying
                operation = Task {
                    do { try await Self.verify(update, file: file); setReady(file, for: update) }
                    catch {
                        if Task.isCancelled { handle(error, retry: .download); return }
                        try? FileManager.default.removeItem(at: file)
                        phase = .available
                        if automaticDownloads { beginDownload(update) }
                    }
                    checkAutomaticallyIfDue()
                }
                return
            }
        }
        if automaticDownloads { beginDownload(update) }
    }
    func checkAutomaticallyIfDue() {
        guard automaticChecks, !working,
              UpdateNetworkPolicy.shouldCheck(lastAttempt: defaults.object(forKey: "updates.lastAttempt") as? Date) else { return }
        check(manually: false)
    }
    func check(manually: Bool = true) {
        guard phase != .installing else { return }
        if manually { showPanel = true }
        guard !working else { return }
        defaults.set(Date(), forKey: "updates.lastAttempt")
        clearFailure()
        downloadProgress = nil
        phase = .checking
        operation = Task {
            do {
                // GitHub's documented latest-asset URL avoids shared-IP REST
                // quotas. Trust comes from the pinned signature, not API data.
                let signedFile = try await fetcher(URL(string: "https://github.com/Ne1ther/EquationLab/releases/latest/download/EquationLab-update.json")!, 128 * 1024, nil, { _ in })
                defer { try? FileManager.default.removeItem(at: signedFile) }
                let signedData: Data
                do { signedData = try Data(contentsOf: signedFile) }
                catch { throw UpdateError.localRead(code: (error as NSError).code) }
                let update = try UpdateManifest.verified(signedData, publicKey: verificationKey)
                try Task.checkCancellation()
                guard try update.isNewer(than: currentVersion, build: currentBuild) else {
                    pruneInstalledDownloads(update)
                    manifest = nil; packageURL = nil; defaults.removeObject(forKey: "updates.signedManifest"); phase = .current; recordSuccess(); return
                }
                manifest = update
                defaults.set(signedData, forKey: "updates.signedManifest")
                guard try update.supports(os: ProcessInfo.processInfo.operatingSystemVersion) else { throw UpdateError.incompatibleSystem }
                if let file = cachedPackageURL(for: update), FileManager.default.fileExists(atPath: file.path) {
                    phase = .verifying
                    do {
                        try await Self.verify(update, file: file)
                        setReady(file, for: update); recordSuccess()
                        return
                    } catch {
                        if Task.isCancelled { throw error }
                        try? FileManager.default.removeItem(at: file)
                    }
                }
                packageURL = nil; phase = .available; recordSuccess()
                if automaticDownloads { beginDownload(update) }
            } catch { handle(error, retry: .check) }
        }
    }
    private func recordSuccess() { lastChecked = Date(); defaults.set(lastChecked, forKey: "updates.lastSuccess") }
    func download() { guard let manifest, !working else { return }; beginDownload(manifest) }
    private func beginDownload(_ update: UpdateManifest) {
        clearFailure()
        let id = UUID()
        downloadID = id
        packageURL = nil
        downloadProgress = UpdateDownloadProgress(receivedBytes: 0, totalBytes: update.size)
        phase = .downloading
        operation = Task { [self] in
            var temporary: URL?
            defer { downloadID = nil }
            do {
                guard try update.supports(os: ProcessInfo.processInfo.operatingSystemVersion) else { throw UpdateError.incompatibleSystem }
                let cache: URL
                do {
                    cache = try downloadDirectory ?? Self.cacheDirectory()
                    try FileManager.default.createDirectory(at: cache, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
                } catch { throw UpdateError.localSave(code: (error as NSError).code) }
                let destination = cache.appendingPathComponent(update.sha256 + "-" + update.filename)
                if FileManager.default.fileExists(atPath: destination.path) {
                    do { try await Self.verify(update, file: destination); setReady(destination, for: update); return }
                    catch {
                        try Task.checkCancellation()
                        do { try FileManager.default.removeItem(at: destination) }
                        catch { throw UpdateError.localSave(code: (error as NSError).code) }
                    }
                }
                let file = try await fetcher(update.url, update.size, update.size, { [weak self] progress in
                    Task { @MainActor [weak self] in
                        guard let self, downloadID == id, phase == .downloading,
                              progress.receivedBytes >= (downloadProgress?.receivedBytes ?? 0) else { return }
                        downloadProgress = progress
                    }
                })
                temporary = file; phase = .verifying
                try await Self.verify(update, file: file)
                try Task.checkCancellation()
                do { try FileManager.default.moveItem(at: file, to: destination) }
                catch { throw UpdateError.localSave(code: (error as NSError).code) }
                temporary = nil
                Self.pruneDownloads(in: cache, olderThan: update.version)
                setReady(destination, for: update)
            } catch {
                if let temporary { try? FileManager.default.removeItem(at: temporary) }
                handle(error, retry: .download)
            }
        }
    }
    private func setReady(_ file: URL, for update: UpdateManifest) {
        packageURL = file
        downloadProgress = UpdateDownloadProgress(receivedBytes: update.size, totalBytes: update.size)
        phase = .ready
    }
    func cancel() { if phase != .installing { operation?.cancel() } }
    func retry(bridge: DesktopBridge) {
        guard phase == .failed, let action = retryAction else { return }
        switch action {
        case .check: check()
        case .download: download()
        case .install: beginInstallation(bridge: bridge)
        }
    }
    private func clearFailure() {
        failure = nil
        clearInstallationBlocker()
        retryAction = nil
    }
    func clearInstallationBlocker() { blockedInstallation = nil }
    private func handle(_ error: Error, retry: RetryAction) {
        if Task.isCancelled || error is CancellationError {
            clearFailure()
            phase = manifest == nil ? .idle : .available
            return
        }
        failure = UpdateFailure(error)
        retryAction = retry
        phase = .failed
    }
    static var isWordRunning: Bool {
        !NSRunningApplication.runningApplications(withBundleIdentifier: "com.microsoft.Word").isEmpty
    }
    func installBlocker(bridge: DesktopBridge, wordRunning: Bool) -> InstallBlocker? {
        if bridge.installationRunning { return .installingPlugin }
        if bridge.hasWordSessionOrRequest { return .editing }
        if wordRunning { return .wordRunning }
        if bridge.state.busy || bridge.filePanelPending { return .busy }
        return nil
    }
    func install(bridge: DesktopBridge) {
        guard phase == .ready else { return }
        beginInstallation(bridge: bridge)
    }
    private func beginInstallation(bridge: DesktopBridge) {
        guard let manifest, let packageURL else { return }
        clearFailure()
        if let blocker = installBlocker(bridge: bridge, wordRunning: wordIsRunning()) {
            blockedInstallation = blocker
            phase = .ready
            return
        }
        phase = .installing
        operation = Task { [self] in
            do {
                guard let quitAndInstall else { throw UpdateError.quitForInstall }
                let installationStarted = try await quitAndInstall(manifest, packageURL)
                if !installationStarted { phase = .ready }
            } catch let blocker as InstallBlocker {
                blockedInstallation = blocker
                phase = .ready
                showPanel = true
            } catch let error as UpdateInstallHandoff.PackagePreparationError {
                if let cause = error.cause as? UpdateError, case .localSave = cause {
                    handle(cause, retry: .install)
                } else {
                    self.packageURL = nil
                    handle(error.cause, retry: .download)
                }
                showPanel = true
            } catch {
                handle(error, retry: .install)
                showPanel = true
            }
        }
    }
    nonisolated private static func verify(_ update: UpdateManifest, file: URL) async throws {
        try await Task.detached(priority: .utility) { try update.verifyPackage(at: file) }.value
        try Task.checkCancellation()
    }
    private func cachedPackageURL(for update: UpdateManifest) -> URL? {
        guard let cache = try? downloadDirectory ?? Self.cacheDirectory() else { return nil }
        return cache.appendingPathComponent(update.sha256 + "-" + update.filename)
    }
    nonisolated private static func cacheDirectory() throws -> URL {
        try FileManager.default.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: false)
            .appendingPathComponent("app.equationlab.updates", isDirectory: true)
    }
    private func pruneInstalledDownloads(_ update: UpdateManifest?) {
        guard let cache = try? downloadDirectory ?? Self.cacheDirectory() else { return }
        // The cache filename has no build number. To remove a package at the
        // current version, require its verified manifest to identify the file.
        let exactPackage = update.map { $0.sha256 + "-" + $0.filename }
        Self.pruneDownloads(in: cache, olderThan: currentVersion, including: exactPackage)
    }
    nonisolated private static func pruneDownloads(in cache: URL, olderThan version: String, including installedPackage: String? = nil) {
        let fileManager = FileManager.default
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .isSymbolicLinkKey]
        guard let version = try? ReleaseVersion(version),
              let root = try? cache.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey]),
              root.isDirectory == true, root.isSymbolicLink == false,
              let entries = try? fileManager.contentsOfDirectory(at: cache, includingPropertiesForKeys: Array(keys)) else { return }
        let prefixLength = 64 + "-Equation-Lab-".count
        for file in entries {
            let name = file.lastPathComponent
            guard name.range(of: #"^[a-f0-9]{64}-Equation-Lab-[0-9]+\.[0-9]+\.[0-9]+\.pkg$"#, options: .regularExpression) != nil,
                  let release = try? ReleaseVersion(String(name.dropFirst(prefixLength).dropLast(".pkg".count))),
                  release < version || name == installedPackage,
                  let attributes = try? file.resourceValues(forKeys: keys),
                  attributes.isRegularFile == true, attributes.isSymbolicLink == false else { continue }
            try? fileManager.removeItem(at: file)
        }
    }
}
