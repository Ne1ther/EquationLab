import AppKit
import SwiftUI
import XCTest
@testable import EquationLab

@MainActor
final class WorkbenchBatch1UITests: XCTestCase {
    private func makePNGImage(width: Int, height: Int, fill: (_ x: Int, _ y: Int) -> (UInt8, UInt8, UInt8, UInt8)) throws -> NSImage {
        let colorSpace = try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB))
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        for y in 0..<height {
            for x in 0..<width {
                let (r, g, b, a) = fill(x, y)
                let offset = (y * width + x) * 4
                // Premultiply RGB by alpha for premultipliedLast bitmap
                pixels[offset] = UInt8((Int(r) * Int(a)) / 255)
                pixels[offset + 1] = UInt8((Int(g) * Int(a)) / 255)
                pixels[offset + 2] = UInt8((Int(b) * Int(a)) / 255)
                pixels[offset + 3] = a
            }
        }
        let cgImage = try pixels.withUnsafeMutableBytes { rawBuffer -> CGImage in
            let context = try XCTUnwrap(CGContext(
                data: rawBuffer.baseAddress,
                width: width,
                height: height,
                bitsPerComponent: 8,
                bytesPerRow: width * 4,
                space: colorSpace,
                bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
            ))
            return try XCTUnwrap(context.makeImage())
        }
        return NSImage(cgImage: cgImage, size: NSSize(width: width, height: height))
    }

    private func standardSizes(full: String, subValue: String = "58", subUnit: String = "%", disabled: Bool = false) -> [EditorField] {
        [
            EditorField(id: "sizes-0", label: "完整", value: full, disabled: disabled, unit: "pt", units: ["pt"]),
            EditorField(id: "sizes-1", label: "上下标", value: subValue, disabled: disabled, unit: subUnit, units: ["pt", "%"]),
            EditorField(id: "sizes-2", label: "次级上下标", value: "42", disabled: disabled, unit: "%", units: ["pt", "%"]),
            EditorField(id: "sizes-3", label: "符号", value: "150", disabled: disabled, unit: "%", units: ["pt", "%"]),
            EditorField(id: "sizes-4", label: "次级符号", value: "100", disabled: disabled, unit: "%", units: ["pt", "%"])
        ]
    }

    func testIconPaletteAndHoverMotionRespectColorSchemeAndReduceMotion() {
        let categories: [WorkbenchIconKind] = [
            .commonStructures, .integralsAndSums, .matrices,
            .greekLetters, .operatorsAndRelations, .accentsAndFunctions
        ]
        // All 6 formula categories have distinct jewel tones in both light and dark modes.
        let lightSpecs = categories.map { WorkbenchIconPalette.spec(for: $0, colorScheme: .light) }
        let darkSpecs = categories.map { WorkbenchIconPalette.spec(for: $0, colorScheme: .dark) }
        XCTAssertEqual(Set(lightSpecs.map { "\($0.red),\($0.green),\($0.blue)" }).count, 6)
        XCTAssertEqual(Set(darkSpecs.map { "\($0.red),\($0.green),\($0.blue)" }).count, 6)

        for (light, dark) in zip(lightSpecs, darkSpecs) {
            XCTAssertEqual(light.secondaryOpacity, 0.17, accuracy: 0.001)
            XCTAssertEqual(dark.secondaryOpacity, 0.24, accuracy: 0.001)
            let lightLuma = 0.2126 * light.red + 0.7152 * light.green + 0.0722 * light.blue
            let darkLuma = 0.2126 * dark.red + 0.7152 * dark.green + 0.0722 * dark.blue
            XCTAssertGreaterThan(darkLuma, lightLuma, "Dark mode jewel tones should be softer and more luminous")
        }

        XCTAssertEqual(WorkbenchIconPalette.secondaryOpacity(for: .dark, inverted: true, muted: false), 0.30, accuracy: 0.001)
        XCTAssertEqual(WorkbenchIconPalette.secondaryOpacity(for: .light, inverted: true, muted: false), 0.30, accuracy: 0.001)

        // Hover motion is active only when hovering and Reduce Motion is off.
        let starHover = WorkbenchIconHoverPose.pose(for: .favorite, hovering: true, reduceMotion: false)
        XCTAssertNotEqual(starHover, .resting)
        XCTAssertGreaterThan(starHover.rotationDegrees, 0)
        XCTAssertEqual(WorkbenchIconHoverPose.pose(for: .favorite, hovering: true, reduceMotion: true), .resting)
        XCTAssertEqual(WorkbenchIconHoverPose.pose(for: .favorite, hovering: false, reduceMotion: false), .resting)

        // Progressive continuous-curvature radius hierarchy.
        XCTAssertEqual(WorkbenchMetrics.panelCornerRadius, 12)
        XCTAssertEqual(WorkbenchMetrics.cardCornerRadius, 9)
        XCTAssertEqual(WorkbenchMetrics.cornerRadius, 7)
    }

    func testFavoriteIconChangesFromOutlineToSolidAtToolbarSize() throws {
        for scheme in [ColorScheme.light, .dark] {
            func render(filled: Bool) throws -> NSBitmapImageRep {
                let icon = WorkbenchIcon(kind: .favorite, size: 14, filled: filled)
                    .environment(\.colorScheme, scheme)
                let renderer = ImageRenderer(content: icon)
                renderer.scale = 2
                return NSBitmapImageRep(cgImage: try XCTUnwrap(renderer.cgImage))
            }
            let outline = try render(filled: false)
            let saved = try render(filled: true)
            let x = outline.pixelsWide / 2, y = outline.pixelsHigh / 2
            XCTAssertLessThan(try XCTUnwrap(outline.colorAt(x: x, y: y)).alphaComponent, 0.1)
            XCTAssertGreaterThan(try XCTUnwrap(saved.colorAt(x: x, y: y)).alphaComponent, 0.9)
            XCTAssertTrue((0..<y).contains { (outline.colorAt(x: x, y: $0)?.alphaComponent ?? 0) > 0.5 })
        }
    }

    func testSidebarThumbnailSurfacePreferenceAndSafeDarkInversion() throws {
        let suiteName = "app.equationlab.tests.sidebar-surface.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        XCTAssertEqual(SidebarThumbnailSurface.load(from: defaults), .soft)
        SidebarThumbnailSurface.paper.save(to: defaults)
        XCTAssertEqual(SidebarThumbnailSurface.load(from: defaults), .paper)
        XCTAssertEqual(SidebarThumbnailSurface.paper.toggled(), .soft)
        XCTAssertEqual(SidebarThumbnailSurface.soft.toggled(), .paper)

        defaults.set("unknown-surface", forKey: SidebarThumbnailSurface.defaultsKey)
        XCTAssertEqual(SidebarThumbnailSurface.load(from: defaults), .soft)

        // 1. Monochrome black ink on transparent background -> safe to invert on soft dark card.
        let monoBlack = try makePNGImage(width: 24, height: 12) { x, _ in
            x < 12 ? (0, 0, 0, 255) : (0, 0, 0, 0)
        }
        let monoThumb = FormulaThumbnail(image: monoBlack)
        XCTAssertEqual(monoThumb.backdrop, .light)
        XCTAssertEqual(monoThumb.inkClassification, .monochromeDark)
        let favorite = FormulaThumbnailAsyncView(
            dataURI: "", cacheKey: "favorite", latex: "x", placeholderText: "",
            colorScheme: .dark, surfacePreference: .soft, selected: false, reduceMotion: true
        )
        XCTAssertEqual(favorite.cardStyle(for: monoThumb), .init(cardBackdrop: .softDark, invertInk: true))
        XCTAssertEqual(
            FormulaThumbnailCardStyle.resolve(backdrop: monoThumb.backdrop, inkClassification: monoThumb.inkClassification, darkMode: true, surfacePreference: .soft),
            FormulaThumbnailCardStyle(cardBackdrop: .softDark, invertInk: true)
        )
        XCTAssertEqual(
            FormulaThumbnailCardStyle.resolve(backdrop: monoThumb.backdrop, inkClassification: monoThumb.inkClassification, darkMode: true, surfacePreference: .paper),
            FormulaThumbnailCardStyle(cardBackdrop: .darkPaper, invertInk: false)
        )
        XCTAssertEqual(
            FormulaThumbnailCardStyle.resolve(backdrop: monoThumb.backdrop, inkClassification: monoThumb.inkClassification, darkMode: false, surfacePreference: .soft),
            FormulaThumbnailCardStyle(cardBackdrop: .lightPaper, invertInk: false)
        )

        // 2. Colored dark ink (black + red strokes on transparent) -> never invert, use soft neutral gray in dark soft mode.
        let coloredDark = try makePNGImage(width: 24, height: 12) { x, _ in
            if x < 8 { return (0, 0, 0, 255) }
            if x < 14 { return (210, 20, 30, 255) }
            return (0, 0, 0, 0)
        }
        let coloredThumb = FormulaThumbnail(image: coloredDark)
        XCTAssertEqual(coloredThumb.backdrop, .light)
        XCTAssertEqual(coloredThumb.inkClassification, .chromaticDark)
        XCTAssertEqual(favorite.cardStyle(for: coloredThumb), .init(cardBackdrop: .softChromaticGray, invertInk: false))
        XCTAssertEqual(
            FormulaThumbnailCardStyle.resolve(backdrop: coloredThumb.backdrop, inkClassification: coloredThumb.inkClassification, darkMode: true, surfacePreference: .soft),
            FormulaThumbnailCardStyle(cardBackdrop: .softChromaticGray, invertInk: false)
        )

        // 3. Opaque bitmap -> never invert.
        let opaqueWhite = try makePNGImage(width: 24, height: 12) { x, _ in
            x < 4 ? (0, 0, 0, 255) : (255, 255, 255, 255)
        }
        let opaqueThumb = FormulaThumbnail(image: opaqueWhite)
        XCTAssertEqual(opaqueThumb.inkClassification, .opaque)
        XCTAssertEqual(
            FormulaThumbnailCardStyle.resolve(backdrop: opaqueThumb.backdrop, inkClassification: opaqueThumb.inkClassification, darkMode: true, surfacePreference: .soft),
            FormulaThumbnailCardStyle(cardBackdrop: .darkPaper, invertInk: false)
        )

        // 4. White ink on transparent -> already dark card, no inversion.
        let whiteInk = try makePNGImage(width: 24, height: 12) { x, _ in
            x < 10 ? (255, 255, 255, 255) : (0, 0, 0, 0)
        }
        let whiteThumb = FormulaThumbnail(image: whiteInk)
        XCTAssertEqual(whiteThumb.backdrop, .dark)
        XCTAssertEqual(whiteThumb.inkClassification, .light)
        XCTAssertEqual(
            FormulaThumbnailCardStyle.resolve(backdrop: whiteThumb.backdrop, inkClassification: whiteThumb.inkClassification, darkMode: true, surfacePreference: .soft),
            FormulaThumbnailCardStyle(cardBackdrop: .softDark, invertInk: false)
        )
    }

    func testHorizontalStripEdgeFadeReflectsScrollOverflow() {
        XCTAssertEqual(
            HorizontalStripEdgeFade.resolve(contentMinX: 0, contentMaxX: 300, viewportWidth: 400),
            HorizontalStripEdgeFade(leadingWidth: 0, trailingWidth: 0)
        )
        let trailingOnly = HorizontalStripEdgeFade.resolve(contentMinX: 0, contentMaxX: 520, viewportWidth: 400)
        XCTAssertEqual(trailingOnly.leadingWidth, 0)
        XCTAssertEqual(trailingOnly.trailingWidth, 26)

        let bothSides = HorizontalStripEdgeFade.resolve(contentMinX: -48, contentMaxX: 460, viewportWidth: 400)
        XCTAssertEqual(bothSides.leadingWidth, 26)
        XCTAssertEqual(bothSides.trailingWidth, 26)

        let leadingOnly = HorizontalStripEdgeFade.resolve(contentMinX: -120, contentMaxX: 400, viewportWidth: 400)
        XCTAssertEqual(leadingOnly.leadingWidth, 26)
        XCTAssertEqual(leadingOnly.trailingWidth, 0)

        XCTAssertEqual(
            HorizontalStripEdgeFade.resolve(contentMinX: .nan, contentMaxX: 100, viewportWidth: 200),
            HorizontalStripEdgeFade(leadingWidth: 0, trailingWidth: 0)
        )
    }

    func testHorizontalWheelDecisionSupportsMouseHorizontalVerticalAndTrackpad() {
        XCTAssertEqual(
            HorizontalWheelDecision.resolve(
                scrollingDeltaX: -12, scrollingDeltaY: 0, deltaX: 0, deltaY: 0,
                hasPreciseDeltas: true, hasTrackpadPhase: true
            ),
            .passThroughToNative
        )
        XCTAssertEqual(
            HorizontalWheelDecision.resolve(
                scrollingDeltaX: -3, scrollingDeltaY: 0, deltaX: -3, deltaY: 0,
                hasPreciseDeltas: false, hasTrackpadPhase: false
            ),
            .scrollBy(60)
        )
        XCTAssertEqual(
            HorizontalWheelDecision.resolve(
                scrollingDeltaX: -18, scrollingDeltaY: 0, deltaX: 0, deltaY: 0,
                hasPreciseDeltas: true, hasTrackpadPhase: false
            ),
            .scrollBy(18)
        )
        XCTAssertEqual(
            HorizontalWheelDecision.resolve(
                scrollingDeltaX: 0, scrollingDeltaY: -2, deltaX: 0, deltaY: -2,
                hasPreciseDeltas: false, hasTrackpadPhase: false
            ),
            .scrollBy(40)
        )
    }

    func testRulerTrailingLabelClearanceAndDefaultVisibility() throws {
        XCTAssertTrue(EquationRuler.shouldDrawMajorLabel(at: 0, canvasWidth: 360))
        XCTAssertTrue(EquationRuler.shouldDrawMajorLabel(at: 334, canvasWidth: 360))
        XCTAssertFalse(EquationRuler.shouldDrawMajorLabel(at: 335, canvasWidth: 360))
        XCTAssertFalse(EquationRuler.shouldDrawMajorLabel(at: 356, canvasWidth: 360))
        XCTAssertFalse(EquationRuler.shouldDrawMajorLabel(at: -1, canvasWidth: 360))
        XCTAssertFalse(EquationRuler.shouldDrawMajorLabel(at: .nan, canvasWidth: 360))

        let suiteName = "app.equationlab.tests.ruler-default.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        XCTAssertFalse(DesktopBridge.defaultShowRuler(from: defaults), "Ruler should default to collapsed on fresh installs")
        defaults.set(true, forKey: DesktopBridge.showRulerDefaultsKey)
        XCTAssertTrue(DesktopBridge.defaultShowRuler(from: defaults))
        defaults.set(false, forKey: DesktopBridge.showRulerDefaultsKey)
        XCTAssertFalse(DesktopBridge.defaultShowRuler(from: defaults))
    }

    func testDraftRecoveryBannerPresentationTracksAvailabilityAndDisabledState() {
        var state = DraftRecoveryState()
        XCTAssertEqual(
            DraftRecoveryBannerPresentation(recovery: state, busy: false, wordOutcomeUnknown: false),
            DraftRecoveryBannerPresentation(recovery: DraftRecoveryState(available: false, restored: nil, updatedAt: nil, outcomeUnknown: nil, error: nil), busy: false, wordOutcomeUnknown: false)
        )

        state.available = true
        state.restored = false
        state.error = "   "
        let visible = DraftRecoveryBannerPresentation(recovery: state, busy: false, wordOutcomeUnknown: false)
        XCTAssertTrue(visible.showsRecoveryPill)
        XCTAssertNil(visible.errorMessage)
        XCTAssertFalse(visible.actionsDisabled)

        state.restored = true
        let restored = DraftRecoveryBannerPresentation(recovery: state, busy: false, wordOutcomeUnknown: false)
        XCTAssertFalse(restored.showsRecoveryPill)

        state.restored = nil
        state.error = "草稿写入失败"
        let disabled = DraftRecoveryBannerPresentation(recovery: state, busy: true, wordOutcomeUnknown: false)
        XCTAssertTrue(disabled.showsRecoveryPill)
        XCTAssertEqual(disabled.errorMessage, "草稿写入失败")
        XCTAssertTrue(disabled.actionsDisabled)

        let unknownOutcome = DraftRecoveryBannerPresentation(recovery: state, busy: false, wordOutcomeUnknown: true)
        XCTAssertTrue(unknownOutcome.actionsDisabled)

        var quietDraft = DraftRecoveryState(available: true, restored: false, updatedAt: nil, outcomeUnknown: false, error: nil)
        XCTAssertFalse(
            DraftRecoveryBannerPresentation(recovery: quietDraft, busy: false, wordOutcomeUnknown: false, promptsEnabled: false).showsRecoveryPill,
            "Ordinary recovery drafts stay hidden when draft prompts are off"
        )
        quietDraft.outcomeUnknown = true
        XCTAssertTrue(
            DraftRecoveryBannerPresentation(recovery: quietDraft, busy: false, wordOutcomeUnknown: false, promptsEnabled: false).showsRecoveryPill,
            "Unconfirmed Word outcome drafts remain visible for safety even when draft prompts are off"
        )

        let suite = "DraftPromptsDefaultsTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        XCTAssertFalse(DesktopBridge.defaultDraftPromptsEnabled(from: defaults))
        defaults.set(true, forKey: DesktopBridge.draftPromptsEnabledDefaultsKey)
        XCTAssertTrue(DesktopBridge.defaultDraftPromptsEnabled(from: defaults))
    }

    func testSceneSizePresetsMatchingPlannedActionsAndPowerPointHint() {
        XCTAssertEqual(SceneSizePreset.matching(sizes: standardSizes(full: "12")), .standardPaper)
        XCTAssertEqual(SceneSizePreset.matching(sizes: standardSizes(full: "10.5")), .compactChinese)
        XCTAssertEqual(SceneSizePreset.matching(sizes: standardSizes(full: "10")), .ieeeTwoColumn)
        XCTAssertEqual(SceneSizePreset.matching(sizes: standardSizes(full: "20")), .presentationSlide)
        XCTAssertNil(SceneSizePreset.matching(sizes: standardSizes(full: "14")))
        XCTAssertNil(SceneSizePreset.matching(sizes: []))

        // Switching from 12 pt (standard ratios) to 20 pt only sends sizes-0 field update.
        let toSlide = SceneSizePreset.presentationSlide.plannedActions(for: standardSizes(full: "12"))
        XCTAssertEqual(toSlide, [SceneSizeBridgeAction(action: "field", id: "sizes-0", value: "20")])

        // Switching when sub-size was changed to pt restores '%' unit first, then '58' value.
        let restoredRatios = SceneSizePreset.compactChinese.plannedActions(
            for: standardSizes(full: "12", subValue: "7", subUnit: "pt")
        )
        XCTAssertEqual(restoredRatios, [
            SceneSizeBridgeAction(action: "field", id: "sizes-0", value: "10.5"),
            SceneSizeBridgeAction(action: "unit", id: "sizes-1", value: "%"),
            SceneSizeBridgeAction(action: "field", id: "sizes-1", value: "58")
        ])

        // Disabled fields are never updated.
        XCTAssertTrue(SceneSizePreset.presentationSlide.plannedActions(for: standardSizes(full: "12", disabled: true)).isEmpty)

        // PowerPoint hint displays only when PowerPoint is active, editable, and full size < 16 pt.
        XCTAssertTrue(SceneSizePreset.shouldShowPowerPointSizeHint(effectiveHost: .powerpoint, sizes: standardSizes(full: "12"), readOnly: false))
        XCTAssertTrue(SceneSizePreset.shouldShowPowerPointSizeHint(effectiveHost: .powerpoint, sizes: standardSizes(full: "15.5"), readOnly: false))
        XCTAssertFalse(SceneSizePreset.shouldShowPowerPointSizeHint(effectiveHost: .powerpoint, sizes: standardSizes(full: "16"), readOnly: false))
        XCTAssertFalse(SceneSizePreset.shouldShowPowerPointSizeHint(effectiveHost: .powerpoint, sizes: standardSizes(full: "20"), readOnly: false))
        XCTAssertFalse(SceneSizePreset.shouldShowPowerPointSizeHint(effectiveHost: .powerpoint, sizes: standardSizes(full: "12"), readOnly: true))
        XCTAssertFalse(SceneSizePreset.shouldShowPowerPointSizeHint(effectiveHost: .word, sizes: standardSizes(full: "12"), readOnly: false))

        // Localization sanity checks.
        XCTAssertEqual(InterfaceLanguage.english.text("场景字号预设"), "Size presets")
        XCTAssertEqual(InterfaceLanguage.english.text("国标论文"), "Standard Paper")
        XCTAssertEqual(InterfaceLanguage.english.text("中文五号"), "Compact 10.5")
        XCTAssertEqual(InterfaceLanguage.english.text("IEEE 双栏"), "IEEE Two-Col")
        XCTAssertEqual(InterfaceLanguage.english.text("PPT 演示"), "Slide 20 pt")
        XCTAssertEqual(InterfaceLanguage.english.text("已自动去除首尾 LaTeX 定界符"), "Trimmed outer LaTeX delimiters on paste")
    }

    func testSceneRequiresEveryEnabledTargetAndSuppressesCustomStyles() {
        for preset in SceneSizePreset.allCases {
            let valid = standardSizes(full: preset.fullSizeValue)
            for index in valid.indices {
                var fields = valid
                fields[index].value = " \t" + fields[index].value + " "
                fields[index].unit += "\n"
                XCTAssertEqual(SceneSizePreset.matching(sizes: fields), preset)
                fields[index].value += "0"
                XCTAssertNil(SceneSizePreset.matching(sizes: fields))
                fields = valid
                fields[index].unit = index == 0 ? "%" : "pt"
                XCTAssertNil(SceneSizePreset.matching(sizes: fields))
                fields = valid
                fields[index].disabled = true
                XCTAssertNil(SceneSizePreset.matching(sizes: fields))
                fields.remove(at: index)
                XCTAssertNil(SceneSizePreset.matching(sizes: fields))
            }
            XCTAssertNil(SceneSizePreset.matching(sizes: valid, activeCustomPreset: .init(kind: .style, name: "期刊")))
            XCTAssertEqual(SceneSizePreset.matching(sizes: valid, activeCustomPreset: .init(kind: .layout, name: "期刊")), preset)
            XCTAssertNil(SceneSizePreset.matching(sizes: valid, matchesMathTypeFactory: true))
        }
        XCTAssertNil(SceneSizePreset.matching(sizes: standardSizes(full: "12.01")))
        XCTAssertNil(SceneSizePreset.matching(sizes: standardSizes(full: "12.0")))
        XCTAssertNil(SceneSizePreset.matching(sizes: standardSizes(full: "12", subValue: "57")))
    }

    func testMathTypeFactoryMatchIsIndependentOfSceneSizesAndTyping() throws {
        let bridge = DesktopBridge()
        let inspector = bridge.inspectorStore
        XCTAssertFalse(inspector.snapshot.matchesMathTypeFactory)
        XCTAssertFalse(inspector.snapshot.canApplyMathTypeFactory)
        try bridge.applyWorkbenchStatePayload(["selected": 0, "canFactoryReset": true])
        XCTAssertTrue(inspector.snapshot.canApplyMathTypeFactory)
        let before = inspector.snapshot
        try bridge.applyWorkbenchStatePayload(["matchesMathTypeFactory": true])
        XCTAssertNotEqual(before, inspector.snapshot)
        XCTAssertTrue(bridge.state.matchesMathTypeFactory)
        XCTAssertTrue(inspector.snapshot.matchesMathTypeFactory)
        XCTAssertTrue(bridge.editorActionStore.snapshot.matchesMathTypeFactory)
        let matched = inspector.snapshot
        try bridge.applyWorkbenchStatePayload(["latex": "x+1", "valid": true])
        XCTAssertEqual(inspector.snapshot, matched)
        try bridge.applyWorkbenchStatePayload(["matchesMathTypeFactory": false])
        XCTAssertEqual(inspector.snapshot, before)
        for flag in ["busy", "readOnly"] {
            try bridge.applyWorkbenchStatePayload([flag: true])
            XCTAssertFalse(inspector.snapshot.canApplyMathTypeFactory)
            try bridge.applyWorkbenchStatePayload([flag: false])
            XCTAssertTrue(inspector.snapshot.canApplyMathTypeFactory)
        }
        try bridge.applyWorkbenchStatePayload(["canFactoryReset": false])
        XCTAssertFalse(inspector.snapshot.canApplyMathTypeFactory)
        XCTAssertEqual(InterfaceLanguage.english.text("MathType 原版匹配"), "MathType 7.8 Match")
        XCTAssertEqual(InterfaceLanguage.english.text("字体、字号与 30 项间距一键对齐"), "Exact fonts, sizes & 30 spacing rules")
        XCTAssertEqual(InterfaceLanguage.english.text("已对齐 MathType 原版"), "Matches MathType 7.8")
        XCTAssertEqual(InterfaceLanguage.english.text("恢复 MathType 默认"), "Restore MathType defaults")
    }

    func testPresetNamesRespectCategoryCollisionAndExplicitOverwrite() throws {
        var state = WorkbenchState()
        try state.apply(["userPresets": ["style": [["name": "Café"]], "layout": []]])
        let catalog = state.userPresets
        let check = UserPresetNameCheck(input: " Cafe\u{301} ", kind: .style, catalog: catalog)
        XCTAssertTrue(check.existing)
        XCTAssertFalse(check.canSave(overwrite: false))
        XCTAssertTrue(check.canSave(overwrite: true))
        XCTAssertFalse(UserPresetNameCheck(input: "Café", kind: .layout, catalog: catalog).existing)
        for kind in [UserPresetKind.style, .layout] {
            for reserved in [" mathtype ", "MathType 原版", "MATHTYPE 7.8"] {
                let check = UserPresetNameCheck(input: reserved, kind: kind, catalog: catalog)
                XCTAssertEqual(check.issue, "此名称已用于内置预设，请换一个名称。")
                XCTAssertFalse(check.canSave(overwrite: true))
            }
        }
        for invalid in [" ", "x\n", "x\u{7f}y", "a\u{2028}b", "a\u{202e}b", " gb-thesis ", "cjk-5", "IEEE", "PPT", String(repeating: "数", count: 81)] +
            SceneSizePreset.allCases.flatMap({ [$0.titleKey, $0.title(english: true).uppercased()] }) {
            let name = UserPresetNameCheck(input: invalid, kind: .layout, catalog: catalog)
            XCTAssertFalse(name.canSave(overwrite: true))
            XCTAssertNotNil(name.issue)
        }
        XCTAssertTrue(UserPresetNameCheck(input: String(repeating: "数", count: 80), kind: .style, catalog: catalog).canSave(overwrite: false))
        XCTAssertEqual(InterfaceLanguage.english.text(UserPresetKind.style.menuTitle), "Custom style presets")
        XCTAssertEqual(InterfaceLanguage.english.text(UserPresetKind.layout.menuTitle), "Custom layout presets")
        XCTAssertEqual(InterfaceLanguage.english.text("保存当前设置为预设…"), "Save current settings as a preset…")
    }

    func testPresetSheetsFitBothAppearancesAndLanguagesWithFullLists() throws {
        let bridge = DesktopBridge()
        let rows = (0..<100).map { ["name": String(repeating: "文", count: 78) + String($0)] }
        try bridge.applyWorkbenchStatePayload(["userPresets": ["style": rows, "layout": rows]])
        for language in [InterfaceLanguage.simplifiedChinese, .english] {
            var snapshot = bridge.inspectorStore.snapshot
            snapshot.language = language
            bridge.inspectorStore.updateIfNeeded(snapshot)
            for mode in [UserPresetsSheet.Mode.save, .manage] {
                var sizes = [CGSize]()
                for scheme in [ColorScheme.light, .dark] {
                    let sheet = UserPresetsSheet(bridge: bridge, store: bridge.inspectorStore, mode: mode,
                                                 kind: .style, requestPlan: { _ in XCTFail("Layout should be read-only") })
                        .environment(\.colorScheme, scheme)
                        .environment(\.locale, language.locale)
                    let host = NSHostingView(rootView: sheet)
                    host.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
                    let size = host.fittingSize
                    XCTAssertGreaterThan(size.width, 350)
                    XCTAssertLessThan(size.width, 600)
                    XCTAssertGreaterThan(size.height, mode == .save ? 100 : 280)
                    XCTAssertLessThan(size.height, 600, "Long lists must scroll inside the sheet")
                    sizes.append(size)
                }
                XCTAssertEqual(sizes[0].width, sizes[1].width, accuracy: 1)
                XCTAssertEqual(sizes[0].height, sizes[1].height, accuracy: 1)
            }
        }
    }

    func testRebindAdviceChangesWithFailureReasonWithoutReplacingDraft() throws {
        let bridge = DesktopBridge()
        try bridge.applyWorkbenchStatePayload(["latex": "x+y", "wordDocumentContextMissing": true, "wordDocumentRebindFailed": true])
        for (reason, zh, en) in [
            ("mismatch", "切回原文档", "original document"),
            ("missing-anchor", "位置信息", "location"),
            ("timeout", "超时", "timed out"),
            ("capture-failed", "对话框", "dialogs")
        ] {
            try bridge.applyWorkbenchStatePayload(["wordDocumentRebindFailureReason": reason])
            let snapshot = bridge.sidebarStore.snapshot
            XCTAssertEqual(snapshot.wordDocumentRebindFailureReason, reason)
            let chinese = InterfaceLanguage.simplifiedChinese.rebindFailureMessage(snapshot.wordDocumentRebindFailureReason)
            let english = InterfaceLanguage.english.rebindFailureMessage(snapshot.wordDocumentRebindFailureReason)
            XCTAssertTrue(chinese.contains(zh) && chinese.contains("保留当前草稿"))
            XCTAssertTrue(english.contains(en) && english.contains("draft is preserved"))
            XCTAssertEqual(bridge.state.latex, "x+y")
        }
        try bridge.applyWorkbenchStatePayload(["wordDocumentRebindFailureReason": NSNull()])
        XCTAssertNil(bridge.sidebarStore.snapshot.wordDocumentRebindFailureReason)
    }

    func testAIClientBadgeSpecsUnifyGeometryAndRenderingModes() {
        for scheme in [ColorScheme.light, ColorScheme.dark] {
            for kind in AIClientBadgeKind.allCases {
                let spec = AIClientBadgeAppearance.resolve(for: kind, colorScheme: scheme)
                XCTAssertEqual(spec.badgeSize, 28)
                XCTAssertEqual(spec.cornerRadius, WorkbenchMetrics.cornerRadius)
                if kind == .workbuddy {
                    XCTAssertTrue(spec.isFullBleed)
                    XCTAssertEqual(spec.artworkSize, 28)
                    XCTAssertFalse(spec.usesTemplateRendering)
                } else {
                    XCTAssertFalse(spec.isFullBleed)
                    XCTAssertEqual(spec.artworkSize, 18)
                    XCTAssertEqual(spec.usesTemplateRendering, kind == .codex)
                }
            }
        }
    }

    func testIBMStripedWordmarkSpecGeometryAndBounds() {
        let spec = IBMStripedWordmarkSpec.standard
        XCTAssertEqual(spec.stripeCount, 6)
        XCTAssertGreaterThanOrEqual(spec.solidRatio, 0.62)
        XCTAssertLessThanOrEqual(spec.solidRatio, 0.66)
        XCTAssertEqual(spec.fontSize, 17)
        XCTAssertEqual(spec.tracking, -0.2, accuracy: 0.001)
        XCTAssertEqual(spec.verticalBand, 0.0...1.0, "Stripes must cover full ascender/descender height without clipping glyph tops")

        let size = CGSize(width: 120, height: 22)
        let rects = spec.stripeRects(in: size)
        XCTAssertEqual(rects.count, 6)
        XCTAssertEqual(rects.first?.minY ?? -1, size.height * spec.verticalBand.lowerBound, accuracy: 0.001)
        XCTAssertEqual(rects.last?.maxY ?? -1, size.height * spec.verticalBand.upperBound, accuracy: 0.001)

        for i in 0..<rects.count {
            XCTAssertEqual(rects[i].width, size.width, accuracy: 0.001)
            XCTAssertGreaterThan(rects[i].height, 0)
            if i > 0 {
                XCTAssertGreaterThan(rects[i].minY, rects[i - 1].maxY, "Horizontal stripes must have a crisp positive gap")
                XCTAssertEqual(rects[i].height, rects[0].height, accuracy: 0.001)
            }
        }

        XCTAssertTrue(spec.stripeRects(in: .zero).isEmpty)
        XCTAssertTrue(IBMStripedWordmarkSpec(stripeCount: 0, solidRatio: 0.64, fontSize: 17, tracking: -0.2, verticalBand: 0.1...0.9).stripeRects(in: size).isEmpty)
    }

    func testDocumentNumberingPresentationUnifiesStatusAndAdaptiveBadges() {
        let number = DocumentNumbering(
            hasDocumentContext: true,
            actualNumber: "(2.3)",
            chapter: 2,
            section: 1,
            equation: 3,
            bookmark: "EQ_3",
            referenceCount: 0,
            position: 3,
            total: 112,
            format: "(#C1.#E1)",
            mode: "numbered-right"
        )

        // Unchanged format shows a single unified (2.3) badge and hides the restore-default button.
        let unchangedZh = DocumentNumberingPresentation.resolve(
            numbering: number,
            draft: "(#C1.#E1)",
            preview: "(2.3)",
            invalid: false,
            fieldDisabled: false,
            documentNumberFormat: "(#C1.#E1)",
            wordDocumentLoading: false,
            wordDocumentLoadFailed: false,
            english: false
        )
        XCTAssertEqual(unchangedZh.badge, .current("(2.3)"))
        XCTAssertEqual(unchangedZh.metadataLine, "第 3 / 112 个 · 正文引用 0 处")
        XCTAssertEqual(unchangedZh.originalFormat, "(#C1.#E1)")
        XCTAssertFalse(unchangedZh.showsRestoreDefault)
        XCTAssertTrue(unchangedZh.canRunBatchNumbering)

        // Changed format shows compact transition (2.3) -> (2.1.3) in the same card and enables restore-default.
        let changedEn = DocumentNumberingPresentation.resolve(
            numbering: number,
            draft: "(#C1.#S1.#E1)",
            preview: "(2.1.3)",
            invalid: false,
            fieldDisabled: false,
            documentNumberFormat: "(#C1.#E1)",
            wordDocumentLoading: false,
            wordDocumentLoadFailed: false,
            english: true
        )
        XCTAssertEqual(changedEn.badge, .transition(from: "(2.3)", to: "(2.1.3)"))
        XCTAssertEqual(changedEn.metadataLine, "Eq. 3 / 112 · 0 refs")
        XCTAssertTrue(changedEn.showsRestoreDefault)
        XCTAssertTrue(changedEn.canRunBatchNumbering)

        // Invalid format disables batch numbering.
        let invalidModel = DocumentNumberingPresentation.resolve(
            numbering: number,
            draft: "invalid",
            preview: "",
            invalid: true,
            fieldDisabled: false,
            documentNumberFormat: "(#C1.#E1)",
            wordDocumentLoading: false,
            wordDocumentLoadFailed: false,
            english: false
        )
        XCTAssertFalse(invalidModel.canRunBatchNumbering)

        // Adaptive badge surface uses dark-adaptive translucent fill in dark mode (never opaque white).
        let darkStyle = NumberingBadgeStyle.resolve(colorScheme: .dark, emphasized: false)
        let darkEmphasized = NumberingBadgeStyle.resolve(colorScheme: .dark, emphasized: true)
        let lightStyle = NumberingBadgeStyle.resolve(colorScheme: .light, emphasized: false)
        XCTAssertTrue(darkStyle.usesDarkAdaptiveSurface)
        XCTAssertFalse(lightStyle.usesDarkAdaptiveSurface)
        XCTAssertGreaterThan(darkEmphasized.fillOpacity, darkStyle.fillOpacity)
        XCTAssertLessThan(darkEmphasized.fillOpacity, 0.35)
    }

    func testRevealRefreshGateDeduplicatesAndSkipsAlreadyVisibleFocusEvents() {
        var gate = RevealRefreshGate(throttleInterval: 0.12)
        let size = CGSize(width: 800, height: 600)

        // First reveal from hidden refreshes surface once without synthetic resize.
        XCTAssertEqual(
            gate.evaluate(windowVisible: true, appActive: true, windowOccluded: false, boundsSize: size, now: 10.0),
            .refreshSurface(dispatchResize: false)
        )
        XCTAssertFalse(gate.wasHiddenOrOccluded)

        // Rapid follow-up didBecomeKey / didBecomeActive within 120 ms are deduplicated.
        XCTAssertEqual(
            gate.evaluate(windowVisible: true, appActive: true, windowOccluded: false, boundsSize: size, now: 10.04),
            .skip
        )

        // Already-visible window regaining focus later with unchanged size does NOT redraw or dispatch resize.
        XCTAssertEqual(
            gate.evaluate(windowVisible: true, appActive: true, windowOccluded: false, boundsSize: size, now: 11.0),
            .skip
        )

        // Resizing the visible window triggers surface refresh WITH resize event.
        let resized = CGSize(width: 960, height: 640)
        XCTAssertEqual(
            gate.evaluate(windowVisible: true, appActive: true, windowOccluded: false, boundsSize: resized, now: 11.02),
            .refreshSurface(dispatchResize: true)
        )

        // Becoming occluded/hidden marks hidden, and returning to visible after throttle refreshes once.
        XCTAssertEqual(
            gate.evaluate(windowVisible: true, appActive: true, windowOccluded: true, boundsSize: resized, now: 12.0),
            .skip
        )
        XCTAssertTrue(gate.wasHiddenOrOccluded)
        XCTAssertEqual(
            gate.evaluate(windowVisible: true, appActive: true, windowOccluded: false, boundsSize: resized, now: 12.2),
            .refreshSurface(dispatchResize: false)
        )
        XCTAssertEqual(
            gate.evaluate(windowVisible: true, appActive: true, windowOccluded: false, boundsSize: resized, now: 12.25),
            .skip
        )
    }
}
