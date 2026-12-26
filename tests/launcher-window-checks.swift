// [INPUT]: Production screen, reopen and focus decisions with synthetic displays and activation replies.
// [OUTPUT]: Deterministic focus decisions and offscreen restart controls without showing windows or changing focus.
// [POS]: Compiled into the distribution test launcher only.
import AppKit

func checkWindowProperties() {
    checkNoticeDisplays()
    checkCenteredNotices()
    checkReopenActions()
    checkFocusReplies()
    checkLateFocusRetries()
}

private func checkNoticeDisplays() {
    let frames = [
        CGRect(x: 0, y: 0, width: 1000, height: 800),
        CGRect(x: -800, y: 0, width: 800, height: 800),
        CGRect(x: 0, y: -600, width: 1000, height: 600)
    ]
    // WindowServer coordinates. Each oracle lists the intersected displays by decreasing area.
    let windows: [(CGRect, [Int])] = [
        (CGRect(x: 100, y: 100, width: 300, height: 200), [0]),
        (CGRect(x: -700, y: 100, width: 300, height: 200), [1]),
        (CGRect(x: 50, y: 900, width: 300, height: 200), [2]),
        (CGRect(x: -200, y: 300, width: 300, height: 200), [1, 0]),
        (CGRect(x: 50, y: 700, width: 300, height: 350), [2, 0]),
        (CGRect(x: -150, y: 300, width: 300, height: 200), [0, 1]),
        (CGRect(x: 4000, y: 4000, width: 300, height: 200), []),
        (.zero, [])
    ]
    let all = [0, 1, 2]
    for initial in [nil, 0, 1, 2] as [Int?] {
        for screens in [all, [0, 2, 1], [0, 1], [0, 2], [0], []] {
            for (window, priority) in windows {
                for exiting in [false, true] {
                    for hasMain in [false, true] {
                        var cached: Int?
                        if let initial {
                            let learned = LifecycleNotice.noticeScreen(all, lastID: &cached, preferLast: false,
                                                                       id: { $0 }, main: nil) { ids, primary in
                                LifecycleNotice.screenIndex(window: windows[initial].0, screens: ids.map { frames[$0] },
                                                            primaryTop: frames[primary].maxY).map { ids[$0] }
                            }
                            precondition(learned == initial && cached == initial)
                        }
                        var polls = 0
                        let main = hasMain ? screens.last : nil
                        let actual = LifecycleNotice.noticeScreen(screens, lastID: &cached, preferLast: exiting,
                                                                  id: { $0 }, main: main) { ids, primary in
                            polls += 1
                            return LifecycleNotice.screenIndex(window: window, screens: ids.map { frames[$0] },
                                                               primaryTop: frames[primary].maxY).map { ids[$0] }
                        }
                        let previous = initial.flatMap { screens.contains($0) ? $0 : nil }
                        let poll = !screens.isEmpty && !(exiting && previous != nil)
                        let observed = poll ? priority.first(where: screens.contains) : nil
                        precondition(actual == (observed ?? previous ?? main ?? screens.first), "wrong notice screen")
                        precondition(cached == (observed ?? initial) && polls == (poll ? 1 : 0))
                    }
                }
            }
        }
    }
}

private func checkCenteredNotices() {
    for x in [-1280.5, 0, 1440] as [CGFloat] {
        for y in [-900, 0, 35.5] as [CGFloat] {
            for screen in [CGSize(width: 1440, height: 870), CGSize(width: 801, height: 601)] {
                let visible = CGRect(origin: CGPoint(x: x, y: y), size: screen)
                for size in [CGSize(width: 324, height: 184), CGSize(width: 329, height: 215)] {
                    let frame = LifecycleNotice.centeredFrame(in: visible, size: size)
                    precondition(frame.size == size && visible.contains(frame))
                    precondition(frame.minX == frame.minX.rounded() && frame.minY == frame.minY.rounded())
                    precondition(abs(frame.midX - visible.midX) <= 0.5 && abs(frame.midY - visible.midY) <= 0.5)
                }
            }
        }
    }
}

private func checkReopenActions() {
    for outcome in [nil, "ready", "failed", "cancelled"] as [String?] {
        for mask in 0..<32 {
            let alert = mask & 1 != 0, starting = mask & 2 != 0, exiting = mask & 4 != 0
            let silent = mask & 8 != 0, hidden = mask & 16 != 0
            let action = ReopenAction.resolve(alert: alert, starting: starting, exiting: exiting,
                                              outcome: outcome, silent: silent, noticeHidden: hidden)
            switch action {
            case .raiseAlert: precondition(alert)
            case .showNotice: precondition(!alert && !hidden && (starting ? !silent : exiting && outcome == nil))
            case .wait: precondition(!alert && (starting || (exiting && outcome == nil)) && (hidden || (starting && silent)))
            case .launch(let quietly):
                precondition(!alert && !starting && !(exiting && outcome == nil))
                precondition(quietly == (outcome == "ready" && !exiting))
            }
        }
    }
}

private func checkFocusReplies() {
    // Tick 41 is outside the launcher's retry budget. An absent target cannot receive a request.
    for arrives in [0, 1, 39, 40, 41] {
        for active in [0, 1, 39, 40, 41] {
            var focus = DevelopmentFocus(), requests: [Int] = []
            let stop = min(40, max(arrives, active))
            for tick in 0...stop {
                let status: Bool? = tick < arrives ? nil : tick >= active
                let result = focus.advance(active: status) { requests.append(tick) }
                if tick < stop { precondition(result == .retry) }
                else { precondition(result == (status == true ? .done : .notify)) }
            }
            precondition(requests == (arrives <= 40 && arrives < active ? [arrives] : []))
        }
    }
}

// distribution.test.mjs compiles the real retry callback as an extension of this host.
private final class FocusRetryProbe {
    struct Notice {
        var generation = 1
        func hide() { effects.append("hide") }
    }
    struct Progress { let exiting: Bool }
    static var effects: [String] = []
    static var active: Bool?
    var notice = Notice()
    var startupProgress: Progress?
    let developmentTarget: Int32? = nil

    private struct NSRunningApplication {
        let isActive: Bool
        init(active: Bool) { isActive = active }
        init?(processIdentifier: Int32) { return nil }
        static let current = Self(active: false)
        static func runningApplications(withBundleIdentifier _: String) -> [Self] {
            effects.append("poll")
            return active.map { [Self(active: $0)] } ?? []
        }
        func unhide() { effects.append("unhide") }
        enum Option { case activateAllWindows }
        func activate(from _: Self, options _: [Option]) -> Bool {
            effects.append("activate")
            return false
        }
    }
    private enum NSApp {
        static func yieldActivation(to _: NSRunningApplication) { effects.append("yield") }
    }
    private struct NSAppleScript {
        init?(source: String) {}
        func executeAndReturnError(_: Any?) { effects.append("notify") }
    }
    private final class DispatchQueue {
        static let main = DispatchQueue()
        var pending: (() -> Void)?
        func asyncAfter(deadline _: DispatchTime, execute: @escaping () -> Void) {
            precondition(pending == nil, "two focus retries scheduled")
            pending = execute
        }
        func tick() {
            guard let job = pending else { preconditionFailure("missing focus retry") }
            pending = nil
            job()
        }
    }

    private func localized(_ chinese: String, _ english: String) -> String { english }

    func check(tick: Int, replaced: Bool, exiting: Bool?, target: Bool?) {
        let queue = DispatchQueue.main
        queue.pending = nil
        Self.active = nil
        startupProgress = Progress(exiting: false)
        finishDevelopment(generation: notice.generation)
        for _ in 1..<tick { queue.tick() }

        if replaced { notice.generation += 1 }
        startupProgress = exiting.map { Progress(exiting: $0) }
        Self.active = target
        Self.effects = []
        queue.tick()
        let current = !replaced && exiting != true
        var expected: [String] = current ? ["poll"] : []
        if current && target == false { expected += ["unhide", "yield", "activate"] }
        if current && target != true && tick == 40 { expected.append("notify") }
        let scenario = "tick=\(tick), replaced=\(replaced), exiting=\(String(describing: exiting)), target=\(String(describing: target))"
        precondition(Self.effects == expected, "\(scenario): \(Self.effects), expected \(expected)")
        precondition((queue.pending != nil) == (current && target != true && tick < 40), scenario)
        queue.pending = nil
    }
}

private func checkLateFocusRetries() {
    let states: [Bool?] = [false, true, nil]
    var checked = 0
    for tick in [1, 40] {
        for replaced in [true, false] {
            for exiting in states {
                for target in states {
                    FocusRetryProbe().check(tick: tick, replaced: replaced, exiting: exiting, target: target)
                    checked += 1
                }
            }
        }
    }
    print("Checked \(checked) late focus retries")
}

private func checkRestartAnswer(_ progress: StartupProgress, _ notice: LifecycleNotice, approve: Bool, escape: Bool) throws {
    let id = UUID().uuidString
    let event: [String: Any] = ["phase":"confirmation", "atMs":Date().timeIntervalSince1970 * 1000, "pid":123, "request":id]
    let handle = try FileHandle(forWritingTo: progress.file)
    try handle.seekToEnd()
    try handle.write(contentsOf: JSONSerialization.data(withJSONObject: event) + Data([10]))
    try handle.close()
    progress.poll()
    precondition(progress.restartRequest == id)
    notice.askRestart { progress.answerRestart(id, approved: $0) }
    notice.hide()
    precondition(notice.awaitingRestart && notice.panel.canBecomeKey && notice.closeButton.isHidden)
    precondition(notice.cancelButton.keyEquivalent == "\r" && notice.restartButton.keyEquivalent.isEmpty)
    precondition(notice.content.bounds.contains(notice.restartWarning.frame) && notice.rows.count == 2)
    precondition(notice.rows[1].frame.maxY <= notice.restartWarning.frame.minY)
    let size = notice.restartWarning.cell!.cellSize(forBounds: NSRect(x: 0, y: 0, width: 308, height: 500))
    precondition(size.height <= notice.restartWarning.frame.height, "warning clipped: \(size)")
    for button in [notice.cancelButton, notice.restartButton] {
        precondition(!button.isHidden && !button.title.isEmpty && button.fittingSize.width <= button.frame.width, "clipped: \(button.title) \(button.fittingSize)")
        precondition(notice.restartWarning.frame.maxY <= button.frame.minY && button.frame.maxY < notice.progress.frame.minY)
    }
    precondition(!notice.cancelButton.frame.intersects(notice.restartButton.frame))
    if escape { notice.panel.cancelOperation(nil) }
    else { (approve ? notice.restartButton : notice.cancelButton).performClick(nil) }
    notice.restartButton.performClick(nil)
    let answers = try String(contentsOf: progress.file, encoding: .utf8).split(separator: "\n").compactMap {
        try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any]
    }.filter { $0["phase"] as? String == "restart-answer" && $0["request"] as? String == id }
    precondition(answers.count == 1 && answers[0]["approved"] as? Bool == approve)
    precondition(!notice.awaitingRestart && !notice.panel.canBecomeKey && notice.restartButton.isHidden)
    precondition(progress.restartRequest == nil && !notice.panel.isVisible)
    progress.restart()
    progress.answerRestart(id, approved: true)
}

func checkRestartNotice() {
    precondition(ProcessInfo.processInfo.environment["PALBOO_LAUNCHER_HOME"] != nil)
    precondition(!FileManager.default.fileExists(atPath: LifecycleNotice.cacheURL.path))
    NSApplication.shared.setActivationPolicy(.prohibited)
    let progress = try! StartupProgress()
    let notice = LifecycleNotice()
    notice.setup(live: true)
    defer { notice.applicationWillTerminate(Notification(name: NSApplication.willTerminateNotification)) }
    let cache = LifecycleNotice.cacheURL
    try! FileManager.default.createDirectory(at: cache.deletingLastPathComponent(), withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: cache) }
    for (i, display) in ["popup", "menu", "hidden"].enumerated() {
        for (language, theme) in [("zh-CN","dark"), ("en","light")] {
            let root: [String: Any] = ["schemaVersion":1, "revision":i, "dataDirectory":progress.directory.path,
                "language":language, "lifecyclePreview":["display":display,"material":"frosted"],
                "settingsAppearance":["theme":theme,"colors":["accent":"#23bc98"]]]
            try! JSONSerialization.data(withJSONObject: root).write(to: cache, options: .atomic)
            notice.loadCache()
            notice.beginLive(exiting: false)
            precondition(notice.palette.theme == theme && notice.panel.appearance?.name == (theme == "dark" ? .darkAqua : .aqua))
            precondition(notice.count.textColor == notice.palette.muted)
            let surface = notice.surface
            try! checkRestartAnswer(progress, notice, approve: i == 1, escape: i == 2)
            precondition(notice.surface === surface && surface != nil)
            precondition(!notice.content.subviews.contains { $0.frame == notice.content.bounds })
            precondition(notice.restartButton.title == (language == "en" ? "Quit and reopen" : "退出并重开"))
        }
    }
    print("Verified inline restart decisions and cached startup themes")
}
