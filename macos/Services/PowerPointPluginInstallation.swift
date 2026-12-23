import AppKit
import Foundation

struct PowerPointPrivilegedRegistryInstaller {
    struct ExecutionResult: Equatable {
        let ok: Bool
        let cancelled: Bool
        let output: String
        let errorMessage: String?
    }

    static func validatePathArgument(_ path: String) throws -> String {
        guard path.hasPrefix("/"),
              !path.isEmpty,
              !path.contains("\0"),
              !path.contains("\n"),
              !path.contains("\r") else {
            throw NSError(domain: "EquationLab.PowerPointPlugin", code: 10,
                          userInfo: [NSLocalizedDescriptionKey: "无效的 PowerPoint 插件组件路径。"])
        }
        return path
    }

    static func shellQuote(_ value: String) -> String {
        "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }

    static func buildInstallCommand(nodePath: String, installerPath: String, artifactDirectory: String) throws -> String {
        let node = try validatePathArgument(nodePath)
        let installer = try validatePathArgument(installerPath)
        let artifacts = try validatePathArgument(artifactDirectory)
        return "\(shellQuote(node)) \(shellQuote(installer)) --install-registry \(shellQuote(artifacts))"
    }

    static func buildRemoveCommand(nodePath: String, installerPath: String) throws -> String {
        let node = try validatePathArgument(nodePath)
        let installer = try validatePathArgument(installerPath)
        return "\(shellQuote(node)) \(shellQuote(installer)) --remove-registry"
    }

    static func appleScriptSource(for shellCommand: String) -> String {
        let escaped = shellCommand
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
        return "do shell script \"\(escaped)\" with administrator privileges\n"
    }

    static func isUserCancelledAppleScriptError(_ message: String) -> Bool {
        message.contains("(-128)") ||
        message.localizedCaseInsensitiveContains("user canceled") ||
        message.localizedCaseInsensitiveContains("user cancelled") ||
        message.contains("用户已取消")
    }

    static func runPrivilegedShellCommand(_ shellCommand: String) -> ExecutionResult {
        let script = appleScriptSource(for: shellCommand)
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        process.arguments = ["-"]
        let input = Pipe(), output = Pipe(), errors = Pipe()
        process.standardInput = input
        process.standardOutput = output
        process.standardError = errors
        do {
            try process.run()
            if let data = script.data(using: .utf8) {
                try input.fileHandleForWriting.write(contentsOf: data)
            }
            try input.fileHandleForWriting.close()
            let stdoutData = output.fileHandleForReading.readDataToEndOfFile()
            let stderrData = errors.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            let stdoutText = String(data: stdoutData, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let stderrText = String(data: stderrData, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if process.terminationStatus == 0 {
                return ExecutionResult(ok: true, cancelled: false, output: stdoutText, errorMessage: nil)
            }
            let cancelled = isUserCancelledAppleScriptError(stderrText)
            return ExecutionResult(
                ok: false,
                cancelled: cancelled,
                output: stdoutText,
                errorMessage: stderrText.isEmpty ? "未能完成系统管理员授权。" : stderrText
            )
        } catch {
            return ExecutionResult(ok: false, cancelled: false, output: "", errorMessage: error.localizedDescription)
        }
    }
}

enum PowerPointPluginStatusClassifier {
    static func statusMessage(for result: [String: Any]) -> (status: String, registryInstalled: Bool?) {
        let registryInstalled = result["registryInstalled"] as? Bool
        let registrySkippedByUser = result["registrySkippedByUser"] as? Bool == true
        let ok = result["ok"] as? Bool == true
        if !ok {
            let errorDict = result["error"] as? [String: Any]
            let code = errorDict?["code"] as? String
            if let message = errorDict?["message"] as? String, !message.isEmpty {
                return (message, registryInstalled)
            }
            switch code {
            case "PPT_RUNNING":
                return ("请先保存演示文稿并完全退出 Microsoft PowerPoint，再重试。", registryInstalled)
            case "ADDIN_NOT_COMPILED":
                return ("此构建尚未包含已打包的 PowerPoint 加载项（.ppam）。", registryInstalled)
            case "PPT_STARTUP_ACCESS_DENIED":
                return ("macOS 尚未允许访问 Office 文件夹，请先授予文件夹权限后重试。", registryInstalled)
            default:
                return ("未能确认 PowerPoint 插件连接。", registryInstalled)
            }
        }
        let phase = result["phase"] as? String ?? ""
        switch phase {
        case "native-registered":
            return ("PowerPoint 插件已连接，可插入新公式并双击编辑。", true)
        case "native-registered-edit-only":
            return ("PowerPoint 插件已连接（可双击编辑已有公式）；安装 EquationLab.reg 后即可从顶栏新建公式。", false)
        case "awaiting-ppt-restart":
            if registryInstalled == true {
                return ("PowerPoint 插件已完整安装（含系统注册表 EquationLab.reg）。重新打开 PowerPoint 即可新建与双击编辑公式。", true)
            }
            if registrySkippedByUser {
                return ("PowerPoint 插件已安装（已跳过管理员授权，未写入系统目录）。重新打开 PowerPoint 后可双击编辑已有公式；如需顶栏新建，可再次安装并完成授权。", false)
            }
            if registryInstalled == false {
                return ("PowerPoint 插件已安装（仅双击编辑模式）。重新打开 PowerPoint 后会自动连接；如需顶栏新建，请授权安装 EquationLab.reg。", false)
            }
            return ("PowerPoint 插件已安装。重新打开 PowerPoint 后会自动连接。", registryInstalled)
        case "removed":
            if registryInstalled == true {
                return ("PowerPoint 用户组件已移除，但系统目录中的 EquationLab.reg 尚未删除（需管理员授权）。", true)
            }
            return ("PowerPoint 插件及系统注册表已移除。", false)
        case "not-installed":
            return ("尚未安装 PowerPoint 插件。", registryInstalled)
        default:
            return ("PowerPoint 插件操作已完成。", registryInstalled)
        }
    }
}

extension DesktopBridge {
    func updatePowerPointOfficeAccess(from result: [String: Any]) {
        let code = (result["error"] as? [String: Any])?["code"] as? String
        let denied = ["PPT_STARTUP_ACCESS_DENIED", "EACCES", "EPERM"].contains(code ?? "")
        guard denied || result["ok"] as? Bool == true else { return }
        if powerPointOfficeAccessRequired != denied { powerPointOfficeAccessRequired = denied }
    }

    private var pptNativeInstallerURL: URL? {
        Bundle.main.resourceURL?.appendingPathComponent("installer/ppt-native-installer/installer.mjs")
    }

    private var pptNativeArtifactURL: URL? {
        Bundle.main.resourceURL?.appendingPathComponent("native-ppt-artifacts")
    }

    func verifyPowerPointPlugin(showResult: Bool = false) {
        if installationRunning || powerPointPluginChecking {
            recordPendingPowerPointVerify(showResult: showResult)
            return
        }
        let pptPID = NSRunningApplication.runningApplications(withBundleIdentifier: PowerPointHostInstallation.bundleIdentifier).first?.processIdentifier
        if lastObservedPowerPointPID != pptPID {
            lastObservedPowerPointPID = pptPID
            invalidatePowerPointHostProbes()
        }
        if !showResult, let previous = lastPowerPointPluginVerification,
           previous.pptPID == pptPID, Date().timeIntervalSince(previous.date) < 30 { return }
        lastPowerPointPluginVerification = (Date(), pptPID)
        let verifyGeneration = invalidatePowerPointHostProbes()
        if let override = powerPointPluginVerifyOverride {
            override(showResult)
            return
        }
        restoreWordOfficeAccessAsync { [weak self] in
            guard let self else { return }
            if self.installationRunning || self.powerPointPluginChecking {
                if self.powerPointHostProbeGeneration == verifyGeneration {
                    self.recordPendingPowerPointVerify(showResult: showResult)
                }
                return
            }
            guard self.powerPointHostProbeGeneration == verifyGeneration else { return }
            self.refreshPowerPointApplicationAsync(expectedGeneration: verifyGeneration) { [weak self] found in
                guard let self else { return }
                if self.installationRunning || self.powerPointPluginChecking {
                    if self.powerPointHostProbeGeneration == verifyGeneration {
                        self.recordPendingPowerPointVerify(showResult: showResult)
                    }
                    return
                }
                guard self.powerPointHostProbeGeneration == verifyGeneration else { return }
                let probeGeneration = self.powerPointHostProbeGeneration
                guard found else {
                    if self.powerPointPluginConnected { self.powerPointPluginConnected = false }
                    if !self.powerPointPluginPhase.isEmpty { self.powerPointPluginPhase = "" }
                    let missing = "没有找到桌面版 Microsoft PowerPoint。请安装 PowerPoint，或选择它的实际位置。"
                    if self.nativePowerPointStatus != missing { self.nativePowerPointStatus = missing }
                    if showResult { self.installationMessage = missing }
                    self.drainPendingPluginVerifications()
                    return
                }
                self.performPowerPointInstallation([
                    "schema": "equationlab.ppt-plugin-request.v1",
                    "action": "verify"
                ], readOnlyVerify: true, showResult: showResult, expectedProbeGeneration: probeGeneration)
            }
        }
    }

    func completePowerPointPluginVerification(capturedGeneration: UInt64, readOnlyVerify: Bool = true, showResult: Bool = false, apply: () -> Void) {
        if readOnlyVerify {
            powerPointPluginChecking = false
            if powerPointHostProbeGeneration == capturedGeneration {
                if installationRunning {
                    recordPendingPowerPointVerify(showResult: showResult)
                } else {
                    apply()
                }
            }
        } else {
            installationRunning = false
            apply()
        }
        drainPendingPluginVerifications()
    }

    func installPowerPointPlugin() {
        guard !installationRunning, !powerPointPluginChecking else { return }
        pendingPowerPointVerify = nil
        invalidatePowerPointHostProbes()
        lastPowerPointPluginVerification = nil
        restoreWordOfficeAccess()
        guard refreshPowerPointApplication() else {
            installationMessage = "没有找到桌面版 Microsoft PowerPoint。请先安装 PowerPoint，或在插件窗口中选择 PowerPoint 应用。"
            return
        }
        guard NSRunningApplication.runningApplications(withBundleIdentifier: PowerPointHostInstallation.bundleIdentifier).isEmpty else {
            installationMessage = "请先保存演示文稿并完全退出 Microsoft PowerPoint，再安装或更新插件。"
            return
        }
        guard let artifacts = pptNativeArtifactURL,
              FileManager.default.fileExists(atPath: artifacts.path) else {
            installationMessage = "此构建尚未包含已打包的 PowerPoint 插件组件。"
            return
        }
        performPowerPointInstallation([
            "schema": "equationlab.ppt-plugin-request.v1",
            "action": "plan",
            "artifactDirectory": artifacts.path
        ], installAfterPlan: true, syncSystemRegistry: true, readOnlyVerify: false, showResult: true)
    }

    func uninstallPowerPointPlugin() {
        guard !installationRunning, !powerPointPluginChecking else { return }
        pendingPowerPointVerify = nil
        invalidatePowerPointHostProbes()
        lastPowerPointPluginVerification = nil
        guard NSRunningApplication.runningApplications(withBundleIdentifier: PowerPointHostInstallation.bundleIdentifier).isEmpty else {
            installationMessage = "请先保存演示文稿并完全退出 Microsoft PowerPoint，再移除插件。"
            return
        }
        performPowerPointInstallation([
            "schema": "equationlab.ppt-plugin-request.v1",
            "action": "uninstall",
            "allowMissingUserComponents": true
        ], removeSystemRegistry: true, readOnlyVerify: false, showResult: true)
    }

    private func performPowerPointInstallation(
        _ request: [String: Any],
        installAfterPlan: Bool = false,
        syncSystemRegistry: Bool = false,
        removeSystemRegistry: Bool = false,
        readOnlyVerify: Bool = false,
        showResult: Bool = true,
        expectedProbeGeneration: UInt64? = nil
    ) {
        guard let node = bundledNodeURL(), let installer = pptNativeInstallerURL,
              FileManager.default.fileExists(atPath: installer.path) else {
            nativePowerPointStatus = "此开发构建未包含 PowerPoint 插件安装器。"
            if showResult { installationMessage = nativePowerPointStatus }
            return
        }
        let artifactsPath = request["artifactDirectory"] as? String
        let capturedGeneration = expectedProbeGeneration ?? powerPointHostProbeGeneration
        if readOnlyVerify { powerPointPluginChecking = true }
        else {
            invalidatePowerPointHostProbes()
            installationRunning = true
        }
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            var result: [String: Any]
            do {
                result = try Self.runPowerPointInstaller(node: node, installer: installer, request: request)
                if installAfterPlan, result["ok"] as? Bool == true {
                    if let conflicts = result["conflicts"] as? [[String: Any]], !conflicts.isEmpty {
                        throw NSError(domain: "EquationLab.PowerPointPlugin", code: 1,
                                      userInfo: [NSLocalizedDescriptionKey: "PowerPoint Startup 文件夹存在同名组件冲突，现有文件未修改。"])
                    }
                    guard let digest = result["planDigest"] as? String else {
                        throw NSError(domain: "EquationLab.PowerPointPlugin", code: 2,
                                      userInfo: [NSLocalizedDescriptionKey: "PowerPoint 插件安装计划缺少校验值。"])
                    }
                    var commit = request
                    commit["action"] = "install"
                    commit["approvedPlanDigest"] = digest
                    result = try Self.runPowerPointInstaller(node: node, installer: installer, request: commit)

                    if syncSystemRegistry,
                       result["ok"] as? Bool == true,
                       result["registryNeedsInstall"] as? Bool == true,
                       let artifactsPath {
                        let cmd = try PowerPointPrivilegedRegistryInstaller.buildInstallCommand(
                            nodePath: node.path,
                            installerPath: installer.path,
                            artifactDirectory: artifactsPath
                        )
                        let priv = PowerPointPrivilegedRegistryInstaller.runPrivilegedShellCommand(cmd)
                        if priv.ok,
                           let outData = priv.output.data(using: .utf8),
                           let parsed = try? JSONSerialization.jsonObject(with: outData) as? [String: Any],
                           parsed["ok"] as? Bool == true {
                            result["registryInstalled"] = parsed["registryInstalled"] as? Bool ?? true
                            result["registryNeedsInstall"] = false
                        } else if priv.cancelled {
                            result["registryInstalled"] = false
                            result["registrySkippedByUser"] = true
                        } else {
                            result["registryInstalled"] = FileManager.default.fileExists(atPath: PowerPointHostInstallation.registryPath)
                        }
                    }
                } else if removeSystemRegistry,
                          result["ok"] as? Bool == true,
                          (result["registryInstalled"] as? Bool == true ||
                           FileManager.default.fileExists(atPath: PowerPointHostInstallation.registryPath)) {
                    let cmd = try PowerPointPrivilegedRegistryInstaller.buildRemoveCommand(
                        nodePath: node.path,
                        installerPath: installer.path
                    )
                    let priv = PowerPointPrivilegedRegistryInstaller.runPrivilegedShellCommand(cmd)
                    if priv.ok,
                       let outData = priv.output.data(using: .utf8),
                       let parsed = try? JSONSerialization.jsonObject(with: outData) as? [String: Any],
                       parsed["ok"] as? Bool == true {
                        result["registryInstalled"] = parsed["registryInstalled"] as? Bool ?? false
                    } else {
                        result["registryInstalled"] = FileManager.default.fileExists(atPath: PowerPointHostInstallation.registryPath)
                    }
                }
            } catch {
                result = ["ok": false, "error": ["code": "INSTALL_FAILED", "message": error.localizedDescription]]
            }
            let completed = result
            DispatchQueue.main.async {
                guard let self else { return }
                self.completePowerPointPluginVerification(capturedGeneration: capturedGeneration, readOnlyVerify: readOnlyVerify, showResult: showResult) {
                    self.updatePowerPointOfficeAccess(from: completed)
                    let classified = PowerPointPluginStatusClassifier.statusMessage(for: completed)
                    let ok = completed["ok"] as? Bool == true
                    let phase = ok ? (completed["phase"] as? String ?? "") : ""
                    if self.powerPointPluginPhase != phase { self.powerPointPluginPhase = phase }
                    let nextConnected = phase == "native-registered" || phase == "native-registered-edit-only"
                    if self.powerPointPluginConnected != nextConnected { self.powerPointPluginConnected = nextConnected }
                    if let reg = classified.registryInstalled, self.powerPointRegistryInstalled != reg {
                        self.powerPointRegistryInstalled = reg
                    } else {
                        let existsOnDisk = FileManager.default.fileExists(atPath: PowerPointHostInstallation.registryPath)
                        if self.powerPointRegistryInstalled != existsOnDisk {
                            self.powerPointRegistryInstalled = existsOnDisk
                        }
                    }
                    if self.nativePowerPointStatus != classified.status { self.nativePowerPointStatus = classified.status }
                    if showResult { self.installationMessage = classified.status }
                }
            }
        }
    }

    nonisolated private static func runPowerPointInstaller(node: URL, installer: URL, request: [String: Any]) throws -> [String: Any] {
        let process = Process()
        process.executableURL = node
        process.arguments = [installer.path]
        let input = Pipe(), output = Pipe()
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        try process.run()
        try input.fileHandleForWriting.write(contentsOf: JSONSerialization.data(withJSONObject: request))
        try input.fileHandleForWriting.close()
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard let result = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw NSError(domain: "EquationLab.PowerPointPlugin", code: 3,
                          userInfo: [NSLocalizedDescriptionKey: "PowerPoint 插件安装器未返回有效结果。"])
        }
        return result
    }
}
