import CFNetwork
import Foundation
import EquationUpdates

struct UpdateFailure: Equatable {
    private let chinese: String
    private let english: String

    init(_ error: Error) {
        if let error = error as? UpdateError {
            self = Self.updateFailure(error)
            return
        }
        let error = error as NSError
        if Self.isProxyError(error) || Self.isProxyError(error.userInfo[NSUnderlyingErrorKey] as? NSError) {
            self = Self.proxyFailure(code: error.code)
        } else if error.domain == NSURLErrorDomain {
            self = Self.networkFailure(.init(rawValue: error.code))
        } else {
            self.init("更新未能完成。请重试，或从 GitHub 下载安装包。",
                      "The update could not finish. Try again or download the installer from GitHub.", code: error.code)
        }
    }

    func message(in language: InterfaceLanguage) -> String {
        language.usesEnglish ? english : chinese
    }

    // Only numeric diagnostic codes are included. Foundation's description and
    // userInfo can contain local paths, proxy addresses or signed download URLs.
    private init(_ chinese: String, _ english: String, code: Int? = nil) {
        self.chinese = code.map { "\(chinese)（错误码 \($0)）" } ?? chinese
        self.english = code.map { "\(english) (Error code \($0))" } ?? english
    }

    private static func updateFailure(_ error: UpdateError) -> Self {
        switch error {
        case .invalidVersion:
            Self("当前应用的版本号无效。请从 GitHub 下载最新版。",
                 "The installed app has an invalid version number. Download the latest version from GitHub.")
        case .invalidManifest:
            Self("更新清单缺失或格式不正确。请到 GitHub 查看发布。",
                 "The update manifest is missing information or has an invalid format. Check the GitHub release.")
        case .invalidSignature:
            Self("更新签名验证未通过。请到 GitHub 核对发布后重试。",
                 "The update signature could not be verified. Check the GitHub release and try again.")
        case .incompatibleSystem:
            Self("新版需要更高版本的 macOS。请查看 GitHub 发布说明中的系统要求。",
                 "This update requires a newer version of macOS. Check the system requirements in the GitHub release notes.")
        case .checksumMismatch:
            Self("安装包的 SHA-256 完整性校验未通过。请重新下载。",
                 "The installer failed its SHA-256 integrity check. Download it again.")
        case .http(let status):
            httpFailure(status)
        case .downloadTooLarge:
            Self("下载文件超过允许的大小。请重新检查更新或查看 GitHub 发布。",
                 "The download exceeded its size limit. Check for updates again or view the GitHub release.")
        case .invalidServerResponse:
            invalidServerResponse()
        case .untrustedDownloadURL:
            Self("更新请求转到了未经授权的地址。请检查网络代理或打开 GitHub 发布页。",
                 "The update request pointed to an untrusted address. Check your proxy or open the GitHub release.")
        case .invalidPackageFile:
            Self("本地安装包不是有效的文件。请重新下载。",
                 "The local installer is not a valid file. Download it again.")
        case .downloadIncomplete(let expected, let actual):
            Self("安装包大小不符（已收到 \(actual) 字节，应为 \(expected) 字节）。请重新下载。",
                 "The installer size does not match the release (received \(actual) bytes, expected \(expected)). Download it again.")
        case .localRead(let code):
            Self("无法读取本地更新文件。请重新下载更新。",
                 "Could not read the local update file. Download the update again.", code: code)
        case .localSave(let code):
            localSaveFailure(code: code)
        case .installerLaunch(let code):
            Self("无法打开 macOS 安装器。请重试，或从 GitHub 下载安装包后手动打开。",
                 "Could not open macOS Installer. Try again or download the installer from GitHub and open it manually.", code: code)
        case .installerLaunchTimedOut:
            Self("等待 macOS 安装器响应超时。若安装器随后打开，请先保存内容并退出 Equation Lab，再继续安装。也可以从 GitHub 下载安装包后手动打开。",
                 "macOS Installer did not respond in time. If it opens later, save your work and quit Equation Lab before continuing. You can also download the installer from GitHub and open it manually.")
        case .quitForInstall:
            Self("Equation Lab 未能准备退出。请完成当前编辑后重试。",
                 "Equation Lab could not prepare to quit. Finish the current edit and try again.")
        }
    }

    private static func httpFailure(_ status: Int) -> Self {
        switch status {
        case 403:
            Self("GitHub 拒绝了更新请求（HTTP 403）。请检查网络访问权限后重试。",
                 "GitHub denied the update request (HTTP 403). Check your network access and try again.")
        case 404:
            Self("GitHub 找不到更新文件（HTTP 404）。请打开发布页查看可用下载。",
                 "GitHub could not find the update file (HTTP 404). Open the release page to see available downloads.")
        case 407:
            Self("网络代理需要认证（HTTP 407）。请检查代理设置后重试。",
                 "The network proxy requires authentication (HTTP 407). Check your proxy settings and try again.")
        case 429:
            Self("GitHub 暂时限制了更新请求（HTTP 429）。请稍后重试。",
                 "GitHub has temporarily rate-limited update requests (HTTP 429). Try again later.")
        case 500...599:
            Self("更新服务器暂时出错（HTTP \(status)）。请稍后重试。",
                 "The update server returned a temporary error (HTTP \(status)). Try again later.")
        default:
            Self("更新服务器返回 HTTP \(status)。请重试，或打开 GitHub 发布页。",
                 "The update server returned HTTP \(status). Try again or open the GitHub release.")
        }
    }

    private static func networkFailure(_ code: URLError.Code) -> Self {
        let number = code.rawValue
        switch code {
        case .notConnectedToInternet:
            return Self("设备当前未连接到互联网。请检查网络后重试。",
                        "You are offline. Check your internet connection and try again.", code: number)
        case .timedOut:
            return Self("连接更新服务器超时。请检查网络后重试。",
                        "The connection to the update server timed out. Check your connection and try again.", code: number)
        case .cannotFindHost, .dnsLookupFailed:
            return Self("无法解析更新服务器的地址。请检查 DNS 或网络设置后重试。",
                        "Could not resolve the update server address. Check your DNS or network settings and try again.", code: number)
        case .networkConnectionLost, .cancelled, .downloadDecodingFailedMidStream, .downloadDecodingFailedToComplete:
            return Self("更新传输中断。请检查网络后重试。",
                        "The update transfer was interrupted. Check your network and try again.", code: number)
        case .secureConnectionFailed, .serverCertificateHasBadDate, .serverCertificateUntrusted,
             .serverCertificateHasUnknownRoot, .serverCertificateNotYetValid, .clientCertificateRejected,
             .clientCertificateRequired, .appTransportSecurityRequiresSecureConnection:
            return Self("无法建立安全连接。请检查系统日期、网络代理或证书设置后重试。",
                        "Could not establish a secure connection. Check the system date, proxy or certificate settings and try again.", code: number)
        case .userAuthenticationRequired, .userCancelledAuthentication:
            return Self("网络请求的认证失败。请检查网络访问权限或代理设置后重试。",
                        "The network request could not authenticate. Check your network access or proxy settings and try again.", code: number)
        case .badServerResponse, .cannotParseResponse, .cannotDecodeRawData, .cannotDecodeContentData,
             .redirectToNonExistentLocation, .httpTooManyRedirects:
            return invalidServerResponse(code: number)
        case .cannotCreateFile, .cannotOpenFile, .cannotCloseFile, .cannotWriteToFile, .cannotRemoveFile, .cannotMoveFile:
            return localSaveFailure(code: number)
        default:
            return Self("无法连接更新服务器。请检查网络后重试。",
                        "Could not connect to the update server. Check your network and try again.", code: number)
        }
    }

    private static func isProxyError(_ error: NSError?) -> Bool {
        guard let error, error.domain == kCFErrorDomainCFNetwork as String else { return false }
        switch CFNetworkErrors(rawValue: Int32(clamping: error.code)) {
        case .cfErrorHTTPProxyConnectionFailure, .cfErrorHTTPBadProxyCredentials, .cfErrorPACFileError,
             .cfErrorPACFileAuth, .cfErrorHTTPSProxyConnectionFailure:
            return true
        default:
            return false
        }
    }

    private static func proxyFailure(code: Int) -> Self {
        Self("无法通过网络代理连接更新服务器。请检查代理设置后重试。",
             "Could not reach the update server through the network proxy. Check your proxy settings and try again.", code: code)
    }

    private static func invalidServerResponse(code: Int? = nil) -> Self {
        Self("更新服务器返回了无法读取的响应。请重试，或打开 GitHub 发布页。",
             "The update server returned an unreadable response. Try again or open the GitHub release.", code: code)
    }

    private static func localSaveFailure(code: Int) -> Self {
        Self("无法在本机保存更新文件。请检查磁盘空间和访问权限后重试。",
             "Could not save the update locally. Check available disk space and permissions, then try again.", code: code)
    }
}
