import SwiftUI
import AppKit
import CoreText
import EquationUpdates

@main
struct EquationLabApp: App {
    init() {
        if let font = Bundle.main.resourceURL?.appendingPathComponent("engine/fonts/STIXTwoMath-Regular.otf") {
            CTFontManagerRegisterFontsForURL(font as CFURL, .process, nil)
        }
    }
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @StateObject private var bridge = DesktopBridge()
    @StateObject private var updater = AppUpdater()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        Window("Equation Lab", id: "main") {
            WorkbenchView(bridge: bridge, updater: updater)
                .environmentObject(bridge)
                .environment(\.locale, bridge.language.locale)
                .onAppear {
                    delegate.connect(bridge: bridge, updater: updater)
                    bridge.applyInterfaceAppearance()
                    bridge.ensureNativeService()
                    bridge.verifyWordPlugin()
                    bridge.verifyPowerPointPlugin()
                    bridge.presentDeferredWordSetup()
                    bridge.startWordWorkspaceObservation()
                    updater.start()
                }
                .onOpenURL { bridge.openWordURL($0) }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active {
                        bridge.refreshRunningOfficeHosts()
                        bridge.verifyWordPlugin()
                        bridge.verifyPowerPointPlugin()
                        updater.checkAutomaticallyIfDue()
                    }
                }
        }
        .defaultSize(width: 1380, height: 900)
        .windowStyle(.titleBar)
        .windowToolbarStyle(.unified)
        .commands { WorkbenchCommands(bridge: bridge, updater: updater) }
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    weak var bridge: DesktopBridge? {
        didSet { if let bridge { let urls = pendingURLs; pendingURLs.removeAll(); for url in urls { bridge.openWordURL(url) } } }
    }
    private var pendingURLs: [URL] = []
    private let updateInstall = UpdateInstallHandoff()
    private var ordinaryQuitPending = false

    func connect(bridge: DesktopBridge, updater: AppUpdater) {
        self.bridge = bridge
        updater.quitAndInstall = { [weak self, weak updater] manifest, url in
            guard let self, let updater else { throw UpdateError.quitForInstall }
            return try await self.installUpdate(at: url, manifest: manifest, updater: updater)
        }
    }

    private func installUpdate(at url: URL, manifest: UpdateManifest, updater: AppUpdater) async throws -> Bool {
        guard let bridge, !ordinaryQuitPending else { throw UpdateError.quitForInstall }
        let editorWindow = bridge.editorWindow
        return try await updateInstall.start(
            dismissPanel: {
                await UpdateInstallHandoff.dismissPanel(from: editorWindow) { updater.showPanel = false }
            },
            blockReason: {
                if editorWindow?.attachedSheet != nil || NSApp.modalWindow != nil { return AppUpdater.InstallBlocker.busy }
                return updater.installBlocker(bridge: bridge, wordRunning: AppUpdater.isWordRunning)
            },
            prepareDraft: { await withCheckedContinuation { continuation in
                bridge.prepareDraftToQuit { continuation.resume(returning: $0) }
            } },
            preparePackage: {
                try await Task.detached(priority: .utility) {
                    try UpdateInstallPackage.stage(manifest, from: url)
                }.value
            },
            suspendEditorInput: { Self.suspendEditorInput(bridge) },
            hideEditor: {
                guard let editorWindow, editorWindow.isVisible else { return {} }
                editorWindow.orderOut(nil)
                return { editorWindow.makeKeyAndOrderFront(nil); NSApp.activate() }
            },
            openInstaller: Self.openInstaller,
            terminate: { NSApp.terminate(nil) }
        )
    }

    private static func suspendEditorInput(_ bridge: DesktopBridge) -> () -> Void {
        bridge.updateInstallInputSuspended = true
        // The backup can suspend. Ignore input bound for the editor or menu
        // bar while leaving the draft alert's own window interactive.
        let monitor = NSEvent.addLocalMonitorForEvents(
            matching: [.keyDown, .keyUp, .leftMouseDown, .leftMouseUp, .leftMouseDragged,
                       .rightMouseDown, .rightMouseUp, .otherMouseDown, .otherMouseUp, .scrollWheel]
        ) { event in
            if let target = event.window { return target === bridge.editorWindow ? nil : event }
            return NSApp.modalWindow == nil ? nil : event
        }
        return {
            if let monitor { NSEvent.removeMonitor(monitor) }
            bridge.updateInstallInputSuspended = false
        }
    }

    private static func openInstaller(at url: URL, completion: @escaping UpdateInstallHandoff.InstallerReply) {
        let installer = URL(fileURLWithPath: "/System/Library/CoreServices/Installer.app")
        NSWorkspace.shared.open([url], withApplicationAt: installer, configuration: .init()) { application, error in
            let result: Result<Void, UpdateError>
            if let error { result = .failure(.installerLaunch(code: (error as NSError).code)) }
            else if application == nil { result = .failure(.installerLaunch(code: nil)) }
            else { result = .success(()) }
            Task { @MainActor in completion(result) }
        }
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        if let bridge { for url in urls { bridge.openWordURL(url) } }
        else { pendingURLs.append(contentsOf: urls.prefix(16)) }
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        NSApp.appearance = (bridge?.appearance ?? InterfaceAppearance.load()).nsAppearance
    }
    func applicationDidBecomeActive(_ notification: Notification) {
        bridge?.recordApplicationFocus(true)
        bridge?.refreshVisibleWordDocumentIfNeeded()
        bridge?.updateWorkspacePollingSchedule()
        bridge?.syncActiveWordWorkspace()
    }
    func applicationDidResignActive(_ notification: Notification) {
        bridge?.recordApplicationFocus(false)
        bridge?.completeDeferredReturnHideIfNeeded()
        bridge?.updateWorkspacePollingSchedule()
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !updateInstall.inProgress { bridge?.reopenEditorFromDock() }
        return false
    }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if updateInstall.consumeTerminationApproval() {
            bridge?.stopEngine()
            bridge?.stopOwnedNativeService()
            return .terminateNow
        }
        guard !updateInstall.inProgress, !ordinaryQuitPending else { return .terminateCancel }
        guard let bridge else { return .terminateNow }
        ordinaryQuitPending = true
        // A bridge with no loaded editor can complete inline. Reply after
        // AppKit has received terminateLater, including in its modal run loop.
        RunLoop.main.perform(inModes: [.default, .modalPanel]) {
            MainActor.assumeIsolated {
                @MainActor func finish(_ accepted: Bool) {
                    let canQuit = accepted && !bridge.hasWordSessionOrRequest
                    self.ordinaryQuitPending = false
                    if canQuit { bridge.stopEngine(); bridge.stopOwnedNativeService() }
                    sender.reply(toApplicationShouldTerminate: canQuit)
                }
                if bridge.hasWordSessionOrRequest {
                    bridge.prepareWordSessionToQuit(finish)
                } else {
                    bridge.prepareDraftToQuit(finish)
                }
            }
        }
        return .terminateLater
    }
}
