import Foundation
import CryptoKit
import Darwin

public enum UpdateError: Error, Equatable, Sendable {
    case invalidVersion, invalidManifest, invalidSignature, incompatibleSystem, checksumMismatch
    case http(Int), downloadTooLarge
    case invalidServerResponse, untrustedDownloadURL, invalidPackageFile
    case downloadIncomplete(expected: Int64, actual: Int64)
    case localRead(code: Int), localSave(code: Int), installerLaunch(code: Int?), installerLaunchTimedOut, quitForInstall
}

public struct ReleaseVersion: Comparable, Equatable, Sendable {
    public let parts: [Int]
    public init(_ value: String) throws {
        let pieces = value.split(separator: ".", omittingEmptySubsequences: false)
        guard pieces.count == 3, pieces.allSatisfy({ !$0.isEmpty && $0.allSatisfy({ $0.isASCII && $0.isNumber }) }),
              pieces.allSatisfy({ Int($0) != nil }) else { throw UpdateError.invalidVersion }
        parts = pieces.map { Int($0)! }
    }
    public static func < (lhs: Self, rhs: Self) -> Bool { lhs.parts.lexicographicallyPrecedes(rhs.parts) }
}

public struct UpdateManifest: Codable, Equatable, Sendable {
    public let schema: String
    public let version: String
    public let build: Int
    public let architecture: String
    public let minimumMacOS: String
    public let filename: String
    public let size: Int64
    public let sha256: String
    public let url: URL
    public let notesZH: String
    public let notesEN: String
    public var releaseURL: URL { URL(string: "https://github.com/Ne1ther/EquationLab/releases/tag/v\(version)")! }

    public static func verified(_ data: Data, publicKey: String = UpdateTrust.publicKey) throws -> Self {
        struct Envelope: Decodable { let schema: String; let payload: String; let signature: String? }
        guard data.count <= 128 * 1024, let envelope = try? JSONDecoder().decode(Envelope.self, from: data),
              envelope.schema == "equationlab.signed-update.v1",
              let payload = Data(base64Encoded: envelope.payload) else { throw UpdateError.invalidManifest }
        guard let encodedSignature = envelope.signature, let signature = Data(base64Encoded: encodedSignature),
              let keyData = Data(base64Encoded: publicKey), let key = try? Curve25519.Signing.PublicKey(rawRepresentation: keyData),
              key.isValidSignature(signature, for: payload) else { throw UpdateError.invalidSignature }
        guard let manifest = try? JSONDecoder().decode(Self.self, from: payload) else { throw UpdateError.invalidManifest }
        try manifest.validate()
        return manifest
    }

    public func validate() throws {
        do {
            _ = try ReleaseVersion(version)
            _ = try osVersion()
        } catch {
            throw UpdateError.invalidManifest
        }
        let expectedFilename = "Equation-Lab-\(version).pkg"
        guard schema == "equationlab.update.v1", build > 0, architecture == "arm64",
              filename == expectedFilename, size > 0, size <= 500 * 1024 * 1024,
              sha256.count == 64, sha256.allSatisfy({ "0123456789abcdef".contains($0) }),
              url.absoluteString == "https://github.com/Ne1ther/EquationLab/releases/download/v\(version)/\(expectedFilename)",
              notesZH.count <= 8000, notesEN.count <= 8000 else { throw UpdateError.invalidManifest }
    }

    private func osVersion() throws -> ReleaseVersion {
        let parts = minimumMacOS.split(separator: ".", omittingEmptySubsequences: false)
        guard (2...3).contains(parts.count) else { throw UpdateError.invalidManifest }
        return try ReleaseVersion(parts.count == 2 ? minimumMacOS + ".0" : minimumMacOS)
    }
    public func isNewer(than version: String, build installedBuild: Int) throws -> Bool {
        let remote = try ReleaseVersion(self.version), local = try ReleaseVersion(version)
        return remote > local || remote == local && build > installedBuild
    }
    public func supports(os: OperatingSystemVersion) throws -> Bool {
        let current = try ReleaseVersion("\(os.majorVersion).\(os.minorVersion).\(os.patchVersion)")
        return current >= (try osVersion())
    }
    public func verifyPackage(at file: URL) throws {
        let fd = Darwin.open(file.path, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else {
            if errno == ELOOP { throw UpdateError.invalidPackageFile }
            throw UpdateError.localRead(code: Int(errno))
        }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? handle.close() }
        var info = stat()
        guard fstat(fd, &info) == 0 else { throw UpdateError.localRead(code: Int(errno)) }
        guard info.st_mode & S_IFMT == S_IFREG else { throw UpdateError.invalidPackageFile }
        try verifyPackage(reading: handle, size: info.st_size)
    }

    package func verifyPackage(reading handle: FileHandle, size actual: Int64) throws {
        guard actual == size else { throw UpdateError.downloadIncomplete(expected: size, actual: actual) }
        do {
            var hash = SHA256()
            var remaining = size
            while remaining > 0 {
                guard let data = try handle.read(upToCount: Int(min(remaining, 1024 * 1024))), !data.isEmpty else {
                    throw UpdateError.downloadIncomplete(expected: size, actual: size - remaining)
                }
                hash.update(data: data)
                remaining -= Int64(data.count)
            }
            guard try handle.read(upToCount: 1)?.isEmpty != false else { throw UpdateError.invalidPackageFile }
            guard hash.finalize().map({ String(format: "%02x", $0) }).joined() == sha256 else { throw UpdateError.checksumMismatch }
        } catch let error as UpdateError {
            throw error
        } catch {
            throw UpdateError.localRead(code: (error as NSError).code)
        }
    }
}

public enum UpdateNetworkPolicy {
    public static func allows(_ url: URL) -> Bool {
        url.scheme == "https" && url.user == nil && url.password == nil && (url.port == nil || url.port == 443) &&
        ["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"].contains(url.host?.lowercased() ?? "")
    }
    public static func shouldCheck(lastAttempt: Date?, now: Date = Date()) -> Bool {
        guard let lastAttempt else { return true }
        return now.timeIntervalSince(lastAttempt) >= 24 * 60 * 60 || lastAttempt > now
    }
}
