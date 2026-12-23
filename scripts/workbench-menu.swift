// [INPUT]: 已绑定的本机服务、工作台实时菜单快照和 macOS 状态栏事件。
// [OUTPUT]: 原生工作台菜单、Dock 显隐、设置与退出请求。仅传递菜单选择，不复制布局规则。
// [POS]: Palboo.app 交互入口，预览工具不安装此菜单。
// [PROTOCOL]: 变更时检查 scripts/AGENTS.md。
import AppKit

// macOS 可能先激活菜单栏启动器，再转发 Dock 的 reopen。保留启动器以外最近的前台进程。
struct DockFocus {
    private(set) var previous: pid_t?

    mutating func observe(_ pid: pid_t?, excluding launcher: pid_t) {
        if let pid, pid > 0, pid != launcher { previous = pid }
    }

    func containsWorkspace(bundleID: String?, desktopPIDs: [pid_t], hostPID: pid_t? = nil) -> Bool {
        guard let previous else { return false }
        if !desktopPIDs.isEmpty { return desktopPIDs.contains(previous) }
        if let hostPID { return previous == hostPID }
        return bundleID == "com.openai.codex" || bundleID == "com.openai.chat"
    }
}

// 日常版与隔离测试可以共用同一个 ChatGPT 应用标识。只读取监督进程保存的宿主身份。
private struct DevelopmentBinding: Decodable {
    struct Host: Decodable {
        let pid: pid_t
        let executable: String
        let startedAt: String
    }
    let runtime: String
    let supervisorPid: pid_t
    let hostProcess: Host

    func matches(_ app: NSRunningApplication, directory: URL, supervisor: pid_t?) -> Bool {
        guard app.processIdentifier == hostProcess.pid, !app.isTerminated,
              app.executableURL?.path == hostProcess.executable, let launched = app.launchDate,
              directory.standardizedFileURL.path == URL(fileURLWithPath: runtime).standardizedFileURL.path,
              supervisor == nil || supervisor == supervisorPid else { return false }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "EEE MMM d HH:mm:ss yyyy"
        let stamp = hostProcess.startedAt.split(separator: " ").joined(separator: " ")
        guard let start = formatter.date(from: stamp) else { return false }
        return abs(launched.timeIntervalSince(start)) < 2
    }
}

struct WorkbenchSnapshot: Decodable {
    struct Group: Decodable {
        struct Choice: Decodable {
            let id: String
            let label: String
            let checked: Bool
            let disabled: Bool
        }
        let kind: String
        let label: String
        let options: [Choice]
    }
    let visible: Bool
    let busy: Bool
    let revision: String
    let groups: [Group]
}

final class WorkbenchMenu: NSObject {
    enum Action {
        case visibility(Bool)
        case choose(kind: String, id: String, revision: String)
        case settings, quit, retry, details
    }

    private let notice: LifecycleNotice
    private var focus = DockFocus()
    private var pending = false
    private var menuSession: Data?
    var quit: (() -> Void)?
    var activate: ((pid_t?) -> Void)?
    var retry: (() -> Void)?
    var details: (() -> Void)?

    init(notice: LifecycleNotice) {
        self.notice = notice
        super.init()
        observeFront(NSWorkspace.shared.frontmostApplication)
        NSWorkspace.shared.notificationCenter.addObserver(
            self, selector: #selector(activated(_:)),
            name: NSWorkspace.didActivateApplicationNotification, object: nil
        )
        notice.statusItem.button?.target = self
        notice.statusItem.button?.action = #selector(open)
    }

    deinit { NSWorkspace.shared.notificationCenter.removeObserver(self) }

    private func observeFront(_ app: NSRunningApplication?) {
        focus.observe(app?.processIdentifier, excluding: ProcessInfo.processInfo.processIdentifier)
    }

    @objc private func activated(_ notification: Notification) {
        observeFront(notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)
    }

    func connectedHostPID() -> pid_t? {
        let hosts = NSRunningApplication.runningApplications(withBundleIdentifier: "com.openai.codex")
        guard let directory = notice.dataDirectory, startupProgress?.mode == "development" else {
            return hosts.count == 1 ? hosts.first?.processIdentifier : nil
        }
        var records = [directory.deletingLastPathComponent().appendingPathComponent("session.json")]
        let mode = LifecycleNotice.cacheURL.deletingLastPathComponent().appendingPathComponent("app-mode.json")
        if let bytes = try? Data(contentsOf: mode),
           let prefs = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
           let source = prefs["source"] as? String, source.hasPrefix("/") {
            records.append(URL(fileURLWithPath: source).appendingPathComponent("target/dev/session.json"))
        }
        for file in records {
            guard let bytes = try? Data(contentsOf: file),
                  let binding = try? JSONDecoder().decode(DevelopmentBinding.self, from: bytes) else { continue }
            if let host = hosts.first(where: {
                binding.matches($0, directory: directory, supervisor: startupProgress?.supervisorPID)
            }) { return host.processIdentifier }
        }
        return hosts.count == 1 ? hosts.first?.processIdentifier : nil
    }

    // 菜单内容只在点击时读取。切换开发来源或更换后台后，旧菜单不能操作新实例。
    private func session() -> Data? {
        notice.loadCache()
        guard let progress = startupProgress, progress.outcome == "ready", !progress.exiting,
              let dir = notice.dataDirectory,
              let bytes = try? Data(contentsOf: dir.appendingPathComponent("runtime.json")),
              let entry = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
              let pid = entry["pid"] as? Int32, pid > 0, pid == progress.backendPID,
              entry["nativeDesktop"] as? Bool == true else { return nil }
        return bytes
    }

    private func post(_ body: [String: Any], path: String = "workbench", session: Data,
                      completion: @escaping (Result<Data, Error>) -> Void) {
        guard var request = notice.appearanceRequest(path: path), self.session() == session else {
            completion(.failure(LaunchFailure(message: localized("工作台连接已变化，请重试。", "The workspace connection changed. Try again."))))
            return
        }
        request.httpMethod = "POST"
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        request.timeoutInterval = path == "settings/open" ? 24 : (body["op"] as? String == "state" ? 2 : 9)
        pending = true
        URLSession.shared.dataTask(with: request) { [weak self] data, response, error in
            DispatchQueue.main.async {
                guard let self else { return }
                self.pending = false
                guard self.session() == session else {
                    completion(.failure(LaunchFailure(message: localized("工作台连接已变化，请重试。", "The workspace connection changed. Try again."))))
                    return
                }
                if let error { completion(.failure(error)); return }
                if let data, (response as? HTTPURLResponse)?.statusCode == 200 {
                    completion(.success(data))
                } else {
                    let result = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
                    completion(.failure(LaunchFailure(message: result?["message"] as? String ??
                        localized("工作台尚未就绪。", "The workspace is not ready."))))
                }
            }
        }.resume()
    }

    func build(_ state: WorkbenchSnapshot?, message: String? = nil, failed: Bool = false) -> NSMenu {
        let menu = NSMenu(title: "Palboo")
        menu.autoenablesItems = false
        func add(_ title: String, _ action: Action?, to parent: NSMenu, key: String = "", enabled: Bool = true) -> NSMenuItem {
            let item = NSMenuItem(title: title, action: #selector(select(_:)), keyEquivalent: key)
            item.target = self
            item.representedObject = action
            item.isEnabled = enabled && action != nil
            parent.addItem(item)
            return item
        }
        if let state {
            _ = add(state.visible ? localized("隐藏工作台", "Hide Workspace") : localized("显示工作台", "Show Workspace"),
                    .visibility(!state.visible), to: menu, enabled: !state.busy)
            for group in state.groups where !group.options.isEmpty {
                let parent: NSMenu
                menu.addItem(.separator())
                if group.kind == "custom" {
                    parent = NSMenu(title: group.label)
                    parent.autoenablesItems = false
                    let item = NSMenuItem(title: group.label, action: nil, keyEquivalent: "")
                    item.submenu = parent
                    item.isEnabled = !state.busy
                    menu.addItem(item)
                } else {
                    parent = menu
                    menu.addItem(.sectionHeader(title: group.label))
                }
                for option in group.options {
                    let item = add(option.label, .choose(kind: group.kind, id: option.id, revision: state.revision),
                                   to: parent, enabled: !state.busy && !option.disabled)
                    item.state = option.checked ? .on : .off
                }
            }
        } else if let message {
            _ = add(message, nil, to: menu)
            if failed {
                _ = add(localized("重试", "Retry"), .retry, to: menu)
                _ = add(localized("详情…", "Details…"), .details, to: menu)
            }
        }
        menu.addItem(.separator())
        _ = add(localized("设置…", "Settings…"), .settings, to: menu, key: ",", enabled: menuSession != nil)
        _ = add(localized("退出 Palboo", "Quit Palboo"), .quit, to: menu, key: "q", enabled: !pending && (startupProgress?.outcome != nil))
        return menu
    }

    private func present(_ menu: NSMenu) {
        guard let button = notice.statusItem.button, button.window != nil else { return }
        button.highlight(true)
        defer { button.highlight(false) }
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: button.bounds.height + 2), in: button)
    }

    @objc private func open() {
        guard !pending else { return }
        menuSession = session()
        guard let current = menuSession else {
            let failed = startupProgress?.outcome == "failed"
            let message = failed || startupProgress?.outcome == nil ? notice.heading.stringValue :
                localized("正在连接工作台…", "Connecting to the workspace…")
            present(build(nil, message: message, failed: failed))
            return
        }
        notice.statusItem.button?.highlight(true)
        post(["op": "state"], session: current) { [weak self] result in
            guard let self else { return }
            self.notice.statusItem.button?.highlight(false)
            guard self.session() == current else { return }
            do {
                let state = try JSONDecoder().decode(WorkbenchSnapshot.self, from: result.get())
                self.present(self.build(state))
            } catch {
                self.present(self.build(nil, message: error.localizedDescription))
            }
        }
    }

    @objc private func select(_ sender: NSMenuItem) {
        guard let action = sender.representedObject as? Action, !pending else { return }
        switch action {
        case .retry: retry?()
        case .details: details?()
        case .quit: quit?()
        case .settings: perform([:], path: "settings/open")
        case let .visibility(show): perform(["op": show ? "show" : "hide"])
        case let .choose(kind, id, revision):
            perform(["op": "choose", "kind": kind, "id": id, "expectedRevision": revision])
        }
    }

    private func perform(_ body: [String:Any], path: String = "workbench", returnFocus: pid_t? = nil) {
        guard let current = menuSession else { return }
        post(body, path: path, session: current) { [weak self] result in
            guard let self else { return }
            do {
                let data = try result.get()
                let reply = try JSONSerialization.jsonObject(with: data) as? [String: Any]
                if path == "settings/open" || reply?["show"] as? Bool == true {
                    self.activate?(reply?["pid"] as? Int32)
                } else if let returnFocus, reply?["show"] as? Bool == false,
                          reply?["placement"] as? String != "desktop",
                          NSRunningApplication.current.isActive {
                    self.activate?(returnFocus)
                }
            } catch {
                self.showError(error.localizedDescription)
            }
        }
    }

    func showError(_ message: String) {
        let alert = NSAlert()
        alert.messageText = "Palboo"
        alert.informativeText = message
        alert.addButton(withTitle: localized("好", "OK"))
        alert.runModal()
    }

    // 启动器为 accessory，不能拿自己的启停提示窗判断工作台是否可见。
    func reopen() -> Bool {
        if pending { return true }
        guard let current = session() else { return false }
        menuSession = current
        observeFront(NSWorkspace.shared.frontmostApplication)
        let front = focus.previous.flatMap { NSRunningApplication(processIdentifier: $0) }
        let desktopPIDs = NSRunningApplication.runningApplications(withBundleIdentifier: "local.palboo.launcher")
            .filter { $0.activationPolicy == .regular && $0.processIdentifier != ProcessInfo.processInfo.processIdentifier }
            .map(\.processIdentifier)
        let foreground = focus.containsWorkspace(bundleID: front?.bundleIdentifier, desktopPIDs: desktopPIDs,
                                                 hostPID: connectedHostPID())
        perform(["op": "dock", "foreground": foreground],
                returnFocus: foreground && desktopPIDs.isEmpty ? focus.previous : nil)
        return true
    }
}
