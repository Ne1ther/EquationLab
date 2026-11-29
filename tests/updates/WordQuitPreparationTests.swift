import AppKit
import XCTest
@testable import EquationLab

@MainActor
final class WordQuitPreparationTests: XCTestCase {
    func testMissingWordCloseCallbackRepliesFalseInTerminationModalMode() {
        let fixture = Fixture()
        let started = ProcessInfo.processInfo.systemUptime
        fixture.begin { _, _ in }
        XCTAssertEqual(fixture.replies, [])

        fixture.waitForFirstReplyInModalMode()

        XCTAssertLessThan(ProcessInfo.processInfo.systemUptime - started, 1)
        XCTAssertEqual(fixture.replyModes, [.modalPanel])
        XCTAssertEqual(fixture.replies, [false])
        XCTAssertEqual(fixture.timeouts, 1)
        XCTAssertEqual(fixture.draftPreparations, 0)
        XCTAssertEqual(fixture.invalidatedTokens, [1])
        XCTAssertEqual(fixture.events, ["invalidate", "timeout", "reply"])
    }

    func testLateWordCloseCallbackDoesNotAffectRetry() {
        let fixture = Fixture()
        var lateClose: (@MainActor (Bool) -> Void)?
        var firstToken = 0
        fixture.begin { attempt, complete in
            firstToken = attempt.token
            XCTAssertGreaterThan(attempt.deadlineMilliseconds, Date().timeIntervalSince1970 * 1000)
            XCTAssertTrue(fixture.preparation.acceptsBridgeToken(NSNumber(value: firstToken)))
            XCTAssertFalse(fixture.preparation.acceptsBridgeToken(NSNumber(value: true)))
            XCTAssertFalse(fixture.preparation.acceptsBridgeToken(NSNumber(value: Double(firstToken) + 0.1)))
            lateClose = complete
        }
        fixture.waitForFirstReplyInModalMode()
        XCTAssertFalse(fixture.preparation.acceptsBridgeToken(firstToken))

        fixture.begin { attempt, complete in
            lateClose?(true)
            XCTAssertEqual(fixture.replies, [false])
            XCTAssertEqual(fixture.draftPreparations, 0)
            XCTAssertGreaterThan(attempt.token, firstToken)
            XCTAssertFalse(fixture.preparation.acceptsBridgeToken(firstToken))
            XCTAssertTrue(fixture.preparation.acceptsBridgeToken(attempt.token))
            complete(true)
            complete(false)
        }

        XCTAssertEqual(fixture.replies, [false, true])
        XCTAssertEqual(fixture.timeouts, 1)
        XCTAssertEqual(fixture.draftPreparations, 1)
        XCTAssertEqual(fixture.invalidatedTokens, [1, 2])
    }

    func testWordCloseRefusalRepliesFalseWithoutPreparingDraft() {
        let fixture = Fixture()
        fixture.begin { _, complete in complete(false) }

        XCTAssertEqual(fixture.replies, [false])
        XCTAssertEqual(fixture.timeouts, 0)
        XCTAssertEqual(fixture.draftPreparations, 0)
        XCTAssertEqual(fixture.invalidatedTokens, [1])
        XCTAssertEqual(fixture.events, ["invalidate", "reply"])
    }

    func testExpiredTokenRejectsQueuedBridgeRequestBeforeWatchdogRuns() {
        let fixture = Fixture()
        fixture.begin(seconds: 0) { attempt, complete in
            XCTAssertEqual(fixture.invalidatedTokens, [])
            XCTAssertFalse(fixture.preparation.acceptsBridgeToken(attempt.token))
            complete(true)
            XCTAssertEqual(fixture.draftPreparations, 0)
        }

        fixture.waitForFirstReplyInModalMode()
        XCTAssertEqual(fixture.replies, [false])
        XCTAssertEqual(fixture.invalidatedTokens, [1])
    }

    @MainActor
    private final class Fixture {
        let preparation = WordQuitPreparation()
        var replies: [Bool] = []
        var replyModes: [RunLoop.Mode?] = []
        var timeouts = 0
        var draftPreparations = 0
        var invalidatedTokens: [Int] = []
        var events: [String] = []

        func waitForFirstReplyInModalMode() {
            let limit = Date().addingTimeInterval(1)
            while replies.isEmpty && Date() < limit {
                _ = RunLoop.main.run(mode: .modalPanel, before: min(limit, Date().addingTimeInterval(0.05)))
            }
        }

        func begin(
            seconds: TimeInterval = 0.05,
            prepareToClose: (WordQuitPreparation.Attempt, @escaping @MainActor (Bool) -> Void) -> Void
        ) {
            preparation.run(
                seconds: seconds,
                prepareToClose: prepareToClose,
                invalidate: { token in
                    XCTAssertFalse(self.preparation.acceptsBridgeToken(token))
                    self.invalidatedTokens.append(token)
                    self.events.append("invalidate")
                },
                prepareDraft: { reply in
                    self.draftPreparations += 1
                    reply(true)
                },
                timedOut: {
                    self.timeouts += 1
                    self.events.append("timeout")
                },
                reply: { accepted in
                    self.replyModes.append(RunLoop.main.currentMode)
                    self.replies.append(accepted)
                    self.events.append("reply")
                }
            )
        }
    }
}
