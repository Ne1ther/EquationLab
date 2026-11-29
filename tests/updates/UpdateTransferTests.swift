import XCTest
@testable import EquationUpdates

final class UpdateTransferTests: XCTestCase {
    private let chunkSize = 64 * 1024
    private var temporaryRoot: URL!

    override func setUpWithError() throws {
        temporaryRoot = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: temporaryRoot, withIntermediateDirectories: false)
    }

    override func tearDownWithError() throws {
        if let temporaryRoot { try FileManager.default.removeItem(at: temporaryRoot) }
    }

    func testContentLengthReportsProgressWhileBodyIsStillStreaming() async throws {
        try await assertStreamingProgress(contentLength: String(2 * chunkSize), exactSize: nil)
    }

    func testMissingContentLengthUsesSignedPackageSizeWhileBodyIsStillStreaming() async throws {
        try await assertStreamingProgress(contentLength: nil, exactSize: Int64(2 * chunkSize))
    }

    func testZeroContentLengthUsesSignedPackageSizeWhileBodyIsStillStreaming() async throws {
        try await assertStreamingProgress(contentLength: "0", exactSize: Int64(2 * chunkSize))
    }

    func testHTTPStatusIsPreserved() async throws {
        for status in [403, 404, 407, 502] {
            await assertFailure(.http(status), fixture: TransferFixture(status: status), limit: 6)
        }
    }

    func testDetectsOversizedContentLengthAndOversizedStream() async throws {
        await assertFailure(.downloadTooLarge, fixture: TransferFixture(contentLength: "7"), limit: 6)
        await assertFailure(.downloadTooLarge, fixture: TransferFixture(body: Data("toolong".utf8)), limit: 6)
    }

    func testDetectsShortTransferWithoutContentLength() async throws {
        await assertFailure(
            .downloadIncomplete(expected: 6, actual: 3),
            fixture: TransferFixture(body: Data("abc".utf8)),
            limit: 6,
            exactSize: 6
        )
    }

    func testRejectsUnexpectedResponseHost() async throws {
        await assertFailure(
            .untrustedDownloadURL,
            fixture: TransferFixture(responseURL: URL(string: "https://example.com/untrusted")),
            limit: 6
        )
    }

    func testPrunesOnlyExpiredUnlockedTemporaryDownloads() throws {
        let now = Date(timeIntervalSince1970: 2_000_000_000)
        let old = now.addingTimeInterval(-25 * 60 * 60)
        let fresh = now.addingTimeInterval(-60)
        let expired = try makePartial(modifiedAt: old)
        let recent = try makePartial(modifiedAt: fresh)
        let unrelated = try makePartial(name: "Equation-Lab-1.2.3.pkg", modifiedAt: old)
        let legacy = temporaryRoot.appendingPathComponent("EquationLab-update-\(UUID().uuidString)")
        try writeFixture(at: legacy, modifiedAt: old)

        let (active, handle) = try TemporaryDownloads.create(in: temporaryRoot)
        defer { try? handle.close() }
        try FileManager.default.setAttributes([.modificationDate: old], ofItemAtPath: active.path)
        let linked = TemporaryDownloads.directory(in: temporaryRoot).appendingPathComponent("\(UUID().uuidString).partial")
        try FileManager.default.createSymbolicLink(at: linked, withDestinationURL: unrelated)

        TemporaryDownloads.prune(in: temporaryRoot, now: now)

        for removed in [expired, legacy] {
            XCTAssertFalse(FileManager.default.fileExists(atPath: removed.path), removed.lastPathComponent)
        }
        for retained in [recent, active, unrelated, linked] {
            XCTAssertTrue(FileManager.default.fileExists(atPath: retained.path), retained.lastPathComponent)
        }
    }

    func testFetchPrunesExpiredTempFilesAndUsesDedicatedDirectory() async throws {
        let expired = try makePartial(modifiedAt: Date().addingTimeInterval(-25 * 60 * 60))

        let file = try await fetch(TransferFixture(), limit: 6, exactSize: nil) { _ in }

        XCTAssertFalse(FileManager.default.fileExists(atPath: expired.path))
        XCTAssertEqual(file.deletingLastPathComponent().path, TemporaryDownloads.directory(in: temporaryRoot).path)
        XCTAssertEqual(file.pathExtension, "partial")
        XCTAssertEqual(try Data(contentsOf: file), Data("abc".utf8))
    }

    func testRejectsMultipartBeforeWritingAnyBytes() async throws {
        for mediaType in ["multipart/x-mixed-replace; boundary=fixture", "Multipart/byteranges; boundary=fixture"] {
            let recorder = ProgressRecorder()
            let fixture = TransferFixture(contentLength: "3", contentType: mediaType)
            do {
                _ = try await fetch(fixture, limit: 6, exactSize: nil) { recorder.append($0) }
                XCTFail("Expected multipart response to be rejected")
            } catch {
                XCTAssertEqual(error as? UpdateError, .invalidServerResponse)
            }
            XCTAssertTrue(recorder.values.isEmpty)
            XCTAssertFalse(FileManager.default.fileExists(atPath: TemporaryDownloads.directory(in: temporaryRoot).path))
        }
    }

    func testRejectsRepeatedResponseAndRemovesPartialFile() throws {
        let url = URL(string: "https://github.com/fixture")!
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let task = session.dataTask(with: url)
        let response = try XCTUnwrap(HTTPURLResponse(
            url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Length": "6"]
        ))
        let recorder = ProgressRecorder()
        let delegate = TransferDelegate(limit: 6, exactSize: 6, temporaryRoot: temporaryRoot) { recorder.append($0) }
        // Deliver both delegate callbacks deterministically. CFNetwork can
        // suppress a repeated ordinary response from a URLProtocol fixture.
        delegate.urlSession(session, dataTask: task, didReceive: response) { disposition in
            XCTAssertEqual(disposition, .allow)
        }
        delegate.urlSession(session, dataTask: task, didReceive: Data("abc".utf8))
        let directory = TemporaryDownloads.directory(in: temporaryRoot)
        let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        XCTAssertEqual(files.count, 1)
        let partial = try XCTUnwrap(files.first)
        XCTAssertEqual(try Data(contentsOf: partial), Data("abc".utf8))

        delegate.urlSession(session, dataTask: task, didReceive: response) { disposition in
            XCTAssertEqual(disposition, .cancel)
        }
        delegate.urlSession(session, dataTask: task, didReceive: Data("def".utf8))
        delegate.urlSession(session, task: task, didCompleteWithError: URLError(.cancelled))

        XCTAssertEqual(recorder.values, [UpdateDownloadProgress(receivedBytes: 3, totalBytes: 6)])
        XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: directory.path).isEmpty)
    }

    private func makePartial(name: String = "\(UUID().uuidString).partial", modifiedAt date: Date) throws -> URL {
        let directory = TemporaryDownloads.directory(in: temporaryRoot)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let file = directory.appendingPathComponent(name)
        try writeFixture(at: file, modifiedAt: date)
        return file
    }

    private func writeFixture(at file: URL, modifiedAt date: Date) throws {
        try Data("incomplete".utf8).write(to: file)
        try FileManager.default.setAttributes([.modificationDate: date], ofItemAtPath: file.path)
    }

    private func assertStreamingProgress(contentLength: String?, exactSize: Int64?) async throws {
        let firstChunk = Data(repeating: 0x41, count: chunkSize)
        let secondChunk = Data(repeating: 0x42, count: chunkSize)
        let total = Int64(firstChunk.count + secondChunk.count)
        let fixture = TransferFixture(contentLength: contentLength, body: firstChunk, tail: secondChunk)
        let recorder = ProgressRecorder()
        let file = try await fetch(fixture, limit: total * 2, exactSize: exactSize) { progress in
            recorder.append(progress)
            // The fixture withholds the rest of the response until the
            // production delegate reports progress on the first chunk.
            if progress.fraction > 0, progress.fraction < 1 {
                fixture.releaseTail()
            }
        }
        defer { try? FileManager.default.removeItem(at: file) }
        XCTAssertEqual(try Data(contentsOf: file), firstChunk + secondChunk)
        let updates = recorder.values
        XCTAssertTrue(updates.allSatisfy { $0.totalBytes == total })
        XCTAssertTrue(updates.contains { $0.fraction > 0 && $0.fraction <= 0.5 })
        XCTAssertEqual(updates.map(\.receivedBytes), updates.map(\.receivedBytes).sorted())
        XCTAssertEqual(updates.last?.receivedBytes, total)
        XCTAssertEqual(updates.last?.fraction, 1)
    }

    private func assertFailure(
        _ expected: UpdateError, fixture: TransferFixture, limit: Int64, exactSize: Int64? = nil
    ) async {
        do {
            let file = try await fetch(fixture, limit: limit, exactSize: exactSize) { _ in }
            try? FileManager.default.removeItem(at: file)
            XCTFail("Expected \(expected)")
        } catch {
            XCTAssertEqual(error as? UpdateError, expected)
        }
    }

    private func fetch(
        _ fixture: TransferFixture, limit: Int64, exactSize: Int64?,
        progress: @escaping @Sendable (UpdateDownloadProgress) -> Void
    ) async throws -> URL {
        let url = URL(string: "https://github.com/\(UUID().uuidString)")!
        TransferFixtureProtocol.fixtures.set(fixture, for: url)
        defer { TransferFixtureProtocol.fixtures.set(nil, for: url) }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [TransferFixtureProtocol.self]
        return try await UpdateTransfer.fetch(
            url, limit: limit, exactSize: exactSize, configuration: configuration,
            temporaryRoot: temporaryRoot, progress: progress
        )
    }
}

private final class TransferFixture: Sendable {
    let responseURL: URL?
    let status: Int
    let contentLength: String?
    let contentType: String?
    let body: Data
    let tail: Data?
    private let tailGate = DispatchSemaphore(value: 0)

    init(
        status: Int = 200, contentLength: String? = nil, contentType: String? = nil,
        responseURL: URL? = nil, body: Data = Data("abc".utf8), tail: Data? = nil
    ) {
        self.responseURL = responseURL
        self.status = status
        self.contentLength = contentLength
        self.contentType = contentType
        self.body = body
        self.tail = tail
    }

    func releaseTail() { tailGate.signal() }

    func waitForTail() -> Bool { tailGate.wait(timeout: .now() + 5) == .success }
}

private final class TransferFixtureProtocol: URLProtocol, @unchecked Sendable {
    static let fixtures = FixtureRegistry()
    private let stopLock = NSLock()
    private var stopped = false

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url, let fixture = Self.fixtures.get(url) else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        var headers: [String: String] = [:]
        headers["Content-Length"] = fixture.contentLength
        headers["Content-Type"] = fixture.contentType
        let response = HTTPURLResponse(
            url: fixture.responseURL ?? url, statusCode: fixture.status,
            httpVersion: "HTTP/1.1", headerFields: headers
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: fixture.body)
        guard let tail = fixture.tail else {
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        DispatchQueue.global().async { [self] in
            let released = fixture.waitForTail()
            guard !stopLock.withLock({ stopped }) else { return }
            guard released else {
                client?.urlProtocol(self, didFailWithError: URLError(.timedOut))
                return
            }
            client?.urlProtocol(self, didLoad: tail)
            client?.urlProtocolDidFinishLoading(self)
        }
    }

    override func stopLoading() {
        stopLock.withLock { stopped = true }
        if let url = request.url { Self.fixtures.get(url)?.releaseTail() }
    }
}

private final class FixtureRegistry: @unchecked Sendable {
    private let lock = NSLock()
    private var values: [URL: TransferFixture] = [:]

    func set(_ fixture: TransferFixture?, for url: URL) { lock.withLock { values[url] = fixture } }
    func get(_ url: URL) -> TransferFixture? { lock.withLock { values[url] } }
}

private final class ProgressRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var storage: [UpdateDownloadProgress] = []

    func append(_ value: UpdateDownloadProgress) { lock.withLock { storage.append(value) } }
    var values: [UpdateDownloadProgress] { lock.withLock { storage } }
}
