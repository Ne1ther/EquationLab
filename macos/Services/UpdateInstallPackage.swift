import Darwin
import EquationUpdates
import Foundation

struct UpdateInstallPackage: Sendable {
    let url: URL
    private let directoryIdentity: Identity
    private let fileIdentity: Identity

    private static let directoryPrefix = "EquationLab-install-"
    private static let retention: TimeInterval = 7 * 24 * 60 * 60
    private static let directoryFlags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
    private static let readFlags = O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC

    static func stage(
        _ manifest: UpdateManifest, from source: URL, in directory: URL = FileManager.default.temporaryDirectory
    ) throws -> Self {
        try manifest.validate()
        let sourceFD = Darwin.open(source.path, readFlags)
        guard sourceFD >= 0 else {
            if errno == ELOOP { throw UpdateError.invalidPackageFile }
            throw UpdateError.localRead(code: Int(errno))
        }
        let sourceHandle = FileHandle(fileDescriptor: sourceFD, closeOnDealloc: true)
        defer { try? sourceHandle.close() }
        var sourceInfo = stat()
        guard fstat(sourceFD, &sourceInfo) == 0, sourceInfo.st_mode & S_IFMT == S_IFREG else {
            throw UpdateError.invalidPackageFile
        }
        guard sourceInfo.st_size == manifest.size else {
            throw UpdateError.downloadIncomplete(expected: manifest.size, actual: sourceInfo.st_size)
        }

        let rootFD = Darwin.open(directory.path, directoryFlags)
        guard rootFD >= 0 else { throw UpdateError.localSave(code: Int(errno)) }
        defer { Darwin.close(rootFD) }
        let name = directoryPrefix + UUID().uuidString
        guard mkdirat(rootFD, name, 0o700) == 0 else { throw UpdateError.localSave(code: Int(errno)) }
        let directoryFD = openat(rootFD, name, directoryFlags)
        guard directoryFD >= 0 else {
            let code = Int(errno)
            _ = unlinkat(rootFD, name, AT_REMOVEDIR)
            throw UpdateError.localSave(code: code)
        }
        defer { Darwin.close(directoryFD) }

        do {
            let fileIdentity = try copy(sourceHandle, size: manifest.size, to: manifest.filename, in: directoryFD)
            guard fchmod(directoryFD, 0o500) == 0 else { throw UpdateError.localSave(code: Int(errno)) }
            let packageFD = openat(directoryFD, manifest.filename, readFlags)
            guard packageFD >= 0 else { throw UpdateError.invalidPackageFile }
            let package = FileHandle(fileDescriptor: packageFD, closeOnDealloc: true)
            defer { try? package.close() }
            var fileInfo = stat()
            guard fstat(packageFD, &fileInfo) == 0, Identity(fileInfo) == fileIdentity,
                  fileInfo.st_mode == S_IFREG | 0o400, fileInfo.st_nlink == 1, fileInfo.st_uid == geteuid() else {
                throw UpdateError.invalidPackageFile
            }
            try manifest.verifyPackage(reading: package, size: fileInfo.st_size)
            var directoryInfo = stat()
            guard fstat(packageFD, &fileInfo) == 0, Identity(fileInfo) == fileIdentity,
                  fstat(directoryFD, &directoryInfo) == 0,
                  directoryInfo.st_mode == S_IFDIR | 0o500, directoryInfo.st_uid == geteuid() else {
                throw UpdateError.invalidPackageFile
            }
            let snapshot = Self(
                url: directory.appendingPathComponent(name, isDirectory: true).appendingPathComponent(manifest.filename),
                directoryIdentity: Identity(directoryInfo),
                fileIdentity: fileIdentity
            )
            try snapshot.validateIdentity()
            return snapshot
        } catch {
            removeDirectory(in: rootFD, named: name, fd: directoryFD, package: manifest.filename)
            throw error
        }
    }

    // The caller checks again immediately before passing this pathname to LaunchServices.
    func validateIdentity() throws {
        let directory = url.deletingLastPathComponent()
        let fd = Darwin.open(directory.path, Self.directoryFlags)
        guard fd >= 0 else { throw UpdateError.invalidPackageFile }
        defer { Darwin.close(fd) }
        var info = stat()
        guard fstatat(fd, url.lastPathComponent, &info, AT_SYMLINK_NOFOLLOW) == 0, Identity(info) == fileIdentity,
              lstat(directory.path, &info) == 0, Identity(info) == directoryIdentity else {
            throw UpdateError.invalidPackageFile
        }
    }

    func discard() {
        let directory = url.deletingLastPathComponent()
        Self.withStagingDirectory(directory) { rootFD, fd, info in
            let actual = Identity(info)
            guard actual.device == directoryIdentity.device, actual.inode == directoryIdentity.inode else { return }
            Self.removeDirectory(in: rootFD, named: directory.lastPathComponent, fd: fd, package: url.lastPathComponent)
        }
    }

    static func pruneExpired(in directory: URL = FileManager.default.temporaryDirectory, now: Date = Date()) {
        let files = FileManager.default
        guard let names = try? files.contentsOfDirectory(atPath: directory.path) else { return }
        for name in names where name.hasPrefix(directoryPrefix) && UUID(uuidString: String(name.dropFirst(directoryPrefix.count))) != nil {
            let staged = directory.appendingPathComponent(name, isDirectory: true)
            withStagingDirectory(staged) { rootFD, fd, info in
                let lastWrite = Date(timeIntervalSince1970: TimeInterval(info.st_mtimespec.tv_sec))
                guard now.timeIntervalSince(lastWrite) >= retention,
                      let entries = try? files.contentsOfDirectory(atPath: staged.path),
                      entries.count <= 1 else { return }
                if let package = entries.first,
                   package.range(of: #"^Equation-Lab-[0-9]+\.[0-9]+\.[0-9]+\.pkg$"#, options: .regularExpression) == nil {
                    return
                }
                removeDirectory(in: rootFD, named: name, fd: fd, package: entries.first)
            }
        }
    }

    private static func copy(_ source: FileHandle, size: Int64, to name: String, in directoryFD: Int32) throws -> Identity {
        let fd = openat(directoryFD, name, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw UpdateError.localSave(code: Int(errno)) }
        let output = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? output.close() }
        var remaining = size
        while remaining > 0 {
            let data = try read(source, count: Int(min(remaining, 1024 * 1024)))
            guard !data.isEmpty else { throw UpdateError.downloadIncomplete(expected: size, actual: size - remaining) }
            do { try output.write(contentsOf: data) }
            catch { throw UpdateError.localSave(code: (error as NSError).code) }
            remaining -= Int64(data.count)
        }
        guard try read(source, count: 1).isEmpty else { throw UpdateError.invalidPackageFile }
        guard fchmod(fd, 0o400) == 0 else { throw UpdateError.localSave(code: Int(errno)) }
        var info = stat()
        guard fstat(fd, &info) == 0 else { throw UpdateError.localSave(code: Int(errno)) }
        do { try output.close() }
        catch { throw UpdateError.localSave(code: (error as NSError).code) }
        return Identity(info)
    }

    private static func read(_ handle: FileHandle, count: Int) throws -> Data {
        do { return try handle.read(upToCount: count) ?? Data() }
        catch { throw UpdateError.localRead(code: (error as NSError).code) }
    }

    private static func withStagingDirectory(_ url: URL, _ body: (Int32, Int32, stat) -> Void) {
        let rootFD = Darwin.open(url.deletingLastPathComponent().path, directoryFlags)
        guard rootFD >= 0 else { return }
        defer { Darwin.close(rootFD) }
        let fd = openat(rootFD, url.lastPathComponent, directoryFlags)
        guard fd >= 0 else { return }
        defer { Darwin.close(fd) }
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_uid == geteuid() else { return }
        body(rootFD, fd, info)
    }

    private static func removeDirectory(in rootFD: Int32, named name: String, fd: Int32, package: String?) {
        var opened = stat()
        var found = stat()
        guard fstat(fd, &opened) == 0, fstatat(rootFD, name, &found, AT_SYMLINK_NOFOLLOW) == 0,
              opened.st_dev == found.st_dev, opened.st_ino == found.st_ino,
              fchmod(fd, 0o700) == 0 else { return }
        if let package { _ = unlinkat(fd, package, 0) }
        _ = unlinkat(rootFD, name, AT_REMOVEDIR)
    }

    private struct Identity: Equatable, Sendable {
        let device: dev_t
        let inode: ino_t
        let mode: mode_t
        let owner: uid_t
        let links: nlink_t
        let size: off_t
        let modifiedSeconds: Int
        let modifiedNanoseconds: Int
        let changedSeconds: Int
        let changedNanoseconds: Int

        init(_ info: stat) {
            device = info.st_dev
            inode = info.st_ino
            mode = info.st_mode
            owner = info.st_uid
            links = info.st_nlink
            size = info.st_size
            modifiedSeconds = info.st_mtimespec.tv_sec
            modifiedNanoseconds = info.st_mtimespec.tv_nsec
            changedSeconds = info.st_ctimespec.tv_sec
            changedNanoseconds = info.st_ctimespec.tv_nsec
        }
    }
}
