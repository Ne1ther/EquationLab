import Foundation
import OSLog

/// A private stdio worker owned by this app. No port, daemon or extra runtime.
/// All process I/O and response framing stay off the main thread.
final class EquationEngine: @unchecked Sendable {
    private let queue = DispatchQueue(label: "app.equationlab.engine", qos: .userInitiated)
    private let logger = Logger(subsystem: "app.equationlab.mac", category: "EnginePerformance")
    private var process: Process?
    private var input: FileHandle?
    private static let newline = Data([0x0a])
    private var buffer = Data()
    private var generation = UUID()
    private struct Header: Decodable {
        let id: String
        let elapsedMs: Double?
    }
    private let decoder = JSONDecoder()
    private var pending: [String: (completion: ([String: Any]) -> Void, forwardJSON: ((String) -> Void)?, timeout: DispatchWorkItem, start: UInt64, action: String)] = [:]
    private var timedOutIDs = Set<String>()

    /// Start the same private worker while WebKit loads its local editor.
    /// A later request retries normally if this speculative start fails.
    func prewarm(node: URL, root: URL) {
        queue.async { [self] in
            do { try start(node: node, root: root) }
            catch { logger.debug("worker prewarm failed; next request will retry") }
        }
    }

    func request(id: String, action: String, payload: [String: Any], node: URL, root: URL,
                 timeoutInterval: TimeInterval = 60,
                 forwardJSON: ((String) -> Void)? = nil,
                 completion: @escaping ([String: Any]) -> Void) {
        queue.async { [self] in
            var bytes: Data
            do {
                guard id.utf16.count <= 100 else { throw failure("无效的请求标识") }
                bytes = try JSONSerialization.data(withJSONObject: ["id": id, "action": action, "payload": payload, "coalescePreview": ["validate", "editPreview"].contains(action) && payload["previewOnly"] as? Bool == true])
                guard bytes.count <= 5_000_000 else { throw failure("请求过大") }
                bytes.append(10)
                try start(node: node, root: root)
                guard pending[id] == nil, !timedOutIDs.contains(id) else { throw failure("请求标识重复") }
            } catch {
                completion(["ok": false, "error": error.localizedDescription])
                return
            }
            let timeout = DispatchWorkItem { [weak self] in
                guard let self, let request = self.pending.removeValue(forKey: id) else { return }
                // The worker can still finish. Reserve this id until its late
                // reply arrives so it cannot complete a subsequent request.
                self.timedOutIDs.insert(id)
                request.completion(["ok": false, "error": "公式引擎处理超时，请重试"])
            }
            pending[id] = (completion, forwardJSON, timeout, DispatchTime.now().uptimeNanoseconds, action)
            queue.asyncAfter(deadline: .now() + timeoutInterval, execute: timeout)
            do {
                guard let input else { throw failure("公式引擎已退出，请重试") }
                try input.write(contentsOf: bytes)
                logger.info("request sent action=\(action, privacy: .public) bytes=\(bytes.count)")
            } catch {
                failAll(error.localizedDescription)
            }
        }
    }

    private func start(node: URL, root: URL) throws {
        if process?.isRunning == true { return }
        if process != nil { failAll("公式引擎已退出，请重试") }
        let child = Process(), stdin = Pipe(), stdout = Pipe(), stderr = Pipe()
        let token = UUID(); generation = token; buffer.removeAll(keepingCapacity: true)
        child.executableURL = node
        child.arguments = [root.appendingPathComponent("src/desktop-rpc.mjs").path, "--stdio-worker"]
        child.currentDirectoryURL = root
        child.standardInput = stdin; child.standardOutput = stdout; child.standardError = stderr
        stdout.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil; return }
            self?.queue.async { [weak self] in self?.receive(data, generation: token) }
        }
        // Drain stderr so an unexpected library warning cannot fill a pipe.
        stderr.fileHandleForReading.readabilityHandler = { handle in
            if handle.availableData.isEmpty { handle.readabilityHandler = nil }
        }
        child.terminationHandler = { [weak self] _ in
            self?.queue.async { [weak self] in
                guard let self, self.generation == token else { return }
                self.failAll("公式引擎已退出，请重试")
            }
        }
        try child.run(); process = child; input = stdin.fileHandleForWriting
        logger.info("worker started pid=\(child.processIdentifier)")
    }

    private func receive(_ data: Data, generation token: UUID) {
        guard token == generation else { return }
        // Earlier chunks have already been searched. A large JSON response can
        // span hundreds of pipe reads before its terminating newline arrives.
        var searchStart = buffer.endIndex
        buffer.append(data)
        var lineStart = buffer.startIndex
        while let end = buffer.range(of: Self.newline, in: searchStart..<buffer.endIndex)?.lowerBound {
            guard buffer.distance(from: lineStart, to: end) <= 48_000_000 else {
                failAll("公式引擎返回的数据过大"); return
            }
            let line = buffer[lineStart..<end]
            lineStart = buffer.index(after: end)
            searchStart = lineStart
            guard let header = try? decoder.decode(Header.self, from: line) else {
                failAll("公式引擎返回的数据无效"); return
            }
            if timedOutIDs.remove(header.id) != nil { continue }
            guard let request = pending.removeValue(forKey: header.id) else { continue }
            request.timeout.cancel()
            let elapsed = Double(DispatchTime.now().uptimeNanoseconds - request.start) / 1_000_000
            logger.info("request action=\(request.action, privacy: .public) wall_ms=\(elapsed, format: .fixed(precision: 2)) worker_ms=\(header.elapsedMs ?? 0, format: .fixed(precision: 2))")
            if let forward = request.forwardJSON, let json = String(data: line, encoding: .utf8) {
                forward(json)
            } else if let result = try? JSONSerialization.jsonObject(with: line) as? [String: Any] {
                request.completion(result)
            } else {
                request.completion(["ok": false, "error": "公式引擎返回的数据无效"])
            }
        }
        // Compact only the unfinished tail once per pipe read. A complete
        // document response must not reserve its peak capacity while idle.
        if lineStart != buffer.startIndex {
            buffer = lineStart == buffer.endIndex ? Data() : Data(buffer[lineStart...])
        }
        if buffer.count > 48_000_000 { failAll("公式引擎返回的数据过大") }
    }

    private func failure(_ text: String) -> NSError { NSError(domain: "EquationEngine", code: 1, userInfo: [NSLocalizedDescriptionKey: text]) }
    private func failAll(_ message: String) {
        logger.error("worker reset: \(message, privacy: .private)")
        generation = UUID()
        let child = process; process = nil
        try? input?.close(); input = nil
        if child?.isRunning == true { child?.terminate() }
        buffer.removeAll(keepingCapacity: false)
        timedOutIDs.removeAll()
        let failed = pending; pending.removeAll()
        for item in failed.values { item.timeout.cancel(); item.completion(["ok": false, "error": message]) }
    }
    func stop() { queue.async { [weak self] in self?.failAll("公式引擎已关闭") } }
}
