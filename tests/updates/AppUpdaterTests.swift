import XCTest
import CryptoKit
import EquationUpdates
@testable import EquationLab

private final class UpdateRequestCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var storage = 0
    func increment() { lock.lock(); storage += 1; lock.unlock() }
    var count: Int { lock.lock(); defer { lock.unlock() }; return storage }
}

@MainActor
final class AppUpdaterTests: XCTestCase {
    private func defaults() -> UserDefaults {
        let name="EquationLab-UpdateTests-" + UUID().uuidString
        let result=UserDefaults(suiteName:name)!
        addTeardownBlock { result.removePersistentDomain(forName:name) }
        return result
    }
    private func signedManifest(version: String, build: Int, using key: Curve25519.Signing.PrivateKey = Curve25519.Signing.PrivateKey(), package: Data? = nil) throws -> (data: Data, publicKey: String) {
        let filename = "Equation-Lab-\(version).pkg"
        let hash = package.map { SHA256.hash(data: $0).map { String(format: "%02x", $0) }.joined() } ?? String(repeating: "0", count: 64)
        let payload = try JSONSerialization.data(withJSONObject:[
            "schema":"equationlab.update.v1", "version":version, "build":build,
            "architecture":"arm64", "minimumMacOS":"14.0", "filename":filename,
            "size":package?.count ?? 3, "sha256":hash,
            "url":"https://github.com/Ne1ther/EquationLab/releases/download/v\(version)/\(filename)",
            "notesZH":"更新", "notesEN":"Update"
        ])
        let signed = try JSONSerialization.data(withJSONObject:[
            "schema":"equationlab.signed-update.v1", "payload":payload.base64EncodedString(),
            "signature":try key.signature(for:payload).base64EncodedString()
        ])
        return (signed,key.publicKey.rawRepresentation.base64EncodedString())
    }
    func testOfflineAndRateLimitAreRetryableWithoutInterruptingEditor() async {
        for error: Error in [URLError(.notConnectedToInternet),UpdateError.http(429),UpdateError.downloadTooLarge] {
            let updater=AppUpdater(defaults:defaults(),fetcher:{ _,_,_,_ in throw error })
            updater.check(manually:false); await updater.operation?.value
            XCTAssertEqual(updater.phase,.failed); XCTAssertFalse(updater.showPanel); XCTAssertNil(updater.lastChecked)
            XCTAssertNotNil(updater.failure)
            updater.retry(bridge: DesktopBridge()); await updater.operation?.value
            XCTAssertTrue(updater.showPanel)
        }
    }
    func testCancelledCheckDoesNotReportFailure() async {
        let updater=AppUpdater(defaults:defaults(),fetcher:{ _,_,_,_ in
            try await Task.sleep(nanoseconds:10_000_000_000); throw CancellationError()
        })
        updater.check(); updater.cancel(); await updater.operation?.value
        XCTAssertEqual(updater.phase,.idle); XCTAssertNil(updater.failure)
    }
    func testMalformedEnvelopeNeverEnablesDownload() async throws {
        let invalid=Data("{}".utf8)
        let updater=AppUpdater(defaults:defaults(),fetcher:{ _,_,_,_ in
            let file=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            try invalid.write(to:file); return file
        })
        updater.check(); await updater.operation?.value
        XCTAssertEqual(updater.phase,.failed); XCTAssertNil(updater.manifest); XCTAssertNil(updater.packageURL)
        XCTAssertTrue(updater.failure?.message(in: .english).contains("manifest") == true)
    }
    func testVerifiedReleaseBecomesAvailableAndRespectsDownloadPreference() async throws {
        let key=Curve25519.Signing.PrivateKey(),preferences=defaults()
        preferences.set(false,forKey:"updates.automaticDownloads")
        let payload=try JSONSerialization.data(withJSONObject:["schema":"equationlab.update.v1","version":"0.5.8","build":41,"architecture":"arm64","minimumMacOS":"14.0","filename":"Equation-Lab-0.5.8.pkg","size":3,"sha256":String(repeating:"0",count:64),"url":"https://github.com/Ne1ther/EquationLab/releases/download/v0.5.8/Equation-Lab-0.5.8.pkg","notesZH":"更新","notesEN":"Update"])
        let signed=try JSONSerialization.data(withJSONObject:["schema":"equationlab.signed-update.v1","payload":payload.base64EncodedString(),"signature":try key.signature(for:payload).base64EncodedString()])
        let updater=AppUpdater(defaults:preferences,installed:("0.5.7",40),fetcher:{ url,_,_,_ in
            XCTAssertEqual(url.host,"github.com")
            let file=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            try (url.path.hasSuffix(".pkg") ? Data("bad".utf8) : signed).write(to:file); return file
        },verificationKey:key.publicKey.rawRepresentation.base64EncodedString(), downloadDirectory: try makeUpdateCache())
        updater.check(); await updater.operation?.value
        XCTAssertEqual(updater.phase,.available); XCTAssertEqual(updater.manifest?.version,"0.5.8")
        XCTAssertNotNil(updater.lastChecked); XCTAssertNil(updater.packageURL)
        XCTAssertTrue(updater.automaticChecks); XCTAssertFalse(updater.automaticDownloads)
        updater.download(); await updater.operation?.value
        XCTAssertEqual(updater.phase,.failed); XCTAssertNil(updater.packageURL)
        XCTAssertTrue(updater.failure?.message(in: .simplifiedChinese).contains("校验") == true)
        XCTAssertTrue(updater.failure?.message(in: .english).contains("SHA-256") == true)
    }
    func testAutomaticChecksCanBeDisabledWithoutDisablingManualCheck() async throws {
        let preferences=defaults(); preferences.set(false,forKey:"updates.automaticChecks")
        let updater=AppUpdater(defaults:preferences,fetcher:{ _,_,_,_ in throw URLError(.notConnectedToInternet) }, downloadDirectory: try makeUpdateCache())
        updater.start(); XCTAssertEqual(updater.phase,.idle)
        updater.check(); await updater.operation?.value
        XCTAssertEqual(updater.phase,.failed); XCTAssertTrue(updater.showPanel)
    }
    func testStartupAutomaticallyChecksSignedReleaseAndMakesUpdateAvailableWithoutOpeningPanel() async throws {
        let preferences=defaults(), counter=UpdateRequestCounter()
        let release=try signedManifest(version:"0.6.2",build:67)
        let updater=AppUpdater(defaults:preferences,installed:("0.6.1",63),fetcher:{ url,_,_,_ in
            counter.increment()
            guard url.lastPathComponent == "EquationLab-update.json" else { throw URLError(.badURL) }
            let file=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            try release.data.write(to:file); return file
        },verificationKey:release.publicKey, downloadDirectory: try makeUpdateCache())

        XCTAssertTrue(updater.automaticChecks)
        XCTAssertFalse(updater.automaticDownloads)
        updater.start()
        await updater.operation?.value

        XCTAssertEqual(updater.phase,.available)
        XCTAssertTrue(updater.hasUpdate)
        XCTAssertEqual(updater.manifest?.version,"0.6.2")
        XCTAssertFalse(updater.showPanel)
        XCTAssertNotNil(updater.lastChecked)
        XCTAssertEqual(counter.count,1)

        // The hourly timer and app-activation path share the daily throttle.
        updater.checkAutomaticallyIfDue()
        XCTAssertEqual(counter.count,1)
    }
    func testCurrentSignedReleaseClearsCachedUpdateAndBadgeState() async throws {
        let preferences=defaults(), key=Curve25519.Signing.PrivateKey()
        let directory = try makeUpdateCache()
        let current=try signedManifest(version:"0.6.2",build:67,using:key)
        let cachedNewer=try signedManifest(version:"0.6.3",build:68,using:key)
        preferences.set(cachedNewer.data,forKey:"updates.signedManifest")
        let installedPackage = try cacheFile(version: "0.6.2", hash: "0", in: directory)
        let pendingPackage = try cacheFile(version: "0.6.3", hash: "0", in: directory)
        let updater=AppUpdater(defaults:preferences,installed:("0.6.2",67),fetcher:{ _,_,_,_ in
            let file=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            try current.data.write(to:file); return file
        },verificationKey:current.publicKey,downloadDirectory:directory)

        XCTAssertTrue(updater.hasUpdate)
        updater.check(manually:false)
        await updater.operation?.value

        XCTAssertEqual(updater.phase,.current)
        XCTAssertNil(updater.manifest)
        XCTAssertFalse(updater.hasUpdate)
        XCTAssertNil(preferences.data(forKey:"updates.signedManifest"))
        XCTAssertNotNil(updater.lastChecked)
        XCTAssertFalse(FileManager.default.fileExists(atPath: installedPackage.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: pendingPackage.path))
    }
    func testStartupRemovesOnlyObsoleteUpdaterPackages() throws {
        let preferences = defaults(), directory = try makeUpdateCache()
        let current = try signedManifest(version: "0.7.2", build: 106)
        preferences.set(false, forKey: "updates.automaticChecks")
        preferences.set(current.data, forKey: "updates.signedManifest")
        let old = try cacheFile(version: "0.7.1", hash: "a", in: directory)
        let installed = try cacheFile(version: "0.7.2", hash: "0", in: directory)
        let otherBuild = try cacheFile(version: "0.7.2", hash: "b", in: directory)
        let newer = try cacheFile(version: "0.7.3", hash: "c", in: directory)
        let unrelated = directory.appendingPathComponent("Another-App.pkg")
        try Data().write(to: unrelated)
        let symlink = directory.appendingPathComponent(String(repeating: "d", count: 64) + "-Equation-Lab-0.7.0.pkg")
        try FileManager.default.createSymbolicLink(at: symlink, withDestinationURL: unrelated)
        let updater = AppUpdater(defaults: preferences, installed: ("0.7.2", 106),
                                 verificationKey: current.publicKey, downloadDirectory: directory)

        updater.start()

        for file in [old, installed] { XCTAssertFalse(FileManager.default.fileExists(atPath: file.path)) }
        for file in [otherBuild, newer, unrelated, symlink] { XCTAssertTrue(FileManager.default.fileExists(atPath: file.path)) }
        XCTAssertNil(preferences.data(forKey: "updates.signedManifest"))
    }
    func testInstallBlockerUpdatesWithWordAndEditorState() {
        let updater = AppUpdater(defaults: defaults())
        let bridge = DesktopBridge()
        XCTAssertEqual(updater.installBlocker(bridge: bridge, wordRunning: true), .wordRunning)
        bridge.wordSessionActive = true
        XCTAssertEqual(updater.installBlocker(bridge: bridge, wordRunning: true), .editing)
        bridge.wordSessionActive = false
        bridge.wordDocumentRequestPending = true
        XCTAssertEqual(updater.installBlocker(bridge: bridge, wordRunning: false), .editing)
        bridge.wordDocumentRequestPending = false
        bridge.installationRunning = true
        XCTAssertEqual(updater.installBlocker(bridge: bridge, wordRunning: false), .installingPlugin)
        bridge.installationRunning = false
        bridge.state.busy = true
        XCTAssertEqual(updater.installBlocker(bridge: bridge, wordRunning: false), .busy)
        bridge.state.busy = false
        XCTAssertNil(updater.installBlocker(bridge: bridge, wordRunning: false))
    }
    func testRetryDownloadsVerifiedReleaseWithoutRefetchingManifest() async throws {
        let package = Data("test-package".utf8)
        let release = try signedManifest(version: "0.7.11", build: 111, package: package)
        let manifests = UpdateRequestCounter(), downloads = UpdateRequestCounter()
        let updater = AppUpdater(defaults: defaults(), installed: ("0.7.10", 110), fetcher: { url, limit, exactSize, _ in
            let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            if url.pathExtension == "pkg" {
                XCTAssertEqual(exactSize, Int64(package.count))
                XCTAssertEqual(limit, Int64(package.count))
                downloads.increment()
                if downloads.count == 1 { throw UpdateError.http(502) }
                try package.write(to: file)
            } else {
                XCTAssertNil(exactSize)
                manifests.increment()
                try release.data.write(to: file)
            }
            return file
        }, verificationKey: release.publicKey, downloadDirectory: try makeUpdateCache())

        updater.check()
        await updater.operation?.value
        updater.download()
        await updater.operation?.value
        XCTAssertEqual(updater.phase, .failed)
        XCTAssertTrue(updater.failure?.message(in: .simplifiedChinese).contains("HTTP 502") == true)
        XCTAssertTrue(updater.failure?.message(in: .english).contains("HTTP 502") == true)
        XCTAssertEqual(updater.releaseURL.path, "/Ne1ther/EquationLab/releases/tag/v0.7.11")

        updater.retry(bridge: DesktopBridge())
        await updater.operation?.value
        XCTAssertEqual(manifests.count, 1)
        XCTAssertEqual(downloads.count, 2)
        XCTAssertEqual(updater.phase, .ready)
        XCTAssertNil(updater.failure)
        XCTAssertEqual(try Data(contentsOf: XCTUnwrap(updater.packageURL)), package)
    }

    func testInstallerFailureAndTimeoutReopenPanelAndRetrySamePackage() async throws {
        let package = Data("test-package".utf8)
        let release = try signedManifest(version: "0.7.11", build: 111, package: package)
        let updater = AppUpdater(defaults: defaults(), installed: ("0.7.10", 110), fetcher: { url, _, _, _ in
            let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            try (url.pathExtension == "pkg" ? package : release.data).write(to: file)
            return file
        }, verificationKey: release.publicKey, downloadDirectory: try makeUpdateCache(), wordIsRunning: { false })
        let bridge = DesktopBridge()
        updater.check()
        await updater.operation?.value
        updater.download()
        await updater.operation?.value
        let verifiedPackage = try XCTUnwrap(updater.packageURL)
        var launches = 0
        updater.quitAndInstall = { manifest, url in
            XCTAssertEqual(manifest, updater.manifest)
            XCTAssertEqual(url, verifiedPackage)
            launches += 1
            updater.showPanel = false
            if launches == 1 { throw UpdateError.installerLaunch(code: -10810) }
            if launches == 2 { throw UpdateError.installerLaunchTimedOut }
            return false
        }
        defer { updater.quitAndInstall = nil }

        updater.install(bridge: bridge)
        await updater.operation?.value
        XCTAssertEqual(updater.phase, .failed)
        XCTAssertTrue(updater.showPanel)
        XCTAssertTrue(updater.failure?.message(in: .english).contains("-10810") == true)

        updater.retry(bridge: bridge)
        await updater.operation?.value
        XCTAssertEqual(launches, 2)
        XCTAssertEqual(updater.phase, .failed)
        XCTAssertTrue(updater.showPanel)
        XCTAssertEqual(updater.failure, UpdateFailure(UpdateError.installerLaunchTimedOut))
        XCTAssertEqual(updater.packageURL, verifiedPackage)

        updater.retry(bridge: bridge)
        await updater.operation?.value
        XCTAssertEqual(launches, 3)
        XCTAssertEqual(updater.phase, .ready)
        XCTAssertFalse(updater.showPanel)
        XCTAssertNil(updater.failure)
        XCTAssertEqual(updater.packageURL, verifiedPackage)
    }

    func testInstallHandoffRejectsPackageModifiedDuringDraftAndOffersRedownload() async throws {
        let package = Data("test-package".utf8)
        let release = try signedManifest(version: "0.7.11", build: 111, package: package)
        let cache = try makeUpdateCache()
        let updater = AppUpdater(defaults: defaults(), installed: ("0.7.10", 110), fetcher: { url, _, _, _ in
            let file = cache.appendingPathComponent(UUID().uuidString)
            try (url.pathExtension == "pkg" ? package : release.data).write(to: file)
            return file
        }, verificationKey: release.publicKey, downloadDirectory: cache, wordIsRunning: { false })
        let bridge = DesktopBridge()
        updater.check()
        await updater.operation?.value
        updater.download()
        await updater.operation?.value
        let cachedPackage = try XCTUnwrap(updater.packageURL)

        let handoff = UpdateInstallHandoff()
        var draftApproved = false
        var inputSuspended = false
        updater.quitAndInstall = { manifest, url in
            try await handoff.start(
                dismissPanel: { updater.showPanel = false; return true },
                blockReason: { nil },
                prepareDraft: {
                    do { try Data(repeating: 0, count: package.count).write(to: url, options: .atomic) }
                    catch { XCTFail("Could not replace fixture package: \(error)"); return false }
                    draftApproved = true
                    return true
                },
                preparePackage: {
                    XCTAssertTrue(draftApproved)
                    XCTAssertTrue(inputSuspended)
                    return try UpdateInstallPackage.stage(manifest, from: url, in: cache)
                },
                suspendEditorInput: { inputSuspended = true; return { inputSuspended = false } },
                hideEditor: { XCTFail("Editor hidden before package verified"); return {} },
                openInstaller: { _, _ in XCTFail("Unverified package submitted") },
                terminate: { XCTFail("Unverified package allowed termination") }
            )
        }
        defer { updater.quitAndInstall = nil }

        updater.install(bridge: bridge)
        await updater.operation?.value
        XCTAssertFalse(inputSuspended)
        XCTAssertFalse(handoff.inProgress)
        XCTAssertTrue(updater.showPanel)
        XCTAssertEqual(updater.phase, .failed)
        XCTAssertNil(updater.packageURL)
        XCTAssertEqual(updater.failure, UpdateFailure(UpdateError.checksumMismatch))

        updater.retry(bridge: bridge)
        await updater.operation?.value
        XCTAssertEqual(updater.phase, .ready)
        XCTAssertEqual(updater.packageURL, cachedPackage)
        XCTAssertEqual(try Data(contentsOf: cachedPackage), package)
    }
    private func makeUpdateCache() throws -> URL {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        addTeardownBlock { try FileManager.default.removeItem(at: directory) }
        return directory
    }
    private func cacheFile(version: String, hash: String, in directory: URL) throws -> URL {
        let file = directory.appendingPathComponent(String(repeating: hash, count: 64) + "-Equation-Lab-\(version).pkg")
        try Data("pkg".utf8).write(to: file)
        return file
    }
    func testAutomaticCheckThrottleAppliesAfterFailureButManualRetryBypassesIt() async {
        let preferences=defaults(), counter=UpdateRequestCounter()
        let updater=AppUpdater(defaults:preferences,installed:("0.6.2",67),fetcher:{ _,_,_,_ in
            counter.increment(); throw URLError(.notConnectedToInternet)
        })
        XCTAssertTrue(updater.automaticChecks)

        preferences.set(Date().addingTimeInterval(-60*60),forKey:"updates.lastAttempt")
        updater.checkAutomaticallyIfDue()
        XCTAssertEqual(updater.phase,.idle)
        XCTAssertEqual(counter.count,0)

        preferences.set(Date().addingTimeInterval(-25*60*60),forKey:"updates.lastAttempt")
        updater.checkAutomaticallyIfDue()
        await updater.operation?.value
        XCTAssertEqual(updater.phase,.failed)
        XCTAssertFalse(updater.showPanel)
        XCTAssertNil(updater.lastChecked)
        XCTAssertEqual(counter.count,1)

        updater.checkAutomaticallyIfDue()
        XCTAssertEqual(counter.count,1)
        updater.check()
        await updater.operation?.value
        XCTAssertEqual(updater.phase,.failed)
        XCTAssertTrue(updater.showPanel)
        XCTAssertEqual(counter.count,2)
    }
    func testAutomaticDownloadVerifiesPackageAndDefersInstallationDuringWordEdit() async throws {
        let directory=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at:directory) }
        let key=Curve25519.Signing.PrivateKey(),preferences=defaults(),bytes=Data("pkg".utf8)
        preferences.set(true,forKey:"updates.automaticDownloads")
        let hash=SHA256.hash(data:bytes).map { String(format:"%02x",$0) }.joined()
        let payload=try JSONSerialization.data(withJSONObject:["schema":"equationlab.update.v1","version":"0.5.8","build":41,"architecture":"arm64","minimumMacOS":"14.0","filename":"Equation-Lab-0.5.8.pkg","size":3,"sha256":hash,"url":"https://github.com/Ne1ther/EquationLab/releases/download/v0.5.8/Equation-Lab-0.5.8.pkg","notesZH":"更新","notesEN":"Update"])
        let signed=try JSONSerialization.data(withJSONObject:["schema":"equationlab.signed-update.v1","payload":payload.base64EncodedString(),"signature":try key.signature(for:payload).base64EncodedString()])
        let updater=AppUpdater(defaults:preferences,installed:("0.5.7",40),fetcher:{ url, _, _, progress in
            let file=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            try (url.path.hasSuffix(".pkg") ? bytes : signed).write(to:file)
            progress(UpdateDownloadProgress(receivedBytes: 3, totalBytes: 3));return file
        },verificationKey:key.publicKey.rawRepresentation.base64EncodedString(),downloadDirectory:directory)
        updater.check(manually:false); await updater.operation?.value; await updater.operation?.value
        XCTAssertEqual(updater.phase,.ready); XCTAssertFalse(updater.showPanel)
        let package=try XCTUnwrap(updater.packageURL)
        XCTAssertEqual(try Data(contentsOf:package),bytes)
        let bridge=DesktopBridge();bridge.wordSessionActive=true
        updater.install(bridge:bridge)
        XCTAssertEqual(updater.blockedInstallation, .editing)
        XCTAssertEqual(updater.phase, .ready)
        // A changed cached file must be discarded and downloaded again.
        try Data("bad".utf8).write(to:package)
        updater.download();await updater.operation?.value
        XCTAssertEqual(updater.phase,.ready);XCTAssertEqual(try Data(contentsOf:package),bytes)
        preferences.set(false,forKey:"updates.automaticDownloads")
        let restored=AppUpdater(defaults:preferences,installed:("0.5.7",40),fetcher:{ _,_,_,_ in
            XCTFail("A verified cached installer should survive restart without another download")
            throw URLError(.notConnectedToInternet)
        },verificationKey:key.publicKey.rawRepresentation.base64EncodedString(),downloadDirectory:directory)
        XCTAssertEqual(restored.phase,.available)
        restored.start();await restored.operation?.value
        XCTAssertEqual(restored.phase,.ready);XCTAssertEqual(restored.packageURL?.lastPathComponent,package.lastPathComponent)
    }
    func testRecheckingSameSignedReleasePreservesReadyAndRecoversFromCorruptOrMissingCache() async throws {
        let directory = try makeUpdateCache()
        let key = Curve25519.Signing.PrivateKey(), preferences = defaults(), bytes = Data("pkg".utf8)
        preferences.set(false, forKey: "updates.automaticDownloads")
        let hash = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        let payload = try JSONSerialization.data(withJSONObject: [
            "schema": "equationlab.update.v1", "version": "0.5.8", "build": 41,
            "architecture": "arm64", "minimumMacOS": "14.0", "filename": "Equation-Lab-0.5.8.pkg",
            "size": bytes.count, "sha256": hash,
            "url": "https://github.com/Ne1ther/EquationLab/releases/download/v0.5.8/Equation-Lab-0.5.8.pkg",
            "notesZH": "更新", "notesEN": "Update"
        ])
        let signed = try JSONSerialization.data(withJSONObject: [
            "schema": "equationlab.signed-update.v1",
            "payload": payload.base64EncodedString(),
            "signature": try key.signature(for: payload).base64EncodedString()
        ])
        let pkgRequests = UpdateRequestCounter()
        let updater = AppUpdater(defaults: preferences, installed: ("0.5.7", 40), fetcher: { url, _, _, progress in
            let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            if url.path.hasSuffix(".pkg") {
                pkgRequests.increment()
                try bytes.write(to: file)
                progress(UpdateDownloadProgress(receivedBytes: 3, totalBytes: 3))
            } else {
                try signed.write(to: file)
            }
            return file
        }, verificationKey: key.publicKey.rawRepresentation.base64EncodedString(), downloadDirectory: directory)

        updater.check(); await updater.operation?.value
        XCTAssertEqual(updater.phase, .available)
        updater.download(); await updater.operation?.value
        XCTAssertEqual(updater.phase, .ready)
        XCTAssertEqual(pkgRequests.count, 1)
        let package = try XCTUnwrap(updater.packageURL)

        // Rechecking the same signed release re-verifies the binary and preserves .ready without re-downloading.
        updater.check(); await updater.operation?.value
        XCTAssertEqual(updater.phase, .ready)
        XCTAssertEqual(updater.packageURL, package)
        XCTAssertEqual(updater.downloadProgress?.fraction, 1)
        XCTAssertEqual(pkgRequests.count, 1)

        // Tampering with the cached package must fail re-verification, drop the bad file, and return to .available.
        try Data("bad".utf8).write(to: package)
        updater.check(); await updater.operation?.value
        XCTAssertEqual(updater.phase, .available)
        XCTAssertNil(updater.packageURL)
        XCTAssertFalse(FileManager.default.fileExists(atPath: package.path))
        XCTAssertEqual(pkgRequests.count, 1)

        // Missing cache also stays .available on recheck.
        updater.check(); await updater.operation?.value
        XCTAssertEqual(updater.phase, .available)
        XCTAssertNil(updater.packageURL)
    }
    func testLiveGitHubDownloadAndRedirects() async throws {
        guard ProcessInfo.processInfo.environment["EQUATIONLAB_LIVE_UPDATE_TEST"] == "1" else { throw XCTSkip("Opt-in live network test") }
        let package=try await UpdateTransfer.fetch(URL(string:"https://github.com/Ne1ther/EquationLab/releases/download/v0.5.7/Equation-Lab-0.5.7.pkg")!,limit:80_025_826)
        defer { try? FileManager.default.removeItem(at:package) }
        let handle=try FileHandle(forReadingFrom:package); defer { try? handle.close() }
        var hash=SHA256()
        while let data=try handle.read(upToCount:1024*1024),!data.isEmpty { hash.update(data:data) }
        XCTAssertEqual(hash.finalize().map { String(format:"%02x",$0) }.joined(),"124b8219fab9160315c0d23412b1cb3adbc6175d218729b015802a0e08139f4f")
    }
    func testLivePublishedUpdateCheck() async throws {
        guard let expected=ProcessInfo.processInfo.environment["EQUATIONLAB_LIVE_RELEASE_VERSION"] else { throw XCTSkip("Opt-in published update check") }
        let previous=ProcessInfo.processInfo.environment["EQUATIONLAB_LIVE_PREVIOUS_VERSION"] ?? "0.5.7"
        let previousBuild=Int(ProcessInfo.processInfo.environment["EQUATIONLAB_LIVE_PREVIOUS_BUILD"] ?? "") ?? 40
        let updater=AppUpdater(defaults:defaults(),installed:(previous,previousBuild))
        XCTAssertTrue(updater.automaticChecks)
        updater.checkAutomaticallyIfDue();await updater.operation?.value
        XCTAssertEqual(updater.phase,.available,updater.failure?.message(in: .english) ?? "")
        XCTAssertEqual(updater.manifest?.version,expected);XCTAssertNil(updater.packageURL)
        XCTAssertFalse(updater.showPanel)
        if let rawBuild=ProcessInfo.processInfo.environment["EQUATIONLAB_LIVE_RELEASE_BUILD"],let build=Int(rawBuild) {
            XCTAssertEqual(updater.manifest?.build,build)
        }
        let installedBuild=Int(ProcessInfo.processInfo.environment["EQUATIONLAB_LIVE_CURRENT_BUILD"] ?? "") ?? Int.max
        let current=AppUpdater(defaults:defaults(),installed:(expected,installedBuild))
        current.checkAutomaticallyIfDue();await current.operation?.value
        XCTAssertEqual(current.phase,.current,current.failure?.message(in: .english) ?? "")
        XCTAssertFalse(current.hasUpdate)
        do {
            _ = try await UpdateTransfer.fetch(URL(string:"https://github.com/Ne1ther/EquationLab/releases/latest/download/EquationLab-update.json")!,limit:32)
            XCTFail("Oversized downloads must be rejected")
        } catch { XCTAssertEqual(error as? UpdateError,.downloadTooLarge) }
    }
}
