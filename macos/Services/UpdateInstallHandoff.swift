import AppKit
import EquationUpdates

@MainActor
final class UpdateInstallHandoff {
    struct PackagePreparationError: Error { let cause: Error }

    typealias InstallerReply = @MainActor (Result<Void, UpdateError>) -> Void

    private(set) var inProgress = false
    private var terminationApproved = false
    private let installerLaunchTimeout: TimeInterval

    init(installerLaunchTimeout: TimeInterval = 15) {
        self.installerLaunchTimeout = installerLaunchTimeout
    }

    func start(
        dismissPanel: @MainActor () async -> Bool,
        blockReason: () -> Error?,
        prepareDraft: @MainActor () async -> Bool,
        preparePackage: @MainActor () async throws -> UpdateInstallPackage,
        suspendEditorInput: () -> (() -> Void),
        hideEditor: () -> (() -> Void),
        openInstaller: (URL, @escaping InstallerReply) -> Void,
        terminate: () -> Void
    ) async throws -> Bool {
        guard !inProgress else { throw UpdateError.quitForInstall }
        inProgress = true
        defer {
            terminationApproved = false
            inProgress = false
        }
        guard await dismissPanel() else { throw UpdateError.quitForInstall }
        if let reason = blockReason() { throw reason }
        let resumeEditorInput = suspendEditorInput()
        defer { resumeEditorInput() }
        guard await prepareDraft() else { return false }
        if let reason = blockReason() { throw reason }

        let package: UpdateInstallPackage
        do { package = try await preparePackage() }
        catch { throw PackagePreparationError(cause: error) }
        // Installer may still need the path after LaunchServices answers, or
        // may open it after our deadline. Let the age-based cleanup retire it.
        var submitted = false
        defer { if !submitted { package.discard() } }
        if let reason = blockReason() { throw reason }

        let restoreEditor = hideEditor()
        do {
            let launch: Result<Void, Error> = await withCheckedContinuation { continuation in
                let deadline = MainRunLoopDeadline<Result<Void, Error>>(
                    seconds: installerLaunchTimeout,
                    onTimeout: { .failure(UpdateError.installerLaunchTimedOut) },
                    completion: { continuation.resume(returning: $0) }
                )
                do { try package.validateIdentity() }
                catch { deadline.resolve(.failure(PackagePreparationError(cause: error))); return }
                submitted = true
                openInstaller(package.url) { deadline.resolve($0.mapError { $0 as Error }) }
            }
            if case .failure(let error as UpdateError) = launch, case .installerLaunch = error { submitted = false }
            try launch.get()
            if let reason = blockReason() { throw reason }

            // The delegate consumes this approval synchronously when terminate(_:) asks.
            terminationApproved = true
            terminate()
            guard !terminationApproved else { throw UpdateError.quitForInstall }
            return true
        } catch {
            terminationApproved = false
            restoreEditor()
            throw error
        }
    }

    func consumeTerminationApproval() -> Bool {
        let approved = terminationApproved
        terminationApproved = false
        return approved
    }

    static func dismissPanel(from window: NSWindow?, close: () -> Void) async -> Bool {
        guard let window, window.attachedSheet != nil else { close(); return true }
        return await withCheckedContinuation { continuation in
            let center = NotificationCenter.default
            var observer: NSObjectProtocol?
            var watchdog: DispatchWorkItem?
            @MainActor func finish(_ dismissed: Bool) {
                guard let token = observer else { return }
                observer = nil
                center.removeObserver(token)
                watchdog?.cancel()
                watchdog = nil
                continuation.resume(returning: dismissed)
            }
            observer = center.addObserver(forName: NSWindow.didEndSheetNotification, object: window, queue: .main) { _ in
                // SwiftUI owns the sheet. Wait for actual detachment before asking
                // WebKit to back up the draft or presenting a draft alert.
                Task { @MainActor in
                    if window.attachedSheet == nil { finish(true) }
                }
            }
            let timeout = DispatchWorkItem { finish(window.attachedSheet == nil) }
            watchdog = timeout
            DispatchQueue.main.asyncAfter(deadline: .now() + 3, execute: timeout)
            close()
        }
    }
}
