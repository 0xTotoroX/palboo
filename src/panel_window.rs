// [INPUT]: Tao/Wry、Runtime、Preferences、Palboo.app 身份、共享 native_backdrop 与 AppKit 手势。
// [OUTPUT]: Dock 和状态栏显隐回执、预加载时由原生等待租约和草稿并唤醒当前文档，呈现后才接入 Dock，隔离测试读回首帧、隐藏时唤醒换位、不抢键盘的后台验收、原生红黄绿、当前桌面最大化/恢复、Palboo 应用身份、旧全屏置顶恢复、按实际工作台边界跨屏往返/中断恢复、随末段帧触发一次工作台落位、页面重载后的呈现确认与旧交接清理、收回确认后直接退出、双向短过渡回退及同帧缩放。
// [POS]: 窗口子进程实现；原生最小宽度包含 320pt 内容与 24pt 外框，系统管理最小化/放大/全屏，关闭沿用收回，普通几何独立于临时窗口状态。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。

#[path = "window_chrome.rs"]
mod window_chrome;
#[path = "window_warp.rs"]
mod window_warp;

use crate::{config::Paths, lifecycle::Runtime, panel::Preferences};
use anyhow::Result;
use serde_json::{Value, json};
use tao::{
    dpi::{LogicalSize, PhysicalPosition},
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    platform::macos::{ActivationPolicy, EventLoopWindowTargetExtMacOS, WindowBuilderExtMacOS},
    window::{Window, WindowBuilder},
};
use wry::WebViewBuilder;

// 桌面内容扣除两侧各 12pt 留白后，仍须满足 main-size 的 320pt 宽度下限。
const MIN_WINDOW_WIDTH: f64 = 320. + 24.;
const MIN_WINDOW_HEIGHT: f64 = 340. + 24.;

#[derive(Clone, Copy, Debug)]
struct Pose {
    x: f64,
    y: f64,
    scale: f64,
    width: f64,
    height: f64,
    alpha: f64,
}

impl Pose {
    fn meets_window_minimum(&self) -> bool {
        self.width >= MIN_WINDOW_WIDTH && self.height >= MIN_WINDOW_HEIGHT
    }

    // A 240pt sidebar is a valid animation endpoint, not a new window preference.
    fn window_size(self) -> Self {
        let width = self.width.max(MIN_WINDOW_WIDTH);
        let height = self.height.max(MIN_WINDOW_HEIGHT);
        Self {
            x: self.x + self.width - width,
            y: self.y + self.height - height,
            width,
            height,
            ..self
        }
    }

    fn same_rect(self, other: Self) -> bool {
        [
            self.x - other.x,
            self.y - other.y,
            self.width - other.width,
            self.height - other.height,
        ]
        .iter()
        .all(|delta| delta.abs() < 1.)
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Motion {
    Enter,
    Return,
    Recover,
    Close,
}

#[derive(Clone, Copy)]
struct WindowPath {
    source: Pose,
    desktop: Pose,
    spatial: bool,
}
impl WindowPath {
    // q=0 是聊天内，q=1 是桌面。普通窗口和开发网格只负责绘制，同一 q 始终对应同一帧。
    fn sample(self, q: f64) -> (Pose, [f64; 2]) {
        let q = q.clamp(0., 1.);
        // Both ends come to rest. Preserve the shared path when reversing mid-flight.
        let eased = q * q * (3. - 2. * q);
        let mix = |a, b| a + (b - a) * eased;
        let dx = self.source.x + self.source.width / 2. - self.desktop.x - self.desktop.width / 2.;
        let dy =
            -(self.source.y + self.source.height / 2. - self.desktop.y - self.desktop.height / 2.);
        // A near-stationary resize should not bow or pinch in an arbitrary
        // direction. Build up the arc over half the shorter window span.
        let span = self.desktop.width.min(self.desktop.height).max(1.);
        let arc = if self.spatial {
            (std::f64::consts::PI * eased).sin() * (2. * dx.hypot(dy) / span).min(1.)
        } else {
            0.
        };
        let pose = Pose {
            x: mix(self.source.x, self.desktop.x),
            y: mix(self.source.y, self.desktop.y) + 10. * arc,
            width: mix(self.source.width, self.desktop.width),
            height: mix(self.source.height, self.desktop.height),
            scale: mix(self.source.scale, self.desktop.scale),
            alpha: if self.spatial {
                1.
            } else {
                self.source.alpha + (self.desktop.alpha - self.source.alpha) * q
            },
        };
        let strength = 0.42 * arc.powi(2);
        let bend = if dx.abs() > dy.abs() {
            [strength * dx.signum(), 0.]
        } else {
            [0., strength * if dy == 0. { 1. } else { dy.signum() }]
        };
        (pose, bend)
    }
}

struct WindowTransition {
    started: std::time::Instant,
    last_frame: std::time::Instant,
    duration: std::time::Duration,
    from: Pose,
    to: Pose,
    motion: Motion,
    spatial: bool,
    path: Option<WindowPath>,
    start_q: f64,
    end_q: f64,
    last_q: f64,
    landing_pending: bool,
}

impl WindowTransition {
    fn progress(&self, now: std::time::Instant) -> f64 {
        (now.duration_since(self.started).as_secs_f64() / self.duration.as_secs_f64()).clamp(0., 1.)
    }
    fn q(&self, now: std::time::Instant) -> f64 {
        self.start_q + (self.end_q - self.start_q) * self.progress(now)
    }
    fn value(&self, now: std::time::Instant) -> (Pose, bool) {
        let progress = self.progress(now);
        if let Some(path) = self.path {
            return (path.sample(self.q(now)).0, progress >= 1.);
        }
        let eased = 1. - (1. - progress).powi(3);
        let mix = |a, b| a + (b - a) * eased;
        (
            Pose {
                x: mix(self.from.x, self.to.x),
                y: mix(self.from.y, self.to.y),
                width: mix(self.from.width, self.to.width),
                height: mix(self.from.height, self.to.height),
                scale: mix(self.from.scale, self.to.scale),
                alpha: mix(self.from.alpha, self.to.alpha),
            },
            progress >= 1.,
        )
    }
    fn bend(&self, now: std::time::Instant) -> [f64; 2] {
        self.path
            .map_or([0., 0.], |path| path.sample(self.q(now)).1)
    }
    fn frame(&mut self, now: std::time::Instant) -> (Pose, bool, [f64; 2]) {
        // 系统忙时保留中间帧，不让第一帧跨过整段动画。
        let delta = now.duration_since(self.last_frame);
        let max_step = std::time::Duration::from_millis(32);
        if delta > max_step {
            self.started += delta - max_step;
        }
        self.last_frame = now;
        self.last_q = self.q(now);
        let (pose, finished) = self.value(now);
        (pose, finished, self.bend(now))
    }
    fn with_landing(mut self, enabled: bool) -> Self {
        self.landing_pending = enabled;
        self
    }
    // 跟随实际画出的帧，慢帧、短路径或中途折返都不按点击时间猜落点。
    fn take_landing(&mut self) -> bool {
        if !self.landing_pending {
            return false;
        }
        let remaining = self
            .duration
            .saturating_sub(self.last_frame.duration_since(self.started));
        if remaining > (self.duration / 3).min(std::time::Duration::from_millis(70)) {
            return false;
        }
        self.landing_pending = false;
        matches!(self.motion, Motion::Enter | Motion::Return)
    }
    fn reverse(self, motion: Motion) -> Self {
        let mut next = Self::new(self.from, self.to, motion, self.spatial);
        next.path = self.path;
        next.start_q = self.last_q;
        next.last_q = self.last_q;
        next.end_q = if motion == Motion::Return { 0. } else { 1. };
        next.duration = next
            .duration
            .mul_f64((next.end_q - next.start_q).abs().max(0.001));
        next
    }
    // Reuse the original curve only if the requested endpoint still matches.
    // The other embedded placement can be chosen during entry, and the host
    // can move between monitors before the user reverses.
    fn returning(active: Option<Self>, from: Pose, target: Option<Pose>) -> Self {
        if let Some(previous) = active
            && let Some(path) = previous.path
            && matches!(previous.motion, Motion::Enter | Motion::Recover)
            && match target {
                Some(destination) => path.spatial && path.source.same_rect(destination),
                None => !path.spatial,
            }
        {
            return previous.reverse(Motion::Return);
        }
        Self::new(
            from,
            target.unwrap_or(Pose {
                scale: 0.98,
                alpha: 0.,
                ..from
            }),
            Motion::Return,
            target.is_some(),
        )
    }

    fn recovering(active: Option<Self>, from: Pose, desktop: Pose) -> Self {
        if let Some(previous) = active
            && let Some(path) = previous.path
        {
            if path.desktop.same_rect(desktop) {
                return previous.reverse(Motion::Recover);
            }
            return Self::new(from, desktop, Motion::Recover, path.spatial);
        }
        Self::new(from, desktop, Motion::Recover, false)
    }
    fn new(from: Pose, to: Pose, motion: Motion, spatial: bool) -> Self {
        let ms = match (motion, spatial) {
            (Motion::Enter, true) => 260,
            (Motion::Return, true) => 220,
            (Motion::Return, false) => 90,
            (Motion::Recover, true) => 260,
            (Motion::Close, _) => 90,
            _ => 140,
        };
        let now = std::time::Instant::now();
        let returning = motion == Motion::Return;
        let path = (motion != Motion::Close).then_some(WindowPath {
            source: if returning { to } else { from },
            desktop: if returning { from } else { to },
            spatial,
        });
        Self {
            started: now,
            last_frame: now,
            duration: std::time::Duration::from_millis(ms),
            from,
            to,
            motion,
            spatial,
            path,
            start_q: if returning { 1. } else { 0. },
            end_q: if returning { 0. } else { 1. },
            last_q: if returning { 1. } else { 0. },
            landing_pending: false,
        }
    }
}

mod macos {
    use super::window_chrome::WindowChrome;
    use super::{MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH};
    #[cfg(debug_assertions)]
    use objc2::ClassType;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{
        NSApplication, NSEvent, NSRunningApplication, NSScreen, NSWindow, NSWindowButton,
        NSWorkspace,
    };
    use objc2_foundation::{NSPoint, NSRect, NSSize};
    use objc2_quartz_core::{CATransaction, CATransform3D};
    use serde_json::Value;
    use tao::{platform::macos::WindowExtMacOS, window::Window};

    pub fn glass_available() -> bool {
        crate::native_backdrop::glass_available()
    }

    pub fn reduce_motion() -> bool {
        NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion()
    }

    pub fn bundled_application() -> bool {
        NSRunningApplication::currentApplication()
            .bundleIdentifier()
            .is_some_and(|id| id.to_string() == "local.palboo.launcher")
    }

    pub fn maximized(window: &Window) -> bool {
        window.fullscreen().is_some()
            || window.is_maximized()
            || native_window(window).screen().is_some_and(|screen| {
                let frame = native_window(window).frame();
                let visible = screen.visibleFrame();
                (frame.origin.x - visible.origin.x).abs() < 1.
                    && (frame.origin.y - visible.origin.y).abs() < 1.
                    && (frame.size.width - visible.size.width).abs() < 1.
                    && (frame.size.height - visible.size.height).abs() < 1.
            })
    }

    pub fn animate_window_frame(window: &Window, normal: Option<super::Pose>) {
        let native = native_window(window);
        let frame = normal
            .map(|pose| {
                NSRect::new(
                    NSPoint::new(pose.x, pose.y),
                    NSSize::new(pose.width, pose.height),
                )
            })
            .or_else(|| native.screen().map(|screen| screen.visibleFrame()));
        if let Some(frame) = frame {
            native.setFrame_display_animate(frame, true, !reduce_motion());
        }
    }

    pub fn native_controls(window: &Window, chrome: &WindowChrome) -> Value {
        let native = native_window(window);
        let buttons: Vec<_> = chrome.buttons().into_iter().map(|button| {
                let frame = button.convertRect_toView(button.bounds(), None);
                let reachable = native.contentView().and_then(|root| unsafe { root.superview() })
                    .and_then(|parent| parent.hitTest(NSPoint::new(frame.origin.x + frame.size.width / 2., frame.origin.y + frame.size.height / 2.)))
                    .is_some_and(|hit| hit.isDescendantOf(&button));
                serde_json::json!({"visible":!button.isHiddenOrHasHiddenAncestor(),"enabled":button.isEnabled(),
                    "reachable":reachable,
                    "x":frame.origin.x,"y":native.frame().size.height-frame.origin.y-frame.size.height,
                    "width":frame.size.width,"height":frame.size.height})
            }).collect();
        let app =
            NSApplication::sharedApplication(MainThreadMarker::new().expect("window main thread"));
        let identity = NSRunningApplication::currentApplication();
        let header_reachable = native.contentView().is_some_and(|root| {
            unsafe { root.superview() }
                .and_then(|parent| {
                    parent.hitTest(NSPoint::new(
                        native.frame().size.width - 38.,
                        native.frame().size.height - 34.,
                    ))
                })
                .is_some_and(|hit| hit.isDescendantOf(&root))
        });
        serde_json::json!({"buttons":buttons,"fullscreenControls":chrome.fullscreen_controls_visible(),"activationPolicy":app.activationPolicy().0,"level":native.level(),
            "hasAppIcon":app.applicationIconImage().is_some(),"headerContentReachable":header_reachable,
            "processId":std::process::id(),"bundleIdentifier":identity.bundleIdentifier().map(|s|s.to_string()),
            "bundlePath":identity.bundleURL().and_then(|url|url.path()).map(|s|s.to_string())})
    }

    #[cfg(debug_assertions)]
    pub fn click_native_button(window: &Window, button: &objc2_app_kit::NSButton) {
        use objc2_app_kit::{NSEventModifierFlags, NSEventType};
        let native = native_window(window);
        let frame = button.convertRect_toView(button.bounds(), None);
        let point = NSPoint::new(
            frame.origin.x + frame.size.width / 2.,
            frame.origin.y + frame.size.height / 2.,
        );
        let app =
            NSApplication::sharedApplication(MainThreadMarker::new().expect("window main thread"));
        for kind in [NSEventType::LeftMouseDown, NSEventType::LeftMouseUp] {
            let event: Option<objc2::rc::Retained<NSEvent>> = unsafe {
                objc2::msg_send![NSEvent::class(),
                    mouseEventWithType: kind,
                    location: point,
                    modifierFlags: NSEventModifierFlags::empty(),
                    timestamp: objc2_foundation::NSProcessInfo::processInfo().systemUptime(),
                    windowNumber: native.windowNumber(),
                    context: std::ptr::null::<objc2::runtime::AnyObject>(),
                    eventNumber: 0_isize,
                    clickCount: 1_isize,
                    pressure: 1.0_f32
                ]
            };
            if let Some(event) = event {
                app.postEvent_atStart(&event, false);
            }
        }
    }

    pub fn enable_window_controls(window: &Window, enabled: bool) {
        for kind in [
            NSWindowButton::CloseButton,
            NSWindowButton::MiniaturizeButton,
            NSWindowButton::ZoomButton,
        ] {
            if let Some(button) = native_window(window).standardWindowButton(kind) {
                button.setEnabled(enabled);
            }
        }
    }

    #[cfg(debug_assertions)]
    pub fn probe_window_controls(
        window: &Window,
        backdrop: &Backdrop,
        chrome: &WindowChrome,
    ) -> Value {
        let native = native_window(window);
        let original = native.frame();
        let mut samples = Vec::new();
        let mut live_resize = None;
        // 和拖动/缩放共用 AppKit frame 更新，逐次绘制后取样，不发送系统鼠标事件。
        for step in 0..24 {
            if step == 8 {
                live_resize = backdrop.0.begin_live_resize();
            }
            let phase = step % 8;
            let offset = f64::from(phase.min(7 - phase)) * 8.;
            let mut frame = original;
            if step < 8 {
                frame.origin.x += offset;
                frame.origin.y -= offset;
            } else {
                frame.size.width += offset;
                frame.size.height += offset;
                frame.origin.y -= offset;
                if step >= 16 {
                    frame.origin.x -= offset;
                }
            }
            // 先回读 AppKit 刚改完 frame、Tao 事件尚未补齐尺寸的内容层。
            native.setFrame_display(frame, false);
            let immediate_surface = backdrop.0.geometry(native);
            set_interactive_frame(window, frame, backdrop);
            native.displayIfNeeded();
            // 提交 layer-backed view 的绘制后，同时检查标题栏与完整内容层。
            CATransaction::flush();
            let mut sample = native_controls(window, chrome);
            sample["immediateSurface"] = immediate_surface;
            sample["surface"] = backdrop.0.geometry(native);
            samples.push(sample);
        }
        set_interactive_frame(window, original, backdrop);
        drop(live_resize);
        native.displayIfNeeded();
        CATransaction::flush();
        let mut sample = native_controls(window, chrome);
        sample["surface"] = backdrop.0.geometry(native);
        samples.push(sample);
        serde_json::json!(samples)
    }

    pub fn set_window_alpha(window: &Window, value: f64) {
        native_window(window).setAlphaValue(value.clamp(0., 1.));
    }

    pub fn pose(window: &Window) -> super::Pose {
        let native = native_window(window);
        let frame = native.frame();
        let origin = frame.origin;
        let scale = native
            .contentView()
            .and_then(|v| v.layer())
            .map_or(1., |l| l.transform().m11);
        super::Pose {
            x: origin.x,
            y: origin.y,
            scale,
            width: frame.size.width,
            height: frame.size.height,
            alpha: native.alphaValue(),
        }
    }

    pub fn apply_pose(window: &Window, pose: super::Pose, backdrop: &Backdrop) {
        let native = native_window(window);
        CATransaction::begin();
        CATransaction::setDisableActions(true);
        // Permit an exact match to a narrow dock only for the animated frames.
        // Restore normal constraints before the window accepts user input.
        let minimum = NSSize::new(
            pose.width.min(MIN_WINDOW_WIDTH),
            pose.height.min(MIN_WINDOW_HEIGHT),
        );
        if native.minSize() != minimum {
            native.setMinSize(minimum);
        }
        let frame = NSRect::new(
            NSPoint::new(pose.x, pose.y),
            NSSize::new(pose.width, pose.height),
        );
        let resized = native.frame().size != frame.size;
        if native.frame() != frame {
            native.setFrame_display(frame, false);
        }
        if resized {
            backdrop.resize_viewport(window, true);
        }
        if let Some(root) = native.contentView() {
            root.setWantsLayer(true);
            if let Some(layer) = root.layer() {
                let bounds = layer.bounds();
                let anchor = layer.anchorPoint();
                let scale = pose.scale;
                layer.setTransform(CATransform3D {
                    m11: scale,
                    m12: 0.,
                    m13: 0.,
                    m14: 0.,
                    m21: 0.,
                    m22: scale,
                    m23: 0.,
                    m24: 0.,
                    m31: 0.,
                    m32: 0.,
                    m33: 1.,
                    m34: 0.,
                    m41: (0.5 - anchor.x) * bounds.size.width * (1. - scale),
                    m42: (0.5 - anchor.y) * bounds.size.height * (1. - scale),
                    m43: 0.,
                    m44: 1.,
                });
            }
        }
        native.setAlphaValue(pose.alpha.clamp(0., 1.));
        CATransaction::commit();
    }

    pub fn warp_rect(pose: super::Pose) -> NSRect {
        let mtm = MainThreadMarker::new().expect("window main thread");
        let height = NSScreen::screens(mtm)
            .firstObject()
            .map_or(0., |s| s.frame().size.height);
        NSRect::new(
            NSPoint::new(pose.x, height - pose.y - pose.height),
            NSSize::new(pose.width, pose.height),
        )
    }

    pub fn desktop_destination(window: &Window, mut pose: super::Pose) -> super::Pose {
        // The saved workspace size may arrive after the initial panel size.
        // Constrain the origin in AppKit points without changing the saved size.
        if let Some(screen) = native_window(window).screen() {
            let bounds = screen.visibleFrame();
            let x = bounds.origin.x;
            let y = bounds.origin.y;
            pose.x = pose.x.clamp(x, (x + bounds.size.width - pose.width).max(x));
            let top = y + bounds.size.height - pose.height;
            pose.y = pose.y.clamp(y.min(top), top);
        }
        pose
    }

    pub(super) fn anchor_rect(value: &Value, primary_height: f64) -> Option<NSRect> {
        let x = value["x"].as_f64()?;
        let top = value["y"].as_f64()?;
        let width = value["width"].as_f64()?;
        let height = value["height"].as_f64()?;
        if ![x, top, width, height].iter().all(|n| n.is_finite()) || width < 24. || height < 20. {
            return None;
        }
        Some(NSRect::new(
            NSPoint::new(x, primary_height - top - height),
            NSSize::new(width, height),
        ))
    }

    pub fn anchor_pose(window: &Window, value: &Value) -> Option<super::Pose> {
        let mtm = MainThreadMarker::new()?;
        let screens = NSScreen::screens(mtm);
        let primary = screens.firstObject()?.frame();
        let rect = anchor_rect(value, primary.size.height)?;
        let frame = native_window(window).frame();
        let frames: Vec<_> = screens.iter().map(|s| s.frame()).collect();
        if !anchor_on_displays(&frames, rect, frame) {
            return None;
        }
        Some(super::Pose {
            x: rect.origin.x - 12.,
            y: rect.origin.y - 12.,
            width: rect.size.width + 24.,
            height: rect.size.height + 24.,
            scale: 1.,
            alpha: 1.,
        })
    }

    // NSScreen 的全局逻辑坐标覆盖主屏、随航与负坐标屏幕，不要求两端同屏。
    // 两端独立校验仍连接的屏幕；不要把 backing pixels 混入网格坐标。
    pub(super) fn anchor_on_displays(screens: &[NSRect], source: NSRect, target: NSRect) -> bool {
        let contains = |r: NSRect, px: f64, py: f64| {
            px >= r.origin.x
                && py >= r.origin.y
                && px <= r.origin.x + r.size.width
                && py <= r.origin.y + r.size.height
        };
        let on_screen = |x, y| screens.iter().any(|r| contains(*r, x, y));
        [source.origin.x, source.origin.x + source.size.width]
            .into_iter()
            .all(|x| {
                [source.origin.y, source.origin.y + source.size.height]
                    .into_iter()
                    .all(|y| on_screen(x, y))
            })
            && on_screen(
                target.origin.x + target.size.width / 2.,
                target.origin.y + target.size.height / 2.,
            )
    }

    pub struct Backdrop(crate::native_backdrop::Backdrop);

    impl Backdrop {
        pub fn new(window: &Window) -> Self {
            let backdrop = crate::native_backdrop::Backdrop::new(native_window(window));
            backdrop.enable_window_autoresizing();
            Self(backdrop)
        }

        pub fn style(&self) -> Option<&'static str> {
            self.0.style()
        }

        pub fn resize_viewport(&self, window: &Window, interactive: bool) {
            self.0.resize_viewport(native_window(window), interactive);
        }

        pub fn update(&self, window: &Window, message: &Value) {
            self.0.update(native_window(window), message);
        }
    }

    // WebView IPC 已离开原鼠标事件栈。按 AppKit 的全局点坐标移动，避免窗口跳位；
    // Tao 在 macOS 不支持 drag_resize_window，因此同一手势也处理边角缩放。
    pub struct Gesture {
        mouse: NSPoint,
        frame: NSRect,
        resize_left: Option<bool>,
        _live_resize: Option<crate::native_backdrop::LiveResize>,
    }

    pub(super) fn native_window(window: &Window) -> &NSWindow {
        // Tao 持有 NSWindow，且本模块仅在窗口所属的主线程使用该借用。
        unsafe { &*(window.ns_window() as *const NSWindow) }
    }

    impl Gesture {
        pub fn start(
            window: &Window,
            resize_left: Option<bool>,
            backdrop: &Backdrop,
        ) -> Option<Self> {
            (NSEvent::pressedMouseButtons() & 1 != 0).then(|| Self {
                mouse: NSEvent::mouseLocation(),
                frame: native_window(window).frame(),
                resize_left,
                _live_resize: resize_left.and_then(|_| backdrop.0.begin_live_resize()),
            })
        }

        pub fn update(&self, window: &Window, backdrop: &Backdrop) -> bool {
            let mouse = NSEvent::mouseLocation();
            let (dx, dy) = (mouse.x - self.mouse.x, mouse.y - self.mouse.y);
            let mut frame = self.frame;
            if let Some(left) = self.resize_left {
                frame.size.width =
                    (self.frame.size.width + if left { -dx } else { dx }).max(MIN_WINDOW_WIDTH);
                frame.size.height = (self.frame.size.height - dy).max(MIN_WINDOW_HEIGHT);
                frame.origin.y += self.frame.size.height - frame.size.height;
                if left {
                    frame.origin.x += self.frame.size.width - frame.size.width;
                }
            } else {
                frame.origin.x += dx;
                frame.origin.y += dy;
            }
            set_interactive_frame(window, frame, backdrop);
            NSEvent::pressedMouseButtons() & 1 != 0
        }
    }

    fn set_interactive_frame(window: &Window, frame: NSRect, backdrop: &Backdrop) {
        let native = native_window(window);
        if native.frame() == frame {
            return;
        }
        let resized = native.frame().size != frame.size;
        CATransaction::begin();
        CATransaction::setDisableActions(true);
        // 不在 setFrame 中提前显示旧网页尺寸；材质和 WebView 同步后再提交这一帧。
        native.setFrame_display(frame, false);
        if resized {
            backdrop.resize_viewport(window, true);
        }
        CATransaction::commit();
    }
}

fn publish_window_controls(
    webview: &wry::WebView,
    window: &Window,
    chrome: &window_chrome::WindowChrome,
    normal: Option<Pose>,
    hidden: bool,
) {
    let frame = macos::pose(window);
    let state = json!({"maximized":macos::maximized(window),"minimized":window.is_minimized(),"fullscreen":window.fullscreen().is_some(),"hidden":hidden,"nativeChrome":macos::native_controls(window, chrome),"collectionBehavior":macos::native_window(window).collectionBehavior().bits(),"normalFrame":normal.map(|p|json!({"x":p.x,"y":p.y,"width":p.width,"height":p.height}))});
    let mut state = state;
    state["visible"] = json!(window.is_visible());
    state["frame"] = json!({"X":frame.x,"Y":frame.y,"Width":frame.width,"Height":frame.height});
    let _ = webview.evaluate_script(&format!("window.__buddyWindowControls?.update({state});"));
}

// Dock 重新激活后台窗口时，AppKit 可能先发 Focused 再发 Reopen。
// 只有在点击之前已经稳定处于前台的工作台才应收起。
fn dock_should_hide(
    visible: bool,
    minimized: bool,
    focused_for: Option<std::time::Duration>,
) -> bool {
    visible
        && !minimized
        && focused_for.is_some_and(|age| age >= std::time::Duration::from_millis(180))
}

// 空壳不出现在 Dock 或应用切换器。源码直接启动的窗口始终保持辅助应用身份。
fn activation_policy(bundled: bool, warming: bool) -> ActivationPolicy {
    if bundled && !warming {
        ActivationPolicy::Regular
    } else {
        ActivationPolicy::Accessory
    }
}
fn accepts_reopen(main: bool, ready: bool) -> bool {
    !main || ready
}

#[derive(Clone, Default)]
struct DisplayReceipt {
    standby_page: u64,
    ready: bool,
    visible: bool,
    ack: Option<String>,
}

// 在窗口主线程之外等待显隐命令，窗口被隐藏或最小化后仍然可以响应。
// 租约与进程号同时匹配才会收到命令，窗口确认实际状态后再提交回执。
fn watch_display(
    runtime: Runtime,
    lease: String,
    proxy: tao::event_loop::EventLoopProxy<Value>,
    legacy: bool,
) -> tokio::sync::watch::Sender<DisplayReceipt> {
    use std::time::Duration;
    let (tx, mut updates) = tokio::sync::watch::channel(DisplayReceipt::default());
    tokio::spawn(async move {
        let api = runtime.api(crate::config::local_client());
        let mut placement_revision = 0_u64;
        let mut approved_page = 0;
        loop {
            let receipt = updates.borrow_and_update().clone();
            if receipt.standby_page != approved_page {
                // 接管不依赖隐藏网页的网络回调。只有后台确认当前进程和全部草稿才唤醒页面。
                let body = json!({"op":"main-await","lease":lease,"pid":std::process::id()});
                let result = api
                    .request_with_timeout("features", Some(body), Some(Duration::from_secs(24)))
                    .await;
                if let Err(error) = result {
                    // 菜单反复续期可超过单次 HTTP 等待，租约有效期仍由后台决定。
                    if error
                        .downcast_ref::<reqwest::Error>()
                        .is_some_and(|e| e.is_timeout())
                    {
                        continue;
                    }
                    let _ = proxy.send_event(json!({"kind":"close"}));
                    return;
                }
                approved_page = receipt.standby_page;
                if proxy
                    .send_event(json!({"kind":"standby-approved","page":approved_page}))
                    .is_err()
                {
                    return;
                }
                continue;
            }
            if !receipt.ready {
                if updates.changed().await.is_err() {
                    return;
                }
                continue;
            }
            let body = json!({"op":"main-display","legacy":legacy,"pid":std::process::id(),"lease":lease,
                "visible":receipt.visible,"visibilityAck":receipt.ack,"placementRevision":placement_revision});
            let result = tokio::select! {
                change = updates.changed() => {
                    if change.is_err() { return; }
                    continue;
                },
                result = api.request_with_timeout("features", Some(body), Some(Duration::from_secs(24))) => result,
            };
            match result {
                Ok(command) => {
                    if let Some(revision) = command["refreshPlacement"].as_u64() {
                        if proxy
                            .send_event(json!({"kind":"refresh-placement"}))
                            .is_err()
                        {
                            return;
                        }
                        placement_revision = revision;
                        continue;
                    }
                    let (Some(id), Some(visible)) =
                        (command["id"].as_str(), command["visible"].as_bool())
                    else {
                        continue;
                    };
                    let event =
                        json!({"kind":if visible {"reveal"} else {"hide"}, "visibilityId":id});
                    if proxy.send_event(event).is_err() {
                        return;
                    }
                    if updates.changed().await.is_err() {
                        return;
                    }
                }
                Err(_) => tokio::time::sleep(Duration::from_millis(250)).await,
            }
        }
    });
    tx
}

// 独立子进程在主线程运行系统窗口；后台退出会回收它。
pub fn run(paths: &Paths, lease: &str, activate: bool) -> Result<()> {
    run_surface(paths, lease, activate, None)
}

pub fn run_surface(
    paths: &Paths,
    lease: &str,
    activate: bool,
    feature: Option<&str>,
) -> Result<()> {
    crate::panel::require_popout(crate::panel::popout_supported())?;
    let runtime = Runtime::read(paths)?;
    let prefs = Preferences::read(paths);
    // 只有无真实输入的功能验收使用后台窗口。正常工作台仍按用户操作取得焦点。
    let background_probe = cfg!(debug_assertions)
        && feature == Some("main")
        && crate::brand::env("PALBOO_PANEL_TEST").as_deref() == Ok("1");
    let bundled = macos::bundled_application();
    let warming = feature == Some("main") && lease.starts_with("warm-");
    let mut event_loop = EventLoopBuilder::<Value>::with_user_event().build();
    {
        use tao::platform::macos::EventLoopExtMacOS;
        if background_probe || warming {
            event_loop.set_activate_ignoring_other_apps(false);
        }
        event_loop.set_activation_policy(activation_policy(bundled, warming));
    }
    crate::window_process::ready()?;
    let size = (
        (prefs.ui.width + 24.).max(MIN_WINDOW_WIDTH),
        (prefs.ui.height + 24.).max(MIN_WINDOW_HEIGHT),
    );
    let window = WindowBuilder::new()
        .with_title(if crate::assets::development().is_some() {
            crate::i18n::text("Palboo · 开发版", "Palboo · Dev")
        } else {
            "Palboo"
        })
        .with_decorations(true)
        .with_titlebar_transparent(true)
        .with_title_hidden(true)
        .with_fullsize_content_view(true)
        .with_automatic_window_tabbing(false)
        .with_transparent(true)
        .with_focused(false)
        .with_visible(false)
        .with_focusable(!background_probe)
        .with_always_on_top(prefs.always_on_top && !background_probe)
        .with_inner_size(LogicalSize::new(size.0, size.1))
        .with_min_inner_size(LogicalSize::new(MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT))
        .build(&event_loop)?;
    {
        use objc2_app_kit::NSWindowCollectionBehavior;
        use tao::platform::macos::WindowExtMacOS;
        // 半透明网页的逐像素系统阴影会让字形出现重影。
        window.set_has_shadow(false);
        // 置顶只改变层级；主窗口仍归属单个桌面，并可在调度中心拖到其他桌面。
        // 不沿用非普通层级默认的 Transient，也不使用贴边窗口的跨桌面策略。
        let native = macos::native_window(&window);
        if background_probe {
            native.setIgnoresMouseEvents(true);
        }
        let behavior = native.collectionBehavior()
            & !(NSWindowCollectionBehavior::Transient
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::MoveToActiveSpace
                | NSWindowCollectionBehavior::FullScreenPrimary);
        // 绿色按钮在当前桌面最大化；不切换 Space 或改变磨砂背后的环境。
        native.setCollectionBehavior(
            behavior
                | NSWindowCollectionBehavior::Managed
                | NSWindowCollectionBehavior::FullScreenNone,
        );
    }
    if let Some(position) = prefs.position {
        window.set_outer_position(PhysicalPosition::new(position.x as i32, position.y as i32));
    } else if let Some(monitor) = window.primary_monitor() {
        let origin = monitor.position();
        let size = monitor.size();
        window.set_outer_position(PhysicalPosition::new(
            origin.x + size.width as i32 - window.outer_size().width as i32 - 48,
            origin.y + 96,
        ));
    }
    keep_on_screen(&window);
    macos::set_window_alpha(&window, 0.);
    let page = format!(
        "http://127.0.0.1:{}/{}",
        runtime.port,
        if feature.is_some() {
            "feature.html"
        } else {
            "panel"
        }
    );
    let url = format!(
        "{page}#token={}&lease={lease}{}",
        runtime.token,
        feature
            .map(|id| format!("&feature={id}"))
            .unwrap_or_default()
    );
    let proxy = event_loop.create_proxy();
    let allowed = page.clone();
    let builder = WebViewBuilder::new()
        .with_incognito(crate::assets::development().is_some())
        .with_url(url)
        .with_transparent(true)
        .with_focused(false)
        // A click or drag must reach the workbench even when Codex is the key window.
        .with_accept_first_mouse(feature.is_some())
        .with_navigation_handler(move |url| {
            url == allowed || url.starts_with(&format!("{allowed}#"))
        })
        .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
        .with_ipc_handler(move |request| {
            if request.body().len() <= 8192
                && let Ok(value) = serde_json::from_str::<Value>(request.body())
                && value["kind"] != "standby-approved"
            {
                let _ = proxy.send_event(value);
            }
        });
    let builder = builder
        // 浮窗不抢占焦点，也可能暂时被遮挡；投影与租约不能随 WebKit 后台页面一起暂停。
        .with_background_throttling(wry::BackgroundThrottlingPolicy::Disabled)
        .with_initialization_script(format!(
            "window.__buddyNativeSurface = true; window.__buddyNativeChrome = true; window.__companionNativeMotion = true; window.__companionNativeBackdrop = true; window.__companionNativeGlass = {};",
            macos::glass_available()
        ));
    let builder = if warming {
        builder.with_initialization_script("window.__palbooNativeStandby = true;")
    } else {
        builder
    };
    let webview = builder.build(&window)?;

    let mut gesture: Option<macos::Gesture> = None;
    let backdrop = macos::Backdrop::new(&window);
    let window_chrome = window_chrome::WindowChrome::install(
        macos::native_window(&window),
        prefs.always_on_top && !background_probe,
        event_loop.create_proxy(),
    );
    let mut reported_glass_style = None;
    let mut window_transition: Option<WindowTransition> = None;
    let mut return_origin: Option<Pose> = None;
    let mut held_return: Option<WindowTransition> = None;
    let mut presentation_reported = false;
    let experimental_genie = cfg!(debug_assertions)
        && (crate::assets::development().is_some()
            || crate::brand::env("PALBOO_DEV_GENIE").as_deref() == Ok("1"));
    let mut warp = window_warp::WindowWarp::load(
        macos::native_window(&window).windowNumber() as i32,
        experimental_genie,
    );
    let mut motion_pose: Option<Pose> = None;
    let mut warp_source = macos::native_window(&window).frame().size;
    let mut next_motion_frame = std::time::Instant::now();
    let mut normal_window_pose = Some(macos::pose(&window));
    let mut normal_pose_update: Option<std::time::Instant> = None;
    let mut controls_enabled = true;
    let mut last_window_state = (false, false, false);
    let mut return_after_fullscreen = false;
    let mut deferred_return: Option<Value> = None;
    let event_loop_proxy = event_loop.create_proxy();
    let display = watch_display(
        runtime,
        lease.to_owned(),
        event_loop.create_proxy(),
        feature.is_none(),
    );
    let mut display_ready = false;
    let show_window = move |window: &Window, visible: bool, focus: bool| {
        if background_probe && visible {
            // Tao 的 set_visible(true) 同时让窗口成为键盘输入目标。
            macos::native_window(window).orderBack(None);
        } else {
            window.set_visible(visible);
            if focus && visible {
                window.set_focus();
            }
        }
    };
    let mut window_hidden = true;
    let mut scope_hidden = false;
    let mut focused_since = None::<std::time::Instant>;
    let main_window = feature == Some("main");
    let workspace_move = move |message: &Value| {
        main_window && matches!(message["placement"].as_str(), Some("overlay" | "sidebar"))
    };
    #[cfg(debug_assertions)]
    let probe_path = background_probe.then(|| {
        paths
            .root
            .join(format!("pickup-{}.json", std::process::id()))
    });
    event_loop.run(move |event, event_target, control| {
        *control = ControlFlow::Wait;
        let mut visibility_ack = None;
        match event {
            Event::Reopen { has_visible_windows, .. } if controls_enabled && !scope_hidden && accepts_reopen(main_window, display_ready) => {
                let hide = dock_should_hide(
                    has_visible_windows && !window_hidden && window.is_visible(),
                    window.is_minimized(),
                    focused_since.filter(|_|window.is_focused()).map(|since|since.elapsed())
                );
                let _ = event_loop_proxy.send_event(json!({"kind":if hide {"hide"} else {"reveal"}}));
            }
            Event::WindowEvent { event:WindowEvent::Focused(focused), .. } => {
                focused_since = focused.then(std::time::Instant::now);
            }
            Event::UserEvent(message) => {
                let kind = message["kind"].as_str().unwrap_or_default();
                #[cfg(debug_assertions)]
                let before = if background_probe && kind == "show" {
                    Some(macos::native_controls(&window,&window_chrome)["activationPolicy"].clone())
                } else { None };
                if !display_ready && matches!(kind, "show" | "prepare-hidden") {
                    if warming && bundled {
                        event_target.set_activation_policy_at_runtime(activation_policy(bundled,false));
                    }
                    display_ready = true;
                }
                match kind {
                "backdrop" => {
                    backdrop.update(&window, &message);
                    window_chrome.keep_fullscreen_buttons_above_content();
                    let style = backdrop.style();
                    if reported_glass_style != style {
                        reported_glass_style = style;
                        let _ = webview.evaluate_script(&format!(
                            "window.__companionNativeGlassStyle = {};",
                            json!(style)
                        ));
                    }
                }
                "scope-visible" => {
                    let hidden = message["value"] == false;
                    if scope_hidden != hidden {
                        scope_hidden = hidden;
                        show_window(&window, !scope_hidden && !window_hidden, false);
                    }
                }
                "window-state" => publish_window_controls(&webview, &window, &window_chrome, normal_window_pose, window_hidden),
                #[cfg(debug_assertions)]
                "native-chrome-probe" if window_transition.is_none() && gesture.is_none() && window.fullscreen().is_none() => {
                    let samples = macos::probe_window_controls(&window, &backdrop, &window_chrome);
                    let _ = webview.evaluate_script(&format!("window.__companionNativeChromeProbe = {samples};"));
                }
                #[cfg(debug_assertions)]
                "native-foreign-window-probe" => {
                    let untouched = window_chrome.probe_foreign_window();
                    let _ = webview.evaluate_script(&format!("window.__companionForeignWindowUntouched = {untouched};"));
                }
                "standby-loaded" if warming => {
                    if let Some(page) = message["page"].as_u64().filter(|page| *page > 0) {
                        display.send_modify(|state| state.standby_page = page);
                    }
                }
                "standby-approved" if warming => {
                    let page = display.borrow().standby_page;
                    if page != 0 && message["page"] == page {
                        let _ = webview.evaluate_script(&format!(
                            "window.dispatchEvent(new Event('palboo-standby-approved-{page}'))"
                        ));
                    }
                }
                "prepare-hidden" => {},
                "refresh-placement" => {
                    let _ = webview.evaluate_script("window.__companionPopout?.refreshPlacement?.()");
                }
                "hide" => {
                    visibility_ack = message["visibilityId"].as_str().map(str::to_owned);
                    if window_transition.is_none() && gesture.is_none() {
                        window.set_visible(false);
                        window_hidden = true;
                    }
                    publish_window_controls(&webview, &window, &window_chrome, normal_window_pose, window_hidden);
                }
                "toggle-maximize" => {
                    if window_transition.is_none() && gesture.is_none() {
                        if window.fullscreen().is_some() {
                            window.set_fullscreen(None);
                        } else if macos::maximized(&window) {
                            if let Some(normal) = normal_window_pose {
                                macos::animate_window_frame(&window, Some(normal));
                                keep_on_screen(&window);
                            }
                        } else {
                            normal_window_pose = Some(macos::pose(&window));
                            macos::animate_window_frame(&window, None);
                        }
                    }
                    publish_window_controls(&webview, &window, &window_chrome, normal_window_pose, window_hidden);
                }
                "minimize" if window_transition.is_none() && gesture.is_none() => window.set_minimized(true),
                // 合成原生验收通过真实系统按钮发送动作，不申请鼠标/屏幕权限。
                #[cfg(debug_assertions)]
                "native-fullscreen" if window_transition.is_none() && gesture.is_none() => {
                    // 仅供回归旧全屏恢复路径；产品绿色按钮只在当前桌面 zoom。
                    if window.fullscreen().is_none() {
                        use objc2_app_kit::NSWindowCollectionBehavior;
                        let native = macos::native_window(&window);
                        native.setCollectionBehavior((native.collectionBehavior() & !NSWindowCollectionBehavior::FullScreenNone) | NSWindowCollectionBehavior::FullScreenPrimary);
                    }
                    window.set_fullscreen(if window.fullscreen().is_some() { None } else { Some(tao::window::Fullscreen::Borderless(None)) });
                }
                #[cfg(debug_assertions)]
                "native-green-click" if window_transition.is_none() && gesture.is_none() && !window_chrome.fullscreen_transitioning() => {
                    if let Some(button) = window_chrome.button(objc2_app_kit::NSWindowButton::ZoomButton) {
                        macos::click_native_button(&window, &button);
                    }
                }
                #[cfg(debug_assertions)]
                "native-window-button" if window_transition.is_none() && gesture.is_none() => {
                    use objc2_app_kit::NSWindowButton;
                    let button = match message["button"].as_str() {
                        Some("close") => Some(NSWindowButton::CloseButton),
                        Some("minimize") => Some(NSWindowButton::MiniaturizeButton),
                        Some("zoom") => Some(NSWindowButton::ZoomButton),
                        _ => None,
                    };
                    if let Some(button) = button.and_then(|kind| window_chrome.button(kind)) {
                        if window.fullscreen().is_some() {
                            macos::click_native_button(&window, &button);
                        } else {
                            // 普通窗口保留 performClick 的 Option-zoom 验收。
                            unsafe { button.performClick(None); }
                        }
                    }
                }
                "reveal" => {
                    visibility_ack = message["visibilityId"].as_str().map(str::to_owned);
                    if window_hidden && window_transition.is_none() {
                        macos::set_window_alpha(&window, 1.);
                    }
                    window.set_minimized(false);
                    show_window(&window, !scope_hidden, true);
                    window_hidden = false;
                    publish_window_controls(&webview, &window, &window_chrome, normal_window_pose, window_hidden);
                }
                "show" => {
                    let workbench_move = workspace_move(&message);
                    // 页面重载会替换 JS 回调；重新确认呈现，并退掉旧页面未完成的交接。
                    // 返回途中的 frame 可能已缩向入口，桌面终点仍取原来的普通窗口位置。
                    let mut target = return_origin.take()
                        .or_else(|| window_transition.as_ref().and_then(|t| t.path).map(|p| p.desktop))
                        .unwrap_or_else(|| macos::pose(&window));
                    presentation_reported = false;
                    window_transition = None;
                    held_return = None;
                    deferred_return = None;
                    return_after_fullscreen = false;
                    motion_pose = None;
                    if let Some(warp) = &mut warp { warp.reset(); }
                    target.alpha = 1.;
                    target.scale = 1.;
                    if main_window {
                        target = macos::desktop_destination(&window, target.window_size());
                    }
                    let mut anchor = macos::anchor_pose(&window, &message["anchor"])
                        .filter(|p| workbench_move || p.meets_window_minimum() || warp.as_ref().is_some_and(|w| w.available()));
                    let mut from = anchor.unwrap_or(target);
                    from.alpha = if anchor.is_some() { 1. } else { 0. };
                    if anchor.is_none() { from.scale = 0.98; }
                    if macos::reduce_motion() { from = target; }
                    warp_source = macos::native_window(&window).frame().size;
                    let mut genie_entry = false;
                    if warp.as_ref().is_some_and(|w| w.available()) && anchor.is_some() && !macos::reduce_motion() {
                        macos::set_window_alpha(&window, 0.);
                        if let Some(warp) = &mut warp {
                            // 显示前先把整窗压到来源区域，避免首帧露出完整矩形。
                            warp.apply(macos::warp_rect(from), warp_source, [0., 0.]);
                            genie_entry = warp.available();
                        }
                    }
                    if !genie_entry {
                        if !workbench_move && anchor.is_some_and(|p| !p.meets_window_minimum()) {
                            anchor = None;
                            from = Pose { scale: 0.98, alpha: 0., ..target };
                        }
                        macos::apply_pose(&window, from, &backdrop);
                    } else { macos::set_window_alpha(&window, from.alpha); }
                    #[cfg(debug_assertions)]
                    if let Some(path) = &probe_path {
                        // 系统采样器可能错过第一帧。普通窗口回读实际边界，曲面模式记录已提交的网格起点。
                        let first = if genie_entry { from } else { macos::pose(&window) };
                        let sample = json!({"before":before,"bundled":bundled,
                            "after":macos::native_controls(&window,&window_chrome)["activationPolicy"],
                            "width":first.width,"height":first.height,"x":first.x,"y":first.y,"warp":genie_entry});
                        let path = path.clone();
                        tokio::task::spawn_blocking(move || crate::config::write_private(&path, sample.to_string().as_bytes()));
                    }
                    show_window(&window, !scope_hidden, activate);
                    window_hidden = false;
                    publish_window_controls(&webview, &window, &window_chrome, normal_window_pose, window_hidden);
                    if macos::reduce_motion() {
                        presentation_reported = true;
                        let _ = webview.evaluate_script("window.__companionPopout?.presented(); window.__companionPopout?.motionFinished();");
                    } else {
                        window_transition = Some(WindowTransition::new(from, target, Motion::Enter, anchor.is_some()).with_landing(workbench_move));
                    }
                }
                "return" => {
                    let workbench_move = workspace_move(&message);
                    if window.fullscreen().is_some() {
                        // 收回命令在系统退出全屏后重放，避免移动全屏 Space 中的窗口。
                        window.set_fullscreen(None);
                        deferred_return = Some(message);
                        *control = ControlFlow::Wait;
                        return;
                    }
                    warp_source = macos::native_window(&window).frame().size;
                    let from = motion_pose.unwrap_or_else(|| macos::pose(&window));
                    // 重复收回不重设路径；入场中反向保留稳定桌面终点和已绘制进度。
                    if window_transition.as_ref().is_some_and(|t| t.motion == Motion::Return) || held_return.is_some() { return; }
                    let active = window_transition.take();
                    return_origin = Some(active.as_ref().and_then(|t| t.path).map_or(Pose { scale: 1., alpha: 1., ..from }, |p| p.desktop));
                    if macos::reduce_motion() {
                        window_transition = None;
                        let _ = webview.evaluate_script("window.__companionPopout?.returned(true);");
                    } else {
                        let target = macos::anchor_pose(&window, &message["anchor"])
                            .filter(|p| workbench_move || p.meets_window_minimum() || warp.as_ref().is_some_and(|w| w.available()));
                        // 小入口、无效坐标或私有曲面不可用时，沿入场的短缩放/淡入反向收回。
                        // 动画完成后才交还内容；取消或交接失败仍可从当前帧恢复原窗口。
                        window_transition = Some(WindowTransition::returning(active, from, target).with_landing(workbench_move));
                    }
                }
                "cancel-return" => {
                    deferred_return = None;
                    if motion_pose.is_none() { warp_source = macos::native_window(&window).frame().size; }
                    if let Some(target) = return_origin.take() {
                        let from = motion_pose.unwrap_or_else(|| macos::pose(&window));
                        if macos::reduce_motion() {
                            if let Some(warp) = &mut warp { warp.reset(); }
                            motion_pose = None;
                            macos::apply_pose(&window, target, &backdrop);
                            window_transition = None;
                            held_return = None;
                            let _ = webview.evaluate_script("window.__companionPopout?.motionFinished();");
                        } else {
                            window_transition = Some(WindowTransition::recovering(
                                window_transition.take().or_else(|| held_return.take()), from, target,
                            ));
                        }
                    }
                    let _ = webview.evaluate_script("window.__companionPopout?.returned(false);");
                }
                "close" if !window_transition.as_ref().is_some_and(|t| t.motion == Motion::Close) => {
                    gesture = None;
                    window.set_ignore_cursor_events(true).ok();
                    let from = motion_pose.unwrap_or_else(|| macos::pose(&window));
                    if held_return.is_some() || macos::reduce_motion() || from.alpha <= 0. {
                        *control = ControlFlow::Exit;
                    } else {
                        window_transition = Some(WindowTransition::new(from, Pose { alpha: 0., ..from }, Motion::Close, false));
                    }
                }
                "cancel-gesture" => {
                    gesture = None;
                    let _ = webview.evaluate_script("window.__companionFloatingPanel?.nativeGestureEnded();");
                }
                "drag" | "resize" if macos::maximized(&window) => {
                    let _ = webview.evaluate_script("window.__companionFloatingPanel?.nativeGestureEnded();");
                }
                "drag" | "resize" => {
                    // 先结束旧手势，防止两个 WebKit live-resize 生命周期交叉。
                    drop(gesture.take());
                    if let Some(warp) = &mut warp { warp.reset(); }
                    if window_transition.is_some() || return_origin.is_some() {
                        window_transition = None;
                        return_origin = None;
                    held_return = None;
                        let current = motion_pose.take().unwrap_or_else(|| macos::pose(&window));
                        macos::apply_pose(&window, Pose { scale: 1., alpha: 1., ..current.window_size() }, &backdrop);
                        let _ = webview.evaluate_script("window.__companionPopout?.returned(false); window.__companionPopout?.motionFinished();");
                        if !presentation_reported {
                            presentation_reported = true;
                            let _ = webview.evaluate_script("window.__companionPopout?.presented();");
                        }
                    }
                    let resize = (message["kind"] == "resize").then_some(message["corner"] == "bl");
                    gesture = macos::Gesture::start(&window, resize, &backdrop);
                    if gesture.is_none() {
                        let _ = webview.evaluate_script("window.__companionFloatingPanel?.nativeGestureEnded();");
                    }
                }
                "pin" => window_chrome.set_pinned(message["value"] == true && !background_probe),
                "position" if macos::maximized(&window) => {}
                "position" => {
                    if let (Some(x), Some(y)) = (message["x"].as_f64(), message["y"].as_f64()) {
                        window.set_outer_position(PhysicalPosition::new(x as i32, y as i32));
                    }
                }
                "size" if window_transition.is_some() || macos::maximized(&window) => {
                    let _ = webview.evaluate_script(&format!("window.__companionPopout?.resized({});", message["id"]));
                }
                "size" => {
                    let width = message["width"].as_f64().filter(|n| n.is_finite()).unwrap_or(428.).max(MIN_WINDOW_WIDTH);
                    let height = message["height"].as_f64().filter(|n| n.is_finite()).unwrap_or(444.).max(MIN_WINDOW_HEIGHT);
                    window.set_min_inner_size(Some(LogicalSize::new(MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT)));
                    let old = window.outer_size();
                    let position = window.outer_position().ok();
                    window.set_inner_size(LogicalSize::new(width, height));
                    if let Some(position) = position {
                        let next_width = (width * window.scale_factor()).round() as i32;
                        window.set_outer_position(PhysicalPosition::new(
                            position.x + (old.width as i32 - next_width) / 2,
                            position.y,
                        ));
                    }
                    keep_on_screen(&window);
                    let _ = webview.evaluate_script(&format!(
                        "window.__companionPopout?.resized({});",
                        message["id"]
                    ));
                }
                _ => {}
                }
            },
            Event::WindowEvent {
                event: WindowEvent::Resized(_),
                ..
            } => {
                backdrop.resize_viewport(&window, true);
                if !window_chrome.fullscreen_transitioning() {
                    normal_pose_update = Some(std::time::Instant::now() + std::time::Duration::from_millis(200));
                    publish_window_controls(&webview, &window, &window_chrome, normal_window_pose, window_hidden);
                }
            }
            Event::WindowEvent {
                event: WindowEvent::Moved(position),
                ..
            } if !window_chrome.fullscreen_transitioning() => {
                normal_pose_update = Some(std::time::Instant::now() + std::time::Duration::from_millis(200));
                let _ = webview.evaluate_script(&format!(
                    "window.__companionPopout?.moved({});",
                    json!({"x":position.x,"y":position.y})
                ));
                publish_window_controls(&webview, &window, &window_chrome, normal_window_pose, window_hidden);
            }
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if window.fullscreen().is_some() {
                    return_after_fullscreen = true;
                    window.set_fullscreen(None);
                } else {
                    let _ = webview.evaluate_script("window.__companionPopout?.dock();");
                }
            }
            _ => {}
        }
        let fullscreen_transitioning = window_chrome.fullscreen_transitioning();
        let fullscreen = window.fullscreen().is_some();
        if !fullscreen_transitioning {
            let current_window_state = (macos::maximized(&window), window.is_minimized(), fullscreen);
            if current_window_state != last_window_state {
                last_window_state = current_window_state;
                publish_window_controls(&webview, &window, &window_chrome, normal_window_pose, window_hidden);
            }
        }
        let windowed = !fullscreen_transitioning && !fullscreen;
        if display_ready {
            let visible = !window_hidden && !scope_hidden && !last_window_state.1 && window.is_visible();
            display.send_if_modified(|state| {
                if state.ready && state.visible == visible && visibility_ack.is_none() {
                    return false;
                }
                state.ready = true;
                state.visible = visible;
                if visibility_ack.is_some() { state.ack = visibility_ack; }
                true
            });
        }
        if return_after_fullscreen && windowed {
            return_after_fullscreen = false;
            let _ = webview.evaluate_script("window.__companionPopout?.dock();");
        }
        if windowed && let Some(message) = deferred_return.take() {
            let _ = event_loop_proxy.send_event(message);
        }
        if !matches!(*control, ControlFlow::Exit)
            && let Some(active) = &gesture
        {
            if active.update(&window, &backdrop) {
                *control = ControlFlow::WaitUntil(
                    std::time::Instant::now() + std::time::Duration::from_millis(16),
                );
            } else {
                gesture = None;
                keep_on_screen(&window);
                let _ = webview
                    .evaluate_script("window.__companionFloatingPanel?.nativeGestureEnded();");
            }
        }
        if !matches!(*control, ControlFlow::Exit)
            && let Some(transition) = &mut window_transition
        {
            let now = std::time::Instant::now();
            if now < next_motion_frame {
                *control = ControlFlow::WaitUntil(next_motion_frame);
                return;
            }
            next_motion_frame = now + std::time::Duration::from_millis(16);
            let (pose, finished, bend) = transition.frame(now);
            let motion = transition.motion;
            let current_bend = bend;
            motion_pose = Some(pose);
            let use_warp = (transition.spatial || (motion == Motion::Close && motion_pose.is_some()))
                && warp.as_ref().is_some_and(|w| w.available());
            if use_warp {
                if let Some(warp) = &mut warp { warp.apply(macos::warp_rect(pose), warp_source, current_bend); }
                macos::set_window_alpha(&window, pose.alpha);
                if warp.as_ref().is_some_and(|w| !w.available()) { macos::apply_pose(&window, pose, &backdrop); }
            } else { macos::apply_pose(&window, pose, &backdrop); }
            // 已在来源位置接住第一帧即可撤走内嵌，不必等整段移动完成。
            if motion == Motion::Enter && !presentation_reported && pose.alpha >= 0.55 {
                presentation_reported = true;
                let _ = webview.evaluate_script("window.__companionPopout?.presented();");
            }
            if transition.take_landing() && !scope_hidden && !window_hidden && !window.is_minimized() && !macos::reduce_motion() {
                let script = if motion == Motion::Return {
                    "window.__companionPopout?.landing?.('return');"
                } else {
                    "window.__companionPopout?.landing?.('enter');"
                };
                let _ = webview.evaluate_script(script);
            }
            if finished {
                if motion != Motion::Return || !use_warp {
                    if let Some(warp) = &mut warp { warp.reset(); }
                    if motion != Motion::Close { macos::apply_pose(&window, pose, &backdrop); }
                    motion_pose = None;
                }
                let status = warp.as_ref().map_or(json!({"supported":false}), |warp| warp.status());
                let _ = webview.evaluate_script(&format!("window.__companionNativeWarp = {status};"));
                held_return = if motion == Motion::Return { window_transition.take() } else { None };
                window_transition = None;
                match motion {
                    Motion::Close => *control = ControlFlow::Exit,
                    Motion::Return => { let _ = webview.evaluate_script("window.__companionPopout?.returned(true);"); }
                    Motion::Enter | Motion::Recover => {
                        let _ = webview.evaluate_script("window.__companionPopout?.motionFinished();");
                    }
                }
            } else {
                *control = ControlFlow::WaitUntil(
                    std::time::Instant::now() + std::time::Duration::from_millis(16),
                );
            }
        }
        let enabled = window_transition.is_none() && return_origin.is_none() && gesture.is_none();
        if controls_enabled != enabled {
            controls_enabled = enabled;
            macos::enable_window_controls(&window, enabled);
        }
        if let Some(deadline) = normal_pose_update {
            if std::time::Instant::now() >= deadline {
                normal_pose_update = None;
                // 系统 zoom 会逐步改变 frame；只在几何稳定后接纳普通尺寸。
                if enabled && windowed && !macos::maximized(&window) && !window.is_minimized() {
                    normal_window_pose = Some(macos::pose(&window));
                }
            } else if !matches!(*control, ControlFlow::Exit) {
                let next = match *control { ControlFlow::WaitUntil(next) => next.min(deadline), _ => deadline };
                *control = ControlFlow::WaitUntil(next);
            }
        }
    })
}

fn keep_on_screen(window: &Window) {
    let Ok(position) = window.outer_position() else {
        return;
    };
    let size = window.outer_size();
    let monitor = window
        .available_monitors()
        .find(|monitor| {
            let origin = monitor.position();
            let size = monitor.size();
            position.x >= origin.x
                && position.x < origin.x + size.width as i32
                && position.y >= origin.y
                && position.y < origin.y + size.height as i32
        })
        .or_else(|| window.primary_monitor());
    if let Some(monitor) = monitor {
        let origin = monitor.position();
        let bounds = monitor.size();
        let x = position.x.clamp(
            origin.x,
            (origin.x + bounds.width as i32 - size.width as i32).max(origin.x),
        );
        let y = position.y.clamp(
            origin.y + 48,
            (origin.y + bounds.height as i32 - size.height as i32 - 24).max(origin.y + 48),
        );
        if position.x != x || position.y != y {
            window.set_outer_position(PhysicalPosition::new(x, y));
        }
    }
}

#[cfg(test)]
mod motion_tests {
    use super::*;

    #[test]
    fn only_a_presented_bundled_workspace_can_acquire_a_dock_identity() {
        assert_eq!(activation_policy(true, true), ActivationPolicy::Accessory);
        assert_eq!(activation_policy(true, false), ActivationPolicy::Regular);
        for warm in [false, true] {
            assert_eq!(activation_policy(false, warm), ActivationPolicy::Accessory);
        }
        assert!(!accepts_reopen(true, false));
        assert!(accepts_reopen(true, true));
        assert!(accepts_reopen(false, false));
    }

    #[test]
    fn workbench_anchors_follow_the_screen_instead_of_the_old_panel_limits() {
        use objc2_foundation::{NSPoint, NSRect, NSSize};
        let screen = NSRect::new(NSPoint::new(0., 0.), NSSize::new(2560., 1440.));
        let target = NSRect::new(NSPoint::new(600., 220.), NSSize::new(864., 644.));
        for width in [240., 288., 660.86, 1100.] {
            let rect = macos::anchor_rect(
                &json!({"x":2544.-width,"y":48.,"width":width,"height":1264.}),
                1440.,
            )
            .unwrap();
            assert_eq!(rect.origin.y, 128.);
            assert_eq!(rect.size.width, width);
            assert!(macos::anchor_on_displays(&[screen], rect, target));
        }
        let outside =
            macos::anchor_rect(&json!({"x":0,"y":0,"width":2561,"height":900}), 1440.).unwrap();
        assert!(!macos::anchor_on_displays(&[screen], outside, target));
        for value in [
            Value::Null,
            json!({"x":0,"y":0,"width":-1,"height":100}),
            json!({"x":0,"y":0,"width":900,"height":0}),
        ] {
            assert!(macos::anchor_rect(&value, 1440.).is_none());
        }
    }

    #[test]
    fn only_workbench_transfers_signal_landing_once_on_a_displayed_final_frame() {
        use std::time::Duration;
        let pose = Pose {
            x: 0.,
            y: 0.,
            scale: 1.,
            width: 640.,
            height: 480.,
            alpha: 1.,
        };
        for (motion, spatial, workbench, expected) in [
            (Motion::Enter, true, true, true),
            (Motion::Return, true, true, true),
            (Motion::Enter, false, true, true),
            (Motion::Return, false, true, true),
            (Motion::Enter, true, false, false),
            (Motion::Recover, true, true, false),
            (Motion::Close, false, true, false),
        ] {
            let mut path =
                WindowTransition::new(pose, pose, motion, spatial).with_landing(workbench);
            // A blocked first draw must not start the cue from wall time alone.
            path.frame(path.started + Duration::from_millis(650));
            assert!(!path.take_landing());
            let mut leads = vec![];
            loop {
                let now = path.last_frame + Duration::from_millis(16);
                let (_, finished, _) = path.frame(now);
                if path.take_landing() {
                    leads.push(
                        path.duration
                            .saturating_sub(now.duration_since(path.started)),
                    );
                }
                if finished {
                    break;
                }
            }
            assert_eq!(leads.len(), usize::from(expected));
            if let Some(&lead) = leads.first() {
                let threshold = (path.duration / 3).min(Duration::from_millis(70));
                assert!(lead <= threshold && lead + Duration::from_millis(16) >= threshold);
            }
        }
    }

    #[test]
    fn a_redirect_lands_at_the_new_placement_and_cancellation_recovers_the_real_desktop() {
        let desktop = Pose {
            x: 1100.,
            y: 190.,
            width: 864.,
            height: 644.,
            alpha: 1.,
            scale: 1.,
        };
        let sidebar = Pose {
            x: 1710.,
            y: 30.,
            width: 264.,
            height: 1180.,
            ..desktop
        };
        let overlay = Pose {
            x: 140.,
            y: 160.,
            width: 640.,
            height: 720.,
            ..desktop
        };
        let interrupted = || {
            let mut entering = WindowTransition::new(sidebar, desktop, Motion::Enter, true);
            let time = entering.started + entering.duration.mul_f64(0.45);
            entering.last_frame = time;
            let (first, _, _) = entering.frame(time);
            (entering, first)
        };
        let (enter, frame) = interrupted();
        let back = WindowTransition::returning(Some(enter), frame, Some(sidebar));
        assert!(back.duration.as_millis() < 220);
        assert!(back.value(back.started).0.same_rect(frame));
        assert!(
            back.value(back.started + back.duration)
                .0
                .same_rect(sidebar)
        );
        let (enter, frame) = interrupted();
        let mut redirect = WindowTransition::returning(Some(enter), frame, Some(overlay));
        assert!(redirect.value(redirect.started).0.same_rect(frame));
        assert!(
            redirect
                .value(redirect.started + redirect.duration)
                .0
                .same_rect(overlay)
        );
        let time = redirect.started + redirect.duration / 2;
        redirect.last_frame = time;
        let (mid, _, _) = redirect.frame(time);
        let restore = WindowTransition::recovering(Some(redirect), mid, desktop);
        assert!(restore.value(restore.started).0.same_rect(mid));
        assert!(
            restore
                .value(restore.started + restore.duration)
                .0
                .same_rect(desktop)
        );
        let restored_size = sidebar.window_size();
        assert!(restored_size.meets_window_minimum());
        assert_eq!(
            restored_size.x + restored_size.width,
            sidebar.x + sidebar.width
        );
        let (still, bend) = WindowPath {
            source: desktop,
            desktop,
            spatial: true,
        }
        .sample(0.5);
        assert!(still.same_rect(desktop));
        assert_eq!(bend, [0., 0.]);
    }

    #[test]
    fn dock_hides_only_a_visible_already_active_desktop_workspace() {
        let active = Some(std::time::Duration::from_secs(2));
        assert!(dock_should_hide(true, false, active));
        assert!(!dock_should_hide(true, true, active));
        assert!(!dock_should_hide(false, false, active));
        assert!(!dock_should_hide(true, false, None));
        assert!(!dock_should_hide(
            true,
            false,
            Some(std::time::Duration::from_millis(12))
        ));
    }

    #[test]
    fn legacy_narrow_anchors_do_not_rely_on_native_frame_clamping() {
        let pose = |width, height| Pose {
            x: 0.,
            y: 0.,
            width,
            height,
            scale: 1.,
            alpha: 1.,
        };
        for size in [(324., 364.), (343., 600.), (500., 363.)] {
            assert!(!pose(size.0, size.1).meets_window_minimum());
        }
        for size in [(344., 364.), (345., 364.), (20024., 20024.)] {
            assert!(pose(size.0, size.1).meets_window_minimum());
        }
    }

    #[test]
    fn anchors_can_cross_screens_but_not_target_disconnected_displays() {
        use objc2_foundation::{NSPoint, NSRect, NSSize};
        let rect = |x, y, w, h| NSRect::new(NSPoint::new(x, y), NSSize::new(w, h));
        let primary = rect(0., 0., 2048., 1152.);
        let source = rect(300., 600., 404., 376.);
        for (x, y) in [(171., -1155.), (-1539., 0.), (0., 1152.), (2048., 0.)] {
            let secondary = rect(x, y, 1539., 1155.);
            let target = rect(x + 100., y + 100., 428., 649.);
            assert!(macos::anchor_on_displays(
                &[primary, secondary],
                source,
                target
            ));
            assert!(macos::anchor_on_displays(
                &[primary, secondary],
                target,
                source
            ));
            assert!(!macos::anchor_on_displays(&[primary], source, target));
            assert!(!macos::anchor_on_displays(&[primary], target, source));
        }
    }

    #[test]
    fn spatial_entry_reverses_return_without_a_hidden_or_held_start() {
        for (width, height) in [(108., 70.), (428., 400.)] {
            let source = Pose {
                x: 300.,
                y: 400.,
                width,
                height,
                scale: 0.98,
                alpha: 1.,
            };
            let destination = Pose {
                x: 700.,
                y: 200.,
                width: 428.,
                height: 649.,
                scale: 1.,
                alpha: 1.,
            };
            let returning = WindowTransition::new(destination, source, Motion::Return, true);
            let entering = WindowTransition::new(
                Pose {
                    alpha: 0.,
                    ..source
                },
                destination,
                Motion::Enter,
                true,
            );
            assert_eq!(entering.duration.as_millis(), 260);
            assert_eq!(returning.duration.as_millis(), 220);
            let x = |t| {
                entering
                    .value(entering.started + entering.duration.mul_f64(t))
                    .0
                    .x
            };
            assert!((x(0.5) - (source.x + destination.x) / 2.).abs() < 1e-8);
            // No jump on departure or abrupt high-speed stop at the desktop.
            let middle = x(0.55) - x(0.45);
            assert!(x(0.1) - x(0.) < middle / 4.);
            assert!(x(1.) - x(0.9) < middle / 4.);
            for step in 0..=16 {
                let t = f64::from(step) / 16.;
                let enter_time = entering.started + entering.duration.mul_f64(t);
                let return_time = returning.started + returning.duration.mul_f64(1. - t);
                let (entry, _) = entering.value(enter_time);
                let (exit, _) = returning.value(return_time);
                for (a, b) in [
                    (entry.x, exit.x),
                    (entry.y, exit.y),
                    (entry.width, exit.width),
                    (entry.height, exit.height),
                    (entry.scale, exit.scale),
                ] {
                    assert!((a - b).abs() < 1e-8);
                }
                assert_eq!(entry.alpha, 1.);
                for (a, b) in entering
                    .bend(enter_time)
                    .into_iter()
                    .zip(returning.bend(return_time))
                {
                    assert!((a - b).abs() < 1e-8);
                }
                if step > 0 {
                    assert!(entry.x > source.x);
                }
                if step < 16 {
                    assert!(entry.height < destination.height);
                }
            }
        }
    }

    #[test]
    fn lift_starts_visible_at_source_and_finishes_at_rest() {
        let from = Pose {
            x: 300.,
            y: 400.,
            width: 428.,
            height: 400.,
            scale: 0.98,
            alpha: 0.,
        };
        let to = Pose {
            x: 700.,
            y: 200.,
            width: 428.,
            height: 649.,
            scale: 1.,
            alpha: 1.,
        };
        let motion = WindowTransition::new(from, to, Motion::Enter, true);
        let (handoff, _) = motion.value(motion.started + std::time::Duration::from_millis(50));
        assert!(handoff.alpha >= 0.55);
        let (first, _) = motion.value(motion.started);
        assert_eq!(first.x, from.x);
        assert_eq!(first.height, from.height);
        assert_eq!(first.alpha, 1.);
        assert!(handoff.x > from.x && handoff.height > from.height);
        let (last, finished) = motion.value(motion.started + motion.duration);
        assert!(finished);
        assert_eq!(last.x, to.x);
        assert!((last.y - to.y).abs() < 1e-9);
        assert_eq!(last.height, to.height);
        assert_eq!(last.scale, 1.);
        assert_eq!(last.alpha, 1.);
        let mut close = WindowTransition::new(to, Pose { alpha: 0., ..to }, Motion::Close, false);
        let (first, finished, _) =
            close.frame(close.started + std::time::Duration::from_millis(250));
        assert!(!finished && first.alpha > 0. && first.alpha < 1.);
    }

    #[test]
    fn reversal_preserves_the_displayed_frame_and_returns_to_the_requested_endpoint() {
        for (source, desktop) in [
            ((300., 400., 428., 400.), (700., 200., 428., 649.)),
            ((200., 300., 420., 400.), (800., 100., 680., 700.)),
            ((-1200., 260., 84., 36.), (180., -600., 680., 700.)),
        ] {
            for spatial in [false, true] {
                let make_pose = |(x, y, width, height), scale, alpha| Pose {
                    x,
                    y,
                    width,
                    height,
                    scale,
                    alpha,
                };
                let source = make_pose(source, 0.98, if spatial { 1. } else { 0. });
                let desktop = make_pose(desktop, 1., 1.);
                for (kind, from, to, reverse) in [
                    (Motion::Return, desktop, source, Motion::Recover),
                    (Motion::Enter, source, desktop, Motion::Return),
                ] {
                    for progress in [0., 0.0625, 0.25, 0.4, 0.625, 0.9375, 1.] {
                        let mut motion = WindowTransition::new(from, to, kind, spatial);
                        let time = motion.started + motion.duration.mul_f64(progress);
                        motion.last_frame = time;
                        let (visible, _, bend) = motion.frame(time);
                        let mut reversed = motion.reverse(reverse);
                        let (first, _) = reversed.value(reversed.started);
                        assert_eq!(
                            (
                                first.x,
                                first.y,
                                first.width,
                                first.height,
                                first.scale,
                                first.alpha
                            ),
                            (
                                visible.x,
                                visible.y,
                                visible.width,
                                visible.height,
                                visible.scale,
                                visible.alpha
                            )
                        );
                        assert_eq!(reversed.bend(reversed.started), bend);
                        if spatial && kind == Motion::Enter && progress == 0.4 {
                            assert_eq!(reversed.duration.as_millis(), 88);
                        }
                        let end = reversed.started + reversed.duration;
                        reversed.last_frame = end;
                        let (arrived, finished, _) = reversed.frame(end);
                        assert!(finished);
                        assert_eq!(
                            (
                                arrived.x,
                                arrived.width,
                                arrived.height,
                                arrived.scale,
                                arrived.alpha
                            ),
                            (from.x, from.width, from.height, from.scale, from.alpha)
                        );
                        assert!((arrived.y - from.y).abs() < 1e-9);
                        // A reversal is also legal while the final frame is held for confirmation.
                        let again = reversed.reverse(kind);
                        assert_eq!(again.value(again.started).0.height, from.height);
                        assert_eq!(
                            again.value(again.started + again.duration).0.height,
                            to.height
                        );
                    }
                }
            }
        }
    }
}
