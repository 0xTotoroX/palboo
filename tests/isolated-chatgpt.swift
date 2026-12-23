// [INPUT]: Private run directory, verified Palboo binary, loopback port and parent stdin lease.
// [OUTPUT]: The PID of a newly launched background-only ChatGPT; releases both test processes on exit.
// [POS]: Native lifetime companion to isolated-chatgpt.mjs. [PROTOCOL]: See tests/AGENTS.md.
import AppKit
import Darwin

let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let binary = URL(fileURLWithPath: CommandLine.arguments[2])
let port = CommandLine.arguments[3]
let appURL = URL(fileURLWithPath: "/Applications/ChatGPT.app", isDirectory: true)
let bundle = Bundle(url: appURL)
let profile = root.appendingPathComponent("profile").path
let codex = root.appendingPathComponent("codex").path
let data = root.appendingPathComponent("palboo").path
let files = FileManager.default
func markStopped() {
    files.createFile(atPath: root.appendingPathComponent("stopped").path, contents: nil)
}
func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}
// These two switches are private to the desktop build. A changed build needs a focus check
// before routine automation may launch it on a user's active desktop.
guard bundle?.bundleIdentifier == "com.openai.codex",
      bundle?.object(forInfoDictionaryKey: "CFBundleVersion") as? String == "36969"
else {
    markStopped()
    fail("当前 ChatGPT 构建尚未验证后台焦点策略，请使用无头测试。")
}
let workspace = NSWorkspace.shared
let previous = Set(workspace.runningApplications.map(\.processIdentifier))
let config = NSWorkspace.OpenConfiguration()
config.createsNewApplicationInstance = true
config.activates = false
config.hides = true
config.addsToRecentItems = false
config.environment = ["CODEX_HOME": codex, "CODEX_ELECTRON_USER_DATA_PATH": profile,
                      "CODEX_ELECTRON_START_IN_BACKGROUND": "1", "CODEX_APP_PLAYWRIGHT_BACKGROUND": "1"]
let profileArg = "--user-data-dir=" + profile
config.arguments = ["--remote-debugging-address=127.0.0.1", "--remote-debugging-port=" + port, profileArg]

var stopping = false
// A closed pipe also covers the controlling Node process crashing.
DispatchQueue.global().async {
    _ = FileHandle.standardInput.readDataToEndOfFile()
    DispatchQueue.main.async { stopping = true }
}
func tick() { RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.05)) }
var launched: NSRunningApplication?
var finished = false
var activated = Set<pid_t>()
let observer = workspace.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification,
                                                        object: nil, queue: .main) { note in
    if let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication {
        activated.insert(app.processIdentifier)
    }
}
workspace.openApplication(at: appURL, configuration: config) { app, _ in
    launched = app
    finished = true
}
while !finished { tick() }
guard let host = launched, !previous.contains(host.processIdentifier),
      host.bundleURL?.standardizedFileURL == appURL.standardizedFileURL
else { fail("系统没有返回新的 ChatGPT 测试实例。") }
// Never adopt or terminate a different launch of the same bundle.
let ps = Process(), output = Pipe()
ps.executableURL = URL(fileURLWithPath: "/bin/ps")
ps.arguments = ["-ww", "-p", String(host.processIdentifier), "-o", "args="]
ps.standardOutput = output
try ps.run()
let args = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
ps.waitUntilExit()
guard (" " + args.trimmingCharacters(in: .whitespacesAndNewlines) + " ").contains(" " + profileArg + " ")
else { fail("未确认独立数据目录，已停止。") }

let backend = Process()
backend.executableURL = binary
backend.arguments = ["--data-dir", data, "serve", "--port", "0", "--allow-fixture"]
backend.environment = ["HOME":root.path, "CODEX_HOME":codex, "PALBOO_HOME":data,
                       "PALBOO_LAUNCHER_HOME":root.appendingPathComponent("launcher").path,
                       "PALBOO_PANEL_TEST":"headless", "PATH":"/usr/bin:/bin:/usr/sbin:/sbin"]
backend.standardInput = FileHandle.nullDevice
backend.standardOutput = FileHandle.nullDevice
backend.standardError = FileHandle.nullDevice
var ready = false
var serving = false
var failure: String?
let deadline = ProcessInfo.processInfo.systemUptime + 30
while !stopping {
    if host.isTerminated || host.isActive || activated.contains(host.processIdentifier) {
        failure = "测试宿主已退出或获得前台焦点。"
        break
    }
    if host.activationPolicy == .prohibited {
        if !ready {
            print(host.processIdentifier)
            fflush(stdout)
            ready = true
        }
    } else if ready || ProcessInfo.processInfo.systemUptime > deadline {
        failure = "测试宿主没有保持禁止前台激活状态。"
        break
    }
    if ready && !serving && files.fileExists(atPath: data + "/config.json") {
        do { try backend.run(); serving = true }
        catch { failure = "独立 Palboo 后台启动失败。"; break }
    } else if serving && !backend.isRunning {
        failure = "独立 Palboo 后台已退出。"
        break
    }
    tick()
}
// Stop the backend before releasing the host and its private port.
if backend.isRunning {
    backend.terminate()
    let end = ProcessInfo.processInfo.systemUptime + 6
    while backend.isRunning && ProcessInfo.processInfo.systemUptime < end { tick() }
    if backend.isRunning { kill(backend.processIdentifier, SIGKILL) }
    backend.waitUntilExit()
}
if !host.isTerminated {
    _ = Darwin.kill(host.processIdentifier, SIGTERM)
    let end = ProcessInfo.processInfo.systemUptime + 5
    while !host.isTerminated && ProcessInfo.processInfo.systemUptime < end { tick() }
    if !host.isTerminated { _ = host.forceTerminate() }
    let limit = ProcessInfo.processInfo.systemUptime + 3
    while !host.isTerminated && ProcessInfo.processInfo.systemUptime < limit { tick() }
}
workspace.notificationCenter.removeObserver(observer)
if !host.isTerminated { fail("测试实例仍在运行，请保留临时目录。") }
markStopped()
if activated.contains(host.processIdentifier) { fail("测试期间宿主曾被激活。") }
if let failure { fail(failure) }
