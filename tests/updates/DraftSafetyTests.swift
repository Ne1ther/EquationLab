import WebKit
import XCTest
@testable import EquationLab

@MainActor
final class DraftSafetyTests: XCTestCase {
    func testSilentByDefaultAndExplicitSettingWins() throws {
        let name = "equationlab.tests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        XCTAssertFalse(DesktopBridge.defaultDraftPromptsEnabled(from: defaults))
        defaults.set(true, forKey: DesktopBridge.draftPromptsEnabledDefaultsKey)
        XCTAssertTrue(DesktopBridge.defaultDraftPromptsEnabled(from: defaults))
    }

    func testStandaloneCloseRequiresStableBackupAndIgnoresDelayedReply() async throws {
        let bridge = DesktopBridge()
        let web = WKWebView(frame: .zero)
        bridge.webView = web
        // Use an isolated page and a controlled backup Promise. No app or
        // Office session is activated, and no real recovery slot is touched.
        _ = try await web.evaluateJavaScript("""
            window.workbenchAction = async () => true
            window.editorDraftKey = () => window.revision
            window.revision = 1
            window.calls = 0
            window.nativeFlushDraft = async () => { window.calls++; return false }; true
            """)
        bridge.webView(web, didFinish: nil)
        var replies: [Bool] = []
        func close(_ seconds: TimeInterval = 2) async -> Bool {
            await withCheckedContinuation { continuation in
                bridge.prepareWindowClose(seconds: seconds) { saved in
                    replies.append(saved)
                    continuation.resume(returning: saved)
                }
            }
        }
        let rejected = await close()
        XCTAssertFalse(rejected)
        _ = try await web.evaluateJavaScript("window.nativeFlushDraft = async () => { revision++; return true }; true")
        let changed = await close()
        XCTAssertFalse(changed)
        _ = try await web.evaluateJavaScript("window.nativeFlushDraft = () => new Promise(resolve => window.delayed = resolve); true")
        let timedOut = await close(0.15)
        XCTAssertFalse(timedOut)
        XCTAssertTrue(bridge.state.messageError)
        _ = try await web.evaluateJavaScript("window.delayed(true); window.nativeFlushDraft = async () => { calls++; return true }; true")
        let retried = await close()
        XCTAssertTrue(retried)
        let calls = try await web.evaluateJavaScript("window.calls")
        XCTAssertEqual(calls as? Int, 2)
        XCTAssertEqual(replies, [false, false, false, true])
    }
}
