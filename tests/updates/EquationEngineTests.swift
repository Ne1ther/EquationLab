import XCTest
@testable import EquationLab

final class EquationEngineTests: XCTestCase {
    func testTimeoutAndLocalErrorsLeaveSiblingRequestsAliveAndIgnoreLateReply() async throws {
        let scratch = FileManager.default.temporaryDirectory.appendingPathComponent("equationlab-timeout-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: scratch) }
        let launcher = scratch.appendingPathComponent("test-worker")
        // Wait for the timeout callback to send the third request before
        // replying to the first two. No clock assumptions about worker startup.
        let script = #"""
        #!/bin/sh
        echo start >> launches
        IFS= read -r first || exit
        IFS= read -r second || exit
        IFS= read -r third || exit
        echo '{"id":"slow","ok":true,"data":"late"}'
        echo '{"id":"sibling","ok":true}'
        echo '{"id":"release","ok":true}'
        IFS= read -r retry || exit
        echo '{"id":"slow","ok":true,"data":"retry"}'
        while IFS= read -r line; do :; done
        """#
        try script.write(to: launcher, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: launcher.path)
        let engine = EquationEngine()
        defer { engine.stop() }
        let done = expectation(description: "Six requests complete exactly once")
        done.expectedFulfillmentCount = 6
        done.assertForOverFulfill = true
        engine.request(id: "slow", action: "validate", payload: [:], node: launcher, root: scratch,
                       timeoutInterval: 0.075) { result in
            XCTAssertEqual(result["ok"] as? Bool, false)
            XCTAssertTrue((result["error"] as? String)?.contains("超时") == true)
            done.fulfill()
            engine.request(id: "slow", action: "validate", payload: [:], node: launcher, root: scratch) { duplicate in
                XCTAssertEqual(duplicate["ok"] as? Bool, false)
                done.fulfill()
            }
            engine.request(id: "release", action: "validate", payload: [:], node: launcher, root: scratch) { released in
                XCTAssertEqual(released["ok"] as? Bool, true)
                done.fulfill()
                engine.request(id: "slow", action: "validate", payload: [:], node: launcher, root: scratch) { retry in
                    XCTAssertEqual(retry["data"] as? String, "retry")
                    done.fulfill()
                }
            }
        }
        engine.request(id: "sibling", action: "validate", payload: [:], node: launcher, root: scratch) { result in
            XCTAssertEqual(result["ok"] as? Bool, true)
            done.fulfill()
        }
        engine.request(id: "oversize", action: "validate", payload: ["latex": String(repeating: "x", count: 5_000_001)],
                       node: launcher, root: scratch) { result in
            XCTAssertEqual(result["ok"] as? Bool, false)
            XCTAssertTrue((result["error"] as? String)?.contains("过大") == true)
            done.fulfill()
        }
        await fulfillment(of: [done], timeout: 6)
        let launches = try String(contentsOf: scratch.appendingPathComponent("launches"), encoding: .utf8)
        XCTAssertEqual(launches, "start\n")
    }

    func testWebRepliesCanBypassObjectDecodingWithoutLosingNativeRequests() async throws {
        let environment = ProcessInfo.processInfo.environment
        guard let directory = environment["EQUATIONLAB_ENGINE_ROOT"], let runtime = environment["EQUATIONLAB_TEST_NODE"] else {
            throw XCTSkip("Opt-in packaged engine integration test")
        }
        let engine = EquationEngine(), node = URL(fileURLWithPath: runtime), root = URL(fileURLWithPath: directory)
        defer { engine.stop() }
        let done = expectation(description: "raw WebKit and native replies")
        done.expectedFulfillmentCount = 3
        for id in ["first", "second"] {
            engine.request(id: id, action: "validate", payload: ["latex": "x^2+1"], node: node, root: root,
                           forwardJSON: { line in
                let result = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
                XCTAssertEqual(result?["id"] as? String, id)
                XCTAssertEqual(result?["ok"] as? Bool, true)
                XCTAssertNotNil((result?["data"] as? [String: Any])?["svg"] as? String)
                done.fulfill()
            }) { result in
                XCTFail("Unexpected native completion: \(result["error"] ?? "")")
                done.fulfill()
            }
        }
        engine.request(id: "native", action: "typography-default", payload: [:], node: node, root: root) { result in
            XCTAssertEqual(result["id"] as? String, "native")
            XCTAssertEqual(result["ok"] as? Bool, true)
            done.fulfill()
        }
        await fulfillment(of: [done], timeout: 8)
    }

    func testPrewarmReusesOneWorkerAndKeepsRequestsWorking() async throws {
        let environment = ProcessInfo.processInfo.environment
        guard let directory = environment["EQUATIONLAB_ENGINE_ROOT"], let runtime = environment["EQUATIONLAB_TEST_NODE"] else { throw XCTSkip("Opt-in packaged engine integration test") }
        let scratch = FileManager.default.temporaryDirectory.appendingPathComponent("equationlab-prewarm-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: scratch) }
        let launcher = scratch.appendingPathComponent("node-wrapper"), launches = scratch.appendingPathComponent("launches")
        func shellQuote(_ text: String) -> String { "'" + text.replacingOccurrences(of: "'", with: "'\\''") + "'" }
        let script = "#!/bin/sh\nprintf 'start\\n' >> \(shellQuote(launches.path))\nexec \(shellQuote(runtime)) \"$@\"\n"
        try script.write(to: launcher, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: launcher.path)
        let engine = EquationEngine(), root = URL(fileURLWithPath: directory), done = expectation(description: "Worker reply after prewarming")
        defer { engine.stop() }
        engine.prewarm(node: launcher, root: root)
        engine.prewarm(node: launcher, root: root)
        engine.request(id: "prewarm", action: "typography-default", payload: [:], node: launcher, root: root) { result in
            XCTAssertEqual(result["ok"] as? Bool, true, "\(result["error"] ?? "")")
            done.fulfill()
        }
        await fulfillment(of: [done], timeout: 8)
        let attempts = try String(contentsOf: launches, encoding: .utf8).split(separator: "\n")
        XCTAssertEqual(attempts.count, 1, "Prewarm and requests must share one worker")
    }

    func testFailedPrewarmDoesNotPreventLaterRequest() async throws {
        let environment = ProcessInfo.processInfo.environment
        guard let directory = environment["EQUATIONLAB_ENGINE_ROOT"], let runtime = environment["EQUATIONLAB_TEST_NODE"] else { throw XCTSkip("Opt-in packaged engine integration test") }
        let engine = EquationEngine(), root = URL(fileURLWithPath: directory), done = expectation(description: "Worker retries after failed prewarm")
        defer { engine.stop() }
        engine.prewarm(node: URL(fileURLWithPath: "/nonexistent-equationlab-prewarm-runtime"), root: root)
        engine.request(id: "retry", action: "typography-default", payload: [:], node: URL(fileURLWithPath: runtime), root: root) { result in
            XCTAssertEqual(result["ok"] as? Bool, true, "\(result["error"] ?? "")")
            done.fulfill()
        }
        await fulfillment(of: [done], timeout: 8)
    }

    func testBundledWorkerRepliesBeforeInputCloses() async throws {
        let environment=ProcessInfo.processInfo.environment
        guard let directory=environment["EQUATIONLAB_ENGINE_ROOT"],let runtime=environment["EQUATIONLAB_TEST_NODE"] else { throw XCTSkip("Opt-in packaged engine integration test") }
        let engine=EquationEngine(),done=expectation(description:"All worker responses")
        done.expectedFulfillmentCount=3
        defer { engine.stop() }
        for (id,action,payload) in [("1","typography-default",[:]),("2","preview",["latex":"x+1"]),("3","validate",["latex":"\\frac{x^2+1}{2}"])] {
            engine.request(id:id,action:action,payload:payload,node:URL(fileURLWithPath:runtime),root:URL(fileURLWithPath:directory)) { result in
                XCTAssertEqual(result["ok"] as? Bool,true,"\(action): \(result["error"] ?? "")")
                done.fulfill()
            }
        }
        await fulfillment(of:[done],timeout:8)
    }
}
