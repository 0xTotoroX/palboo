// [INPUT]: Production screen, reopen and focus decisions with synthetic displays and activation replies.
// [OUTPUT]: Deterministic finite checks without creating windows, launching processes or changing focus.
// [POS]: Compiled into the distribution test launcher only.
import AppKit

func checkWindowProperties() {
    checkNoticeDisplays()
    checkReopenActions()
    checkFocusReplies()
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
