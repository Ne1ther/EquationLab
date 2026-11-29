import CryptoKit
import Darwin
import XCTest
@testable import EquationLab
@testable import EquationUpdates

final class UpdateInstallPackageTests: XCTestCase {
    private let files = FileManager.default
    private let expected = Data("verified pkg".utf8)
    private let tampered = Data("tampered pkg".utf8)

    func testStagedPackageIsReadOnlyAndIndependentOfTheCachePath() throws {
        let root = try makeStagingRoot()
        let source = root.appendingPathComponent("cached.pkg")
        try expected.write(to: source)
        let staged = try UpdateInstallPackage.stage(manifest(), from: source, in: root)
        defer { staged.discard() }

        let attributes = try files.attributesOfItem(atPath: staged.url.path)
        let directoryAttributes = try files.attributesOfItem(atPath: staged.url.deletingLastPathComponent().path)
        let sourceAttributes = try files.attributesOfItem(atPath: source.path)
        XCTAssertEqual((attributes[.posixPermissions] as? NSNumber)?.intValue, 0o400)
        XCTAssertEqual((directoryAttributes[.posixPermissions] as? NSNumber)?.intValue, 0o500)
        XCTAssertNotEqual(attributes[.systemFileNumber] as? NSNumber, sourceAttributes[.systemFileNumber] as? NSNumber)
        XCTAssertEqual(staged.url.lastPathComponent, manifest().filename)

        try tampered.write(to: source, options: .atomic)
        XCTAssertEqual(try Data(contentsOf: staged.url), expected)
        XCTAssertNoThrow(try staged.validateIdentity())
        staged.discard()
        XCTAssertFalse(files.fileExists(atPath: staged.url.deletingLastPathComponent().path))
        XCTAssertEqual(try Data(contentsOf: source), tampered)
    }

    func testRejectsTamperedSameSizeSourceWithoutLeavingAStagingFile() throws {
        let root = try makeStagingRoot()
        let source = root.appendingPathComponent("cached.pkg")
        try tampered.write(to: source)

        XCTAssertThrowsError(try UpdateInstallPackage.stage(manifest(), from: source, in: root)) { error in
            XCTAssertEqual(error as? UpdateError, .checksumMismatch)
        }
        XCTAssertEqual(try files.contentsOfDirectory(atPath: root.path), [source.lastPathComponent])
    }

    func testRejectsSourceSymlinkAndNamedPipe() throws {
        let root = try makeStagingRoot()
        let source = root.appendingPathComponent("cached.pkg")
        let link = root.appendingPathComponent("link.pkg")
        let pipe = root.appendingPathComponent("pipe.pkg")
        try expected.write(to: source)
        try files.createSymbolicLink(at: link, withDestinationURL: source)
        XCTAssertEqual(mkfifo(pipe.path, 0o600), 0)

        for file in [link, pipe] {
            XCTAssertThrowsError(try manifest().verifyPackage(at: file)) { error in
                XCTAssertEqual(error as? UpdateError, .invalidPackageFile)
            }
            XCTAssertThrowsError(try UpdateInstallPackage.stage(manifest(), from: file, in: root)) { error in
                XCTAssertEqual(error as? UpdateError, .invalidPackageFile)
            }
        }
    }

    func testRejectsAReplacementAtTheVerifiedPathEvenWithIdenticalBytes() throws {
        let root = try makeStagingRoot()
        let source = root.appendingPathComponent("cached.pkg")
        try expected.write(to: source)
        let staged = try UpdateInstallPackage.stage(manifest(), from: source, in: root)
        defer { staged.discard() }
        let parent = staged.url.deletingLastPathComponent()

        try files.setAttributes([.posixPermissions: 0o700], ofItemAtPath: parent.path)
        try expected.write(to: staged.url, options: .atomic)
        try files.setAttributes([.posixPermissions: 0o400], ofItemAtPath: staged.url.path)
        try files.setAttributes([.posixPermissions: 0o500], ofItemAtPath: parent.path)

        XCTAssertThrowsError(try staged.validateIdentity()) { error in
            XCTAssertEqual(error as? UpdateError, .invalidPackageFile)
        }
    }

    func testRejectsAnInPlaceWriteWithOriginalInodeAndPermissions() throws {
        let root = try makeStagingRoot()
        let source = root.appendingPathComponent("cached.pkg")
        try expected.write(to: source)
        let staged = try UpdateInstallPackage.stage(manifest(), from: source, in: root)
        defer { staged.discard() }
        let inode = try files.attributesOfItem(atPath: staged.url.path)[.systemFileNumber] as? NSNumber

        try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: staged.url.path)
        let handle = try FileHandle(forWritingTo: staged.url)
        defer { try? handle.close() }
        try handle.write(contentsOf: tampered)
        try files.setAttributes([.posixPermissions: 0o400], ofItemAtPath: staged.url.path)

        XCTAssertEqual(try files.attributesOfItem(atPath: staged.url.path)[.systemFileNumber] as? NSNumber, inode)
        XCTAssertThrowsError(try staged.validateIdentity()) { error in
            XCTAssertEqual(error as? UpdateError, .invalidPackageFile)
        }
    }

    func testPrunerKeepsRecentStagingAndNeverFollowsASymlink() throws {
        let root = try makeStagingRoot()
        let source = root.appendingPathComponent("cached.pkg")
        try expected.write(to: source)
        let expired = try UpdateInstallPackage.stage(manifest(), from: source, in: root)
        let recent = try UpdateInstallPackage.stage(manifest(), from: source, in: root)
        defer { expired.discard(); recent.discard() }
        let expiredDirectory = expired.url.deletingLastPathComponent()
        let old = Date().addingTimeInterval(-8 * 24 * 60 * 60)
        try files.setAttributes([.modificationDate: old], ofItemAtPath: expiredDirectory.path)
        let external = root.appendingPathComponent("unrelated", isDirectory: true)
        try files.createDirectory(at: external, withIntermediateDirectories: false)
        let unrelatedPackage = external.appendingPathComponent(manifest().filename)
        try expected.write(to: unrelatedPackage)
        try files.setAttributes([.modificationDate: old], ofItemAtPath: external.path)
        let symlink = root.appendingPathComponent("EquationLab-install-\(UUID().uuidString)", isDirectory: true)
        try files.createSymbolicLink(at: symlink, withDestinationURL: external)

        UpdateInstallPackage.pruneExpired(in: root)

        XCTAssertFalse(files.fileExists(atPath: expiredDirectory.path))
        XCTAssertNoThrow(try recent.validateIdentity())
        XCTAssertEqual(try Data(contentsOf: unrelatedPackage), expected)
        XCTAssertEqual(try files.attributesOfItem(atPath: symlink.path)[.type] as? FileAttributeType, .typeSymbolicLink)
    }

    private func makeStagingRoot() throws -> URL {
        let root = files.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try files.createDirectory(at: root, withIntermediateDirectories: false)
        addTeardownBlock { try FileManager.default.removeItem(at: root) }
        return root
    }

    private func manifest() -> UpdateManifest {
        let hash = SHA256.hash(data: expected).map { String(format: "%02x", $0) }.joined()
        return UpdateManifest(
            schema: "equationlab.update.v1", version: "0.7.11", build: 115,
            architecture: "arm64", minimumMacOS: "14.0", filename: "Equation-Lab-0.7.11.pkg",
            size: Int64(expected.count), sha256: hash,
            url: URL(string: "https://github.com/Ne1ther/EquationLab/releases/download/v0.7.11/Equation-Lab-0.7.11.pkg")!,
            notesZH: "更新", notesEN: "Update"
        )
    }
}
