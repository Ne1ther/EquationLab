import XCTest
@testable import EquationLab

@MainActor
final class PowerPointSessionTests: XCTestCase {
    private let pptTicket = String(repeating: "c", count: 64)
    private let wordTicket = String(repeating: "d", count: 64)

    func testPowerPointSessionTracksHostAndReturnsFocusToPowerPoint() {
        let bridge = DesktopBridge()
        XCTAssertEqual(bridge.activeNativeHost, "word")
        XCTAssertEqual(bridge.activeHostBundleIdentifier, "com.microsoft.Word")

        let opened = bridge.updateWordSessionState([
            "wordSession": true,
            "wordTicket": pptTicket,
            "wordSessionIsInsertion": true,
            "nativeHost": "powerpoint"
        ])
        XCTAssertFalse(opened)
        XCTAssertTrue(bridge.wordSessionActive)
        XCTAssertTrue(bridge.wordSessionIsInsertion)
        XCTAssertEqual(bridge.activeNativeHost, "powerpoint")
        XCTAssertEqual(bridge.activeHostBundleIdentifier, "com.microsoft.Powerpoint")

        let shouldReturn = bridge.updateWordSessionState([
            "wordSession": false,
            "wordSessionEnded": true,
            "endedWordTicket": pptTicket,
            "nativeHost": "powerpoint"
        ])
        XCTAssertTrue(shouldReturn)
        XCTAssertFalse(bridge.wordSessionActive)
        XCTAssertEqual(bridge.activeNativeHost, "word")
        XCTAssertEqual(bridge.returnHostBundleIdentifier, "com.microsoft.Powerpoint")
    }

    func testWordSessionStillTargetsWordHost() {
        let bridge = DesktopBridge()
        _ = bridge.updateWordSessionState([
            "wordSession": true,
            "wordTicket": wordTicket,
            "nativeHost": "word"
        ])
        XCTAssertEqual(bridge.activeHostBundleIdentifier, "com.microsoft.Word")
        let shouldReturn = bridge.updateWordSessionState([
            "wordSession": false,
            "wordSessionEnded": true,
            "endedWordTicket": wordTicket,
            "nativeHost": "word"
        ])
        XCTAssertTrue(shouldReturn)
        XCTAssertEqual(bridge.returnHostBundleIdentifier, "com.microsoft.Word")
    }

    func testPowerPointPluginStatusClassification() {
        let full = PowerPointPluginStatusClassifier.statusMessage(for: ["ok": true, "phase": "native-registered", "registryInstalled": true])
        XCTAssertTrue(full.status.contains("可插入新公式"))
        XCTAssertEqual(full.registryInstalled, true)

        let editOnly = PowerPointPluginStatusClassifier.statusMessage(for: ["ok": true, "phase": "native-registered-edit-only", "registryInstalled": false])
        XCTAssertTrue(editOnly.status.contains("EquationLab.reg"))
        XCTAssertEqual(editOnly.registryInstalled, false)

        let missingPpam = PowerPointPluginStatusClassifier.statusMessage(for: ["ok": false, "error": ["code": "ADDIN_NOT_COMPILED"]])
        XCTAssertTrue(missingPpam.status.contains(".ppam"))

        let running = PowerPointPluginStatusClassifier.statusMessage(for: ["ok": false, "error": ["code": "PPT_RUNNING"]])
        XCTAssertTrue(running.status.contains("退出 Microsoft PowerPoint"))

        let awaitingFull = PowerPointPluginStatusClassifier.statusMessage(for: ["ok": true, "phase": "awaiting-ppt-restart", "registryInstalled": true])
        XCTAssertTrue(awaitingFull.status.contains("完整安装"))
        XCTAssertEqual(awaitingFull.registryInstalled, true)

        let awaitingSkipped = PowerPointPluginStatusClassifier.statusMessage(for: ["ok": true, "phase": "awaiting-ppt-restart", "registryInstalled": false, "registrySkippedByUser": true])
        XCTAssertTrue(awaitingSkipped.status.contains("跳过管理员授权"))
        XCTAssertEqual(awaitingSkipped.registryInstalled, false)

        let removedClean = PowerPointPluginStatusClassifier.statusMessage(for: ["ok": true, "phase": "removed", "registryInstalled": false])
        XCTAssertTrue(removedClean.status.contains("系统注册表已移除"))
        XCTAssertEqual(removedClean.registryInstalled, false)

        let removedPartial = PowerPointPluginStatusClassifier.statusMessage(for: ["ok": true, "phase": "removed", "registryInstalled": true])
        XCTAssertTrue(removedPartial.status.contains("EquationLab.reg 尚未删除"))
        XCTAssertEqual(removedPartial.registryInstalled, true)
    }

    func testPrivilegedRegistryInstallerShellQuotingAndCancellationDetection() throws {
        let cmd = try PowerPointPrivilegedRegistryInstaller.buildInstallCommand(
            nodePath: "/Applications/Equation Lab.app/Contents/Resources/runtime/bin/node",
            installerPath: "/Applications/Equation Lab.app/Contents/Resources/installer/ppt-native-installer/installer.mjs",
            artifactDirectory: "/Applications/Equation's Lab.app/Contents/Resources/native-ppt-artifacts"
        )
        XCTAssertTrue(cmd.contains("'/Applications/Equation Lab.app/Contents/Resources/runtime/bin/node'"))
        XCTAssertTrue(cmd.contains("--install-registry"))
        XCTAssertTrue(cmd.contains("'\\''"))

        let removeCmd = try PowerPointPrivilegedRegistryInstaller.buildRemoveCommand(
            nodePath: "/Applications/Equation Lab.app/Contents/Resources/runtime/bin/node",
            installerPath: "/Applications/Equation Lab.app/Contents/Resources/installer/ppt-native-installer/installer.mjs"
        )
        XCTAssertTrue(removeCmd.contains("--remove-registry"))

        let script = PowerPointPrivilegedRegistryInstaller.appleScriptSource(for: cmd)
        XCTAssertTrue(script.hasPrefix("do shell script \""))
        XCTAssertTrue(script.contains("with administrator privileges"))

        XCTAssertThrowsError(try PowerPointPrivilegedRegistryInstaller.buildInstallCommand(
            nodePath: "relative/node",
            installerPath: "/tmp/installer.mjs",
            artifactDirectory: "/tmp/artifacts"
        ))
        XCTAssertThrowsError(try PowerPointPrivilegedRegistryInstaller.buildInstallCommand(
            nodePath: "/tmp/node\nrm -rf /",
            installerPath: "/tmp/installer.mjs",
            artifactDirectory: "/tmp/artifacts"
        ))

        XCTAssertTrue(PowerPointPrivilegedRegistryInstaller.isUserCancelledAppleScriptError("execution error: User canceled. (-128)"))
        XCTAssertTrue(PowerPointPrivilegedRegistryInstaller.isUserCancelledAppleScriptError("用户已取消。(-128)"))
        XCTAssertFalse(PowerPointPrivilegedRegistryInstaller.isUserCancelledAppleScriptError("permission denied"))
    }

    func testPowerPointVerifyIsExcludedWhileInstallationIsRunning() {
        let bridge = DesktopBridge()
        bridge.installationRunning = true
        bridge.verifyPowerPointPlugin(showResult: false)
        // P1-8: verifyPowerPointPlugin excludes installationRunning so background checks never race install/uninstall.
        XCTAssertTrue(bridge.installationRunning)
        XCTAssertEqual(bridge.powerPointPluginChecking, false)
        XCTAssertNil(bridge.lastPowerPointPluginVerification)
        XCTAssertEqual(bridge.pendingPowerPointVerify?.generation, bridge.powerPointHostProbeGeneration)
    }

    func testHostRestartDuringBusyPluginVerifyQueuesAndReplaysLatestGeneration() {
        // 1. PowerPoint: old check in flight -> two restarts advance generation -> old check finishes -> automatically runs ONCE for latest generation.
        let bridge = DesktopBridge()
        var pptRuns: [UInt64] = []
        bridge.powerPointPluginVerifyOverride = { _ in
            bridge.powerPointPluginChecking = true
            pptRuns.append(bridge.powerPointHostProbeGeneration)
        }

        bridge.verifyPowerPointPlugin(showResult: false)
        XCTAssertEqual(pptRuns.count, 1)
        let firstPptGen = pptRuns[0]
        XCTAssertTrue(bridge.powerPointPluginChecking)

        // First restart while old check is in flight.
        let restartGen1 = bridge.invalidatePowerPointHostProbes()
        bridge.lastPowerPointPluginVerification = nil
        bridge.verifyPowerPointPlugin(showResult: false)
        XCTAssertEqual(pptRuns.count, 1, "busy flag must prevent concurrent verification")
        XCTAssertEqual(bridge.pendingPowerPointVerify?.generation, restartGen1)

        // Second rapid restart supersedes pending generation before old check returns.
        let restartGen2 = bridge.invalidatePowerPointHostProbes()
        bridge.lastPowerPointPluginVerification = nil
        bridge.verifyPowerPointPlugin(showResult: false)
        XCTAssertEqual(pptRuns.count, 1)
        XCTAssertEqual(bridge.pendingPowerPointVerify?.generation, restartGen2)

        // Old check completes -> stale write is dropped AND latest generation replays automatically once.
        var appliedStalePpt = false
        bridge.completePowerPointPluginVerification(capturedGeneration: firstPptGen, readOnlyVerify: true) {
            appliedStalePpt = true
        }
        XCTAssertFalse(appliedStalePpt, "stale generation completion must not overwrite newer state")
        XCTAssertEqual(pptRuns.count, 2, "releasing busy flag must automatically replay the latest pending generation once")
        XCTAssertNil(bridge.pendingPowerPointVerify)
        XCTAssertTrue(bridge.powerPointPluginChecking)

        let latestPptGen = pptRuns[1]
        var appliedLatestPpt = false
        bridge.completePowerPointPluginVerification(capturedGeneration: latestPptGen, readOnlyVerify: true) {
            appliedLatestPpt = true
        }
        XCTAssertTrue(appliedLatestPpt)
        XCTAssertFalse(bridge.powerPointPluginChecking)
        XCTAssertEqual(pptRuns.count, 2, "must not re-trigger after latest generation finishes")

        // 2. Word: old verify in flight (installationRunning == true) -> Word AND PowerPoint restart -> releasing busy flag replays both latest checks cleanly.
        var wordRuns: [UInt64] = []
        bridge.wordPluginVerifyOverride = { _ in
            bridge.installationRunning = true
            wordRuns.append(bridge.wordHostProbeGeneration)
        }

        bridge.verifyWordPlugin(showResult: false)
        XCTAssertEqual(wordRuns.count, 1)
        let firstWordGen = wordRuns[0]
        XCTAssertTrue(bridge.installationRunning)

        // Both hosts restart while Word verify holds installationRunning.
        let wordRestartGen = bridge.invalidateWordHostProbes()
        bridge.lastWordPluginVerification = nil
        bridge.verifyWordPlugin(showResult: false)
        let pptRestartGen = bridge.invalidatePowerPointHostProbes()
        bridge.lastPowerPointPluginVerification = nil
        bridge.verifyPowerPointPlugin(showResult: false)
        XCTAssertEqual(wordRuns.count, 1)
        XCTAssertEqual(pptRuns.count, 2)
        XCTAssertEqual(bridge.pendingWordVerify?.generation, wordRestartGen)
        XCTAssertEqual(bridge.pendingPowerPointVerify?.generation, pptRestartGen)

        var appliedStaleWord = false
        bridge.completeWordPluginVerification(capturedGeneration: firstWordGen, isReadOnlyVerify: true) {
            appliedStaleWord = true
        }
        XCTAssertFalse(appliedStaleWord)
        // Both queued checks ran without losing either host's restart generation!
        XCTAssertEqual(pptRuns.count, 3)
        XCTAssertEqual(wordRuns.count, 2)

        var appliedLatestWord = false
        bridge.completeWordPluginVerification(capturedGeneration: wordRuns[1], isReadOnlyVerify: true) {
            appliedLatestWord = true
        }
        XCTAssertTrue(appliedLatestWord)
        var appliedFinalPpt = false
        bridge.completePowerPointPluginVerification(capturedGeneration: pptRuns[2], readOnlyVerify: true) {
            appliedFinalPpt = true
        }
        XCTAssertTrue(appliedFinalPpt)
        XCTAssertFalse(bridge.installationRunning)
        XCTAssertFalse(bridge.powerPointPluginChecking)
        XCTAssertEqual(wordRuns.count, 2)
        XCTAssertEqual(pptRuns.count, 3)
    }

    func testHostProbeGenerationsDropStaleOutOfOrderAsyncCompletions() {
        let bridge = DesktopBridge()

        // Word host probe generation drops stale async completion after manual pick / invalidation.
        let wordOldStarted = expectation(description: "word old probe started")
        let wordReleaseOld = DispatchSemaphore(value: 0)
        var oldWordCompletionCalled = false
        bridge.refreshWordApplicationAsync(
            detect: { _, _ in
                wordOldStarted.fulfill()
                wordReleaseOld.wait()
                return WordHostInstallation(applicationURL: URL(fileURLWithPath: "/Applications/OldWord.app"), version: "16.0")
            },
            completion: { _ in oldWordCompletionCalled = true }
        )
        wait(for: [wordOldStarted], timeout: 2.0)

        // Newer manual selection / sync invalidates the old generation and sets newer host state.
        let newerWordGen = bridge.invalidateWordHostProbes()
        XCTAssertTrue(bridge.applyWordHostInstallation(
            WordHostInstallation(applicationURL: URL(fileURLWithPath: "/Applications/NewWord.app"), version: "16.95"),
            expectedGeneration: newerWordGen
        ))
        wordReleaseOld.signal()

        let wordDrain = expectation(description: "word main queue drained")
        DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + 0.08) {
            DispatchQueue.main.async { wordDrain.fulfill() }
        }
        wait(for: [wordDrain], timeout: 2.0)
        XCTAssertFalse(oldWordCompletionCalled)
        XCTAssertEqual(bridge.wordApplicationPath, "/Applications/NewWord.app")
        XCTAssertEqual(bridge.wordApplicationVersion, "16.95")

        // PowerPoint host probe generation drops stale async completion after invalidation.
        let pptOldStarted = expectation(description: "ppt old probe started")
        let pptReleaseOld = DispatchSemaphore(value: 0)
        var oldPptCompletionCalled = false
        bridge.refreshPowerPointApplicationAsync(
            detect: { _, _ in
                pptOldStarted.fulfill()
                pptReleaseOld.wait()
                return (PowerPointHostInstallation(applicationURL: URL(fileURLWithPath: "/Applications/OldPPT.app"), version: "16.0"), false)
            },
            completion: { _ in oldPptCompletionCalled = true }
        )
        wait(for: [pptOldStarted], timeout: 2.0)

        let newerPptGen = bridge.invalidatePowerPointHostProbes()
        XCTAssertTrue(bridge.applyPowerPointHostInstallation(
            PowerPointHostInstallation(applicationURL: URL(fileURLWithPath: "/Applications/NewPPT.app"), version: "16.95"),
            registryInstalled: true,
            expectedGeneration: newerPptGen
        ))
        pptReleaseOld.signal()

        let pptDrain = expectation(description: "ppt main queue drained")
        DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + 0.08) {
            DispatchQueue.main.async { pptDrain.fulfill() }
        }
        wait(for: [pptDrain], timeout: 2.0)
        XCTAssertFalse(oldPptCompletionCalled)
        XCTAssertEqual(bridge.powerPointApplicationPath, "/Applications/NewPPT.app")
        XCTAssertEqual(bridge.powerPointApplicationVersion, "16.95")
        XCTAssertTrue(bridge.powerPointRegistryInstalled)
    }

    func testEffectiveOfficeHostAutoDetectionAndDualHostStatus() throws {
        let bridge = DesktopBridge()
        bridge.isWordRunning = false
        bridge.isPowerPointRunning = false
        bridge.state.wordWorkspaceConnected = false
        bridge.state.openWordDocuments = []
        bridge.state.activeHost = "standalone"

        // 5. Default fallback when idle is Word.
        XCTAssertEqual(bridge.effectiveOfficeHost, .word)

        // 4. Only PowerPoint running -> PowerPoint.
        bridge.isPowerPointRunning = true
        XCTAssertEqual(bridge.effectiveOfficeHost, .powerpoint)

        // Both running -> Word default unless PowerPoint active.
        bridge.isWordRunning = true
        XCTAssertEqual(bridge.effectiveOfficeHost, .word)

        // 3. Open Word documents keep Word primary even if PowerPoint is also running.
        bridge.isWordRunning = false
        bridge.state.wordWorkspaceConnected = true
        XCTAssertEqual(bridge.effectiveOfficeHost, .word)

        // 2. state.activeHost == "powerpoint" overrides Word workspace connection.
        var next = bridge.state
        try next.apply(["activeHost": "powerpoint"])
        bridge.state = next
        XCTAssertEqual(bridge.state.activeHost, "powerpoint")
        XCTAssertEqual(bridge.effectiveOfficeHost, .powerpoint)

        // 1. Active session overrides everything.
        _ = bridge.updateWordSessionState([
            "wordSession": true,
            "wordTicket": wordTicket,
            "nativeHost": "word"
        ])
        XCTAssertEqual(bridge.effectiveOfficeHost, .word)

        _ = bridge.updateWordSessionState([
            "wordSession": true,
            "wordTicket": pptTicket,
            "nativeHost": "powerpoint"
        ])
        XCTAssertEqual(bridge.effectiveOfficeHost, .powerpoint)

        // Dual-host connection dot states.
        bridge.wordPluginConnected = false
        bridge.state.wordWorkspaceConnected = false
        bridge.wordPluginPhase = ""
        bridge.wordPluginNeedsUpdate = false
        bridge.wordPluginSetupPending = false
        bridge.wordOfficeAccessRequired = false
        XCTAssertEqual(bridge.wordConnectionStatus, .idle)

        bridge.wordPluginPhase = "awaiting-word-restart"
        XCTAssertEqual(bridge.wordConnectionStatus, .partial)

        bridge.wordPluginConnected = true
        bridge.wordPluginPhase = "native-registered"
        XCTAssertEqual(bridge.wordConnectionStatus, .connected)

        bridge.powerPointPluginPhase = "native-registered-edit-only"
        bridge.powerPointPluginConnected = true
        bridge.powerPointRegistryInstalled = false
        XCTAssertEqual(bridge.powerPointConnectionStatus, .partial)

        bridge.powerPointPluginPhase = "native-registered"
        bridge.powerPointRegistryInstalled = true
        XCTAssertEqual(bridge.powerPointConnectionStatus, .connected)
    }

    func testPowerPointSidebarLabelingNeverUsesWordFallbackOrUntitled() throws {
        let item = try JSONDecoder().decode(SidebarFormula.self, from: Data(#"{"id":0,"latex":"E=mc^2","numberStatus":"snapshot"}"#.utf8))
        let labeledItem = try JSONDecoder().decode(SidebarFormula.self, from: Data(#"{"id":1,"latex":"a^2+b^2","numberText":"幻灯片 3"}"#.utf8))
        let zh = InterfaceLanguage.simplifiedChinese
        let en = InterfaceLanguage.english

        // Document title preserves real presentation name, falls back cleanly when absent or "未命名".
        XCTAssertEqual(SidebarFormulaPresentation.documentTitle(documentName: "deck.pptx", isPowerPoint: true, english: false), "deck.pptx")
        XCTAssertEqual(SidebarFormulaPresentation.documentTitle(documentName: "未命名", isPowerPoint: true, english: false), "PowerPoint 演示文稿")
        XCTAssertEqual(SidebarFormulaPresentation.documentTitle(documentName: "", isPowerPoint: true, english: true), "PowerPoint Presentation")
        XCTAssertEqual(SidebarFormulaPresentation.documentTitle(documentName: "Paper.docx", isPowerPoint: false, english: false), "Paper.docx")

        // PowerPoint rows never show Word's "无已读编号" / "No saved number".
        let pptZh = SidebarFormulaPresentation.rowBadgeText(for: item, isPowerPoint: true, localize: zh.text, english: false)
        XCTAssertEqual(pptZh, "PowerPoint 公式")
        XCTAssertFalse(pptZh.contains("无已读编号"))

        let pptEn = SidebarFormulaPresentation.rowBadgeText(for: item, isPowerPoint: true, localize: en.text, english: true)
        XCTAssertEqual(pptEn, "PowerPoint equation")
        XCTAssertFalse(pptEn.contains("No saved number"))

        // Explicit slide label is preserved when provided.
        XCTAssertEqual(SidebarFormulaPresentation.rowBadgeText(for: labeledItem, isPowerPoint: true, localize: zh.text, english: false), "幻灯片 3")

        // Word rows retain existing fallback behavior.
        XCTAssertEqual(SidebarFormulaPresentation.rowBadgeText(for: item, isPowerPoint: false, localize: zh.text, english: false), "无已读编号")
        XCTAssertEqual(SidebarFormulaPresentation.rowBadgeText(for: item, isPowerPoint: false, localize: en.text, english: true), "No saved number")
    }

    func testWordWorkspacePollingIsIsolatedDuringActivePowerPointSession() {
        let bridge = DesktopBridge()
        // Outside PowerPoint session, foreground editor syncs Word workspace.
        XCTAssertEqual(bridge.wordWorkspaceSyncOperation(editorIsFrontmost: true), "nativeSyncWordWorkspace")
        XCTAssertEqual(bridge.wordWorkspaceSyncOperation(editorIsFrontmost: false), "nativeRefreshWordDocumentList")

        // During an active PowerPoint session, foreground editor must only passively refresh Word list.
        _ = bridge.updateWordSessionState([
            "wordSession": true,
            "wordTicket": pptTicket,
            "nativeHost": "powerpoint"
        ])
        XCTAssertEqual(bridge.wordWorkspaceSyncOperation(editorIsFrontmost: true), "nativeRefreshWordDocumentList")
        XCTAssertEqual(bridge.wordWorkspaceSyncOperation(editorIsFrontmost: false), "nativeRefreshWordDocumentList")

        // Ending the PowerPoint session restores normal foreground Word sync.
        _ = bridge.updateWordSessionState([
            "wordSession": false,
            "wordSessionEnded": true,
            "endedWordTicket": pptTicket,
            "nativeHost": "powerpoint"
        ])
        XCTAssertEqual(bridge.wordWorkspaceSyncOperation(editorIsFrontmost: true), "nativeSyncWordWorkspace")
    }

    func testPowerPointSlideBadgesAndDualHostWorkspaceState() throws {
        let singleSlideItem = try JSONDecoder().decode(
            SidebarFormula.self,
            from: Data(#"{"id":0,"latex":"E=mc^2","slideIndex":1,"slideOrdinal":1,"slideEquationCount":1}"#.utf8)
        )
        let multiSlideItem = try JSONDecoder().decode(
            SidebarFormula.self,
            from: Data(#"{"id":1,"latex":"a+b","slideIndex":2,"slideOrdinal":2,"slideEquationCount":3}"#.utf8)
        )
        let zh = InterfaceLanguage.simplifiedChinese
        let en = InterfaceLanguage.english

        XCTAssertEqual(SidebarFormulaPresentation.rowBadgeText(for: singleSlideItem, isPowerPoint: true, localize: zh.text, english: false), "幻灯片 1")
        XCTAssertEqual(SidebarFormulaPresentation.rowBadgeText(for: singleSlideItem, isPowerPoint: true, localize: en.text, english: true), "Slide 1")
        XCTAssertEqual(SidebarFormulaPresentation.rowBadgeText(for: multiSlideItem, isPowerPoint: true, localize: zh.text, english: false), "幻灯片 2 · #2")
        XCTAssertEqual(SidebarFormulaPresentation.rowBadgeText(for: multiSlideItem, isPowerPoint: true, localize: en.text, english: true), "Slide 2 · #2")
        XCTAssertTrue(multiSlideItem.matchesSearch("Slide 2"))
        XCTAssertTrue(multiSlideItem.matchesSearch("幻灯片 2"))

        let bridge = DesktopBridge()
        var next = bridge.state
        try next.apply([
            "openPowerPointPresentations": [
                ["identity": "ppt:/tmp/test.pptx", "name": "test.pptx", "readOnly": false, "slideCount": 5]
            ],
            "powerPointWorkspaceConnected": true,
            "powerPointDocumentIdentity": "ppt:/tmp/test.pptx"
        ])
        bridge.state = next

        XCTAssertTrue(bridge.state.powerPointWorkspaceConnected)
        XCTAssertEqual(bridge.state.openPowerPointPresentations.count, 1)
        XCTAssertEqual(bridge.state.openPowerPointPresentations[0].name, "test.pptx")
        XCTAssertEqual(bridge.state.openPowerPointPresentations[0].slideCount, 5)
        XCTAssertEqual(bridge.state.powerPointDocumentIdentity, "ppt:/tmp/test.pptx")
        XCTAssertEqual(bridge.effectiveOfficeHost, .powerpoint)
        XCTAssertTrue(bridge.shouldPollWordWorkspace(wordRunning: false, powerPointRunning: false))
    }

    func testOfficeHostStackStateEquatabilityAndAdaptivePollingIntervals() {
        let bridge = DesktopBridge()
        bridge.language = .simplifiedChinese
        bridge.wordPluginConnected = true
        bridge.wordPluginNeedsUpdate = false
        bridge.powerPointPluginPhase = "native-registered-edit-only"
        bridge.powerPointPluginConnected = true
        bridge.powerPointRegistryInstalled = false

        let state1 = bridge.officeHostStackState
        XCTAssertEqual(state1.wordStatus, .connected)
        XCTAssertEqual(state1.powerPointStatus, .partial)
        XCTAssertTrue(state1.powerPointTooltip.contains("EquationLab.reg"))
        XCTAssertEqual(state1.combinedTooltip, "Word 已连接 · PowerPoint 仅编辑模式（点击管理 Office 插件）")
        XCTAssertEqual(OfficeHostStackControl.controlWidth, 56)
        XCTAssertEqual(OfficeHostStackControl.controlHeight, 26)

        // Unrelated editor mutations must not change OfficeHostStackState (Equatable short-circuit).
        bridge.state.latex = "\\int_0^1 x^2 dx"
        bridge.state.statusTitle = "检查通过"
        XCTAssertEqual(bridge.officeHostStackState, state1)

        // Switching language updates tooltip cleanly.
        bridge.language = .english
        let stateEn = bridge.officeHostStackState
        XCTAssertNotEqual(stateEn, state1)
        XCTAssertTrue(stateEn.powerPointTooltip.contains("EquationLab.reg"))
        XCTAssertEqual(stateEn.combinedTooltip, "Word connected · PowerPoint edit-only (Click to manage Office plugins)")

        // Adaptive polling intervals: 2s frontmost, 4s visible background, nil when hidden or miniaturized.
        XCTAssertEqual(bridge.workspacePollInterval(editorIsFrontmost: true, windowVisible: true, windowMiniaturized: false), 2.0)
        XCTAssertEqual(bridge.workspacePollInterval(editorIsFrontmost: false, windowVisible: true, windowMiniaturized: false), 4.0)
        XCTAssertNil(bridge.workspacePollInterval(editorIsFrontmost: true, windowVisible: false, windowMiniaturized: false))
        XCTAssertNil(bridge.workspacePollInterval(editorIsFrontmost: false, windowVisible: true, windowMiniaturized: true))
    }

    func testHostAsyncRefreshPreservesExplicitVerificationGenerationAndCompletesVerify() {
        let bridge = DesktopBridge()

        let wordGen = bridge.invalidateWordHostProbes()
        let wordDone = expectation(description: "word refresh preserves explicit generation")
        var wordFound = false
        bridge.refreshWordApplicationAsync(
            expectedGeneration: wordGen,
            detect: { _, _ in
                WordHostInstallation(applicationURL: URL(fileURLWithPath: "/Applications/Microsoft Word.app"), version: "16.95")
            },
            completion: { found in
                wordFound = found
                wordDone.fulfill()
            }
        )
        wait(for: [wordDone], timeout: 2.0)
        XCTAssertTrue(wordFound)
        XCTAssertEqual(bridge.wordHostProbeGeneration, wordGen, "refreshWordApplicationAsync must not self-invalidate verifyGeneration")
        XCTAssertEqual(bridge.wordApplicationPath, "/Applications/Microsoft Word.app")

        let pptGen = bridge.invalidatePowerPointHostProbes()
        let pptDone = expectation(description: "ppt refresh preserves explicit generation")
        var pptFound = false
        bridge.refreshPowerPointApplicationAsync(
            expectedGeneration: pptGen,
            detect: { _, _ in
                (PowerPointHostInstallation(applicationURL: URL(fileURLWithPath: "/Applications/Microsoft PowerPoint.app"), version: "16.95"), true)
            },
            completion: { found in
                pptFound = found
                pptDone.fulfill()
            }
        )
        wait(for: [pptDone], timeout: 2.0)
        XCTAssertTrue(pptFound)
        XCTAssertEqual(bridge.powerPointHostProbeGeneration, pptGen, "refreshPowerPointApplicationAsync must not self-invalidate verifyGeneration")
        XCTAssertEqual(bridge.powerPointApplicationPath, "/Applications/Microsoft PowerPoint.app")

        // Real verifyWordPlugin(showResult: true) must progress past refreshWordApplicationAsync instead of aborting silently.
        bridge.verifyWordPlugin(showResult: true)
        let wordVerifyProgressed = expectation(description: "verifyWordPlugin reaches verifier or missing-Word outcome")
        func pollWordVerify(_ attempts: Int) {
            if !bridge.installationMessage.isEmpty || !bridge.wordPluginDiagnosticInput.isEmpty {
                wordVerifyProgressed.fulfill()
            } else if attempts > 0 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { pollWordVerify(attempts - 1) }
            }
        }
        pollWordVerify(40)
        wait(for: [wordVerifyProgressed], timeout: 3.0)
        XCTAssertFalse(bridge.installationMessage.isEmpty)

        // Real verifyPowerPointPlugin(showResult: true) must also progress past refreshPowerPointApplicationAsync.
        bridge.installationMessage = ""
        bridge.verifyPowerPointPlugin(showResult: true)
        let pptVerifyProgressed = expectation(description: "verifyPowerPointPlugin reaches verifier or missing-PowerPoint outcome")
        func pollPptVerify(_ attempts: Int) {
            if !bridge.installationMessage.isEmpty {
                pptVerifyProgressed.fulfill()
            } else if attempts > 0 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { pollPptVerify(attempts - 1) }
            }
        }
        pollPptVerify(40)
        wait(for: [pptVerifyProgressed], timeout: 3.0)
        XCTAssertFalse(bridge.installationMessage.isEmpty)
    }

    func testPowerPointReadOnlyVerifyRequeuesWhenOverlappingInstallationRunning() {
        let bridge = DesktopBridge()
        let gen = bridge.invalidatePowerPointHostProbes()
        bridge.powerPointPluginChecking = true
        bridge.installationRunning = true
        var applied = false

        bridge.completePowerPointPluginVerification(capturedGeneration: gen, readOnlyVerify: true, showResult: true) {
            applied = true
        }

        XCTAssertFalse(applied)
        XCTAssertFalse(bridge.powerPointPluginChecking)
        XCTAssertEqual(bridge.pendingPowerPointVerify?.generation, gen)
        XCTAssertEqual(bridge.pendingPowerPointVerify?.showResult, true)
    }
}
