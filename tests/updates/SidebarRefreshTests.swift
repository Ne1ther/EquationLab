import Combine
import Foundation
import XCTest
@testable import EquationLab

@MainActor
final class SidebarRefreshTests: XCTestCase {
    private let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="

    func testColdImageAndSizeAreReadyBeforeReturningToMain() async {
        let cache = FormulaImageCache()
        let ready = expectation(description: "Background downsampling")
        let key = FormulaImageCache.cacheKey(for: png)
        cache.requestThumbnail(png, key: key as String, listener: UUID()) { result in
            defer { ready.fulfill() }
            XCTAssertFalse(Thread.isMainThread)
            guard case .ready(let thumbnail) = result else { return XCTFail("Expected decoded image") }
            XCTAssertEqual(thumbnail.pixelSize, CGSize(width: 1, height: 1))
        }
        await fulfillment(of: [ready], timeout: 3)
        XCTAssertNotNil(cache.cachedThumbnail(for: png, cacheKey: key))
    }

    func testPreparedThumbnailsCommitOnceOnlyAfterEntireFrameValidates() async throws {
        let bridge = DesktopBridge()
        let initial = ["collectionJSON": ["objectsDelta": #"{"generation":"doc","baseRevision":0,"revision":1,"reset":[{"id":0},{"id":97}]}"#]]
        let patch = ["collectionJSON": ["objectsDelta": #"{"generation":"doc","baseRevision":1,"revision":2,"upserts":[{"id":97,"image":"\#(png)"}]}"#]]
        let prepared = try await Task.detached {
            XCTAssertFalse(Thread.isMainThread)
            return try (WorkbenchCollections.decode(initial), WorkbenchCollections.decode(patch))
        }.value
        try bridge.applyWorkbenchStatePayload(initial, prepared: prepared.0)
        let rows = bridge.state.objects
        var changes = [Int]()
        let subscriptions = rows.map { row in
            row.thumbnailStore.objectWillChange.sink {
                XCTAssertTrue(Thread.isMainThread)
                changes.append(row.id)
            }
        }
        defer { subscriptions.forEach { $0.cancel() } }
        var bad: [String: Any] = patch
        bad["canRedo"] = "invalid"
        XCTAssertThrowsError(try bridge.applyWorkbenchStatePayload(bad, prepared: prepared.1))
        XCTAssertNil(rows[1].image)
        XCTAssertTrue(changes.isEmpty)
        try bridge.applyWorkbenchStatePayload(patch, prepared: prepared.1)
        try bridge.applyWorkbenchStatePayload(patch, prepared: prepared.1)
        XCTAssertEqual(changes, [97])
        XCTAssertTrue(rows[1].thumbnailStore === bridge.state.objects[1].thumbnailStore)
        XCTAssertEqual(rows[1].image, png)
    }

    func testRebindKeepsUnchangedPreviewButReplacesOriginalMenuTarget() throws {
        var state = WorkbenchState()
        let reset: [String: Any] = ["objectsDelta": [
            "generation": "doc", "baseRevision": 0, "revision": 1, "reset": [
                ["id": 0, "revealToken": "old:0:a", "image": png],
                ["id": 1, "revealToken": "old:1:b", "image": png],
                ["id": 2]
            ]
        ] as [String: Any]]
        try state.apply(reset, prepared: WorkbenchCollections.decode(reset))
        let original = state.objects
        let patch = ["collectionJSON": ["objectsDelta": #"{"generation":"doc","baseRevision":1,"revision":2,"revealSnapshot":"fresh","upserts":[{"id":1,"revealToken":"fresh:1:c","latex":"z"}]}"#]]
        try state.apply(patch, prepared: WorkbenchCollections.decode(patch))
        XCTAssertEqual(original[0].revealToken, "old:0:a")
        XCTAssertEqual(state.objects.map(\.revealToken), ["fresh:0:a", "fresh:1:c", nil])
        XCTAssertEqual(SidebarFormulaPresentation.rowContent(original[0]),
                       SidebarFormulaPresentation.rowContent(state.objects[0]))
        XCTAssertTrue(original[0].thumbnailStore === state.objects[0].thumbnailStore)
        XCTAssertEqual(state.objects[0].image, png)
        XCTAssertNil(state.objects[1].image)
        XCTAssertEqual(state.objects[1].latex, "z")
        try state.apply(["objectsDelta": ["generation": "retired", "baseRevision": 2, "revision": 3, "revealSnapshot": "older"]])
        XCTAssertEqual(state.objects[0].revealToken, "fresh:0:a")
        XCTAssertThrowsError(try state.apply(["objectsDelta": ["generation": "doc", "baseRevision": 2, "revision": 3, "revealSnapshot": "bad:prefix"]]))
        XCTAssertEqual(state.objects[0].revealToken, "fresh:0:a")
    }

    func testMetadataUpsertRetainsOnlyAnExistingImageInSameGeneration() throws {
        var state = WorkbenchState()
        try state.apply(["objectsDelta": [
            "generation": "doc", "baseRevision": 0, "revision": 1,
            "reset": [["id": 0], ["id": 1, "image": png, "imageDeferred": true]]
        ] as [String: Any]])
        let original = state.objects[1].thumbnailStore
        let patch = ["collectionJSON": ["objectsDelta": #"{"generation":"doc","baseRevision":1,"revision":2,"upserts":[{"id":1,"retainThumbnail":true,"imageDeferred":true,"numberText":"(12)"}]}"#]]
        try state.apply(patch, prepared: WorkbenchCollections.decode(patch))
        XCTAssertTrue(original === state.objects[1].thumbnailStore)
        XCTAssertEqual(state.objects[1].image, png)
        XCTAssertEqual(state.objects[1].numberText, "(12)")
        for row: [String: Any] in [
            ["id": 1, "retainThumbnail": true, "imageDeferred": true, "image": NSNull()],
            ["id": 1, "retainThumbnail": true, "imageDeferred": true, "image": png],
            ["id": 1, "retainThumbnail": true],
            ["id": 0, "retainThumbnail": true]
        ] {
            XCTAssertThrowsError(try state.apply(["objectsDelta": [
                "generation": "doc", "baseRevision": 2, "revision": 3, "upserts": [row]
            ] as [String: Any]]))
        }
        XCTAssertThrowsError(try state.apply(["objectsDelta": [
            "generation": "other", "baseRevision": 0, "revision": 1,
            "reset": [["id": 1, "retainThumbnail": true, "imageDeferred": true]]
        ] as [String: Any]]))
        XCTAssertTrue(original === state.objects[1].thumbnailStore)
        try state.apply(["objectsDelta": [
            "generation": "doc", "baseRevision": 2, "revision": 3,
            "upserts": [["id": 1, "numberText": "(12)", "image": NSNull()]]
        ] as [String: Any]])
        XCTAssertNil(state.objects[1].image)
    }

    func testDuplicateSparseAndDenseIDsAreRejectedBeforeCommit() throws {
        for ids in [[0, 0], [1, 1], [17, 17], [0, 42, 0]] {
            let payload: [String: Any] = ["objectsDelta": [
                "generation": "doc", "baseRevision": 0, "revision": 1, "reset": ids.map { ["id": $0] }
            ] as [String: Any]]
            XCTAssertThrowsError(try WorkbenchCollections.decode(payload))
        }
    }

    func testRedundantFreshnessPreservesStorageAndDirectEditsRecomputeStaleness() throws {
        var state = WorkbenchState()
        try state.apply(["objectsDelta": [
            "generation": "doc", "baseRevision": 0, "revision": 1,
            "reset": [["id": 0, "numberStatus": "snapshot"]]
        ] as [String: Any]])
        let original = state.objects
        try state.apply(["objectsDelta": ["generation": "doc", "baseRevision": 1, "revision": 2, "numberFreshness": "snapshot"]])
        original.withUnsafeBufferPointer { previous in
            state.objects.withUnsafeBufferPointer { XCTAssertEqual(previous.baseAddress, $0.baseAddress) }
        }
        try state.apply(["objectsDelta": ["generation": "doc", "baseRevision": 2, "revision": 3, "numberFreshness": "stale"]])
        XCTAssertTrue(state.hasStaleNumbers)
        state.objects[0].numberStatus = "snapshot"
        XCTAssertFalse(state.hasStaleNumbers)
    }

    func testReducedMotionDisablesSidebarFade() {
        XCTAssertNil(SidebarMotion.fade(reduceMotion: true))
        XCTAssertNotNil(SidebarMotion.fade(reduceMotion: false))
    }
}
