import CryptoKit
import Darwin
import Foundation

struct EquationLabSkillInstallation: Sendable {
    enum Existing: Equatable, Sendable {
        case available, current, linked, unverifiedLink, relink, upgrade, conflict
    }

    enum ClientLinkStatus: Equatable, Sendable {
        case linked, unverifiedLink, notLinked, conflict
    }

    enum Client: CaseIterable, Hashable, Sendable {
        case claude, antigravity, workbuddy

        var skillDirectory: String {
            switch self {
            case .claude: ".claude/skills"
            case .antigravity: ".gemini/config/skills"
            case .workbuddy: ".workbuddy/skills"
            }
        }
    }

    struct StatusSnapshot: Equatable, Sendable {
        let shared: Existing
        let clients: [Client: ClientLinkStatus]

        func linkStatus(for client: Client) -> ClientLinkStatus {
            clients[client] ?? .notLinked
        }
    }

    struct Conflict: LocalizedError, Sendable {
        let destination: URL

        var errorDescription: String? {
            if destination.lastPathComponent == "equationlab" {
                return "Cannot safely manage the CLI shortcut at \(destination.path)."
            }
            return "A different Skill already exists at \(destination.path)."
        }
    }

    let resources: URL
    let userHome: URL
    private var files: FileManager { .default }
    private let folderName = "equation-lab"
    private let appPointer = ".equation-lab-resources"
    private let checksumFile = ".equation-lab-skill-checksum"
    // Released 0.7.0 installed this exact payload before copies recorded a checksum.
    private let release070Checksum = "b8ad9c9e8ec8a514da1cf14767fb2ead2c6db068dd050ad2480ab1f534db82db"
    // Bounds protect inspection against huge user directories, unexpected large files,
    // or special files left inside a managed skill folder.
    private static let maxMetadataBytes = 8_192
    private static let maxSkillManifestBytes = 262_144
    private static let maxPayloadEntries = 512
    private static let maxPayloadFileBytes = 8 * 1024 * 1024
    private static let maxPayloadTotalBytes = 32 * 1024 * 1024

    static var bundled: Self? {
        guard let resources = Bundle.main.resourceURL else { return nil }
        let process = ProcessInfo.processInfo
        // The test bundle can exercise the actual installer in an isolated home.
        let testHome = Bundle.main.object(forInfoDictionaryKey: "EquationLabDevelopmentBuild") != nil
            ? process.environment["EQUATIONLAB_DEV_SKILL_HOME"] : nil
        let userHome = testHome.flatMap { $0.hasPrefix("/") ? URL(fileURLWithPath: $0, isDirectory: true) : nil }
            ?? FileManager.default.homeDirectoryForCurrentUser
        let installer = Self(resources: resources, userHome: userHome)
        return installer.canInstall ? installer : nil
    }

    var source: URL {
        resources.appendingPathComponent("skills", isDirectory: true)
            .appendingPathComponent(folderName, isDirectory: true)
    }

    var sharedDirectory: URL {
        userHome.appendingPathComponent(".agents/skills", isDirectory: true)
    }

    var sharedDestination: URL {
        sharedDirectory.appendingPathComponent(folderName, isDirectory: true)
    }

    private var canInstall: Bool {
        !resources.path.contains(where: \.isNewline)
            && files.isReadableFile(atPath: source.appendingPathComponent("SKILL.md").path)
            && files.isReadableFile(atPath: source.appendingPathComponent("scripts/run").path)
            && files.isExecutableFile(atPath: resources.appendingPathComponent("runtime/bin/node").path)
            && files.isReadableFile(atPath: resources.appendingPathComponent("engine/src/cli.mjs").path)
    }

    func statusSnapshot(verifySymlinkTarget: Bool = false) -> StatusSnapshot {
        let shared = existing(at: sharedDestination, verifySymlinkTarget: verifySymlinkTarget)
        var clients: [Client: ClientLinkStatus] = [:]
        for client in Client.allCases {
            clients[client] = clientLinkStatus(client, sharedExisting: shared)
        }
        return StatusSnapshot(shared: shared, clients: clients)
    }

    func existing(at destination: URL) -> Existing {
        existing(at: destination, verifySymlinkTarget: true)
    }

    func isSymlinkTargetTCCSensitive(_ resolvedURL: URL) -> Bool {
        let targetPath = resolvedURL.standardizedFileURL.path
        let homeRoots = Set([
            userHome.standardizedFileURL.path,
            userHome.resolvingSymlinksInPath().standardizedFileURL.path,
        ])
        let sensitiveFolders = ["Documents", "Desktop", "Downloads"]
        for home in homeRoots {
            let trimmedHome = home.hasSuffix("/") ? String(home.dropLast()) : home
            for folder in sensitiveFolders {
                let prefix = trimmedHome + "/" + folder
                if targetPath == prefix || targetPath.hasPrefix(prefix + "/") {
                    return true
                }
            }
        }
        return false
    }

    private func existing(at destination: URL, verifySymlinkTarget: Bool) -> Existing {
        if let rawTarget = try? files.destinationOfSymbolicLink(atPath: destination.path) {
            guard isSharedDestinationPath(destination) else {
                return .conflict
            }
            if pointsToSharedDestination(rawTarget, relativeTo: destination.deletingLastPathComponent()) {
                return .conflict
            }
            let target = resolveRawLinkTarget(rawTarget, relativeTo: destination.deletingLastPathComponent())
            if !verifySymlinkTarget && isSymlinkTargetTCCSensitive(target) {
                return .unverifiedLink
            }
            return isEquationLabSkill(at: target.resolvingSymlinksInPath()) ? .linked : .conflict
        }
        let attributes: [FileAttributeKey: Any]
        do {
            attributes = try files.attributesOfItem(atPath: destination.path)
        } catch let error as CocoaError where error.code == .fileNoSuchFile || error.code == .fileReadNoSuchFile {
            return .available
        } catch {
            return .conflict
        }
        let pointer = destination.appendingPathComponent(appPointer)
        guard attributes[.type] as? FileAttributeType == .typeDirectory,
              let location = readUTF8File(at: pointer, maxBytes: Self.maxMetadataBytes, followSymlinks: false),
              location.hasPrefix("/"), location.hasSuffix("\n"),
              !location.dropLast().contains(where: \.isNewline),
              let installed = payloadChecksum(at: destination),
              let bundled = payloadChecksum(at: source) else {
            return .conflict
        }
        if installed == bundled {
            return location == resources.path + "\n" ? .current : .relink
        }
        let checksum = destination.appendingPathComponent(checksumFile)
        let previousChecksum = readUTF8File(at: checksum, maxBytes: Self.maxMetadataBytes, followSymlinks: false)
        return installed == release070Checksum || previousChecksum == installed + "\n" ? .upgrade : .conflict
    }

    @discardableResult
    func install(in directory: URL) throws -> URL {
        guard canInstall else { throw CocoaError(.fileReadNoSuchFile) }
        let destination = directory.appendingPathComponent(folderName, isDirectory: true)
        try installSkill(at: destination)
        if isSharedDestinationPath(destination) {
            // A Skill install must never opt users into the CLI or fail on a CLI conflict.
            // If retargeting fails, the next status check still offers a manual update.
            try? updateCLI(onlyIfInstalled: true)
        }
        return destination
    }

    private func installSkill(at destination: URL) throws {
        let directory = destination.deletingLastPathComponent()
        let initial = existing(at: destination)
        switch initial {
        case .current, .linked:
            return
        case .relink:
            try writeAppPointer(in: destination)
            return
        case .unverifiedLink, .conflict:
            throw Conflict(destination: destination)
        case .available, .upgrade:
            break
        }
        try files.createDirectory(at: directory, withIntermediateDirectories: true)
        let temporary = directory.appendingPathComponent(".equation-lab-install-\(UUID().uuidString)", isDirectory: true)
        defer { try? files.removeItem(at: temporary) }
        try files.copyItem(at: source, to: temporary)
        try writeAppPointer(in: temporary)
        guard let checksum = payloadChecksum(at: temporary) else { throw CocoaError(.fileReadCorruptFile) }
        try (checksum + "\n").write(to: temporary.appendingPathComponent(checksumFile), atomically: true, encoding: .utf8)
        if initial == .upgrade {
            guard existing(at: destination) == .upgrade else { throw Conflict(destination: destination) }
            // Swap in the same directory so client links always have a live target.
            guard renameatx_np(AT_FDCWD, temporary.path, AT_FDCWD, destination.path, UInt32(RENAME_SWAP)) == 0 else {
                throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
            }
            return
        }
        do {
            try files.moveItem(at: temporary, to: destination)
        } catch {
            switch existing(at: destination) {
            case .current, .linked:
                return
            case .relink, .upgrade, .unverifiedLink, .conflict:
                throw Conflict(destination: destination)
            case .available:
                throw error
            }
        }
    }

    @discardableResult
    func link(_ client: Client) throws -> URL {
        let shared = try install(in: sharedDirectory)
        let directory = userHome.appendingPathComponent(client.skillDirectory, isDirectory: true)
        let destination = directory.appendingPathComponent(folderName, isDirectory: true)
        try files.createDirectory(at: directory, withIntermediateDirectories: true)
        // Some machines already link an entire client skill root to the shared root.
        if directory.resolvingSymlinksInPath().path == sharedDirectory.resolvingSymlinksInPath().path {
            return destination
        }
        do {
            let parent = directory.resolvingSymlinksInPath().pathComponents
            // Keep the final component as the shared entry so upgrades and shared links keep working.
            let target = sharedDirectory.resolvingSymlinksInPath().pathComponents + [folderName]
            let common = zip(parent, target).prefix(while: { $0.0 == $0.1 }).count
            let relativeTarget = Array(repeating: "..", count: parent.count - common) + target.dropFirst(common)
            try files.createSymbolicLink(atPath: destination.path, withDestinationPath: relativeTarget.joined(separator: "/"))
        } catch let error as CocoaError where error.code == .fileWriteFileExists {
            guard linkTarget(at: destination)?.resolvingSymlinksInPath().path == shared.resolvingSymlinksInPath().path else {
                throw Conflict(destination: destination)
            }
        }
        return destination
    }

    func clientLinkStatus(_ client: Client, verifySymlinkTarget: Bool = false) -> ClientLinkStatus {
        clientLinkStatus(client, sharedExisting: nil, verifySymlinkTarget: verifySymlinkTarget)
    }

    private func clientLinkStatus(_ client: Client, sharedExisting: Existing?, verifySymlinkTarget: Bool = false) -> ClientLinkStatus {
        let directory = userHome.appendingPathComponent(client.skillDirectory, isDirectory: true)
        let destination = directory.appendingPathComponent(folderName, isDirectory: true)
        let resolvedShared = { sharedExisting ?? existing(at: sharedDestination, verifySymlinkTarget: verifySymlinkTarget) }
        if directory.resolvingSymlinksInPath().path == sharedDirectory.resolvingSymlinksInPath().path {
            return clientLinkStatus(forShared: resolvedShared())
        }
        if let rawTarget = try? files.destinationOfSymbolicLink(atPath: destination.path) {
            guard pointsToSharedDestination(rawTarget, relativeTo: directory) else {
                return .conflict
            }
            return clientLinkStatus(forShared: resolvedShared())
        }
        do {
            _ = try files.attributesOfItem(atPath: destination.path)
            return .conflict
        } catch let error as CocoaError where error.code == .fileNoSuchFile || error.code == .fileReadNoSuchFile {
            return .notLinked
        } catch {
            return .conflict
        }
    }

    private func clientLinkStatus(forShared shared: Existing) -> ClientLinkStatus {
        switch shared {
        case .current, .linked, .relink, .upgrade:
            .linked
        case .unverifiedLink:
            .unverifiedLink
        case .available:
            .notLinked
        case .conflict:
            .conflict
        }
    }

    private func isSharedDestinationPath(_ destination: URL) -> Bool {
        if destination.standardizedFileURL.path == sharedDestination.standardizedFileURL.path {
            return true
        }
        return destination.lastPathComponent == folderName
            && destination.deletingLastPathComponent().resolvingSymlinksInPath().standardizedFileURL.path
                == sharedDirectory.resolvingSymlinksInPath().standardizedFileURL.path
    }

    private func pointsToSharedDestination(_ rawTarget: String, relativeTo parentDirectory: URL) -> Bool {
        let candidates = sharedDestinationPaths()
        if candidates.contains(resolveRawLinkTarget(rawTarget, relativeTo: parentDirectory).path) {
            return true
        }
        let resolvedParent = parentDirectory.resolvingSymlinksInPath().standardizedFileURL
        return candidates.contains(resolveRawLinkTarget(rawTarget, relativeTo: resolvedParent).path)
    }

    private func sharedDestinationPaths() -> Set<String> {
        var paths: Set<String> = [
            sharedDestination.standardizedFileURL.path,
            userHome.resolvingSymlinksInPath().standardizedFileURL
                .appendingPathComponent(".agents/skills", isDirectory: true)
                .appendingPathComponent(folderName, isDirectory: true).standardizedFileURL.path,
            sharedDirectory.resolvingSymlinksInPath().standardizedFileURL
                .appendingPathComponent(folderName, isDirectory: true).standardizedFileURL.path,
        ]
        if let sharedRootTarget = linkTarget(at: sharedDirectory) {
            paths.insert(
                sharedRootTarget.appendingPathComponent(folderName, isDirectory: true).standardizedFileURL.path
            )
        }
        return paths
    }

    private func resolveRawLinkTarget(_ rawTarget: String, relativeTo parentDirectory: URL) -> URL {
        let base = URL(fileURLWithPath: parentDirectory.path, isDirectory: true)
        return URL(fileURLWithPath: rawTarget, relativeTo: base).standardizedFileURL
    }

    private func linkTarget(at url: URL) -> URL? {
        guard let path = try? files.destinationOfSymbolicLink(atPath: url.path) else { return nil }
        return resolveRawLinkTarget(path, relativeTo: url.deletingLastPathComponent())
    }

    private func isEquationLabSkill(at url: URL) -> Bool {
        let manifestURL = url.appendingPathComponent("SKILL.md")
        guard let manifest = readUTF8File(at: manifestURL, maxBytes: Self.maxSkillManifestBytes, followSymlinks: true),
              manifest.hasPrefix("---\n"),
              let end = manifest.range(of: "\n---", range: manifest.index(after: manifest.startIndex)..<manifest.endIndex) else {
            return false
        }
        let runURL = url.appendingPathComponent("scripts/run")
        let runFD = Darwin.open(runURL.path, O_RDONLY | O_NONBLOCK | O_CLOEXEC)
        guard runFD >= 0 else { return false }
        defer { Darwin.close(runFD) }
        var info = stat()
        guard Darwin.fstat(runFD, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG else {
            return false
        }
        return manifest[..<end.lowerBound].split(whereSeparator: \.isNewline).contains("name: equation-lab")
    }

    private func payloadChecksum(at directory: URL) -> String? {
        guard (try? files.attributesOfItem(atPath: directory.path)[.type] as? FileAttributeType) == .typeDirectory else {
            return nil
        }
        // Resolve ancestor symlinks (for example when ~/.agents/skills itself is a symlink)
        // so the prefix matches the canonical URLs emitted by FileManager.enumerator.
        let root = directory.resolvingSymlinksInPath().standardizedFileURL
        let keys: [URLResourceKey] = [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey, .fileSizeKey]
        var readError = false
        guard let entries = files.enumerator(at: root, includingPropertiesForKeys: keys, errorHandler: { _, _ in
            readError = true
            return false
        }) else { return nil }
        var manifest = [String]()
        var entryCount = 0
        var totalBytes = 0
        let prefix = root.path.hasSuffix("/") ? root.path : root.path + "/"
        for case let entry as URL in entries {
            entryCount += 1
            guard entryCount <= Self.maxPayloadEntries else { return nil }
            let path = entry.standardizedFileURL.path
            guard path.hasPrefix(prefix), let attributes = try? entry.resourceValues(forKeys: Set(keys)),
                  attributes.isSymbolicLink == false else { return nil }
            let relative = String(path.dropFirst(prefix.count))
            if relative == appPointer || relative == checksumFile || entry.lastPathComponent == ".DS_Store" {
                guard attributes.isRegularFile == true else { return nil }
                continue
            }
            if attributes.isDirectory == true { continue }
            guard attributes.isRegularFile == true, !relative.contains(where: \.isNewline),
                  !relative.contains("\t") else { return nil }
            if let fileSize = attributes.fileSize, fileSize > Self.maxPayloadFileBytes { return nil }
            guard let data = readRegularFile(at: entry, maxBytes: Self.maxPayloadFileBytes, followSymlinks: false) else {
                return nil
            }
            totalBytes += data.count
            guard totalBytes <= Self.maxPayloadTotalBytes else { return nil }
            manifest.append(relative + "\t" + sha256(data) + "\n")
        }
        return readError ? nil : sha256(Data(manifest.sorted().joined().utf8))
    }

    private func readUTF8File(at url: URL, maxBytes: Int, followSymlinks: Bool) -> String? {
        guard let data = readRegularFile(at: url, maxBytes: maxBytes, followSymlinks: followSymlinks) else {
            return nil
        }
        return String(data: data, encoding: .utf8)
    }

    private func readRegularFile(at url: URL, maxBytes: Int, followSymlinks: Bool) -> Data? {
        var flags = O_RDONLY | O_NONBLOCK | O_CLOEXEC
        if !followSymlinks { flags |= O_NOFOLLOW }
        let fd = Darwin.open(url.path, flags)
        guard fd >= 0 else { return nil }
        defer { Darwin.close(fd) }
        var info = stat()
        guard Darwin.fstat(fd, &info) == 0,
              (info.st_mode & S_IFMT) == S_IFREG,
              info.st_size >= 0,
              info.st_size <= Int64(maxBytes) else {
            return nil
        }
        let expectedSize = Int(info.st_size)
        if expectedSize == 0 { return Data() }
        var data = Data()
        data.reserveCapacity(expectedSize)
        var buffer = [UInt8](repeating: 0, count: min(expectedSize, 65_536))
        while true {
            let count = buffer.withUnsafeMutableBytes { raw -> Int in
                guard let base = raw.baseAddress else { return -1 }
                return Darwin.read(fd, base, raw.count)
            }
            if count > 0 {
                if data.count + count > maxBytes { return nil }
                data.append(buffer, count: count)
            } else if count == 0 {
                break
            } else if errno == EINTR {
                continue
            } else {
                return nil
            }
        }
        return data
    }

    private func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private func writeAppPointer(in directory: URL) throws {
        try (resources.path + "\n").write(to: directory.appendingPathComponent(appPointer), atomically: true, encoding: .utf8)
    }
}

// MARK: - User CLI and MCP

extension EquationLabSkillInstallation {
    enum CliStatus: Equatable, Sendable {
        case installed(target: URL, inPath: Bool)
        case upgrade(currentTarget: URL)
        case missing
        case conflict(URL)
    }

    enum MCPFormat: CaseIterable, Sendable {
        case json, claude, codex
    }

    struct CLIConfiguration: Equatable, Sendable {
        let status: CliStatus
        let command: URL
        let inPath: Bool

        var doctorCommand: String {
            if case .installed(_, true) = status { return "equationlab doctor" }
            return shellQuote(command.path) + " doctor"
        }
    }

    static let pathExport = #"export PATH="$HOME/.local/bin:$PATH""#
    private static let cliName = "equationlab"
    private static let cliOwner = "com.equationlab.cli-target"
    private var cliDirectory: URL { userHome.appendingPathComponent(".local/bin", isDirectory: true) }
    var cliDestination: URL { cliDirectory.appendingPathComponent(Self.cliName, isDirectory: false) }

    private static func shellQuote(_ path: String) -> String {
        "'" + path.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }

    // Finder-launched apps often inherit launchd's PATH. Probe only from the
    // integration sheet, off the main thread, never from the editor badge.
    func shellSearchPath() -> String {
        let environment = ProcessInfo.processInfo.environment
        let inherited = environment["PATH"] ?? ""
        guard userHome.path == files.homeDirectoryForCurrentUser.path,
              let shell = environment["SHELL"],
              ["zsh", "bash", "sh"].contains(URL(fileURLWithPath: shell).lastPathComponent),
              shell.hasPrefix("/") else { return inherited }
        let process = Process()
        let output = Pipe()
        process.executableURL = URL(fileURLWithPath: shell)
        process.currentDirectoryURL = userHome
        process.arguments = ["-ilc", #"builtin printf '\000%s\000' "$PATH""#]
        process.standardInput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        process.standardOutput = output
        let done = DispatchSemaphore(value: 0)
        process.terminationHandler = { _ in done.signal() }
        do { try process.run() } catch { return inherited }
        guard done.wait(timeout: .now() + 1.5) == .success else {
            if process.isRunning { process.terminate() }
            return inherited
        }
        // Ignore startup chatter. A background job from a profile can retain
        // the pipe, so never wait for EOF.
        let fd = output.fileHandleForReading.fileDescriptor
        guard fcntl(fd, F_SETFL, O_NONBLOCK) == 0 else { return inherited }
        var buffer = [UInt8](repeating: 0, count: 65_536)
        let count = Darwin.read(fd, &buffer, buffer.count)
        guard count > 0, let start = buffer[..<count].firstIndex(of: 0),
              let end = buffer[(start + 1)..<count].firstIndex(of: 0),
              let path = String(bytes: buffer[(start + 1)..<end], encoding: .utf8) else { return inherited }
        return path
    }

    static func mcpSnippet(_ format: MCPFormat, command: URL) -> String {
        switch format {
        case .json:
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.withoutEscapingSlashes]
            // Encode just the path so the preview stays compact even for long app paths.
            guard let data = try? encoder.encode(command.path) else { return "" }
            let path = String(decoding: data, as: UTF8.self)
            return """
            { "mcpServers": {
              "equation-lab": { "command": \(path), "args": ["mcp"] }
            } }
            """
        case .claude, .codex:
            let tool = format == .claude ? "claude" : "codex"
            return "\(tool) mcp add equation-lab -- \(shellQuote(command.path)) mcp"
        }
    }

    func cliStatus(path: String = ProcessInfo.processInfo.environment["PATH"] ?? "") -> CliStatus {
        cliConfiguration(path: path).status
    }

    func cliConfiguration(
        path: String = ProcessInfo.processInfo.environment["PATH"] ?? "",
        shared: Existing? = nil
    ) -> CLIConfiguration {
        let inPath = cliIsFirstInPath(path)
        let target = cliTarget(shared: shared ?? existing(at: sharedDestination, verifySymlinkTarget: false))
        let status: CliStatus
        do {
            status = try withCLIBin(create: false) { bin -> CliStatus in
                guard let current = try managedCLITarget(in: bin) else { return .missing }
                guard current.path == target.path, isLauncher(target) else {
                    return .upgrade(currentTarget: current)
                }
                return .installed(target: target, inPath: inPath)
            } ?? .missing
        } catch {
            status = .conflict(cliDestination)
        }
        let command = if case .installed = status { cliDestination } else { target }
        return CLIConfiguration(status: status, command: command, inPath: inPath)
    }

    private func cliIsFirstInPath(_ path: String) -> Bool {
        let directory = cliDirectory.standardizedFileURL.path
        for entry in path.split(separator: ":", omittingEmptySubsequences: false) {
            let bin = URL(fileURLWithPath: entry.isEmpty ? "." : String(entry), isDirectory: true)
            // The setup sheet also shows PATH guidance before the shortcut exists.
            if bin.standardizedFileURL.path == directory { return true }
            let candidate = bin.appendingPathComponent(Self.cliName, isDirectory: false)
            if isLauncher(candidate) {
                return candidate.resolvingSymlinksInPath().path == cliDestination.resolvingSymlinksInPath().path
            }
        }
        return false
    }

    private func isLauncher(_ url: URL) -> Bool {
        var info = stat()
        return stat(url.path, &info) == 0 && info.st_mode & S_IFMT == S_IFREG
            && files.isExecutableFile(atPath: url.path)
    }

    private func cliTarget(shared: Existing) -> URL {
        let bundled = source.appendingPathComponent("scripts/run", isDirectory: false)
        switch shared {
        case .current:
            break
        case .linked:
            // A manual link identifies a Skill by name, but its scripts may predate MCP.
            let linked = sharedDestination.resolvingSymlinksInPath()
            guard let checksum = payloadChecksum(at: linked), checksum == payloadChecksum(at: source) else {
                return bundled
            }
            let pointer = linked.appendingPathComponent(appPointer)
            if files.fileExists(atPath: pointer.path),
               readUTF8File(at: pointer, maxBytes: Self.maxMetadataBytes, followSymlinks: false) != resources.path + "\n" {
                return bundled
            }
        case .upgrade, .relink, .available, .unverifiedLink, .conflict:
            return bundled
        }
        let run = sharedDestination.appendingPathComponent("scripts/run", isDirectory: false)
        return isLauncher(run) ? run : bundled
    }

    @discardableResult
    func installCLI() throws -> URL {
        try updateCLI(onlyIfInstalled: false)
        return cliDestination
    }

    private func updateCLI(onlyIfInstalled: Bool) throws {
        try withCLIBin(create: !onlyIfInstalled) { bin in
            let current = try managedCLITarget(in: bin)
            if onlyIfInstalled && current == nil { return }
            let target = cliTarget(shared: existing(at: sharedDestination))
            guard isLauncher(target) else { throw CocoaError(.fileReadNoSuchFile) }
            guard current?.path != target.path else { return }
            let temporary = ".equationlab-\(UUID().uuidString)"
            guard symlinkat(target.path, bin, temporary) == 0 else { throw Self.cliError() }
            do {
                let fd = openat(bin, temporary, O_SYMLINK | O_RDONLY | O_CLOEXEC)
                guard fd >= 0 else { throw Self.cliError() }
                defer { Darwin.close(fd) }
                guard fsetxattr(fd, Self.cliOwner, target.path, target.path.utf8.count, 0, XATTR_CREATE) == 0
                else { throw Self.cliError() }
                let flags = current == nil ? RENAME_EXCL : RENAME_SWAP
                guard renameatx_np(bin, temporary, bin, Self.cliName, UInt32(flags)) == 0 else {
                    if errno == EEXIST { throw Conflict(destination: cliDestination) }
                    throw Self.cliError()
                }
            } catch {
                unlinkat(bin, temporary, 0)
                throw error
            }
            if let current { try removeDisplacedLink(temporary, in: bin, expected: current, replacement: target) }
        }
    }

    func uninstallCLI() throws {
        try withCLIBin(create: false) { bin in
            guard let current = try managedCLITarget(in: bin) else { return }
            let temporary = ".equationlab-\(UUID().uuidString)"
            guard renameatx_np(bin, Self.cliName, bin, temporary, UInt32(RENAME_EXCL)) == 0 else {
                throw Self.cliError()
            }
            try removeDisplacedLink(temporary, in: bin, expected: current, replacement: nil)
        }
    }

    // Check the item actually moved, in case another process replaced the entry after inspection.
    private func removeDisplacedLink(_ name: String, in bin: Int32, expected: URL, replacement: URL?) throws {
        guard (try? managedCLITarget(in: bin, name: name)) == expected else {
            let flags = replacement == nil ? RENAME_EXCL : RENAME_SWAP
            if renameatx_np(bin, name, bin, Self.cliName, UInt32(flags)) == 0,
               let replacement, (try? managedCLITarget(in: bin, name: name)) == replacement {
                unlinkat(bin, name, 0)
            }
            throw Conflict(destination: cliDestination)
        }
        guard unlinkat(bin, name, 0) == 0 else { throw Self.cliError() }
    }

    // The marker belongs to the symlink itself. A stale app path remains identifiable
    // after relocation, while even a lookalike user link is never adopted by suffix.
    private func managedCLITarget(in bin: Int32, name: String = cliName) throws -> URL? {
        var bytes = [UInt8](repeating: 0, count: Int(PATH_MAX))
        let length = readlinkat(bin, name, &bytes, bytes.count)
        if length < 0 && errno == ENOENT { return nil }
        guard length > 0, length < bytes.count,
              let path = String(bytes: bytes.prefix(length), encoding: .utf8), path.hasPrefix("/") else {
            throw Conflict(destination: cliDestination)
        }
        let fd = openat(bin, name, O_SYMLINK | O_RDONLY | O_CLOEXEC | O_NONBLOCK)
        guard fd >= 0 else { throw Conflict(destination: cliDestination) }
        defer { Darwin.close(fd) }
        guard fgetxattr(fd, Self.cliOwner, &bytes, bytes.count, 0, 0) == length,
              bytes.prefix(length).elementsEqual(path.utf8) else { throw Conflict(destination: cliDestination) }
        return URL(fileURLWithPath: path, isDirectory: false)
    }

    // Pin each directory before descending. Neither a redirected .local/bin nor a
    // dangling parent link may cause writes outside this user's home.
    @discardableResult
    private func withCLIBin<T>(create: Bool, _ work: (Int32) throws -> T) throws -> T? {
        let flags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
        var fd = Darwin.open(userHome.path, flags)
        if fd < 0 && errno == ENOENT {
            guard create else { return nil }
            guard mkdir(userHome.path, 0o700) == 0 || errno == EEXIST else { throw Self.cliError() }
            fd = Darwin.open(userHome.path, flags)
        }
        guard fd >= 0 else { throw Conflict(destination: cliDestination) }
        defer { Darwin.close(fd) }
        for part in [".local", "bin"] {
            if create && mkdirat(fd, part, 0o755) != 0 && errno != EEXIST { throw Self.cliError() }
            let child = openat(fd, part, flags)
            if child < 0 && errno == ENOENT && !create { return nil }
            guard child >= 0 else { throw Conflict(destination: cliDestination) }
            Darwin.close(fd)
            fd = child
        }
        return try work(fd)
    }

    private static func cliError() -> NSError {
        NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }
}

enum SkillToolbarBadgeState: Equatable, Sendable {
    case none
    case updateAvailable
    case conflict

    init(shared: EquationLabSkillInstallation.Existing?) {
        switch shared {
        case .upgrade, .relink:
            self = .updateAvailable
        case .conflict:
            self = .conflict
        case .available, .current, .linked, .unverifiedLink, .none:
            self = .none
        }
    }

    init(snapshot: EquationLabSkillInstallation.StatusSnapshot?) {
        self.init(shared: snapshot?.shared)
    }
}
