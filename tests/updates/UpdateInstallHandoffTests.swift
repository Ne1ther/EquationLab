import XCTest
import AppKit
import CryptoKit
@testable import EquationUpdates
@testable import EquationLab

@MainActor
final class UpdateInstallHandoffTests: XCTestCase {
    func testDismissalObservesAppKitNotificationFromSheetHost() async {
        _ = NSApplication.shared
        let editor = SheetHost(contentRect: .zero, styleMask: .borderless, backing: .buffered, defer: true)
        let sheet = NSWindow(contentRect: .zero, styleMask: .borderless, backing: .buffered, defer: true)
        editor.fixtureSheet = sheet
        let dismissalRequested = expectation(description: "SwiftUI dismissal requested")
        let detached = expectation(description: "AppKit detachment observed")
        let wait = Task {
            let dismissed = await UpdateInstallHandoff.dismissPanel(from: editor) {
                dismissalRequested.fulfill()
            }
            XCTAssertTrue(dismissed)
            detached.fulfill()
        }

        await fulfillment(of: [dismissalRequested], timeout: 1)
        XCTAssertIdentical(editor.attachedSheet, sheet)
        editor.fixtureSheet = nil
        NotificationCenter.default.post(name: NSWindow.didEndSheetNotification, object: editor)
        await fulfillment(of: [detached], timeout: 1)
        await wait.value
    }

    func testQuitAndInstallWaitsForPanelToDetachBeforeBackingUpAndQuitting() async throws {
        let fixture = try Fixture()
        defer { fixture.cleanUp() }
        let closeRequested = AsyncStream<Void>.makeStream()
        let sheetDetached = AsyncStream<Void>.makeStream()
        fixture.waitForDetachment = {
            closeRequested.continuation.finish()
            var iterator = sheetDetached.stream.makeAsyncIterator()
            _ = await iterator.next()
            return true
        }

        let install = Task { await fixture.install() }
        var request = closeRequested.stream.makeAsyncIterator()
        _ = await request.next()
        XCTAssertEqual(fixture.events, [.dismissPanel])
        XCTAssertFalse(fixture.handoff.consumeTerminationApproval())

        sheetDetached.continuation.finish()
        let result = await install.value
        XCTAssertTrue(try result.get())
        XCTAssertEqual(fixture.events, [
            .dismissPanel, .suspendInput, .backUpDraft, .verifyPackage, .hideEditor, .openInstaller, .terminate, .resumeInput
        ])
        XCTAssertFalse(fixture.handoff.inProgress)
        XCTAssertFalse(fixture.handoff.consumeTerminationApproval())
    }

    func testDecliningToQuitWithoutDraftBackupKeepsEditorOpen() async throws {
        let fixture = try Fixture()
        defer { fixture.cleanUp() }
        fixture.acceptsDraftBackup = false
        fixture.whileBackingUpDraft = { [weak fixture] in fixture?.blocker = .wordRunning }

        let result = await fixture.install()
        XCTAssertFalse(try result.get())
        XCTAssertEqual(fixture.events, [.dismissPanel, .suspendInput, .backUpDraft, .resumeInput])
        XCTAssertFalse(fixture.handoff.inProgress)
        XCTAssertFalse(fixture.handoff.consumeTerminationApproval())
    }

    func testInstallerFailureRestoresEditorAndAllowsAnotherAttempt() async throws {
        let fixture = try Fixture()
        defer { fixture.cleanUp() }
        fixture.installerError = .installerLaunch(code: -10814)

        let failed = await fixture.install()
        XCTAssertThrowsError(try failed.get()) { XCTAssertEqual($0 as? UpdateError, .installerLaunch(code: -10814)) }
        XCTAssertEqual(fixture.events, [
            .dismissPanel, .suspendInput, .backUpDraft, .verifyPackage, .hideEditor, .openInstaller, .restoreEditor, .resumeInput
        ])
        fixture.installerError = nil
        let retried = await fixture.install()
        XCTAssertTrue(try retried.get())
    }

    func testWordOpeningDuringApprovedDraftPreventsPackagePreparation() async throws {
        let fixture = try Fixture()
        defer { fixture.cleanUp() }
        fixture.whileBackingUpDraft = { [weak fixture] in fixture?.blocker = .wordRunning }

        let result = await fixture.install()
        XCTAssertThrowsError(try result.get()) { XCTAssertEqual($0 as? AppUpdater.InstallBlocker, .wordRunning) }
        XCTAssertEqual(fixture.events, [.dismissPanel, .suspendInput, .backUpDraft, .resumeInput])
    }

    func testWordSessionStartingDuringInstallerLaunchPreventsTermination() async throws {
        let fixture = try Fixture()
        defer { fixture.cleanUp() }
        fixture.whenInstallerOpens = { [weak fixture] in fixture?.blocker = .editing }

        let result = await fixture.install()
        XCTAssertThrowsError(try result.get()) { XCTAssertEqual($0 as? AppUpdater.InstallBlocker, .editing) }
        XCTAssertEqual(fixture.events, [
            .dismissPanel, .suspendInput, .backUpDraft, .verifyPackage, .hideEditor, .openInstaller, .restoreEditor, .resumeInput
        ])
        XCTAssertFalse(fixture.handoff.consumeTerminationApproval())
    }

    func testFailedPanelDismissalNeverStartsDraftOrInstaller() async throws {
        let fixture = try Fixture()
        defer { fixture.cleanUp() }
        fixture.waitForDetachment = { false }

        let result = await fixture.install()
        XCTAssertThrowsError(try result.get()) { XCTAssertEqual($0 as? UpdateError, .quitForInstall) }
        XCTAssertEqual(fixture.events, [.dismissPanel])
    }

    func testRejectedTerminationRestoresEditorAndClearsApproval() async throws {
        let fixture = try Fixture()
        defer { fixture.cleanUp() }
        fixture.delegateAcceptsTermination = false

        let result = await fixture.install()
        XCTAssertThrowsError(try result.get()) { XCTAssertEqual($0 as? UpdateError, .quitForInstall) }
        XCTAssertEqual(fixture.events, [
            .dismissPanel, .suspendInput, .backUpDraft, .verifyPackage, .hideEditor, .openInstaller, .terminate, .restoreEditor, .resumeInput
        ])
        XCTAssertFalse(fixture.handoff.consumeTerminationApproval())
    }

    func testSnapshotReplacementBeforeSubmissionRestoresEditor() async throws {
        let fixture = try Fixture()
        defer { fixture.cleanUp() }
        fixture.whenEditorHidden = { snapshot in
            let directory = snapshot.url.deletingLastPathComponent()
            do {
                try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
                try Data("pkg".utf8).write(to: snapshot.url, options: .atomic)
            } catch { XCTFail("Could not replace fixture snapshot: \(error)") }
        }

        let result = await fixture.install()
        XCTAssertThrowsError(try result.get()) {
            let error = $0 as? UpdateInstallHandoff.PackagePreparationError
            XCTAssertEqual(error?.cause as? UpdateError, .invalidPackageFile)
        }
        XCTAssertEqual(fixture.events, [
            .dismissPanel, .suspendInput, .backUpDraft, .verifyPackage, .hideEditor, .restoreEditor, .resumeInput
        ])
        XCTAssertFalse(fixture.handoff.inProgress)
        XCTAssertFalse(fixture.handoff.consumeTerminationApproval())
    }

    func testInstallerTimeoutRestoresEditorAndIgnoresLateReply() async throws {
        let fixture = try Fixture(installerLaunchTimeout: 0.05)
        defer { fixture.cleanUp() }
        fixture.installerReplies = false
        let install = expectation(description: "Installer timeout restores editing")
        var result: Result<Bool, Error>?
        let task = Task {
            result = await fixture.install()
            install.fulfill()
        }
        await fulfillment(of: [install], timeout: 2)
        guard let result else { task.cancel(); return }
        XCTAssertThrowsError(try result.get()) { XCTAssertEqual($0 as? UpdateError, .installerLaunchTimedOut) }
        let expected: [Fixture.Event] = [
            .dismissPanel, .suspendInput, .backUpDraft, .verifyPackage, .hideEditor, .openInstaller, .restoreEditor, .resumeInput
        ]
        XCTAssertEqual(fixture.events, expected)
        XCTAssertFalse(fixture.handoff.inProgress)
        XCTAssertFalse(fixture.handoff.consumeTerminationApproval())

        let reply = try XCTUnwrap(fixture.pendingInstallerReply)
        reply(.success(()))
        reply(.failure(.installerLaunch(code: nil)))
        XCTAssertEqual(fixture.events, expected)
        XCTAssertFalse(fixture.handoff.consumeTerminationApproval())

        fixture.installerReplies = true
        let retry = await fixture.install()
        XCTAssertTrue(try retry.get())
        XCTAssertEqual(fixture.events.filter { $0 == .terminate }.count, 1)
    }

    @MainActor
    private final class SheetHost: NSWindow {
        var fixtureSheet: NSWindow?
        override var attachedSheet: NSWindow? { fixtureSheet }
    }

    @MainActor
    private final class Fixture {
        enum Event: Equatable {
            case dismissPanel, suspendInput, backUpDraft, verifyPackage, hideEditor, openInstaller, terminate, restoreEditor, resumeInput
        }

        let handoff: UpdateInstallHandoff
        let directory: URL
        let cachedPackage: URL
        let manifest: UpdateManifest
        var snapshots: [UpdateInstallPackage] = []
        var events: [Event] = []
        var waitForDetachment: () async -> Bool = { true }
        var blocker: AppUpdater.InstallBlocker?
        var acceptsDraftBackup = true
        var whileBackingUpDraft: () -> Void = {}
        var whenEditorHidden: (UpdateInstallPackage) -> Void = { _ in }
        var installerError: UpdateError?
        var whenInstallerOpens: () -> Void = {}
        var installerReplies = true
        var pendingInstallerReply: UpdateInstallHandoff.InstallerReply?
        var delegateAcceptsTermination = true

        init(installerLaunchTimeout: TimeInterval = 15) throws {
            handoff = UpdateInstallHandoff(installerLaunchTimeout: installerLaunchTimeout)
            directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            let data = Data("pkg".utf8), filename = "Equation-Lab-1.2.3.pkg"
            cachedPackage = directory.appendingPathComponent(filename)
            manifest = UpdateManifest(
                schema: "equationlab.update.v1", version: "1.2.3", build: 123, architecture: "arm64",
                minimumMacOS: "14.0", filename: filename, size: Int64(data.count),
                sha256: SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined(),
                url: URL(string: "https://github.com/Ne1ther/EquationLab/releases/download/v1.2.3/\(filename)")!,
                notesZH: "", notesEN: ""
            )
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try data.write(to: cachedPackage)
        }

        func cleanUp() {
            snapshots.forEach { $0.discard() }
            try? FileManager.default.removeItem(at: directory)
        }

        func install() async -> Result<Bool, Error> {
            do {
                let installed = try await handoff.start(
                    dismissPanel: {
                        self.events.append(.dismissPanel)
                        return await self.waitForDetachment()
                    },
                    blockReason: { self.blocker },
                    prepareDraft: {
                        self.events.append(.backUpDraft)
                        self.whileBackingUpDraft()
                        return self.acceptsDraftBackup
                    },
                    preparePackage: {
                        self.events.append(.verifyPackage)
                        let snapshot = try UpdateInstallPackage.stage(self.manifest, from: self.cachedPackage, in: self.directory)
                        self.snapshots.append(snapshot)
                        return snapshot
                    },
                    suspendEditorInput: {
                        self.events.append(.suspendInput)
                        return { self.events.append(.resumeInput) }
                    },
                    hideEditor: {
                        self.events.append(.hideEditor)
                        if let snapshot = self.snapshots.last { self.whenEditorHidden(snapshot) }
                        return { self.events.append(.restoreEditor) }
                    },
                    openInstaller: { url, reply in
                        XCTAssertEqual(url, self.snapshots.last?.url)
                        XCTAssertNotEqual(url, self.cachedPackage)
                        self.events.append(.openInstaller)
                        self.whenInstallerOpens()
                        if self.installerReplies {
                            if let error = self.installerError { reply(.failure(error)) }
                            else { reply(.success(())) }
                        } else {
                            self.pendingInstallerReply = reply
                        }
                    },
                    terminate: {
                        self.events.append(.terminate)
                        if self.delegateAcceptsTermination { XCTAssertTrue(self.handoff.consumeTerminationApproval()) }
                    }
                )
                return .success(installed)
            } catch {
                return .failure(error)
            }
        }
    }
}
