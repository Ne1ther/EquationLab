import XCTest
@testable import EquationLab

final class DocumentReportClipboardTests: XCTestCase {
    func testReportUsesSelectedLanguageAndOmitsTheLocalSavePath() throws {
        let report: [String: Any] = [
            "path": "/Users/Private Person/Styled.docx",
            "targets": [[
                "part": "word/document.xml",
                "reason": "font helper failed at /private/tmp/FontMetrics",
                "reasonMessages": ["en": "The equation preview could not be generated.", "zh": "无法生成公式预览。"]
            ]]
        ]
        for language in ["zh", "en"] {
            let text = try XCTUnwrap(DocumentReportClipboard.text(for: report) { row in
                (row["reasonMessages"] as? [String: String])?[language]
            })
            let decoded = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
            let target = try XCTUnwrap((decoded["targets"] as? [[String: Any]])?.first)
            XCTAssertNil(decoded["path"])
            XCTAssertEqual(target["part"] as? String, "word/document.xml")
            XCTAssertEqual(target["reason"] as? String, language == "zh" ? "无法生成公式预览。" : "The equation preview could not be generated.")
            XCTAssertNil(target["reasonMessages"])
            XCTAssertFalse(text.contains("FontMetrics"))
            XCTAssertFalse(text.contains("Private Person"))
        }
        XCTAssertEqual(report["path"] as? String, "/Users/Private Person/Styled.docx")
    }
}
