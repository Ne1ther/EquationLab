import XCTest
@testable import EquationLab

final class SidebarProgressTests: XCTestCase {
    func testSmootherIsMonotonicAndBoundedBeforeCompletion() {
        var progress = 0.0
        // Indeterminate phase (total == 0) creeps gently without passing 0.32.
        for _ in 0..<40 {
            let next = SidebarProgressSmoother.nextDisplayed(current: progress, availableCount: 0, totalCount: 0, complete: false)
            XCTAssertGreaterThanOrEqual(next, progress)
            XCTAssertLessThanOrEqual(next, 0.32 + 1e-9)
            progress = next
        }
        XCTAssertGreaterThan(progress, 0.25)

        // Discrete batch arrivals advance smoothly without overshooting or going backward.
        for loaded in [5, 10, 20, 30] {
            let jumped = SidebarProgressSmoother.nextDisplayed(current: progress, availableCount: loaded, totalCount: 30, complete: false)
            XCTAssertGreaterThanOrEqual(jumped, progress)
            XCTAssertLessThanOrEqual(jumped, 0.96 + 1e-9)
            progress = jumped
        }

        // Checking-document phase (available == total, !complete) stays below 1.0.
        for _ in 0..<25 {
            let next = SidebarProgressSmoother.nextDisplayed(current: progress, availableCount: 30, totalCount: 30, complete: false)
            XCTAssertGreaterThanOrEqual(next, progress)
            XCTAssertLessThan(next, 0.97)
            progress = next
        }

        // Completion snaps target cleanly to 1.0.
        let done = SidebarProgressSmoother.nextDisplayed(current: progress, availableCount: 30, totalCount: 30, complete: true)
        XCTAssertEqual(done, 1.0)
    }
}
