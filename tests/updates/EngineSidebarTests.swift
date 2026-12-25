import AppKit
import XCTest
@testable import EquationLab

final class EngineSidebarTests: XCTestCase {
    private func worker(in directory: URL, name: String, script: String) throws -> URL {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let executable = directory.appendingPathComponent(name)
        try ("#!/bin/sh\n" + script + "\n").write(to: executable, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: executable.path)
        return executable
    }

    func testBlockedStdinDoesNotDelayTimeoutAndQueueIsBounded() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let node = try worker(in: folder, name: "stall", script: #"""
        IFS= read -r first || exit
        echo '{"id":"ready","ok":true}'
        exec /bin/sleep 2
        """#)
        let engine = EquationEngine()
        defer { engine.stop() }
        let ready = expectation(description: "worker has opened stdin")
        engine.request(id: "ready", action: "validate", payload: [:], node: node, root: folder) { result in
            XCTAssertEqual(result["ok"] as? Bool, true)
            ready.fulfill()
        }
        await fulfillment(of: [ready], timeout: 3)

        let settled = expectation(description: "each request completes once, including overflow")
        settled.assertForOverFulfill = true
        settled.expectedFulfillmentCount = EquationEngine.writeLimit + 1
        let large = String(repeating: "x", count: 512 * 1024)
        let start = DispatchTime.now()
        for index in 0...EquationEngine.writeLimit {
            engine.request(id: "save-\(index)", action: "wordSessionSave",
                           payload: ["latex": index == 0 ? large : "x"], node: node, root: folder,
                           timeoutInterval: 0.05) { result in
                let elapsed = DispatchTime.now().uptimeNanoseconds - start.uptimeNanoseconds
                XCTAssertLessThan(elapsed, 350_000_000)
                XCTAssertEqual(result["ok"] as? Bool, false)
                let reason = result["error"] as? String ?? ""
                if index == 0 {
                    XCTAssertEqual(result["submissionState"] as? String, "unconfirmed")
                    XCTAssertTrue(reason.contains("待核实"))
                } else {
                    XCTAssertEqual(result["submissionState"] as? String, "not-submitted")
                    XCTAssertTrue(reason.contains(index == EquationEngine.writeLimit ? "繁忙" : "超时"))
                }
                settled.fulfill()
            }
        }
        await fulfillment(of: [settled], timeout: 3)
    }

    func testRestartIgnoresStaleReplyAndTerminationWithReusedID() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let old = try worker(in: folder, name: "old", script: #"""
        trap '' TERM
        IFS= read -r line || exit
        echo '{"id":"ready","ok":true}'
        /bin/sleep 0.15
        echo '{"id":"reused","ok":true,"data":"old"}'
        """#)
        let new = try worker(in: folder, name: "new", script: #"""
        IFS= read -r line || exit
        /bin/sleep 0.3
        echo '{"id":"reused","ok":true,"data":"new"}'
        while IFS= read -r line; do :; done
        """#)
        let engine = EquationEngine()
        defer { engine.stop() }
        let done = expectation(description: "only the current worker can answer")
        done.assertForOverFulfill = true
        engine.request(id: "ready", action: "validate", payload: [:], node: old, root: folder) { _ in
            engine.stop()
            engine.request(id: "reused", action: "validate", payload: [:], node: new, root: folder) { result in
                XCTAssertEqual(result["data"] as? String, "new")
                done.fulfill()
            }
        }
        await fulfillment(of: [done], timeout: 4)
    }

    func testAtCapacityJoinsExistingKeysAndDropsOffscreenWork() async throws {
        let queue = DispatchQueue(label: "test.sidebar.capacity")
        queue.suspend()
        let cache = FormulaImageCache(decodeQueue: queue)
        let cancelled = UUID()
        let done = expectation(description: "all listeners resolve, including shared, cancelled and busy")
        done.assertForOverFulfill = true
        done.expectedFulfillmentCount = FormulaImageCache.maxPendingPrewarms + 2
        let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
        cache.requestThumbnail(png, key: "offscreen", listener: cancelled) { result in
            if case .cancelled = result {} else { XCTFail("Off-screen work must be cancelled") }
            done.fulfill()
        }
        for index in 1..<FormulaImageCache.maxPendingPrewarms {
            cache.requestThumbnail("bad", key: "image-\(index)", listener: UUID()) { result in
                if case .invalid = result {} else { XCTFail("Bad image must be reported once") }
                done.fulfill()
            }
        }
        cache.requestThumbnail("bad", key: "image-1", listener: UUID()) { result in
            if case .invalid = result {} else { XCTFail("An existing request must still coalesce at capacity") }
            done.fulfill()
        }
        cache.requestThumbnail(png, key: "visible", listener: UUID()) { result in
            if case .busy = result {} else { XCTFail("The queue should be full") }
            done.fulfill()
        }
        let visible = Task { await cache.visibleThumbnail(for: png, key: "visible") }
        try? await Task.sleep(for: .milliseconds(80))
        cache.cancelThumbnail(key: "offscreen", listener: cancelled)
        queue.resume()
        await fulfillment(of: [done], timeout: 3)
        guard case .ready = await visible.value else { return XCTFail("A visible row must retry after backpressure") }
        XCTAssertNil(cache.cachedImage(for: png, cacheKey: "offscreen"))
        XCTAssertNotNil(cache.cachedImage(for: png, cacheKey: "visible"))
    }

    @MainActor
    func testSwitchingDocumentsWithEqualOMMLCountsKeepsNotice() throws {
        let bridge = DesktopBridge()
        try bridge.applyWorkbenchStatePayload([
            "wordDocumentIdentity": "first", "documentPath": "/first.docx",
            "wordDocumentReadState": "empty", "wordDocumentTotal": 0, "ommlCount": 3
        ])
        try bridge.applyWorkbenchStatePayload([
            "wordDocumentIdentity": "second", "documentPath": "/second.docx", "ommlCount": 3
        ])
        let snapshot = bridge.sidebarStore.snapshot
        XCTAssertEqual(snapshot.wordDocumentIdentity, "second")
        XCTAssertEqual(snapshot.ommlCount, 3)
        XCTAssertNotNil(SidebarFormulaPresentation.ommlNotice(snapshot))
    }

    @MainActor
    func testEmptyWordDocumentKeepsOMMLCountUntilAnotherDocumentOpens() throws {
        let bridge = DesktopBridge()
        try bridge.applyWorkbenchStatePayload(["wordDocumentTotal": 0, "wordDocumentReadState": "empty"])
        XCTAssertNil(SidebarFormulaPresentation.ommlNotice(bridge.sidebarStore.snapshot))
        try bridge.applyWorkbenchStatePayload(["ommlCount": 5])
        try bridge.applyWorkbenchStatePayload(["busy": true])
        var snapshot = bridge.sidebarStore.snapshot
        XCTAssertEqual(snapshot.ommlCount, 5)
        snapshot.language = .simplifiedChinese
        XCTAssertEqual(SidebarFormulaPresentation.ommlNotice(snapshot), "检测到 0 个 MathType 公式，另有 5 个 Word 原生 OMML 公式。")
        snapshot.language = .english
        XCTAssertTrue(SidebarFormulaPresentation.ommlNotice(snapshot)?.contains("5 native Word (OMML) equations") == true)
        snapshot.wordDocumentTotal = 1
        XCTAssertNil(SidebarFormulaPresentation.ommlNotice(snapshot))
        try bridge.applyWorkbenchStatePayload(["wordDocumentIdentity": "another"])
        XCTAssertEqual(bridge.sidebarStore.snapshot.ommlCount, 0)
    }
}
