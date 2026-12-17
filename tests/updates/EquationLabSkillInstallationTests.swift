import AppKit
import Darwin
import SwiftUI
import XCTest
@testable import EquationLab

final class EquationLabSkillInstallationTests: XCTestCase {
    private let fixtureSkill = "---\nname: equation-lab\ndescription: Fixture\n---\n"

    func testInstallsUnderSelectedHomeAndIsIdempotent() throws {
        try withFixture { installer in
            XCTAssertEqual(installer.sharedDestination.path, installer.userHome.path + "/.agents/skills/equation-lab")
            XCTAssertEqual(installer.existing(at: installer.sharedDestination), .available)
            let installed = try installer.install(in: installer.sharedDirectory)
            XCTAssertEqual(installed, installer.sharedDestination)
            XCTAssertEqual(installer.existing(at: installed), .current)
            XCTAssertEqual(try String(contentsOf: installed.appendingPathComponent("SKILL.md"), encoding: .utf8), fixtureSkill)
            XCTAssertEqual(try String(contentsOf: installed.appendingPathComponent(".equation-lab-resources"), encoding: .utf8), installer.resources.path + "\n")
            XCTAssertEqual(try installer.install(in: installer.sharedDirectory), installed)
            XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: installer.sharedDirectory.path), ["equation-lab"])

            let pointer = installed.appendingPathComponent(".equation-lab-resources")
            try "/previous/Equation Lab.app/Contents/Resources\n".write(to: pointer, atomically: true, encoding: .utf8)
            XCTAssertEqual(installer.existing(at: installed), .relink)
            XCTAssertEqual(try installer.install(in: installer.sharedDirectory), installed)
            XCTAssertEqual(installer.existing(at: installed), .current)
            XCTAssertEqual(try String(contentsOf: pointer, encoding: .utf8), installer.resources.path + "\n")
        }
    }

    func testProtectsUserEditsAndDanglingLinksAtSameSkillName() throws {
        try withFixture { installer in
            let installed = try installer.install(in: installer.sharedDirectory)
            let readme = installed.appendingPathComponent("SKILL.md")
            try "User changes".write(to: readme, atomically: true, encoding: .utf8)
            XCTAssertEqual(installer.existing(at: installed), .conflict)
            XCTAssertThrowsError(try installer.install(in: installer.sharedDirectory)) {
                XCTAssertTrue($0 is EquationLabSkillInstallation.Conflict)
            }
            XCTAssertEqual(try String(contentsOf: readme, encoding: .utf8), "User changes")

            let directory = installer.userHome.appendingPathComponent("Export Folder", isDirectory: true)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let link = directory.appendingPathComponent("equation-lab")
            let target = directory.appendingPathComponent("unavailable")
            try FileManager.default.createSymbolicLink(at: link, withDestinationURL: target)
            XCTAssertEqual(installer.existing(at: link), .conflict)
            XCTAssertThrowsError(try installer.install(in: directory))
            XCTAssertEqual(try FileManager.default.destinationOfSymbolicLink(atPath: link.path), target.path)
        }
    }

    func testSharesOneCopyAcrossClientsAndPreservesExistingFolders() throws {
        try withFixture { installer in
            let files = FileManager.default
            let claude = try installer.link(.claude)
            let antigravity = try installer.link(.antigravity)
            let workbuddy = try installer.link(.workbuddy)
            XCTAssertEqual(claude.path, installer.userHome.path + "/.claude/skills/equation-lab")
            XCTAssertEqual(antigravity.path, installer.userHome.path + "/.gemini/config/skills/equation-lab")
            XCTAssertEqual(workbuddy.path, installer.userHome.path + "/.workbuddy/skills/equation-lab")
            for (link, target) in [(claude, "../../.agents/skills/equation-lab"),
                                   (antigravity, "../../../.agents/skills/equation-lab"),
                                   (workbuddy, "../../.agents/skills/equation-lab")] {
                XCTAssertEqual(try files.destinationOfSymbolicLink(atPath: link.path), target)
                XCTAssertEqual(try String(contentsOf: link.appendingPathComponent("SKILL.md"), encoding: .utf8), fixtureSkill)
            }
            XCTAssertEqual(try installer.link(.claude), claude)
            XCTAssertEqual(try installer.link(.workbuddy), workbuddy)

            try files.removeItem(at: claude)
            try files.createDirectory(at: claude, withIntermediateDirectories: false)
            let customized = claude.appendingPathComponent("SKILL.md")
            try "Local skill".write(to: customized, atomically: true, encoding: .utf8)
            XCTAssertThrowsError(try installer.link(.claude)) {
                XCTAssertEqual(($0 as? EquationLabSkillInstallation.Conflict)?.destination, claude)
            }
            XCTAssertEqual(try String(contentsOf: customized, encoding: .utf8), "Local skill")
        }
    }

    func testPreservesAnExistingSharedLink() throws {
        try withFixture { installer in
            let files = FileManager.default
            try files.createDirectory(at: installer.sharedDirectory, withIntermediateDirectories: true)
            try files.createSymbolicLink(at: installer.sharedDestination, withDestinationURL: installer.source)
            XCTAssertEqual(installer.existing(at: installer.sharedDestination), .linked)
            XCTAssertEqual(try installer.install(in: installer.sharedDirectory), installer.sharedDestination)
            let claude = try installer.link(.claude)
            XCTAssertEqual(claude.resolvingSymlinksInPath(), installer.source.resolvingSymlinksInPath())
            XCTAssertFalse(files.fileExists(atPath: installer.source.appendingPathComponent(".equation-lab-resources").path))
        }
    }

    func testUpgradesAppManagedCopyWithoutBreakingClientLink() throws {
        try withFixture { installer in
            let claude = try installer.link(.claude)
            let newSkill = fixtureSkill + "\nUpdated\n"
            try newSkill.write(to: installer.source.appendingPathComponent("SKILL.md"), atomically: true, encoding: .utf8)
            XCTAssertEqual(installer.existing(at: installer.sharedDestination), .upgrade)
            _ = try installer.install(in: installer.sharedDirectory)
            XCTAssertEqual(installer.existing(at: installer.sharedDestination), .current)
            XCTAssertEqual(claude.resolvingSymlinksInPath(), installer.sharedDestination.resolvingSymlinksInPath())
            XCTAssertEqual(try String(contentsOf: claude.appendingPathComponent("SKILL.md"), encoding: .utf8), newSkill)
        }
    }

    func testClientLinksFollowSharedCopyAfterMovingToAnotherHome() throws {
        try withFixture { installer in
            let files = FileManager.default
            for client in EquationLabSkillInstallation.Client.allCases { try installer.link(client) }
            let movedHome = installer.userHome.deletingLastPathComponent()
                .appendingPathComponent("用户 B", isDirectory: true)
            try files.moveItem(at: installer.userHome, to: movedHome)
            let receiver = EquationLabSkillInstallation(resources: installer.resources, userHome: movedHome)
            for client in EquationLabSkillInstallation.Client.allCases {
                let link = try receiver.link(client)
                XCTAssertEqual(link.resolvingSymlinksInPath(), receiver.sharedDestination.resolvingSymlinksInPath())
                XCTAssertEqual(try String(contentsOf: link.appendingPathComponent("SKILL.md"), encoding: .utf8), fixtureSkill)
            }
        }
    }

    func testIgnoresOnlyRegularDSStoreWhileProtectingHiddenFilesSymlinksAndEdits() throws {
        try withFixture { installer in
            let files = FileManager.default
            let installed = try installer.install(in: installer.sharedDirectory)
            let rootDS = installed.appendingPathComponent(".DS_Store")
            let nestedDS = installed.appendingPathComponent("scripts/.DS_Store")
            try Data([0, 0, 0, 1]).write(to: rootDS)
            try Data([0, 0, 0, 2]).write(to: nestedDS)
            XCTAssertEqual(installer.existing(at: installed), .current)

            // Other hidden files must still be treated as user modifications.
            let hiddenNote = installed.appendingPathComponent(".notes")
            try "keep me".write(to: hiddenNote, atomically: true, encoding: .utf8)
            XCTAssertEqual(installer.existing(at: installed), .conflict)
            try files.removeItem(at: hiddenNote)
            XCTAssertEqual(installer.existing(at: installed), .current)

            // A symlink named .DS_Store must not be ignored.
            try files.removeItem(at: rootDS)
            try files.createSymbolicLink(at: rootDS, withDestinationURL: installed.appendingPathComponent("SKILL.md"))
            XCTAssertEqual(installer.existing(at: installed), .conflict)
            try files.removeItem(at: rootDS)
            XCTAssertEqual(installer.existing(at: installed), .current)

            // A directory named .DS_Store must not be ignored.
            try files.createDirectory(at: rootDS, withIntermediateDirectories: false)
            XCTAssertEqual(installer.existing(at: installed), .conflict)
            try files.removeItem(at: rootDS)
            XCTAssertEqual(installer.existing(at: installed), .current)

            // Regular .DS_Store still permits an upgrade of an unmodified copy.
            try Data([0, 0, 0, 3]).write(to: rootDS)
            let updatedSkill = fixtureSkill + "\nUpgraded\n"
            try updatedSkill.write(to: installer.source.appendingPathComponent("SKILL.md"), atomically: true, encoding: .utf8)
            XCTAssertEqual(installer.existing(at: installed), .upgrade)
        }
    }

    func testWorkBuddyLinkingStatusVerificationAndConflictPreservation() throws {
        try withFixture { installer in
            let files = FileManager.default
            XCTAssertEqual(installer.clientLinkStatus(.workbuddy), .notLinked)
            XCTAssertEqual(installer.statusSnapshot().linkStatus(for: .workbuddy), .notLinked)
            XCTAssertFalse(files.fileExists(atPath: installer.userHome.path))

            let workbuddy = try installer.link(.workbuddy)
            XCTAssertEqual(workbuddy.path, installer.userHome.path + "/.workbuddy/skills/equation-lab")
            XCTAssertEqual(try files.destinationOfSymbolicLink(atPath: workbuddy.path), "../../.agents/skills/equation-lab")
            XCTAssertEqual(try String(contentsOf: workbuddy.appendingPathComponent("SKILL.md"), encoding: .utf8), fixtureSkill)

            let linkedSnapshot = installer.statusSnapshot(verifySymlinkTarget: true)
            XCTAssertEqual(linkedSnapshot.shared, .current)
            XCTAssertEqual(linkedSnapshot.linkStatus(for: .workbuddy), .linked)
            XCTAssertEqual(installer.clientLinkStatus(.workbuddy), .linked)
            XCTAssertEqual(try installer.link(.workbuddy), workbuddy)

            // Replace WorkBuddy link with an existing custom directory and verify conflict preservation.
            try files.removeItem(at: workbuddy)
            try files.createDirectory(at: workbuddy, withIntermediateDirectories: false)
            let customSkill = workbuddy.appendingPathComponent("SKILL.md")
            try "Custom WorkBuddy skill".write(to: customSkill, atomically: true, encoding: .utf8)

            XCTAssertEqual(installer.clientLinkStatus(.workbuddy), .conflict)
            XCTAssertEqual(installer.statusSnapshot().linkStatus(for: .workbuddy), .conflict)
            XCTAssertThrowsError(try installer.link(.workbuddy)) {
                XCTAssertEqual(($0 as? EquationLabSkillInstallation.Conflict)?.destination, workbuddy)
            }
            XCTAssertEqual(try String(contentsOf: customSkill, encoding: .utf8), "Custom WorkBuddy skill")

            // A symlink pointing elsewhere under WorkBuddy is also detected as a conflict and preserved.
            try files.removeItem(at: workbuddy)
            let externalTarget = installer.userHome.appendingPathComponent("other-workbuddy-skill", isDirectory: true)
            try files.createDirectory(at: externalTarget, withIntermediateDirectories: true)
            try files.createSymbolicLink(at: workbuddy, withDestinationURL: externalTarget)
            XCTAssertEqual(installer.clientLinkStatus(.workbuddy), .conflict)
            XCTAssertThrowsError(try installer.link(.workbuddy)) {
                XCTAssertEqual(($0 as? EquationLabSkillInstallation.Conflict)?.destination, workbuddy)
            }
            XCTAssertEqual(try files.destinationOfSymbolicLink(atPath: workbuddy.path), externalTarget.path)
        }
    }

    func testClientLinkStatusIsReadOnlyAndReflectsLinkedAndConflictStates() throws {
        try withFixture { installer in
            let files = FileManager.default
            XCTAssertEqual(installer.clientLinkStatus(.claude), .notLinked)
            XCTAssertEqual(installer.clientLinkStatus(.antigravity), .notLinked)
            XCTAssertFalse(files.fileExists(atPath: installer.userHome.path))

            _ = try installer.link(.claude)
            XCTAssertEqual(installer.clientLinkStatus(.claude), .linked)
            XCTAssertEqual(installer.clientLinkStatus(.antigravity), .notLinked)

            let antigravityDir = installer.userHome.appendingPathComponent(".gemini/config/skills/equation-lab", isDirectory: true)
            try files.createDirectory(at: antigravityDir, withIntermediateDirectories: true)
            XCTAssertEqual(installer.clientLinkStatus(.antigravity), .conflict)
        }
    }

    func testInstallsAndUpgradesWhenSharedDirectoryIsASymlink() throws {
        try withFixture { installer in
            let files = FileManager.default
            let realShared = installer.userHome.deletingLastPathComponent()
                .appendingPathComponent("Real Shared Skills", isDirectory: true)
            try files.createDirectory(at: realShared, withIntermediateDirectories: true)
            try files.createDirectory(at: installer.sharedDirectory.deletingLastPathComponent(), withIntermediateDirectories: true)
            try files.createSymbolicLink(at: installer.sharedDirectory, withDestinationURL: realShared)

            XCTAssertEqual(installer.existing(at: installer.sharedDestination), .available)
            let installed = try installer.install(in: installer.sharedDirectory)
            XCTAssertEqual(installed, installer.sharedDestination)
            XCTAssertEqual(installer.existing(at: installed), .current)
            XCTAssertEqual(installer.existing(at: realShared.appendingPathComponent("equation-lab", isDirectory: true)), .current)

            let claude = try installer.link(.claude)
            let snapshot = installer.statusSnapshot()
            XCTAssertEqual(snapshot.shared, .current)
            XCTAssertEqual(snapshot.linkStatus(for: .claude), .linked)
            XCTAssertEqual(snapshot.linkStatus(for: .antigravity), .notLinked)
            XCTAssertEqual(try String(contentsOf: claude.appendingPathComponent("SKILL.md"), encoding: .utf8), fixtureSkill)

            let updatedSkill = fixtureSkill + "\nUpgraded via symlinked shared root\n"
            try updatedSkill.write(to: installer.source.appendingPathComponent("SKILL.md"), atomically: true, encoding: .utf8)
            XCTAssertEqual(installer.existing(at: installer.sharedDestination), .upgrade)
            _ = try installer.install(in: installer.sharedDirectory)
            XCTAssertEqual(installer.existing(at: installer.sharedDestination), .current)
            XCTAssertEqual(try String(contentsOf: claude.appendingPathComponent("SKILL.md"), encoding: .utf8), updatedSkill)
        }
    }

    func testStatusSnapshotHandlesSymlinkedClientRootAndPreservesConflicts() throws {
        try withFixture { installer in
            let files = FileManager.default
            try files.createDirectory(at: installer.sharedDirectory, withIntermediateDirectories: true)
            let claudeRoot = installer.userHome.appendingPathComponent(".claude/skills", isDirectory: true)
            try files.createDirectory(at: claudeRoot.deletingLastPathComponent(), withIntermediateDirectories: true)
            try files.createSymbolicLink(at: claudeRoot, withDestinationURL: installer.sharedDirectory)

            let initial = installer.statusSnapshot()
            XCTAssertEqual(initial.shared, .available)
            XCTAssertEqual(initial.linkStatus(for: .claude), .notLinked)
            XCTAssertEqual(initial.linkStatus(for: .antigravity), .notLinked)

            _ = try installer.install(in: installer.sharedDirectory)
            let installed = installer.statusSnapshot()
            XCTAssertEqual(installed.shared, .current)
            XCTAssertEqual(installed.linkStatus(for: .claude), .linked)
            XCTAssertEqual(installed.linkStatus(for: .antigravity), .notLinked)

            try "User override".write(to: installer.sharedDestination.appendingPathComponent("SKILL.md"), atomically: true, encoding: .utf8)
            let conflicted = installer.statusSnapshot()
            XCTAssertEqual(conflicted.shared, .conflict)
            XCTAssertEqual(conflicted.linkStatus(for: .claude), .conflict)
        }
    }

    func testRejectsCircularSymlinksAndFIFOsWithoutBlocking() throws {
        try withFixture { installer in
            let files = FileManager.default
            try files.createDirectory(at: installer.sharedDirectory, withIntermediateDirectories: true)

            // 1. Circular symlink at shared destination must return .conflict immediately.
            try files.createSymbolicLink(atPath: installer.sharedDestination.path, withDestinationPath: "equation-lab")
            XCTAssertEqual(installer.existing(at: installer.sharedDestination), .conflict)
            XCTAssertEqual(installer.statusSnapshot().shared, .conflict)
            try files.removeItem(at: installer.sharedDestination)

            // 2. Linked target whose SKILL.md is a FIFO must not hang open()/read().
            let fifoTarget = installer.userHome.appendingPathComponent("fifo-skill", isDirectory: true)
            try files.createDirectory(at: fifoTarget.appendingPathComponent("scripts", isDirectory: true), withIntermediateDirectories: true)
            XCTAssertEqual(Darwin.mkfifo(fifoTarget.appendingPathComponent("SKILL.md").path, 0o600), 0)
            try "#!/bin/sh\n".write(to: fifoTarget.appendingPathComponent("scripts/run"), atomically: true, encoding: .utf8)
            try files.createSymbolicLink(at: installer.sharedDestination, withDestinationURL: fifoTarget)
            XCTAssertEqual(installer.existing(at: installer.sharedDestination), .conflict)
            try files.removeItem(at: installer.sharedDestination)

            // 3. Managed directory with a FIFO inside must return .conflict without blocking.
            let installed = try installer.install(in: installer.sharedDirectory)
            XCTAssertEqual(Darwin.mkfifo(installed.appendingPathComponent("pipe").path, 0o600), 0)
            XCTAssertEqual(installer.existing(at: installed), .conflict)
            XCTAssertThrowsError(try installer.install(in: installer.sharedDirectory)) {
                XCTAssertTrue($0 is EquationLabSkillInstallation.Conflict)
            }
        }
    }

    func testProtectsManagedDirectoryWithOversizedFileOrExcessiveEntries() throws {
        try withFixture { installer in
            let files = FileManager.default
            let installed = try installer.install(in: installer.sharedDirectory)

            // Oversized sparse file (> 8 MiB single-file bound) is treated as user modification without reading it all.
            let hugeFile = installed.appendingPathComponent("large.bin")
            XCTAssertTrue(files.createFile(atPath: hugeFile.path, contents: nil))
            let handle = try FileHandle(forWritingTo: hugeFile)
            try handle.truncate(atOffset: 9 * 1024 * 1024)
            try handle.close()

            XCTAssertEqual(installer.existing(at: installed), .conflict)
            XCTAssertThrowsError(try installer.install(in: installer.sharedDirectory)) {
                XCTAssertTrue($0 is EquationLabSkillInstallation.Conflict)
            }
            XCTAssertTrue(files.fileExists(atPath: hugeFile.path))
            try files.removeItem(at: hugeFile)
            XCTAssertEqual(installer.existing(at: installed), .current)

            // Excessive entry count (> 512 entries) stops early and protects the directory as .conflict.
            let bulkDir = installed.appendingPathComponent("bulk", isDirectory: true)
            try files.createDirectory(at: bulkDir, withIntermediateDirectories: true)
            for index in 0..<520 {
                XCTAssertTrue(files.createFile(atPath: bulkDir.appendingPathComponent("f\(index).txt").path, contents: Data()))
            }
            XCTAssertEqual(installer.existing(at: installed), .conflict)
            XCTAssertThrowsError(try installer.install(in: installer.sharedDirectory)) {
                XCTAssertTrue($0 is EquationLabSkillInstallation.Conflict)
            }
        }
    }

    func testPassiveStatusProtectsTCCSensitiveSymlinksWhileVerifyingSafeAndExplicitChecks() throws {
        try withFixture { installer in
            let files = FileManager.default
            try files.createDirectory(at: installer.sharedDirectory, withIntermediateDirectories: true)

            // 1. Safe (non-TCC) symlink at ~/.agents/skills/equation-lab verifies immediately on passive load!
            try files.createSymbolicLink(at: installer.sharedDestination, withDestinationURL: installer.source)
            let claudeDir = installer.userHome.appendingPathComponent(".claude/skills", isDirectory: true)
            let claudeDest = claudeDir.appendingPathComponent("equation-lab")
            try files.createDirectory(at: claudeDir, withIntermediateDirectories: true)
            try files.createSymbolicLink(atPath: claudeDest.path, withDestinationPath: "../../.agents/skills/equation-lab")

            XCTAssertFalse(installer.isSymlinkTargetTCCSensitive(installer.source))
            let safeSnapshot = installer.statusSnapshot()
            XCTAssertEqual(safeSnapshot.shared, .linked)
            XCTAssertEqual(safeSnapshot.linkStatus(for: .claude), .linked)
            XCTAssertEqual(safeSnapshot.linkStatus(for: .antigravity), .notLinked)
            XCTAssertEqual(installer.clientLinkStatus(.claude), .linked)

            // Explicit operations still verify and preserve the valid manual symlink.
            XCTAssertEqual(installer.existing(at: installer.sharedDestination), .linked)
            XCTAssertEqual(try installer.install(in: installer.sharedDirectory), installer.sharedDestination)
            XCTAssertEqual(try installer.link(.claude).path, claudeDest.path)
            XCTAssertEqual(try files.destinationOfSymbolicLink(atPath: installer.sharedDestination.path), installer.source.path)

            // 2. TCC-sensitive symlink target under userHome/Documents stays .unverifiedLink on passive load,
            //    and turns .linked when explicitly checked with verifySymlinkTarget: true!
            let docsTarget = installer.userHome.appendingPathComponent("Documents/Skills/equation-lab", isDirectory: true)
            try files.createDirectory(at: docsTarget.appendingPathComponent("scripts", isDirectory: true), withIntermediateDirectories: true)
            try fixtureSkill.write(to: docsTarget.appendingPathComponent("SKILL.md"), atomically: true, encoding: .utf8)
            try "#!/bin/sh\n".write(to: docsTarget.appendingPathComponent("scripts/run"), atomically: true, encoding: .utf8)
            XCTAssertTrue(installer.isSymlinkTargetTCCSensitive(docsTarget))
            XCTAssertTrue(installer.isSymlinkTargetTCCSensitive(installer.userHome.appendingPathComponent("Desktop/skill")))
            XCTAssertTrue(installer.isSymlinkTargetTCCSensitive(installer.userHome.appendingPathComponent("Downloads/skill")))

            try files.removeItem(at: installer.sharedDestination)
            try files.createSymbolicLink(at: installer.sharedDestination, withDestinationURL: docsTarget)

            let passiveDocsSnapshot = installer.statusSnapshot(verifySymlinkTarget: false)
            XCTAssertEqual(passiveDocsSnapshot.shared, .unverifiedLink)
            XCTAssertEqual(passiveDocsSnapshot.linkStatus(for: .claude), .unverifiedLink)
            XCTAssertEqual(installer.clientLinkStatus(.claude), .unverifiedLink)

            let verifiedDocsSnapshot = installer.statusSnapshot(verifySymlinkTarget: true)
            XCTAssertEqual(verifiedDocsSnapshot.shared, .linked)
            XCTAssertEqual(verifiedDocsSnapshot.linkStatus(for: .claude), .linked)
            XCTAssertEqual(installer.clientLinkStatus(.claude, verifySymlinkTarget: true), .linked)

            // 3. Unreadable target under TCC-sensitive Documents stays .unverifiedLink passively, .conflict explicitly.
            let lockedParent = installer.userHome.appendingPathComponent("Documents/Locked Docs", isDirectory: true)
            let lockedTarget = lockedParent.appendingPathComponent("skills/equation-lab", isDirectory: true)
            try files.createDirectory(at: lockedTarget.appendingPathComponent("scripts", isDirectory: true), withIntermediateDirectories: true)
            try fixtureSkill.write(to: lockedTarget.appendingPathComponent("SKILL.md"), atomically: true, encoding: .utf8)
            try "#!/bin/sh\n".write(to: lockedTarget.appendingPathComponent("scripts/run"), atomically: true, encoding: .utf8)
            try files.setAttributes([.posixPermissions: 0o000], ofItemAtPath: lockedParent.path)
            defer { try? files.setAttributes([.posixPermissions: 0o700], ofItemAtPath: lockedParent.path) }

            try files.removeItem(at: installer.sharedDestination)
            try files.createSymbolicLink(at: installer.sharedDestination, withDestinationURL: lockedTarget)
            let antigravityDir = installer.userHome.appendingPathComponent(".gemini/config/skills", isDirectory: true)
            let antigravityDest = antigravityDir.appendingPathComponent("equation-lab")
            try files.createDirectory(at: antigravityDir, withIntermediateDirectories: true)
            try files.createSymbolicLink(at: antigravityDest, withDestinationURL: lockedTarget)

            let lockedSnapshot = installer.statusSnapshot()
            XCTAssertEqual(lockedSnapshot.shared, .unverifiedLink)
            XCTAssertEqual(lockedSnapshot.linkStatus(for: .claude), .unverifiedLink)
            XCTAssertEqual(lockedSnapshot.linkStatus(for: .antigravity), .conflict)
            XCTAssertEqual(installer.clientLinkStatus(.claude), .unverifiedLink)
            XCTAssertEqual(installer.clientLinkStatus(.antigravity), .conflict)
            XCTAssertEqual(try files.destinationOfSymbolicLink(atPath: installer.sharedDestination.path), lockedTarget.path)

            // Export copies the app's bundled Skill to the chosen folder without touching the shared link target.
            let exportDir = installer.userHome.appendingPathComponent("Exported Skills", isDirectory: true)
            let exported = try installer.install(in: exportDir)
            XCTAssertEqual(exported, exportDir.appendingPathComponent("equation-lab", isDirectory: true))
            XCTAssertEqual(installer.existing(at: exported), .current)
            XCTAssertEqual(try String(contentsOf: exported.appendingPathComponent("SKILL.md"), encoding: .utf8), fixtureSkill)
            XCTAssertEqual(try files.destinationOfSymbolicLink(atPath: installer.sharedDestination.path), lockedTarget.path)

            // Explicit install/link against the unreadable target still protects the existing symlink as conflict.
            if geteuid() != 0 {
                XCTAssertEqual(installer.existing(at: installer.sharedDestination), .conflict)
                XCTAssertEqual(installer.statusSnapshot(verifySymlinkTarget: true).shared, .conflict)
                XCTAssertThrowsError(try installer.install(in: installer.sharedDirectory)) {
                    XCTAssertEqual(($0 as? EquationLabSkillInstallation.Conflict)?.destination, installer.sharedDestination)
                }
                XCTAssertThrowsError(try installer.link(.claude)) {
                    XCTAssertEqual(($0 as? EquationLabSkillInstallation.Conflict)?.destination, installer.sharedDestination)
                }
            }

            // 4. Dangling target and multi-hop external cycle outside TCC are caught immediately as .conflict.
            let missingTarget = installer.userHome.deletingLastPathComponent().appendingPathComponent("nonexistent/equation-lab")
            try files.removeItem(at: installer.sharedDestination)
            try files.createSymbolicLink(at: installer.sharedDestination, withDestinationURL: missingTarget)
            XCTAssertEqual(installer.statusSnapshot().shared, .conflict)
            XCTAssertEqual(installer.statusSnapshot().linkStatus(for: .claude), .conflict)
            XCTAssertEqual(installer.existing(at: installer.sharedDestination), .conflict)
            XCTAssertThrowsError(try installer.install(in: installer.sharedDirectory)) {
                XCTAssertEqual(($0 as? EquationLabSkillInstallation.Conflict)?.destination, installer.sharedDestination)
            }

            let loopRoot = installer.userHome.deletingLastPathComponent().appendingPathComponent("Loop", isDirectory: true)
            try files.createDirectory(at: loopRoot, withIntermediateDirectories: true)
            let loopA = loopRoot.appendingPathComponent("a")
            let loopB = loopRoot.appendingPathComponent("b")
            try files.createSymbolicLink(at: loopA, withDestinationURL: loopB)
            try files.createSymbolicLink(at: loopB, withDestinationURL: loopA)
            try files.removeItem(at: installer.sharedDestination)
            try files.createSymbolicLink(at: installer.sharedDestination, withDestinationURL: loopA)
            XCTAssertEqual(installer.statusSnapshot().shared, .conflict)
            XCTAssertEqual(installer.existing(at: installer.sharedDestination), .conflict)
        }
    }

    func testPassiveStatusSupportsSymlinkedSharedRootAndClientLinksWithManualSkillLink() throws {
        try withFixture { installer in
            let files = FileManager.default
            let realShared = installer.userHome.deletingLastPathComponent()
                .appendingPathComponent("Real Shared Skills", isDirectory: true)
            try files.createDirectory(at: realShared, withIntermediateDirectories: true)
            try files.createDirectory(at: installer.sharedDirectory.deletingLastPathComponent(), withIntermediateDirectories: true)
            try files.createSymbolicLink(at: installer.sharedDirectory, withDestinationURL: realShared)

            // Client root linked to shared root + independent client entry pointing to canonical parent + folder name.
            let claudeRoot = installer.userHome.appendingPathComponent(".claude/skills", isDirectory: true)
            try files.createDirectory(at: claudeRoot.deletingLastPathComponent(), withIntermediateDirectories: true)
            try files.createSymbolicLink(at: claudeRoot, withDestinationURL: installer.sharedDirectory)

            _ = try installer.install(in: installer.sharedDirectory)
            let antigravityDest = try installer.link(.antigravity)
            let managedSnapshot = installer.statusSnapshot()
            XCTAssertEqual(managedSnapshot.shared, .current)
            XCTAssertEqual(managedSnapshot.linkStatus(for: .claude), .linked)
            XCTAssertEqual(managedSnapshot.linkStatus(for: .antigravity), .linked)

            // Replace the final item under the symlinked shared root with a TCC-sensitive manual symlink.
            let docsSkill = installer.userHome.appendingPathComponent("Documents/LocalSkill/equation-lab", isDirectory: true)
            try files.createDirectory(at: docsSkill.appendingPathComponent("scripts", isDirectory: true), withIntermediateDirectories: true)
            try fixtureSkill.write(to: docsSkill.appendingPathComponent("SKILL.md"), atomically: true, encoding: .utf8)
            try "#!/bin/sh\n".write(to: docsSkill.appendingPathComponent("scripts/run"), atomically: true, encoding: .utf8)

            try files.removeItem(at: realShared.appendingPathComponent("equation-lab", isDirectory: true))
            try files.createSymbolicLink(at: realShared.appendingPathComponent("equation-lab"), withDestinationURL: docsSkill)

            let manualSnapshot = installer.statusSnapshot()
            XCTAssertEqual(manualSnapshot.shared, .unverifiedLink)
            XCTAssertEqual(manualSnapshot.linkStatus(for: .claude), .unverifiedLink)
            XCTAssertEqual(manualSnapshot.linkStatus(for: .antigravity), .unverifiedLink)
            XCTAssertEqual(installer.clientLinkStatus(.claude), .unverifiedLink)
            XCTAssertEqual(installer.clientLinkStatus(.antigravity), .unverifiedLink)

            let verifiedSnapshot = installer.statusSnapshot(verifySymlinkTarget: true)
            XCTAssertEqual(verifiedSnapshot.shared, .linked)
            XCTAssertEqual(verifiedSnapshot.linkStatus(for: .claude), .linked)
            XCTAssertEqual(verifiedSnapshot.linkStatus(for: .antigravity), .linked)

            // Also verify lexical ~/.agents/skills/equation-lab client link and conflicting external client link.
            try files.removeItem(at: antigravityDest)
            try files.createSymbolicLink(atPath: antigravityDest.path, withDestinationPath: "../../../.agents/skills/equation-lab")
            XCTAssertEqual(installer.clientLinkStatus(.antigravity), .unverifiedLink)
            XCTAssertEqual(installer.clientLinkStatus(.antigravity, verifySymlinkTarget: true), .linked)

            try files.removeItem(at: antigravityDest)
            try files.createSymbolicLink(at: antigravityDest, withDestinationURL: installer.source)
            XCTAssertEqual(installer.clientLinkStatus(.antigravity), .conflict)
        }
    }

    @MainActor
    func testPopoverActionHandoffDefersUntilDismissalAndFiresOnce() {
        var scheduled: [(id: Int, delay: UInt64, cancelled: Bool, work: @MainActor () -> Void)] = []
        var nextID = 0
        let handoff = PopoverActionHandoff(postDismissDelayNanoseconds: 50, fallbackDelayNanoseconds: 350) { delay, work in
            let id = nextID
            nextID += 1
            scheduled.append((id: id, delay: delay, cancelled: false, work: work))
            return {
                if let index = scheduled.firstIndex(where: { $0.id == id }) {
                    scheduled[index].cancelled = true
                }
            }
        }

        var dismissed = 0
        var opened = 0
        handoff.trigger(dismissPopover: { dismissed += 1 }) { opened += 1 }
        // Must dismiss popover first and never invoke the follow-up presentation synchronously.
        XCTAssertEqual(dismissed, 1)
        XCTAssertEqual(opened, 0)
        XCTAssertTrue(handoff.hasPendingAction)
        XCTAssertEqual(scheduled.map(\.delay), [350])

        // Second click while closing must not duplicate the pending action.
        handoff.trigger(dismissPopover: { dismissed += 1 }) { opened += 10 }
        XCTAssertEqual(dismissed, 2)
        XCTAssertEqual(opened, 0)
        XCTAssertEqual(scheduled.count, 1)

        // Popover dismissal cancels the fallback and schedules short post-dismiss delivery.
        handoff.popoverDidDisappear()
        XCTAssertTrue(scheduled[0].cancelled)
        XCTAssertEqual(scheduled.map(\.delay), [350, 50])
        XCTAssertEqual(opened, 0)

        scheduled[1].work()
        XCTAssertEqual(opened, 1)
        XCTAssertFalse(handoff.hasPendingAction)

        // Duplicate disappear or late fallback must not fire again.
        handoff.popoverDidDisappear()
        scheduled[0].work()
        XCTAssertEqual(opened, 1)

        // Re-opening the popover before delivery cancels the pending handoff.
        handoff.trigger(dismissPopover: { dismissed += 1 }) { opened += 1 }
        handoff.popoverDidAppear()
        XCTAssertFalse(handoff.hasPendingAction)
        for item in scheduled where !item.cancelled { item.work() }
        XCTAssertEqual(opened, 1)

        // If onDisappear never fires, the fallback delivers the action once.
        let fallbackStart = scheduled.count
        handoff.trigger(dismissPopover: { dismissed += 1 }) { opened += 1 }
        XCTAssertEqual(opened, 1)
        scheduled[fallbackStart].work()
        XCTAssertEqual(opened, 2)
        XCTAssertFalse(handoff.hasPendingAction)
    }

    func testToolbarBadgeStateMappingCoversAllExistingStates() {
        XCTAssertEqual(SkillToolbarBadgeState(shared: nil), .none)
        XCTAssertEqual(SkillToolbarBadgeState(shared: .available), .none)
        XCTAssertEqual(SkillToolbarBadgeState(shared: .current), .none)
        XCTAssertEqual(SkillToolbarBadgeState(shared: .linked), .none)
        XCTAssertEqual(SkillToolbarBadgeState(shared: .unverifiedLink), .none)
        XCTAssertEqual(SkillToolbarBadgeState(shared: .upgrade), .updateAvailable)
        XCTAssertEqual(SkillToolbarBadgeState(shared: .relink), .updateAvailable)
        XCTAssertEqual(SkillToolbarBadgeState(shared: .conflict), .conflict)

        let snapshot = EquationLabSkillInstallation.StatusSnapshot(shared: .upgrade, clients: [:])
        XCTAssertEqual(SkillToolbarBadgeState(snapshot: snapshot), .updateAvailable)
        XCTAssertEqual(SkillToolbarBadgeState(snapshot: nil), .none)
    }

    @MainActor
    func testToolbarStatusMonitorDetectsUpdateConvergesAndPreservesConflicts() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let resources = directory.appendingPathComponent("Equation Lab.app/Contents/Resources", isDirectory: true)
        let installer = EquationLabSkillInstallation(resources: resources, userHome: directory.appendingPathComponent("Test Home", isDirectory: true))
        defer { try? FileManager.default.removeItem(at: directory) }
        for path in ["skills/equation-lab/scripts", "runtime/bin", "engine/src"] {
            try FileManager.default.createDirectory(at: resources.appendingPathComponent(path), withIntermediateDirectories: true)
        }
        try fixtureSkill.write(to: installer.source.appendingPathComponent("SKILL.md"), atomically: true, encoding: .utf8)
        try "#!/bin/sh\n".write(to: installer.source.appendingPathComponent("scripts/run"), atomically: true, encoding: .utf8)
        try Data().write(to: resources.appendingPathComponent("engine/src/cli.mjs"))
        let executable = resources.appendingPathComponent("runtime/bin/node")
        try Data("#!/bin/sh\n".utf8).write(to: executable)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: executable.path)

        let monitor = SkillToolbarStatusMonitor { installer }

        // 1. Uninstalled user sees no badge at all.
        await monitor.refreshNow()
        XCTAssertEqual(monitor.sharedStatus, .available)
        XCTAssertEqual(monitor.badgeState, .none)

        // 2. Installed + linked client sees no badge.
        let claude = try installer.link(.claude)
        await monitor.refreshNow()
        XCTAssertEqual(monitor.sharedStatus, .current)
        XCTAssertEqual(monitor.badgeState, .none)

        // 3. Bundled Skill update triggers .updateAvailable; one-click update converges to .none.
        let updatedSkill = fixtureSkill + "\nUpdated toolbar payload\n"
        try updatedSkill.write(to: installer.source.appendingPathComponent("SKILL.md"), atomically: true, encoding: .utf8)
        await monitor.refreshNow()
        XCTAssertEqual(monitor.sharedStatus, .upgrade)
        XCTAssertEqual(monitor.badgeState, .updateAvailable)

        await monitor.updateSharedSkill()
        XCTAssertFalse(monitor.isUpdating)
        XCTAssertEqual(monitor.sharedStatus, .current)
        XCTAssertEqual(monitor.badgeState, .none)
        XCTAssertEqual(monitor.feedback, .updated)
        XCTAssertEqual(try String(contentsOf: claude.appendingPathComponent("SKILL.md"), encoding: .utf8), updatedSkill)

        // 4. App relocation (.relink) triggers .updateAvailable and converges after update.
        let pointer = installer.sharedDestination.appendingPathComponent(".equation-lab-resources")
        try "/old/Equation Lab.app/Contents/Resources\n".write(to: pointer, atomically: true, encoding: .utf8)
        await monitor.refreshNow()
        XCTAssertEqual(monitor.sharedStatus, .relink)
        XCTAssertEqual(monitor.badgeState, .updateAvailable)
        XCTAssertEqual(monitor.feedback, .none)

        await monitor.updateSharedSkill()
        XCTAssertEqual(monitor.sharedStatus, .current)
        XCTAssertEqual(monitor.badgeState, .none)
        XCTAssertEqual(monitor.feedback, .updated)

        // 5. User customization triggers .conflict and update never overwrites user edits.
        let sharedManifest = installer.sharedDestination.appendingPathComponent("SKILL.md")
        try "Custom user edits".write(to: sharedManifest, atomically: true, encoding: .utf8)
        await monitor.refreshNow()
        XCTAssertEqual(monitor.sharedStatus, .conflict)
        XCTAssertEqual(monitor.badgeState, .conflict)

        await monitor.updateSharedSkill()
        XCTAssertEqual(monitor.badgeState, .conflict)
        XCTAssertEqual(monitor.feedback, .conflict)
        XCTAssertEqual(try String(contentsOf: sharedManifest, encoding: .utf8), "Custom user edits")

        // 6. TCC-sensitive manual symlink stays .unverifiedLink -> .none without following into Documents.
        let files = FileManager.default
        let docsSkill = installer.userHome.appendingPathComponent("Documents/MySkill/equation-lab", isDirectory: true)
        try files.createDirectory(at: docsSkill.appendingPathComponent("scripts", isDirectory: true), withIntermediateDirectories: true)
        try fixtureSkill.write(to: docsSkill.appendingPathComponent("SKILL.md"), atomically: true, encoding: .utf8)
        try "#!/bin/sh\n".write(to: docsSkill.appendingPathComponent("scripts/run"), atomically: true, encoding: .utf8)
        try files.removeItem(at: installer.sharedDestination)
        try files.createSymbolicLink(at: installer.sharedDestination, withDestinationURL: docsSkill)

        await monitor.refreshNow()
        XCTAssertEqual(monitor.sharedStatus, .unverifiedLink)
        XCTAssertEqual(monitor.badgeState, .none)
    }

    func testCLIInstallsIdempotentlyAndRemovesOnlyItsShortcut() throws {
        try withCLIFixture { installer in
            let files = FileManager.default
            let run = installer.source.appendingPathComponent("scripts/run")
            let link = installer.cliDestination
            let bin = link.deletingLastPathComponent()
            XCTAssertEqual(link.path, installer.userHome.path + "/.local/bin/equationlab")
            XCTAssertEqual(installer.cliStatus(path: ""), .missing)
            XCTAssertEqual(installer.cliConfiguration(path: "").command, run)
            XCTAssertFalse(files.fileExists(atPath: bin.path))

            XCTAssertEqual(try installer.installCLI(), link)
            XCTAssertEqual(try files.destinationOfSymbolicLink(atPath: link.path), run.path)
            XCTAssertEqual(installer.cliStatus(path: ""), .installed(target: run, inPath: false))
            XCTAssertEqual(installer.cliConfiguration(path: "").command, link)
            XCTAssertEqual(installer.cliConfiguration(path: "").doctorCommand, "'\(link.path)' doctor")
            XCTAssertEqual(try installer.installCLI(), link)
            XCTAssertEqual(installer.cliStatus(path: bin.path), .installed(target: run, inPath: true))
            XCTAssertEqual(installer.cliConfiguration(path: bin.path).doctorCommand, "equationlab doctor")
            XCTAssertFalse(files.fileExists(atPath: installer.sharedDestination.path))

            let neighbor = bin.appendingPathComponent("other-tool")
            try Data("keep".utf8).write(to: neighbor)
            try installer.uninstallCLI()
            try installer.uninstallCLI()
            XCTAssertEqual(installer.cliStatus(path: ""), .missing)
            XCTAssertEqual(try Data(contentsOf: neighbor), Data("keep".utf8))
            XCTAssertTrue(files.isExecutableFile(atPath: run.path))
        }
    }

    func testCLIRepairsAnOwnedDanglingLinkAfterAppMoves() throws {
        try withCLIFixture { installer in
            let link = try installer.installCLI()
            let oldRun = installer.source.appendingPathComponent("scripts/run")
            let app = installer.resources.deletingLastPathComponent().deletingLastPathComponent()
            let moved = app.deletingLastPathComponent().appendingPathComponent("Moved App.app", isDirectory: true)
            try FileManager.default.moveItem(at: app, to: moved)
            let receiver = EquationLabSkillInstallation(
                resources: moved.appendingPathComponent("Contents/Resources", isDirectory: true),
                userHome: installer.userHome
            )
            let newRun = receiver.source.appendingPathComponent("scripts/run")
            XCTAssertEqual(receiver.cliStatus(path: ""), .upgrade(currentTarget: oldRun))
            XCTAssertEqual(try receiver.installCLI(), link)
            XCTAssertEqual(try FileManager.default.destinationOfSymbolicLink(atPath: link.path), newRun.path)
            XCTAssertEqual(receiver.cliStatus(path: ""), .installed(target: newRun, inPath: false))
        }
    }

    func testCLIRequiresAnExecutableFileAndCanRemoveItsBrokenLink() throws {
        try withCLIFixture { installer in
            let files = FileManager.default
            let link = try installer.installCLI()
            let run = installer.source.appendingPathComponent("scripts/run")
            try files.setAttributes([.posixPermissions: 0o644], ofItemAtPath: run.path)
            XCTAssertEqual(installer.cliStatus(path: ""), .upgrade(currentTarget: run))
            XCTAssertThrowsError(try installer.installCLI())
            try files.removeItem(at: run)
            try installer.uninstallCLI()
            XCTAssertThrowsError(try files.destinationOfSymbolicLink(atPath: link.path))
            try files.createDirectory(at: run, withIntermediateDirectories: false)
            XCTAssertThrowsError(try installer.installCLI())
            XCTAssertEqual(installer.cliStatus(path: ""), .missing)
        }
    }

    func testSharedSkillRetargetsExistingCLIAndSuppliesMCPFallback() throws {
        try withCLIFixture { installer in
            let run = installer.sharedDestination.appendingPathComponent("scripts/run")
            let link = try installer.installCLI()
            try installer.install(in: installer.sharedDirectory)
            XCTAssertEqual(try FileManager.default.destinationOfSymbolicLink(atPath: link.path), run.path)
            XCTAssertEqual(installer.cliStatus(path: ""), .installed(target: run, inPath: false))
            XCTAssertEqual(installer.cliConfiguration(path: "").command, link)
            try installer.uninstallCLI()
            XCTAssertTrue(FileManager.default.isExecutableFile(atPath: run.path))
            XCTAssertEqual(installer.cliConfiguration(path: "").command, run)

            try Data((fixtureSkill + "\nNew version\n").utf8).write(to: installer.source.appendingPathComponent("SKILL.md"))
            try installer.link(.claude)
            XCTAssertEqual(installer.cliStatus(path: ""), .missing)
            try installer.installCLI()
            XCTAssertEqual(try FileManager.default.destinationOfSymbolicLink(atPath: link.path), run.path)
        }
    }

    func testCLIUsesBundledMCPUntilSharedSkillIsUpgraded() throws {
        try withCLIFixture { installer in
            let files = FileManager.default
            let appRun = installer.source.appendingPathComponent("scripts/run")
            let sharedRun = installer.sharedDestination.appendingPathComponent("scripts/run")
            func runMCP(_ command: URL) throws -> Int32 {
                let process = Process()
                process.executableURL = command
                process.arguments = ["mcp"]
                try process.run()
                process.waitUntilExit()
                return process.terminationStatus
            }

            try Data("#!/bin/sh\nexit 1\n".utf8).write(to: appRun)
            try installer.install(in: installer.sharedDirectory)
            let link = try installer.installCLI()
            XCTAssertEqual(try runMCP(link), 1)

            try Data("#!/bin/sh\n[ \"$1\" = mcp ]\n".utf8).write(to: appRun)
            XCTAssertEqual(installer.statusSnapshot().shared, .upgrade)
            XCTAssertEqual(installer.cliStatus(path: ""), .upgrade(currentTarget: sharedRun))
            XCTAssertEqual(installer.cliConfiguration(path: "").command, appRun)
            try installer.uninstallCLI()
            XCTAssertEqual(installer.cliConfiguration(path: "").command, appRun)

            try installer.installCLI()
            XCTAssertEqual(try files.destinationOfSymbolicLink(atPath: link.path), appRun.path)
            XCTAssertEqual(installer.cliStatus(path: ""), .installed(target: appRun, inPath: false))
            XCTAssertEqual(try runMCP(link), 0)
            XCTAssertEqual(try runMCP(sharedRun), 1)

            try installer.install(in: installer.sharedDirectory)
            XCTAssertEqual(installer.statusSnapshot().shared, .current)
            XCTAssertEqual(try files.destinationOfSymbolicLink(atPath: link.path), sharedRun.path)
            XCTAssertEqual(installer.cliStatus(path: ""), .installed(target: sharedRun, inPath: false))
            XCTAssertEqual(try runMCP(link), 0)
        }
    }

    func testCLIBypassesSharedSkillUntilAppPointerIsRepaired() throws {
        try withCLIFixture { installer in
            let shared = try installer.install(in: installer.sharedDirectory)
            let pointer = shared.appendingPathComponent(".equation-lab-resources")
            try "/old/Resources\n".write(to: pointer, atomically: true, encoding: .utf8)
            XCTAssertEqual(installer.statusSnapshot().shared, .relink)
            let appRun = installer.source.appendingPathComponent("scripts/run")
            let link = try installer.installCLI()
            XCTAssertEqual(try FileManager.default.destinationOfSymbolicLink(atPath: link.path), appRun.path)
            XCTAssertEqual(installer.cliStatus(path: ""), .installed(target: appRun, inPath: false))
            try installer.install(in: installer.sharedDirectory)
            XCTAssertEqual(installer.cliStatus(path: ""), .installed(target: shared.appendingPathComponent("scripts/run"), inPath: false))
        }
    }

    func testCLIRejectsOutdatedLinkedPayloadEvenWhenLauncherMatches() throws {
        try withCLIFixture { installer in
            let files = FileManager.default
            let manual = try installer.install(in: installer.userHome.appendingPathComponent("Manual"))
            try files.createDirectory(at: installer.sharedDirectory, withIntermediateDirectories: true)
            try files.createSymbolicLink(at: installer.sharedDestination, withDestinationURL: manual)
            let link = try installer.installCLI()
            let sharedRun = installer.sharedDestination.appendingPathComponent("scripts/run")
            XCTAssertEqual(try files.destinationOfSymbolicLink(atPath: link.path), sharedRun.path)

            // The resources pointer is deliberately excluded from the payload checksum.
            let pointer = manual.appendingPathComponent(".equation-lab-resources")
            try "/old/Resources\n".write(to: pointer, atomically: true, encoding: .utf8)
            XCTAssertEqual(installer.cliStatus(path: ""), .upgrade(currentTarget: sharedRun))
            try installer.install(in: manual.deletingLastPathComponent())
            XCTAssertEqual(installer.cliStatus(path: ""), .installed(target: sharedRun, inPath: false))

            try Data("new MCP support".utf8).write(to: installer.source.appendingPathComponent("scripts/equation-lab.mjs"))
            XCTAssertEqual(installer.statusSnapshot().shared, .linked)
            XCTAssertEqual(installer.cliStatus(path: ""), .upgrade(currentTarget: sharedRun))
            try installer.installCLI()
            let appRun = installer.source.appendingPathComponent("scripts/run")
            XCTAssertEqual(try files.destinationOfSymbolicLink(atPath: link.path), appRun.path)
            XCTAssertEqual(try files.destinationOfSymbolicLink(atPath: installer.sharedDestination.path), manual.path)
        }
    }

    func testCLIPreservesUserFilesDirectoriesAndUnrelatedLinks() throws {
        try withCLIFixture { installer in
            let files = FileManager.default
            let link = try installer.installCLI()
            try files.removeItem(at: link)
            func assertProtected() {
                XCTAssertEqual(installer.cliStatus(path: ""), .conflict(link))
                XCTAssertNotEqual(installer.cliConfiguration(path: "").command, link)
                XCTAssertThrowsError(try installer.installCLI()) {
                    XCTAssertEqual(($0 as? EquationLabSkillInstallation.Conflict)?.destination, link)
                }
                XCTAssertThrowsError(try installer.uninstallCLI()) {
                    XCTAssertEqual(($0 as? EquationLabSkillInstallation.Conflict)?.destination, link)
                }
            }
            let original = Data("my own command".utf8)
            try original.write(to: link)
            assertProtected()
            try installer.install(in: installer.sharedDirectory)
            XCTAssertEqual(try Data(contentsOf: link), original)
            try files.removeItem(at: link)

            try files.createDirectory(at: link, withIntermediateDirectories: false)
            let note = link.appendingPathComponent("note")
            try original.write(to: note)
            assertProtected()
            XCTAssertEqual(try Data(contentsOf: note), original)
            try files.removeItem(at: link)

            let external = installer.userHome.appendingPathComponent("other-run")
            try original.write(to: external)
            let dangling = installer.userHome.appendingPathComponent("Other.app/Contents/Resources/skills/equation-lab/scripts/run")
            for target in [external, dangling, installer.sharedDestination.appendingPathComponent("scripts/run")] {
                try files.createSymbolicLink(at: link, withDestinationURL: target)
                assertProtected()
                XCTAssertEqual(try files.destinationOfSymbolicLink(atPath: link.path), target.path)
                try files.removeItem(at: link)
            }
            XCTAssertEqual(try Data(contentsOf: external), original)
        }
    }

    func testCLIWillNotWriteThroughRedirectedParentDirectories() throws {
        try withCLIFixture { installer in
            let files = FileManager.default
            let outside = installer.userHome.deletingLastPathComponent().appendingPathComponent("outside")
            try files.createDirectory(at: outside, withIntermediateDirectories: false)
            for name in [".local", ".local/bin"] {
                let parent = installer.userHome.appendingPathComponent(name)
                try files.createDirectory(at: parent.deletingLastPathComponent(), withIntermediateDirectories: true)
                try files.createSymbolicLink(at: parent, withDestinationURL: outside)
                XCTAssertThrowsError(try installer.installCLI())
                XCTAssertEqual(try files.contentsOfDirectory(atPath: outside.path), [])
                try files.removeItem(at: parent)
            }
        }
    }

    func testCLIPathMatchesWholeDirectoryEntries() throws {
        XCTAssertEqual(EquationLabSkillInstallation.pathExport, #"export PATH="$HOME/.local/bin:$PATH""#)
        try withCLIFixture { installer in
            let bin = installer.cliDestination.deletingLastPathComponent().path
            for path in [bin, "\(bin):/bin", "/bin:\(bin)/:/usr/bin", "/bin::\(bin)"] {
                XCTAssertTrue(installer.cliConfiguration(path: path).inPath, path)
            }
            for path in ["", ":/bin::", "\(bin)-other", "\(bin)/tools", "/other\(bin)", " \(bin)"] {
                XCTAssertFalse(installer.cliConfiguration(path: path).inPath, path)
            }
        }
    }

    func testCLIPathUsesFirstExecutableAndRecognizesAliases() throws {
        try withCLIFixture { installer in
            let files = FileManager.default
            let link = try installer.installCLI()
            let bin = link.deletingLastPathComponent().path
            let other = installer.userHome.appendingPathComponent("Other Bin", isDirectory: true)
            try files.createDirectory(at: other, withIntermediateDirectories: false)
            let candidate = other.appendingPathComponent("equationlab")
            let search = "\(other.path):\(bin)"
            try Data("#!/bin/sh\nexit 1\n".utf8).write(to: candidate)
            try files.setAttributes([.posixPermissions: 0o644], ofItemAtPath: candidate.path)
            XCTAssertTrue(installer.cliConfiguration(path: search).inPath)

            try files.setAttributes([.posixPermissions: 0o755], ofItemAtPath: candidate.path)
            let shadowed = installer.cliConfiguration(path: search)
            XCTAssertFalse(shadowed.inPath)
            XCTAssertEqual(shadowed.status, .installed(target: installer.source.appendingPathComponent("scripts/run"), inPath: false))
            XCTAssertEqual(shadowed.doctorCommand, "'\(link.path)' doctor")
            XCTAssertEqual(installer.cliConfiguration(path: "\(bin):\(other.path)").doctorCommand, "equationlab doctor")

            try files.removeItem(at: candidate)
            try files.createDirectory(at: candidate, withIntermediateDirectories: false)
            XCTAssertTrue(installer.cliConfiguration(path: search).inPath)
            try files.removeItem(at: candidate)
            try files.createSymbolicLink(at: candidate, withDestinationURL: link)
            XCTAssertEqual(installer.cliConfiguration(path: search).doctorCommand, "equationlab doctor")
        }
    }

    func testCLIRecoversFromMissingSkillAndSkipsUnverifiedLaunchers() throws {
        try withCLIFixture { installer in
            let files = FileManager.default
            let shared = try installer.install(in: installer.sharedDirectory)
            let sharedRun = shared.appendingPathComponent("scripts/run")
            let appRun = installer.source.appendingPathComponent("scripts/run")
            let link = try installer.installCLI()
            try files.removeItem(at: shared)
            XCTAssertEqual(installer.cliStatus(path: ""), .upgrade(currentTarget: sharedRun))
            XCTAssertEqual(installer.cliConfiguration(path: "").command, appRun)
            try installer.installCLI()
            XCTAssertEqual(try files.destinationOfSymbolicLink(atPath: link.path), appRun.path)
            let documents = installer.userHome.appendingPathComponent("Documents")
            try files.createDirectory(at: documents, withIntermediateDirectories: true)
            let manual = try installer.install(in: documents)
            try files.createSymbolicLink(at: shared, withDestinationURL: manual)
            XCTAssertEqual(installer.statusSnapshot().shared, .unverifiedLink)
            XCTAssertEqual(installer.cliStatus(path: ""), .installed(target: appRun, inPath: false))
            try installer.uninstallCLI()
            XCTAssertEqual(installer.cliConfiguration(path: "").command, appRun)
            let verified = installer.statusSnapshot(verifySymlinkTarget: true)
            XCTAssertEqual(installer.cliConfiguration(path: "", shared: verified.shared).command, sharedRun)
        }
    }

    @MainActor
    func testIntegrationCardFitsSheetWidthInBothLanguages() throws {
        try withCLIFixture { installer in
            for english in [false, true] {
                if english {
                    try installer.link(.claude)
                    try installer.installCLI()
                }
                let card = SkillInstallationCard(english: english, initialSetup: .init(installer, path: ""))
                    .environment(\.colorScheme, english ? .dark : .light)
                    .background(Color(nsColor: .windowBackgroundColor))
                let host = NSHostingController(rootView: card)
                let width: CGFloat = 620 - 2 * 26 - 6
                let size = host.sizeThatFits(in: NSSize(width: width, height: 2_000))
                XCTAssertLessThanOrEqual(size.width, width)
                XCTAssertGreaterThan(size.height, 300)
                // Long temporary app paths can wrap onto an extra line in the scroll view.
                XCTAssertLessThan(size.height, 620)
            }
        }
    }

    func testMCPSnippetsPreserveLiteralPathInJSONAndShellArguments() throws {
        typealias Installer = EquationLabSkillInstallation
        let command = URL(fileURLWithPath: #"/Users/O'Brien/Equation Lab "$HOME".app/scripts/run"#)
        let json = Installer.mcpSnippet(.json, command: command)
        let object = try JSONSerialization.jsonObject(with: Data(json.utf8))
        let server = try XCTUnwrap((object as? [String: [String: [String: Any]]])?["mcpServers"]?["equation-lab"])
        XCTAssertEqual(server["command"] as? String, command.path)
        XCTAssertEqual(server["args"] as? [String], ["mcp"])

        // Capture the arguments after real shell parsing, without launching either client.
        for (format, client) in [(Installer.MCPFormat.claude, "claude"), (.codex, "codex")] {
            let snippet = Installer.mcpSnippet(format, command: command)
            let shell = Process()
            let output = Pipe()
            shell.executableURL = URL(fileURLWithPath: "/bin/sh")
            shell.environment = ["PATH": "", "HOME": "/expanded"]
            shell.arguments = ["-c", "\(client)() { printf '%s\\n' \"$@\"; }\n\(snippet)"]
            shell.standardOutput = output
            try shell.run()
            shell.waitUntilExit()
            XCTAssertEqual(shell.terminationStatus, 0)
            let arguments = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            XCTAssertEqual(arguments, "mcp\nadd\nequation-lab\n--\n\(command.path)\nmcp\n")
        }
    }

    private func withCLIFixture(_ work: (EquationLabSkillInstallation) throws -> Void) throws {
        try withFixture { installer in
            try FileManager.default.createDirectory(at: installer.userHome, withIntermediateDirectories: true)
            let run = installer.source.appendingPathComponent("scripts/run")
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: run.path)
            try work(installer)
        }
    }

    private func withFixture(_ work: (EquationLabSkillInstallation) throws -> Void) throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let resources = directory.appendingPathComponent("Equation Lab.app/Contents/Resources", isDirectory: true)
        let installer = EquationLabSkillInstallation(resources: resources, userHome: directory.appendingPathComponent("Test Home", isDirectory: true))
        defer { try? FileManager.default.removeItem(at: directory) }
        for path in ["skills/equation-lab/scripts", "runtime/bin", "engine/src"] {
            try FileManager.default.createDirectory(at: resources.appendingPathComponent(path), withIntermediateDirectories: true)
        }
        try fixtureSkill.write(to: installer.source.appendingPathComponent("SKILL.md"), atomically: true, encoding: .utf8)
        try "#!/bin/sh\n".write(to: installer.source.appendingPathComponent("scripts/run"), atomically: true, encoding: .utf8)
        try Data().write(to: resources.appendingPathComponent("engine/src/cli.mjs"))
        let executable = resources.appendingPathComponent("runtime/bin/node")
        try Data("#!/bin/sh\n".utf8).write(to: executable)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: executable.path)
        try work(installer)
    }
}
