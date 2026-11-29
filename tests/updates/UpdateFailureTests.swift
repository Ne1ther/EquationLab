import CFNetwork
import CryptoKit
import XCTest
import EquationUpdates
@testable import EquationLab

final class UpdateFailureTests: XCTestCase {
    func testNetworkFailuresHaveSpecificBilingualReasonsAndSafeCodes() {
        let cases: [(URLError.Code, String, String)] = [
            (.notConnectedToInternet, "未连接到互联网", "You are offline"),
            (.cannotConnectToHost, "无法连接更新服务器", "Could not connect to the update server"),
            (.dnsLookupFailed, "无法解析更新服务器", "Could not resolve the update server address"),
            (.timedOut, "超时", "timed out"),
            (.networkConnectionLost, "传输中断", "transfer was interrupted"),
            (.cancelled, "传输中断", "transfer was interrupted"),
            (.serverCertificateUntrusted, "证书设置", "certificate settings"),
            (.userAuthenticationRequired, "认证失败", "could not authenticate"),
            (.cannotParseResponse, "无法读取的响应", "unreadable response"),
            (.cannotWriteToFile, "无法在本机保存", "Could not save the update locally")
        ]
        let privateValue = "https://user:secret@proxy.example.test/private?token=secret"
        for (code, chinese, english) in cases {
            let error = NSError(domain: NSURLErrorDomain, code: code.rawValue, userInfo: [
                NSLocalizedDescriptionKey: privateValue,
                NSURLErrorFailingURLErrorKey: URL(string: privateValue)!
            ])
            let failure = UpdateFailure(error)
            assertMessages(failure, chinese, english, detail: String(code.rawValue))
            for language in [InterfaceLanguage.simplifiedChinese, .english] {
                XCTAssertFalse(failure.message(in: language).contains("secret"))
                XCTAssertFalse(failure.message(in: language).contains("proxy.example.test"))
            }
        }
    }

    func testWrappedCFNetworkProxyFailureAndHTTPStatusReasons() {
        let underlying = NSError(domain: kCFErrorDomainCFNetwork as String,
                                 code: Int(CFNetworkErrors.cfErrorHTTPSProxyConnectionFailure.rawValue))
        let proxy = NSError(domain: NSURLErrorDomain, code: URLError.cannotConnectToHost.rawValue,
                            userInfo: [NSUnderlyingErrorKey: underlying])
        assertMessages(UpdateFailure(proxy), "通过网络代理", "through the network proxy", detail: "-1004")

        let cases = [
            (403, "拒绝了更新请求", "denied the update request"),
            (404, "找不到更新文件", "could not find the update file"),
            (407, "代理需要认证", "proxy requires authentication"),
            (429, "暂时限制", "rate-limited"),
            (502, "服务器暂时出错", "temporary error"),
            (418, "更新服务器返回", "The update server returned")
        ]
        for (status, chinese, english) in cases {
            assertMessages(UpdateFailure(UpdateError.http(status)), chinese, english, detail: "HTTP \(status)")
        }
    }

    func testManifestStructureAndSignatureFailuresAreDistinct() throws {
        let key = Curve25519.Signing.PrivateKey()
        let publicKey = key.publicKey.rawRepresentation.base64EncodedString()
        let payload = try manifestPayload()

        assertFailure(.invalidManifest, "更新清单", "update manifest") {
            _ = try UpdateManifest.verified(Data("not json".utf8), publicKey: publicKey)
        }
        let wrongSignature = try signed(Data("{}".utf8), using: key, signingPayload: payload)
        assertFailure(.invalidSignature, "签名验证未通过", "signature could not be verified") {
            _ = try UpdateManifest.verified(wrongSignature, publicKey: publicKey)
        }
        let malformedPayload = try signed(Data("{}".utf8), using: key)
        assertFailure(.invalidManifest, "格式不正确", "invalid format") {
            _ = try UpdateManifest.verified(malformedPayload, publicKey: publicKey)
        }
        let invalidVersion = try signed(manifestPayload(version: "0.5"), using: key)
        assertFailure(.invalidManifest, "格式不正确", "invalid format") {
            _ = try UpdateManifest.verified(invalidVersion, publicKey: publicKey)
        }
    }

    func testPackageVerificationDistinguishesSizeHashAndLocalRead() throws {
        let key = Curve25519.Signing.PrivateKey()
        let manifest = try UpdateManifest.verified(signed(manifestPayload(), using: key),
                                                   publicKey: key.publicKey.rawRepresentation.base64EncodedString())
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let file = directory.appendingPathComponent("private-installer.pkg")

        try Data("pk".utf8).write(to: file)
        assertFailure(.downloadIncomplete(expected: 3, actual: 2), "已收到 2 字节，应为 3 字节", "received 2 bytes, expected 3") {
            try manifest.verifyPackage(at: file)
        }
        try Data("bad".utf8).write(to: file)
        assertFailure(.checksumMismatch, "SHA-256 完整性校验未通过", "failed its SHA-256 integrity check") {
            try manifest.verifyPackage(at: file)
        }
        assertFailure(.invalidPackageFile, "不是有效的文件", "is not a valid file") {
            try manifest.verifyPackage(at: directory)
        }
        try FileManager.default.removeItem(at: file)
        XCTAssertThrowsError(try manifest.verifyPackage(at: file)) { error in
            guard case .localRead(let code) = error as? UpdateError else {
                return XCTFail("Expected typed local read failure, got \(type(of: error))")
            }
            let failure = UpdateFailure(error)
            assertMessages(failure, "无法读取本地更新文件", "Could not read the local update file", detail: String(code))
            XCTAssertFalse(failure.message(in: .english).contains(file.lastPathComponent))
        }
    }

    func testLocalSaveAndInstallerLaunchReasonsKeepOnlyTheNumericCode() {
        assertMessages(UpdateFailure(UpdateError.localSave(code: 640)),
                       "检查磁盘空间和访问权限", "Check available disk space and permissions", detail: "640")
        assertMessages(UpdateFailure(UpdateError.installerLaunch(code: -10810)),
                       "无法打开 macOS 安装器", "Could not open macOS Installer", detail: "-10810")
        assertMessages(UpdateFailure(UpdateError.installerLaunch(code: nil)),
                       "手动打开", "open it manually")
        assertMessages(UpdateFailure(UpdateError.installerLaunchTimedOut),
                       "响应超时", "did not respond in time")
        assertMessages(UpdateFailure(UpdateError.installerLaunchTimedOut),
                       "手动打开", "open it manually")
        assertMessages(UpdateFailure(UpdateError.quitForInstall),
                       "未能准备退出", "could not prepare to quit")
        let privateError = NSError(domain: "/Users/private/mock", code: 42,
                                   userInfo: [NSLocalizedDescriptionKey: "/Users/private/secret.pkg"])
        let fallback = UpdateFailure(privateError)
        assertMessages(fallback, "请重试", "Try again", detail: "42")
        XCTAssertFalse(fallback.message(in: .english).contains("/Users/"))
        XCTAssertFalse(fallback.message(in: .simplifiedChinese).contains("/Users/"))
    }

    private func signed(_ payload: Data, using key: Curve25519.Signing.PrivateKey, signingPayload: Data? = nil) throws -> Data {
        try JSONSerialization.data(withJSONObject: [
            "schema": "equationlab.signed-update.v1",
            "payload": payload.base64EncodedString(),
            "signature": key.signature(for: signingPayload ?? payload).base64EncodedString()
        ])
    }

    private func manifestPayload(version: String = "0.5.8") throws -> Data {
        let filename = "Equation-Lab-\(version).pkg"
        let hash = SHA256.hash(data: Data("pkg".utf8)).map { String(format: "%02x", $0) }.joined()
        return try JSONSerialization.data(withJSONObject: [
            "schema": "equationlab.update.v1", "version": version, "build": 41,
            "architecture": "arm64", "minimumMacOS": "14.0", "filename": filename,
            "size": 3, "sha256": hash,
            "url": "https://github.com/Ne1ther/EquationLab/releases/download/v\(version)/\(filename)",
            "notesZH": "更新", "notesEN": "Update"
        ])
    }

    private func assertFailure(_ expected: UpdateError, _ chinese: String, _ english: String,
                               file: StaticString = #filePath, line: UInt = #line, _ run: () throws -> Void) {
        XCTAssertThrowsError(try run(), file: file, line: line) { error in
            XCTAssertEqual(error as? UpdateError, expected, file: file, line: line)
            assertMessages(UpdateFailure(error), chinese, english, file: file, line: line)
        }
    }

    private func assertMessages(_ failure: UpdateFailure, _ chinese: String, _ english: String, detail: String? = nil,
                                file: StaticString = #filePath, line: UInt = #line) {
        let zh = failure.message(in: .simplifiedChinese)
        let en = failure.message(in: .english)
        XCTAssertTrue(zh.contains(chinese), zh, file: file, line: line)
        XCTAssertTrue(en.contains(english), en, file: file, line: line)
        if let detail {
            XCTAssertTrue(zh.contains(detail), zh, file: file, line: line)
            XCTAssertTrue(en.contains(detail), en, file: file, line: line)
        }
    }
}
