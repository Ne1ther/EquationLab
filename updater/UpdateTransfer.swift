import Darwin
import Foundation

public struct UpdateDownloadProgress: Equatable, Sendable {
    public let receivedBytes: Int64
    public let totalBytes: Int64

    public init(receivedBytes: Int64, totalBytes: Int64) {
        self.receivedBytes = receivedBytes
        self.totalBytes = totalBytes
    }

    public var fraction: Double {
        guard totalBytes > 0 else { return 0 }
        return min(1, max(0, Double(receivedBytes) / Double(totalBytes)))
    }
}

public enum UpdateTransfer {
    public static func pruneExpiredTemporaryDownloads() {
        TemporaryDownloads.prune(in: FileManager.default.temporaryDirectory)
    }

    public static func fetch(
        _ url: URL,
        limit: Int64,
        exactSize: Int64? = nil,
        progress: @escaping @Sendable (UpdateDownloadProgress) -> Void = { _ in }
    ) async throws -> URL {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 30
        configuration.timeoutIntervalForResource = 10 * 60
        return try await fetch(url, limit: limit, exactSize: exactSize, configuration: configuration, progress: progress)
    }

    static func fetch(
        _ url: URL,
        limit: Int64,
        exactSize: Int64?,
        configuration: URLSessionConfiguration,
        temporaryRoot: URL = FileManager.default.temporaryDirectory,
        progress: @escaping @Sendable (UpdateDownloadProgress) -> Void
    ) async throws -> URL {
        guard UpdateNetworkPolicy.allows(url) else { throw UpdateError.untrustedDownloadURL }
        TemporaryDownloads.prune(in: temporaryRoot)
        let delegate = TransferDelegate(limit: limit, exactSize: exactSize, temporaryRoot: temporaryRoot, progress: progress)
        let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.setValue("EquationLab-Updater", forHTTPHeaderField: "User-Agent")
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        let task = session.dataTask(with: request)
        let file = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                delegate.start(task, continuation: continuation)
            }
        } onCancel: {
            delegate.cancel()
        }
        if Task.isCancelled {
            try? FileManager.default.removeItem(at: file)
            throw CancellationError()
        }
        return file
    }
}

enum TemporaryDownloads {
    private static let lifetime: TimeInterval = 24 * 60 * 60
    private static let extensionName = "partial"
    private static let legacyPrefix = "EquationLab-update-"

    static func directory(in root: URL) -> URL {
        root.appendingPathComponent("app.equationlab.updates.partial", isDirectory: true)
    }

    static func create(in root: URL) throws -> (URL, FileHandle) {
        let directory = directory(in: root)
        guard mkdir(directory.path, 0o700) == 0 || errno == EEXIST else {
            throw UpdateError.localSave(code: Int(errno))
        }

        let folder = open(directory.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard folder >= 0 else { throw UpdateError.localSave(code: Int(errno)) }
        defer { close(folder) }
        let name = UUID().uuidString + "." + extensionName
        let file = openat(folder, name, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard file >= 0 else { throw UpdateError.localSave(code: Int(errno)) }
        // Hold the lock until URLSession closes the writer, including on cancellation.
        guard flock(file, LOCK_EX | LOCK_NB) == 0 else {
            let code = Int(errno)
            unlinkat(folder, name, 0)
            close(file)
            throw UpdateError.localSave(code: code)
        }
        return (directory.appendingPathComponent(name), FileHandle(fileDescriptor: file, closeOnDealloc: true))
    }

    static func prune(in root: URL, now: Date = Date()) {
        let cutoff = now.timeIntervalSince1970 - lifetime
        pruneDirectory(directory(in: root), cutoff: cutoff) { file in
            file.pathExtension == extensionName && UUID(uuidString: file.deletingPathExtension().lastPathComponent) != nil
        }
        pruneDirectory(root, cutoff: cutoff) { file in
            let name = file.lastPathComponent
            return name.hasPrefix(legacyPrefix) && UUID(uuidString: String(name.dropFirst(legacyPrefix.count))) != nil
        }
    }

    private static func pruneDirectory(_ directory: URL, cutoff: TimeInterval, matches: (URL) -> Bool) {
        let folder = open(directory.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard folder >= 0 else { return }
        defer { close(folder) }
        guard let entries = try? FileManager.default.contentsOfDirectory(
            at: directory, includingPropertiesForKeys: nil
        ) else { return }
        for entry in entries where matches(entry) {
            pruneFile(entry.lastPathComponent, in: folder, cutoff: cutoff)
        }
    }

    private static func pruneFile(_ name: String, in folder: Int32, cutoff: TimeInterval) {
        let file = openat(folder, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        guard file >= 0 else { return }
        defer { close(file) }
        var opened = stat()
        // Check the age before taking the lock so creation of a fresh file
        // cannot race with cleanup's attempt to acquire the writer's lock.
        guard fstat(file, &opened) == 0, (opened.st_mode & S_IFMT) == S_IFREG,
              modifiedBefore(opened, cutoff: cutoff), flock(file, LOCK_EX | LOCK_NB) == 0,
              fstat(file, &opened) == 0, modifiedBefore(opened, cutoff: cutoff) else { return }
        var current = stat()
        guard fstatat(folder, name, &current, AT_SYMLINK_NOFOLLOW) == 0,
              current.st_dev == opened.st_dev, current.st_ino == opened.st_ino else { return }
        unlinkat(folder, name, 0)
    }

    private static func modifiedBefore(_ file: stat, cutoff: TimeInterval) -> Bool {
        Double(file.st_mtimespec.tv_sec) + Double(file.st_mtimespec.tv_nsec) / 1e9 < cutoff
    }
}

final class TransferDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let limit: Int64
    private let exactSize: Int64?
    private let temporaryRoot: URL
    private let progress: @Sendable (UpdateDownloadProgress) -> Void
    private let clock = ContinuousClock()
    private let cancellationLock = NSLock()
    private var activeTask: URLSessionDataTask?
    private var cancellationRequested = false

    // Set the continuation before starting the task. The remaining transfer
    // state is used only on URLSession's serial delegate queue.
    private var continuation: CheckedContinuation<URL, Error>?
    private var file: URL?
    private var handle: FileHandle?
    private var failure: Error?
    private var receivedBytes: Int64 = 0
    private var totalBytes: Int64?
    private var lastReport: (bytes: Int64, time: ContinuousClock.Instant)?

    init(limit: Int64, exactSize: Int64?, temporaryRoot: URL, progress: @escaping @Sendable (UpdateDownloadProgress) -> Void) {
        self.limit = limit
        self.exactSize = exactSize
        self.temporaryRoot = temporaryRoot
        self.progress = progress
    }

    func start(_ task: URLSessionDataTask, continuation: CheckedContinuation<URL, Error>) {
        self.continuation = continuation
        let cancelled = cancellationLock.withLock {
            activeTask = task
            return cancellationRequested
        }
        if cancelled { task.cancel() } else { task.resume() }
    }

    func cancel() {
        let task = cancellationLock.withLock {
            cancellationRequested = true
            return activeTask
        }
        task?.cancel()
    }

    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
    ) {
        guard request.url.map(UpdateNetworkPolicy.allows) == true else {
            failure = UpdateError.untrustedDownloadURL
            completionHandler(nil)
            return
        }
        completionHandler(request)
    }

    func urlSession(
        _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        do {
            if let failure { throw failure }
            guard file == nil, let response = response as? HTTPURLResponse else {
                throw UpdateError.invalidServerResponse
            }
            guard response.url.map(UpdateNetworkPolicy.allows) == true else { throw UpdateError.untrustedDownloadURL }
            guard response.statusCode == 200 else { throw UpdateError.http(response.statusCode) }
            if response.value(forHTTPHeaderField: "Content-Type")?
                .trimmingCharacters(in: .whitespacesAndNewlines).lowercased().hasPrefix("multipart/") == true {
                throw UpdateError.invalidServerResponse
            }

            let expectedLength = response.expectedContentLength
            guard expectedLength <= limit else { throw UpdateError.downloadTooLarge }
            totalBytes = expectedLength > 0 ? expectedLength : exactSize

            (file, handle) = try TemporaryDownloads.create(in: temporaryRoot)
            completionHandler(.allow)
        } catch {
            failure = error
            completionHandler(.cancel)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard failure == nil, let handle else { return }
        let count = Int64(data.count)
        guard count <= limit - receivedBytes else {
            failure = UpdateError.downloadTooLarge
            dataTask.cancel()
            return
        }
        do {
            try handle.write(contentsOf: data)
            receivedBytes += count
            reportProgress()
        } catch {
            failure = UpdateError.localSave(code: (error as NSError).code)
            dataTask.cancel()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        cancellationLock.withLock { activeTask = nil }
        let result = Result {
            defer { handle = nil }
            do {
                try handle?.close()
            } catch {
                if failure == nil { failure = UpdateError.localSave(code: (error as NSError).code) }
            }
            if let error = failure ?? error { throw error }
            if let expected = exactSize ?? totalBytes, receivedBytes != expected {
                throw UpdateError.downloadIncomplete(expected: expected, actual: receivedBytes)
            }
            guard let file, receivedBytes > 0 else { throw UpdateError.invalidServerResponse }
            reportProgress(force: true)
            return file
        }
        if case .failure = result, let file { try? FileManager.default.removeItem(at: file) }
        continuation?.resume(with: result)
        continuation = nil
    }

    private func reportProgress(force: Bool = false) {
        guard let totalBytes, receivedBytes > 0, lastReport?.bytes != receivedBytes else { return }
        let now = clock.now
        if !force, let lastReport, lastReport.time.duration(to: now) < .milliseconds(100) { return }
        lastReport = (receivedBytes, now)
        progress(UpdateDownloadProgress(receivedBytes: receivedBytes, totalBytes: totalBytes))
    }
}
