import SwiftUI
import AppKit
import WebKit
import UniformTypeIdentifiers
import CoreFoundation

@MainActor
final class DesktopBridge: NSObject, ObservableObject, WKScriptMessageHandler, WKNavigationDelegate {
    weak var webView: WKWebView?
    weak var editorWindow: NSWindow?
    var updateInstallInputSuspended = false
    @Published var state = WorkbenchState() {
        didSet {
            if oldValue.categories != state.categories { scheduleMenuLocalization() }
            if oldValue.valid != state.valid || oldValue.canExport != state.canExport {
                EditorLifecycleLog.logger.info("validation valid=\(self.state.valid, privacy: .public) export_available=\(self.state.canExport, privacy: .public)")
            }
        }
    }
    private let engine = EquationEngine()
    private let wordQuitPreparation = WordQuitPreparation()
    var wordPluginDiagnosticInput: [String: Any] = [:]
    @Published var copyingWordDiagnostics = false
    @Published var showDocumentTools = false
    @Published var documentToolKind = "audit"
    @Published var documentToolResult: [String: Any] = [:]
    @Published var showLetterLibrary = false
    @Published var showFeatureLibrary = false
    @Published var showMatrixBuilder = false
    var matrixInitialRows = 3
    var matrixInitialColumns = 3
    var matrixBuilderPending = false
    @Published var showRuler = UserDefaults.standard.object(forKey: "showEquationRuler") as? Bool ?? true {
        didSet { UserDefaults.standard.set(showRuler, forKey: "showEquationRuler") }
    }
    @Published var language = InterfaceLanguage(rawValue: UserDefaults.standard.string(forKey: "interfaceLanguage") ?? "system") ?? .system {
        didSet {
            UserDefaults.standard.set(language.rawValue, forKey: "interfaceLanguage")
            syncInterfaceLanguage()
        }
    }
    func t(_ source: String) -> String { language.text(source) }
    private var menuLocalizationPending = false
    private func scheduleMenuLocalization() {
        guard !menuLocalizationPending else { return }
        menuLocalizationPending = true
        // SwiftUI installs standard menu titles after its Commands update.
        // Coalesce those updates, then localize the existing native menu.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { [weak self] in
            guard let self else { return }
            self.menuLocalizationPending = false
            if let menu = NSApp.mainMenu { self.language.localizeStandardMenu(menu) }
        }
    }
    private func syncInterfaceLanguage() {
        scheduleMenuLocalization()
        guard editorReady else { return }
        // Update chrome in place. Recreating the web view would discard the
        // current selection, undo history and native Word edit session.
        action("language", ["value": language.usesEnglish ? "en" : "zh-Hans"])
    }
    @Published var showInspector = true {
        didSet {
            if oldValue != showInspector {
                EditorLifecycleLog.logger.info("inspector visible=\(self.showInspector, privacy: .public)")
                DispatchQueue.main.async { [weak self] in
                    // Finish the native pane layout in the same drawing pass;
                    // don't leave stale control regions behind the resized web view.
                    guard let content = self?.editorWindow?.contentView else { return }
                    content.layoutSubtreeIfNeeded()
                    content.displayIfNeeded()
                }
            }
        }
    }
    @Published var inspectorTab = InspectorTab.style
    @Published var fontRole = "font-3"
    @Published var showCommands = false
    @Published var showCompatibility = false
    @Published var showOfficePlugins = false
    @Published var installationMessage = ""
    @Published var installationRunning = false
    @Published var nativeWordStatus = "尚未安装 Word 插件"
    @Published var wordApplicationPath = ""
    @Published var wordApplicationVersion = ""
    @Published var wordOfficeAccessRequired = false
    @Published var wordPluginSetupPending = false
    @Published var wordPluginInstallationPending = false
    var deferredWordSetupPresented = false
    var wordOfficeAccessURL: URL?
    @Published var wordSessionActive = false
    @Published private(set) var wordPresentationRevision = 0
    @Published var wordSessionIsInsertion = false
    @Published var wordDocumentRequestPending = false
    var lastWordPluginVerification: (date: Date, wordPID: pid_t?)?
    var wordTicket: String?
    private var editorReady = false
    private var wordSessionDelivered = false
    private var wordOpenStarted: CFAbsoluteTime?
    private var pendingWordTickets: [String] = []
    @Published private(set) var filePanelPending = false
    private var wordToolIntents: [String: String] = [:]
    private var wordDocumentRequestIDs: [String: String] = [:]
    private var deliveringWordTicket: String?
    private(set) var refreshWordDocumentAfterLoad = false
    private var wordWorkspaceTimer: Timer?
    private var wordLaunchObserver: NSObjectProtocol?

    func startWordWorkspaceObservation() {
        if wordLaunchObserver == nil {
            wordLaunchObserver = NSWorkspace.shared.notificationCenter.addObserver(
                forName: NSWorkspace.didLaunchApplicationNotification, object: nil, queue: .main
            ) { [weak self] notification in
                let application = notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
                guard application?.bundleIdentifier == "com.microsoft.Word" else { return }
                Task { @MainActor [weak self] in
                    self?.startWordWorkspaceObservation()
                    self?.syncActiveWordWorkspace()
                }
            }
        }
        // Word can start after Equation Lab. The launch notification starts the
        // timer then, so standalone editing does not wake up once per second.
        guard wordWorkspaceTimer == nil, shouldPollWordWorkspace(wordRunning: isWordRunning) else { return }
        let timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in self?.syncActiveWordWorkspace() }
        }
        timer.tolerance = 0.2
        wordWorkspaceTimer = timer
    }
    func shouldPollWordWorkspace(wordRunning: Bool) -> Bool {
        hasWordSessionOrRequest || state.wordWorkspaceConnected || !state.openWordDocuments.isEmpty || wordRunning
    }
    private var isWordRunning: Bool {
        !NSRunningApplication.runningApplications(withBundleIdentifier: "com.microsoft.Word").isEmpty
    }
    func syncActiveWordWorkspace() {
        guard shouldPollWordWorkspace(wordRunning: isWordRunning) else {
            wordWorkspaceTimer?.invalidate()
            wordWorkspaceTimer = nil
            return
        }
        guard editorReady, let webView, editorWindow?.isVisible == true,
              deliveringWordTicket == nil, pendingWordTickets.isEmpty, !wordDocumentRequestPending, !filePanelPending else { return }
        // Keep the picker current while the window is visible behind Word.
        // Only a foreground editor may follow another document into an edit.
        let editorIsFrontmost = NSWorkspace.shared.frontmostApplication?.processIdentifier == ProcessInfo.processInfo.processIdentifier
        let operation = editorIsFrontmost ? "nativeSyncWordWorkspace" : "nativeRefreshWordDocumentList"
        webView.evaluateJavaScript("window.\(operation)?.()", completionHandler: nil)
    }
    deinit {
        wordWorkspaceTimer?.invalidate()
        if let wordLaunchObserver {
            NSWorkspace.shared.notificationCenter.removeObserver(wordLaunchObserver)
        }
    }
    private(set) var pendingEditorReveal: (reason: String, ticket: String?, generation: Int)?
    private(set) var wordPresentationGeneration = 0
    private var focusEventSequence = 0
    private func recordWindowEvent(_ event: String, reason: String) {
        focusEventSequence += 1
        EditorLifecycleLog.logger.info("window_event sequence=\(self.focusEventSequence) event=\(event, privacy: .public) reason=\(reason, privacy: .public)")
    }
    func recordApplicationFocus(_ active: Bool) {
        let front = NSWorkspace.shared.frontmostApplication
        EditorLifecycleLog.logger.info("app_focus active=\(active, privacy: .public) front_pid=\(front?.processIdentifier ?? 0, privacy: .public) window_visible=\(self.editorWindow?.isVisible ?? false, privacy: .public) window_key=\(self.editorWindow?.isKeyWindow ?? false, privacy: .public)")
    }
    private var nativeService: Process?
    private var installedServiceKickstartRequested = false
    var hasWordSessionOrRequest: Bool { wordSessionActive || wordDocumentRequestPending || deliveringWordTicket != nil || !pendingWordTickets.isEmpty }
    func bundledNodeURL() -> URL? {
        guard let path = Bundle.main.object(forInfoDictionaryKey: "EquationLabNode") as? String else { return nil }
        return path.hasPrefix("/") ? URL(fileURLWithPath: path) : Bundle.main.resourceURL?.appendingPathComponent(path)
    }
    func prewarmEngine() {
        guard let root = Bundle.main.resourceURL?.appendingPathComponent("engine"), let node = bundledNodeURL() else { return }
        engine.prewarm(node: node, root: root)
    }
    func ensureNativeService() {
        let record = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/Equation Lab/word-service-install.json")
        if let data = try? Data(contentsOf: record), let state = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           state["schema"] as? String == "equationlab.word-service-install.v1", state["app"] as? String == Bundle.main.bundlePath {
            // The installed launchd agent owns the native transport. Avoid a
            // redundant kickstart when the app returns to the foreground.
            guard !installedServiceKickstartRequested else { return }
            installedServiceKickstartRequested = true
            DispatchQueue.global(qos: .utility).async {
                let process = Process(); process.executableURL = URL(fileURLWithPath: "/bin/launchctl")
                process.arguments = ["kickstart", "gui/\(getuid())/app.equationlab.word-service"]
                process.standardOutput = FileHandle.nullDevice; process.standardError = FileHandle.nullDevice
                do { try process.run(); process.waitUntilExit() } catch {}
            }
            return
        }
        guard nativeService?.isRunning != true else { return }
        nativeService = nil
        // The helper validates and reuses a compatible external native service.
        // It never evicts an occupied port.
        startNativeService()
    }
    private func startNativeService() {
        guard nativeService == nil, let root = Bundle.main.resourceURL?.appendingPathComponent("engine"), let node = bundledNodeURL() else { return }
        let process = Process(); process.executableURL = node; process.arguments = [root.appendingPathComponent("src/app-services.mjs").path]; process.currentDirectoryURL = root
        var environment = ProcessInfo.processInfo.environment
        environment.removeValue(forKey: "EQUATIONLAB_HOST_TRACE")
        environment["EQUATIONLAB_NATIVE_PORT"] = "37952"
        process.environment = environment
        process.standardOutput = FileHandle.nullDevice; process.standardError = FileHandle.nullDevice
        do { try process.run(); nativeService = process }
        catch { nativeWordStatus = "本机服务未能启动：\(error.localizedDescription)" }
    }
    func stopOwnedNativeService() { if nativeService?.isRunning == true { nativeService?.terminate() }; nativeService = nil }
    func restartOwnedNativeService() {
        guard let process = nativeService else { ensureNativeService(); return }
        nativeService = nil
        if process.isRunning { process.terminate() }
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            process.waitUntilExit()
            DispatchQueue.main.async { self?.startNativeService() }
        }
    }
    func openWordURL(_ url: URL) {
        if url.scheme == "equationlab", url.host == "word-tool", url.query == nil, url.fragment == nil {
            switch String(url.path.dropFirst()) {
            case "editor": break
            case "typography": inspectorTab = .style; showInspector = true
            case "spacing": inspectorTab = .spacing; showInspector = true
            case "numbering": inspectorTab = .document; showInspector = true
            case "export": showInspector = true; inspectorTab = .document
            case "help", "capabilities": showCompatibility = true
            default: return
            }
            ensureNativeService(); showEditorWindow(); return
        }
        if url.scheme == "equationlab", url.host == "wake", url.path.isEmpty, url.query == nil, url.fragment == nil { ensureNativeService(); return }
        guard url.scheme == "equationlab", url.host == "word-edit", url.fragment == nil else { return }
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        guard Set(query.map(\.name)).count == query.count, query.count <= 2,
              query.allSatisfy({ item in
                  item.name == "tool" && ["typography", "spacing", "export", "numbering"].contains(item.value ?? "") ||
                  item.name == "request" && item.value?.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
              }) else { return }
        let ticket = String(url.path.dropFirst())
        guard ticket.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { return }
        if let tool = query.first(where: { $0.name == "tool" })?.value { wordToolIntents[ticket] = tool }
        if let request = query.first(where: { $0.name == "request" })?.value { wordDocumentRequestIDs[ticket] = request }
        guard deliveringWordTicket != ticket, !pendingWordTickets.contains(ticket) else { return }
        // Only the most recent not-yet-opened selection matters. Release
        // superseded requests instead of replaying every click through Word.
        for obsolete in pendingWordTickets { wordToolIntents.removeValue(forKey: obsolete); wordDocumentRequestIDs.removeValue(forKey: obsolete); cancelUndeliveredWordTicket(obsolete) }
        pendingWordTickets = [ticket]
        if editorReady { deliverWordSession() }
    }
    func showEditorWindow(reason: String = "user") {
        // A retained SwiftUI sidebar may already exist with the same selection;
        // signal every accepted Word reveal even when no selection value changes.
        if reason == "word-delivered" { wordPresentationRevision &+= 1 }
        pendingEditorReveal = (reason, reason == "word-delivered" ? wordTicket : nil, wordPresentationGeneration)
        guard let editorWindow else { recordWindowEvent("reveal_pending", reason: reason); return }
        pendingEditorReveal = nil
        let front = NSWorkspace.shared.frontmostApplication
        let editorIsFrontmost = front?.processIdentifier == ProcessInfo.processInfo.processIdentifier
        let word = NSRunningApplication.runningApplications(withBundleIdentifier: "com.microsoft.Word").first
        let wordIsFrontmost = word != nil && front?.processIdentifier == word?.processIdentifier
        guard !editorWindow.isVisible || !editorWindow.isKeyWindow || !editorIsFrontmost else { recordWindowEvent("reveal_unchanged", reason: reason); return }
        recordWindowEvent("reveal", reason: reason)
        EditorLifecycleLog.logger.info("editor_presentation front_pid=\(front?.processIdentifier ?? 0, privacy: .public) editor_active=\(NSApp.isActive, privacy: .public) hidden=\(NSApp.isHidden, privacy: .public)")
        if NSApp.isHidden { NSApp.unhideWithoutActivation() }
        if editorWindow.isMiniaturized { editorWindow.deminiaturize(nil) }
        editorWindow.makeKeyAndOrderFront(nil)
        webView?.evaluateJavaScript("window.nativeResumeWordThumbnails?.()", completionHandler: nil)
        (webView as? EquationWKWebView)?.refreshAfterReveal()
        WordFocusHandoff.begin(editorIsFrontmost: editorIsFrontmost, wordIsFrontmost: wordIsFrontmost, fromWord: reason == "word-delivered",
            activateFromWord: { if let word {
                let allowed = NSRunningApplication.current.activate(from: word, options: [])
                EditorLifecycleLog.logger.info("word_focus_request allowed=\(allowed, privacy: .public)")
                if !allowed, NSWorkspace.shared.frontmostApplication?.processIdentifier == word.processIdentifier {
                    // Same explicit Word gesture, still on Word. Do not retry
                    // later over an app the user has switched to.
                    NSApp.activate()
                }
            } },
            activate: { NSApp.activate() })
        if reason == "word-delivered", let ticket = wordTicket {
            let generation = wordPresentationGeneration
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in
                guard let self, generation == self.wordPresentationGeneration,
                      self.wordSessionActive, self.wordTicket == ticket else { return }
                let front = NSWorkspace.shared.frontmostApplication
                EditorLifecycleLog.logger.info("word_focus_observed front_pid=\(front?.processIdentifier ?? 0, privacy: .public) editor_active=\(NSApp.isActive, privacy: .public) window_key=\(self.editorWindow?.isKeyWindow ?? false, privacy: .public)")
            }
        }
    }
    func editorWindowDidAttach() {
        guard let pending = pendingEditorReveal else { return }
        pendingEditorReveal = nil
        if let ticket = pending.ticket {
            guard pending.generation == wordPresentationGeneration, shouldRevealWordDelivery(ticket, accepted: true) else { return }
        }
        showEditorWindow(reason: pending.reason)
    }
    func reopenEditorFromDock() {
        showEditorWindow(reason: "dock-reopen")
        // A Dock click during an edit only reveals that edit. Deferring a
        // document restore here would open another OLE as soon as Save/Cancel
        // releases this session and block the next Word insertion.
        guard !hasWordSessionOrRequest else {
            refreshWordDocumentAfterLoad = false
            return
        }
        refreshWordDocumentAfterLoad = true
        refreshVisibleWordDocumentIfNeeded()
    }
    func refreshVisibleWordDocumentIfNeeded() {
        guard refreshWordDocumentAfterLoad, editorReady, let webView, editorWindow?.isVisible == true,
              !wordSessionActive, deliveringWordTicket == nil, pendingWordTickets.isEmpty else { return }
        refreshWordDocumentAfterLoad = false
        let wordRunning = !NSRunningApplication.runningApplications(withBundleIdentifier: "com.microsoft.Word").isEmpty
        webView.callAsyncJavaScript("return await window.nativeResumeWordDocument(wordRunning)", arguments: ["wordRunning": wordRunning], in: nil, in: .page) { [weak self] result in
            if case .failure(let error) = result { self?.state.message = "未能恢复 Word 文档：\(error.localizedDescription)"; self?.state.messageError = true }
        }
    }
    // Returns whether this state update should hand the visible editor back to Word.
    func updateWordSessionState(_ payload: [String: Any]) -> Bool {
        if let pending = payload["wordDocumentRequestPending"] as? Bool { wordDocumentRequestPending = pending }
        guard let active = payload["wordSession"] as? Bool else { return false }
        if active {
            refreshWordDocumentAfterLoad = false
            wordSessionActive = true; wordSessionDelivered = true
            wordSessionIsInsertion = payload["wordSessionIsInsertion"] as? Bool ?? false
            if let ticket = payload["wordTicket"] as? String { wordTicket = ticket }
        } else if payload["wordSessionEnded"] as? Bool == true {
            guard let ended = payload["endedWordTicket"] as? String,
                  ended == wordTicket || ended == deliveringWordTicket || pendingWordTickets.contains(ended) else { return false }
            let wasActive = wordSessionActive && ended == wordTicket
            // An older cancellation must not invalidate a replacement already
            // being delivered, clear its ticket, or hide its window.
            if ended == deliveringWordTicket { wordPresentationGeneration += 1 }
            if ended == wordTicket { wordSessionActive = false; wordSessionIsInsertion = false; wordTicket = nil; wordSessionDelivered = false }
            if pendingEditorReveal?.ticket == ended { pendingEditorReveal = nil }
            wordToolIntents.removeValue(forKey: ended)
            wordDocumentRequestIDs.removeValue(forKey: ended)
            pendingWordTickets.removeAll { $0 == ended }
            let replacing = (deliveringWordTicket != nil && deliveringWordTicket != ended) || !pendingWordTickets.isEmpty
            return wasActive && !replacing && payload["wordSessionSwitching"] as? Bool != true
        }
        return false
    }
    func shouldRevealWordDelivery(_ ticket: String, accepted: Bool) -> Bool {
        accepted && wordSessionActive && wordTicket == ticket && pendingWordTickets.isEmpty
    }
    func applyReadyWordTool(_ ticket: String) {
        guard wordSessionActive, wordTicket == ticket, let tool = wordToolIntents.removeValue(forKey: ticket) else { return }
        switch tool {
        case "typography": inspectorTab = .style
        case "spacing": inspectorTab = .spacing
        case "numbering": inspectorTab = .document
        case "export": inspectorTab = .document
        default: return
        }
        showInspector = true
    }
    private func deliverWordSession() {
        guard editorReady, deliveringWordTicket == nil, !pendingWordTickets.isEmpty, let web = webView else { return }
        let ticket = pendingWordTickets.removeFirst()
        let presentationGeneration = wordPresentationGeneration
        deliveringWordTicket = ticket
        wordOpenStarted = CFAbsoluteTimeGetCurrent()
        recordWindowEvent("word_delivery_begin", reason: "word-activation")
        recordWordConnectionOperation(kind: "open", stage: "editor-launch", state: "not-observed", editorAccepted: false)
        let requestID = wordDocumentRequestIDs.removeValue(forKey: ticket)
        var arguments: [String: Any] = ["ticket": ticket]
        arguments["documentRequestId"] = requestID.map { $0 as Any } ?? NSNull()
        web.callAsyncJavaScript("return await window.nativeOpenWordSession(ticket, documentRequestId)", arguments: arguments, in: nil, in: .page) { [weak self] result in
            guard let self else { return }
            self.deliveringWordTicket = nil
            guard presentationGeneration == self.wordPresentationGeneration else {
                self.recordWindowEvent("word_delivery_ignored", reason: "editor-ended")
                self.cancelUndeliveredWordTicket(ticket); self.deliverWordSession(); return
            }
            var reveal = false
            if case .success(let ready) = result, ready as? Bool == true {
                self.wordTicket = ticket; self.wordSessionActive = true; self.wordSessionDelivered = true
                self.applyReadyWordTool(ticket)
                reveal = true
                if let started = self.wordOpenStarted {
                    let elapsed = (CFAbsoluteTimeGetCurrent() - started) * 1000
                    self.recordWordConnectionOperation(kind: "open", stage: "editor-accepted", state: "editing", elapsedMs: elapsed, editorAccepted: true)
                    EditorLifecycleLog.logger.info("word_editor_ready ms=\(elapsed, format: .fixed(precision: 1))")
                }
            } else if case .failure(let error) = result {
                // A WebKit failure must release the newly-created Word request.
                // Never cancel the older ticket whose unsaved edits remain open.
                self.cancelUndeliveredWordTicket(ticket)
                self.state.message = "未能打开 Word 公式：\(error.localizedDescription)"; self.state.messageError = true
            }
            if !reveal { self.wordToolIntents.removeValue(forKey: ticket) }
            self.recordWindowEvent("word_delivery_end", reason: reveal ? "accepted" : "rejected")
            if self.shouldRevealWordDelivery(ticket, accepted: reveal) { self.showEditorWindow(reason: "word-delivered") }
            self.deliverWordSession()
        }
    }
    private func cancelUndeliveredWordTicket(_ ticket: String) {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:37952/api/native-cancel")!)
        request.httpMethod = "POST"; request.timeoutInterval = 3
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["ticket": ticket])
        URLSession.shared.dataTask(with: request).resume()
    }
    func returnToWord(hideEditor: Bool = true) {
        recordWindowEvent("word_return", reason: hideEditor ? "session-ended" : "handoff")
        let word = NSRunningApplication.runningApplications(withBundleIdentifier: "com.microsoft.Word").first
        let front = NSWorkspace.shared.frontmostApplication
        WordFocusHandoff.finish(editorIsActive: front?.processIdentifier == ProcessInfo.processInfo.processIdentifier,
            wordIsActive: word == nil || front?.processIdentifier == word?.processIdentifier,
            yield: { if let word { NSApp.yieldActivation(to: word) } },
            activate: { if let word {
                let allowed = word.activate(from: .current, options: [])
                EditorLifecycleLog.logger.info("word_return_focus allowed=\(allowed, privacy: .public)")
            } },
            hide: { if hideEditor {
                self.webView?.evaluateJavaScript("window.nativeStopWordThumbnails?.()", completionHandler: nil)
                self.editorWindow?.orderOut(nil)
            } })
        // Retain the window and engine so the next OLE activation is warm.
        if hideEditor { EditorLifecycleLog.logger.info("word_editor_hidden") }
        else { EditorLifecycleLog.logger.info("word_navigation_handoff") }
    }
    var canRevealWordFormula: Bool {
        state.wordDocumentIdentity != nil && state.fileCopyGeneration == nil && !state.busy &&
        !state.wordOutcomeUnknown && !wordSessionIsInsertion && !wordDocumentRequestPending
    }
    func revealWordFormula(_ index: Int, documentIdentity: String, revealToken: String?) {
        guard documentIdentity == state.wordDocumentIdentity,
              let revealToken, state.objects.contains(where: { $0.id == index && $0.revealToken == revealToken }) else {
            state.message = "公式位置可能已变化，请在 Word 打开目标文档并刷新公式列表。"
            state.messageError = true
            return
        }
        guard canRevealWordFormula, let webView else { return }
        webView.callAsyncJavaScript("return await window.nativeRevealWordFormula(index, documentIdentity, revealToken)",
                                    arguments: ["index": index, "documentIdentity": documentIdentity, "revealToken": revealToken], in: nil, in: .page) { [weak self] result in
            guard let self, self.state.wordDocumentIdentity == documentIdentity,
                  self.state.objects.contains(where: { $0.id == index && $0.revealToken == revealToken }) else { return }
            switch result {
            case .success(let revealed):
                if revealed as? Bool == true { self.returnToWord(hideEditor: false) }
            case .failure:
                self.state.message = "Word 暂时没有响应，请稍后再试。"
                self.state.messageError = true
            }
        }
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        editorReady = true; (webView as? EquationWKWebView)?.recordLifecycle("loaded"); (webView as? EquationWKWebView)?.syncAppearance()
        syncInterfaceLanguage(); deliverWordSession()
        if refreshWordDocumentAfterLoad { refreshVisibleWordDocumentIfNeeded() }
    }
    func invoke(_ function: String, argument: Int? = nil) {
        guard !updateInstallInputSuspended else { return }
        webView?.evaluateJavaScript("window.\(function)?.(\(argument.map(String.init) ?? ""))", completionHandler: nil)
    }
    func invoke(_ function: String, argument: String) {
        guard !updateInstallInputSuspended,
              let data = try? JSONSerialization.data(withJSONObject: [argument], options: [.fragmentsAllowed]),
              let encoded = String(data: data, encoding: .utf8),
              let webView else { return }
        webView.evaluateJavaScript("window.\(function)?.(\(encoded.dropFirst().dropLast()))", completionHandler: nil)
    }
    func prepareWordSessionToQuit(_ completion: @escaping (Bool) -> Void) {
        let closingWebView = webView
        wordQuitPreparation.run(
            prepareToClose: { attempt, finish in self.prepareToClose(quitAttempt: attempt, finish) },
            invalidate: { [weak closingWebView] token in
                closingWebView?.evaluateJavaScript("window.nativeInvalidateQuitPreparation?.(\(token))", completionHandler: nil)
            },
            prepareDraft: prepareDraftToQuit,
            timedOut: wordQuitPreparationTimedOut,
            reply: completion
        )
    }
    func prepareToClose(quitAttempt: WordQuitPreparation.Attempt? = nil, _ completion: @escaping @MainActor (Bool) -> Void) {
        recordWindowEvent("close_requested", reason: wordSessionActive ? "word-session" : "standalone")
        guard hasWordSessionOrRequest else {
            webView?.evaluateJavaScript("window.nativeStopWordThumbnails?.()", completionHandler: nil)
            completion(true)
            return
        }
        guard let webView, editorReady else {
            if !wordSessionActive {
                // No draft was delivered yet. A loading request can be ended
                // without trapping an unresponsive or not-yet-created editor.
                wordPresentationGeneration += 1
                if let ticket = deliveringWordTicket { cancelUndeliveredWordTicket(ticket) }
                for ticket in pendingWordTickets { cancelUndeliveredWordTicket(ticket) }
                pendingWordTickets.removeAll()
                completion(true); return
            }
            state.message = "公式仍在载入，请稍后关闭窗口。"; state.messageError = true; completion(false); return
        }
        let script: String
        let arguments: [String: Any]
        if let attempt = quitAttempt {
            script = "return await window.nativePrepareToClose(quitToken, deadlineMilliseconds)"
            arguments = ["quitToken": attempt.token, "deadlineMilliseconds": attempt.deadlineMilliseconds]
        } else {
            script = "return await window.nativePrepareToClose()"
            arguments = [:]
        }
        webView.callAsyncJavaScript(script, arguments: arguments, in: nil, in: .page) { [weak self, weak webView] result in
            if let attempt = quitAttempt {
                guard let self, let webView, self.webView === webView,
                      self.wordQuitPreparation.accepts(attempt.token) else { return }
            }
            switch result {
            case .success(let value):
                // A completed close belongs to the session that requested it.
                // Do not hide or terminate a replacement opened during its ACK.
                let accepted = value as? Bool == true && self?.hasWordSessionOrRequest != true
                if !accepted { self?.webView?.evaluateJavaScript("window.nativeResumeWordThumbnails?.()", completionHandler: nil) }
                self?.recordWindowEvent("close_result", reason: accepted ? "accepted" : "kept-draft")
                completion(accepted)
            case .failure(let error):
                self?.state.message = "保存未完成：\(error.localizedDescription)"; self?.state.messageError = true; completion(false)
            }
        }
    }
    private func wordQuitPreparationTimedOut() {
        webView?.evaluateJavaScript("window.nativeResumeWordThumbnails?.()", completionHandler: nil)
        state.message = language.usesEnglish ? "Timed out waiting for the Word session. Save the equation before trying to quit again." : "等待 Word 会话响应超时，已取消退出。请保存公式后重试。"
        state.messageError = true
    }
    func prepareDraftToQuit(_ completion: @escaping (Bool) -> Void) {
        guard let webView, editorReady else { completion(true); return }
        let deadline = MainRunLoopDeadline<Result<Any, Error>?>(seconds: 6, onTimeout: { nil }) { [weak self] result in
            guard let self else { completion(false); return }
            guard let result else {
                self.state.message = self.language.usesEnglish ? "Draft backup timed out. Save the equation before quitting." : "草稿备份超时，已取消退出。请保存公式后重试。"
                self.state.messageError = true
                completion(false)
                return
            }
            if case .success(let value) = result, value as? Bool == true { completion(true); return }
            if self.editorWindow?.attachedSheet != nil {
                self.state.message = self.language.usesEnglish ? "Draft backup is incomplete. Close the current panel and try again." : "草稿备份尚未完成，请关闭当前面板后重试。"
                self.state.messageError = true
                completion(false)
                return
            }
            let alert = NSAlert()
            alert.messageText = self.language.usesEnglish ? "Draft backup is incomplete" : "草稿备份尚未完成"
            alert.informativeText = self.language.usesEnglish ? "Finish composing text or save the equation before quitting. You can also quit without this backup." : "可以完成输入、保存或导出公式后再退出，也可以放弃本次备份并退出。"
            alert.addButton(withTitle: self.language.usesEnglish ? "Keep editing" : "继续编辑")
            alert.addButton(withTitle: self.language.usesEnglish ? "Quit without backup" : "放弃备份并退出")
            completion(alert.runModal() == .alertSecondButtonReturn)
        }
        webView.callAsyncJavaScript("return await window.nativeFlushDraft?.() ?? true", arguments: [:], in: nil, in: .page) { [weak deadline] result in
            deadline?.resolve(result)
        }
    }
    func action(_ action: String, _ payload: [String: Any] = [:]) {
        guard !updateInstallInputSuspended else { return }
        if action == "category", let name = payload["name"] as? String, state.categories.contains(name) { state.activeCategory = name }
        let start = DispatchTime.now().uptimeNanoseconds
        webView?.callAsyncJavaScript("return await window.workbenchAction(action, payload)", arguments: ["action": action, "payload": payload], in: nil, in: .page) { [weak self] result in
            let elapsed = Double(DispatchTime.now().uptimeNanoseconds - start) / 1_000_000
            EditorLifecycleLog.logger.info("interaction action=\(action, privacy: .public) editor_ms=\(elapsed, format: .fixed(precision: 2))")
            if case .failure(let error) = result { self?.state.message = error.localizedDescription; self?.state.messageError = true }
        }
    }
    func previewNumbering(_ pattern: String, chapter: Int, section: Int, equation: Int, completion: @escaping (String?) -> Void) {
        guard let root = Bundle.main.resourceURL?.appendingPathComponent("engine"), let node = bundledNodeURL() else { completion(nil); return }
        engine.request(id: UUID().uuidString, action: "numberingPreview", payload: ["pattern": pattern, "values": ["chapter": chapter, "section": section, "equation": equation]], node: node, root: root) { result in
            DispatchQueue.main.async { completion((result["data"] as? [String: Any])?["text"] as? String) }
        }
    }
    func fieldBinding(_ id: String, fallback: String) -> Binding<String> {
        Binding(get: { [weak self] in
            guard let self else { return fallback }
            return (self.state.fonts + self.state.sizes + self.state.extraSizes + self.state.spaces + self.state.layout).first { $0.id == id }?.value ?? fallback
        }, set: { [weak self] value in
            guard let self else { return }
            if let i = self.state.fonts.firstIndex(where: { $0.id == id }) { self.state.fonts[i].value = value }
            if let i = self.state.sizes.firstIndex(where: { $0.id == id }) { self.state.sizes[i].value = value }
            if let i = self.state.extraSizes.firstIndex(where: { $0.id == id }) { self.state.extraSizes[i].value = value }
            if let i = self.state.spaces.firstIndex(where: { $0.id == id }) { self.state.spaces[i].value = value }
            if let i = self.state.layout.firstIndex(where: { $0.id == id }) { self.state.layout[i].value = value }
            self.action("field", ["id": id, "value": value])
        })
    }
    func reply(_ id: String, _ result: [String: Any], to request: WKScriptMessage? = nil) {
        guard let data = try? JSONSerialization.data(withJSONObject: ["id": id, "result": result]), let json = String(data: data, encoding: .utf8) else { return }
        if let request {
            // A rejected request must finish in its own frame. A subframe can
            // use IDs that overlap with requests pending in the main editor.
            request.webView?.evaluateJavaScript("window.nativeReply?.(\(json))", in: request.frameInfo, in: .page) { result in
                if case .failure(let error) = result { EditorLifecycleLog.logger.error("reply failed \(error.localizedDescription, privacy: .public)") }
            }
            return
        }
        webView?.evaluateJavaScript("window.nativeReply(\(json))") { _, error in
            if let error { EditorLifecycleLog.logger.error("reply failed \(error.localizedDescription, privacy: .public)") }
        }
    }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let action = body["action"] as? String else { return }
        func milliseconds(_ key: String, in payload: [String: Any], limit: Double) -> Double? {
            guard let value = payload[key] as? NSNumber,
                  CFGetTypeID(value) != CFBooleanGetTypeID() else { return nil }
            let number = value.doubleValue
            return number.isFinite && number >= 0 && number < limit ? number : nil
        }
        if action == "wordOpenTiming" {
            let keys: Set<String> = ["readMs", "prepareMs", "sidebarMs", "validateMs", "totalMs"]
            guard let payload = body["payload"] as? [String: Any], Set(payload.keys) == keys else { return }
            guard let readMs = milliseconds("readMs", in: payload, limit: 60_000),
                  let prepareMs = milliseconds("prepareMs", in: payload, limit: 60_000),
                  let sidebarMs = milliseconds("sidebarMs", in: payload, limit: 60_000),
                  let validateMs = milliseconds("validateMs", in: payload, limit: 60_000),
                  let totalMs = milliseconds("totalMs", in: payload, limit: 60_000) else { return }
            EditorLifecycleLog.logger.info("word_open_timing read_ms=\(readMs, format: .fixed(precision: 1)) prepare_ms=\(prepareMs, format: .fixed(precision: 1)) sidebar_ms=\(sidebarMs, format: .fixed(precision: 1)) validate_ms=\(validateMs, format: .fixed(precision: 1)) total_ms=\(totalMs, format: .fixed(precision: 1))")
            return
        }
        if action == "wordSaveTiming" {
            guard let payload = body["payload"] as? [String: Any],
                  let kind = payload["kind"] as? String, ["save", "insert"].contains(kind),
                  let confirmedMs = milliseconds("confirmedMs", in: payload, limit: 120_000),
                  let totalMs = milliseconds("totalMs", in: payload, limit: 120_000), totalMs >= confirmedMs else { return }
            let scoped = payload["scoped"] as? Bool == true
            EditorLifecycleLog.logger.info("word_save_timing kind=\(kind, privacy: .public) scoped=\(scoped, privacy: .public) confirmed_ms=\(confirmedMs, format: .fixed(precision: 1)) total_ms=\(totalMs, format: .fixed(precision: 1))")
            recordWordConnectionOperation(kind: kind, stage: "finished", state: "committed", elapsedMs: confirmedMs, receiptObserved: true)
            return
        }
        if action == "editorMenu" {
            if let payload = body["payload"] as? [String: Any], let matrix = payload["matrix"] as? [String: Int], let rows = matrix["rows"], let columns = matrix["columns"] { state.matrix = MatrixContext(rows: rows, columns: columns) }
            else { state.matrix = nil }
            let payload = body["payload"] as? [String: Any]
            let point: NSPoint? = (payload?["x"] as? Double).flatMap { x in (payload?["y"] as? Double).map { NSPoint(x: x, y: $0) } }
            showEditorMenu(atWebPoint: point); return
        }
        if action == "workbenchError" {
            state.message = "工作台状态读取失败：" + ((body["payload"] as? [String: Any])?["error"] as? String ?? "未知错误")
            state.messageError = true
            return
        }
        if action == "workbenchState" {
            guard let payload = body["payload"] as? [String: Any] else { return }
            do { var next = state; try next.apply(payload); state = next }
            catch { invoke("nativeResetSidebar"); state.message = "工作台状态读取失败：\(error.localizedDescription)"; state.messageError = true }
            return
        }
        guard let id = body["id"] as? String else { return }
        var payload = body["payload"] as? [String: Any] ?? [:]
        if let token = payload.removeValue(forKey: "quitToken") {
            // A message sent before expiry may reach this process after it.
            guard let origin = message.webView, origin === webView, message.frameInfo.isMainFrame,
                  wordQuitPreparation.acceptsBridgeToken(token) else {
                if action == "wordSessionInsert" || action == "wordSessionSave" {
                    reply(id, ["ok": false, "error": "The Word quit preparation expired.",
                               "submissionState": "not-submitted"], to: message)
                } else {
                    reply(id, ["ok": false, "cancelled": true], to: message)
                }
                return
            }
        }
        if action == "confirmDraftDiscard" {
            let alert = NSAlert()
            alert.messageText = language.usesEnglish ? "Discard the recovery draft?" : "丢弃这份恢复草稿？"
            alert.informativeText = language.usesEnglish ? "This removes only the local recovery copy. Your Word document and current editor are unchanged." : "仅删除本机的这份恢复副本，不修改 Word 文档或当前编辑内容。"
            alert.addButton(withTitle: language.usesEnglish ? "Keep draft" : "保留草稿")
            alert.addButton(withTitle: language.usesEnglish ? "Discard" : "丢弃")
            reply(id, ["ok": true, "data": ["discard": alert.runModal() == .alertSecondButtonReturn]]); return
        }
        if action == "documentToolsResult" {
            documentToolKind = payload["kind"] as? String ?? "audit"
            documentToolResult = payload["result"] as? [String: Any] ?? [:]
            showDocumentTools = true
            reply(id, ["ok": true, "data": [:]]); return
        }
        if action == "state" {
            if updateWordSessionState(payload) { returnToWord(hideEditor: payload["wordSessionNavigating"] as? Bool != true) }
            reply(id, ["ok": true, "data": [:]]); return
        }
        if action == "wordSessionWillSave" {
            // The native owner completes in the background. Keep the editor
            // visible until acknowledgement, then return to Word once.
            reply(id, ["ok": true, "data": [:]]); return
        }
        if action == "confirmWordNumberingMigration" {
            showEditorWindow()
            let alert = NSAlert()
            alert.messageText = t("转换整篇文档的旧编号？")
            alert.informativeText = t("要写入本次编号修改，Word 会先将本文档的旧 Equation Lab 编号转换为共享 MathType 编号。现有引用仍指向原公式。")
            alert.addButton(withTitle: t("保留编号草稿"))
            alert.addButton(withTitle: t("转换并更新"))
            reply(id, ["ok": true, "data": ["confirmed": alert.runModal() == .alertSecondButtonReturn]]); return
        }
        if action == "confirmWordInsertionLayout" {
            let labels = ["numberFormat": t("编号格式"), "chapter": t("章"), "section": t("节")]
            let fields = (payload["fields"] as? [String] ?? []).compactMap { labels[$0] }
            guard !fields.isEmpty else {
                reply(id, ["ok": true, "data": ["confirmed": false]]); return
            }
            showEditorWindow()
            let alert = NSAlert()
            let english = language.usesEnglish
            alert.messageText = english ? "Use the Word layout for insertion?" : "使用 Word 布局继续插入？"
            let explanation = english
                ? "The target Word layout will replace these settings you edited in your draft."
                : "目标 Word 布局将替换你在草稿中修改过的以下设置。"
            alert.informativeText = explanation + "\n\n" + fields.joined(separator: english ? ", " : "、")
            let cancel = alert.addButton(withTitle: english ? "Cancel (keep draft)" : "取消（保留当前草稿）")
            cancel.keyEquivalent = "\u{1b}"
            alert.addButton(withTitle: english ? "Continue (use Word layout)" : "继续插入（使用 Word 布局）")
            reply(id, ["ok": true, "data": ["confirmed": alert.runModal() == .alertSecondButtonReturn]]); return
        }
        if action == "confirmWordSessionSwitch" {
            showEditorWindow()
            let alert = NSAlert()
            let closing = payload["closing"] as? Bool == true
            let browsing = payload["browsing"] as? Bool == true
            let switchingDocument = payload["document"] as? Bool == true
            let newFormula = payload["newFormula"] as? Bool == true
            let fileCopy = payload["fileCopy"] as? Bool == true
            let characterMode = payload["characterMode"] as? Bool == true
            alert.messageText = t(closing ? "当前公式尚不能保存" : "当前公式还有未保存的修改")
            if characterMode {
                alert.informativeText = t("保留结构模式只修改原公式的字符。你可以继续编辑，或放弃结构修改并切换模式。")
            } else if fileCopy {
                alert.informativeText = t("继续编辑当前公式，或放弃草稿并打开所选文件。")
            } else {
                alert.informativeText = t(closing ? "可以继续保留当前编辑，或结束本次编辑并返回 Word。保存失败时，请检查 Word 中的公式。" : newFormula ? "继续编辑当前公式，或放弃草稿并新建公式。" : switchingDocument ? "继续编辑当前公式，或放弃草稿并切换到所选 Word 文档。" : browsing ? "继续编辑当前公式，或放弃草稿并打开选中的公式。" : "继续编辑当前公式，或放弃这些修改并打开刚才双击的公式。")
            }
            alert.addButton(withTitle: t("继续编辑当前公式"))
            alert.addButton(withTitle: t(characterMode ? "放弃结构修改并切换" : closing ? "放弃修改并返回 Word" : newFormula ? "放弃修改并新建" : "放弃修改并打开"))
            let answer: NSApplication.ModalResponse
            answer = alert.runModal()
            reply(id, ["ok": true, "data": ["discard": answer == .alertSecondButtonReturn]]); return
        }
        if action == "open" {
            let panel = NSOpenPanel(); panel.allowedContentTypes = [UTType(filenameExtension: "docx")!]; panel.allowsMultipleSelection = false
            panel.message = t("打开含旧 MathType 公式的 .docx 文档，原文件会保留。")
            runAfterFileSelection(panel, id: id, action: "inspect", payload: payload, pathKey: "path")
            return
        }
        if action == "preferencesImport" {
            let panel = NSOpenPanel(); panel.allowedContentTypes = [UTType(filenameExtension: "eqp") ?? .plainText]; panel.allowsMultipleSelection = false
            runAfterFileSelection(panel, id: id, action: action, payload: payload, pathKey: "path")
            return
        }
        if action == "chooseDocumentToolSource" {
            let panel = NSOpenPanel()
            panel.allowedContentTypes = [UTType(filenameExtension: "docx")!]
            panel.allowsMultipleSelection = false
            panel.message = language.usesEnglish
                ? "Save the document in Word, then select the saved .docx as the source for the copy."
                : "请先在 Word 保存，再选择用于生成副本的 .docx 文件。"
            if let name = payload["name"] as? String { panel.nameFieldStringValue = name }
            selectFile(panel, id: id) { bridge, url in
                bridge.reply(id, ["ok": true, "data": ["path": url.path, "name": url.lastPathComponent]])
            }
            return
        }
        if action == "preferencesExport" || action == "exportGraphic" {
            let ext = action == "preferencesExport" ? "eqp" : payload["format"] as? String ?? "svg"
            guard ["eqp", "svg", "png", "pdf"].contains(ext) else { reply(id, ["ok": false, "error": "未知格式"]); return }
            let panel = NSSavePanel(); panel.allowedContentTypes = [UTType(filenameExtension: ext) ?? .data]; panel.nameFieldStringValue = "Equation Lab.\(ext)"
            runAfterFileSelection(panel, id: id, action: action, payload: payload, pathKey: "output")
            return
        }
        if action == "export" || action == "edit" || action == "arrange" || action == "documentTypographyApply" || action == "documentNumberingApply" {
            let panel = NSSavePanel(); panel.allowedContentTypes = [UTType(filenameExtension: "docx")!]
            panel.nameFieldStringValue = language.usesEnglish ? (action == "export" ? "MathType equation.docx" : action == "arrange" ? "Equations arranged-copy.docx" : "Equations edited-copy.docx") : (action == "export" ? "MathType原生公式.docx" : action == "arrange" ? "公式已编排-副本.docx" : "公式已编辑-副本.docx")
            panel.message = t("保存含原生 MathType 对象的 Word 文档")
            runAfterFileSelection(panel, id: id, action: action, payload: payload, pathKey: "output")
            return
        }
        if action == "copyLatex" {
            NSPasteboard.general.clearContents(); NSPasteboard.general.setString(payload["latex"] as? String ?? "", forType: .string)
            reply(id, ["ok": true, "data": ["copied": true]]); return
        }
        if action == "readLatexPasteboard" {
            guard message.webView === webView, message.frameInfo.isMainFrame,
                  message.frameInfo.request.url?.isFileURL == true else {
                reply(id, ["ok": false, "error": "Clipboard request is not from the editor."], to: message)
                return
            }
            reply(id, ["ok": true, "data": LaTeXPasteboard.snapshot(NSPasteboard.general).payload], to: message)
            return
        }
        if action == "copyPNG" {
            run(id, action: "preview", payload: payload, copyPNG: true); return
        }
        run(id, action: action, payload: payload)
    }
    private func selectFile(_ panel: NSSavePanel, id: String, completion: @escaping (DesktopBridge, URL) -> Void) {
        guard !filePanelPending else {
            reply(id, ["ok": false, "cancelled": true])
            return
        }
        filePanelPending = true
        // Leave the WebKit callback before AppKit lays out the remote file view.
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            let finish: (NSApplication.ModalResponse) -> Void = { [weak self] response in
                guard let self else { return }
                self.filePanelPending = false
                guard response == .OK, let url = panel.url else {
                    self.reply(id, ["ok": false, "cancelled": true])
                    return
                }
                completion(self, url)
            }
            if let window = self.editorWindow, window.isVisible, window.attachedSheet == nil {
                panel.beginSheetModal(for: window, completionHandler: finish)
            } else {
                panel.begin(completionHandler: finish)
            }
        }
    }
    private func runAfterFileSelection(_ panel: NSSavePanel, id: String, action: String, payload: [String: Any], pathKey: String) {
        selectFile(panel, id: id) { bridge, url in
            var selectedPayload = payload
            selectedPayload[pathKey] = url.path
            bridge.run(id, action: action, payload: selectedPayload)
        }
    }
    private func run(_ id: String, action: String, payload: [String: Any], copyPNG: Bool = false) {
        guard let root = Bundle.main.resourceURL?.appendingPathComponent("engine"),
              let node = bundledNodeURL() else { reply(id, ["ok": false, "error": "找不到本地公式引擎"]); return }
        let operationStarted = CFAbsoluteTimeGetCurrent()
        engine.request(id: id, action: action, payload: payload, node: node, root: root) { [weak self] result in
            DispatchQueue.main.async {
                if ["wordSessionInsert", "wordSessionSave", "wordSessionStatus", "wordSessionCancel"].contains(action), result["ok"] as? Bool == true {
                    let data = result["data"] as? [String: Any] ?? [:]
                    let receipt = data["state"] as? String ?? (action == "wordSessionCancel" ? "cancelled" : "queued")
                    self?.recordWordConnectionOperation(kind: action == "wordSessionInsert" ? "insert" : action == "wordSessionCancel" ? "cancel" : "save", stage: action == "wordSessionStatus" ? "word-confirmation" : "save-request", state: receipt, elapsedMs: (CFAbsoluteTimeGetCurrent() - operationStarted) * 1000, receiptObserved: action == "wordSessionStatus")
                }
                if copyPNG, let data = result["data"] as? [String: Any], let png = data["png"] as? String, let bytes = Data(base64Encoded: png) {
                    NSPasteboard.general.clearContents(); NSPasteboard.general.setData(bytes, forType: .png)
                    self?.reply(id, ["ok": true, "data": ["copied": true]])
                } else { self?.reply(id, result) }
            }
        }
    }
    func stopEngine() { engine.stop() }
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if navigationAction.request.url?.isFileURL == true { decisionHandler(.allow) } else { decisionHandler(.cancel) }
    }
}

