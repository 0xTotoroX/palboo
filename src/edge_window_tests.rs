// [INPUT]: Production edge geometry, native hit regions and the Core Graphics mask path.
// [OUTPUT]: Geometry agreement and screen-poll bounds without creating a window.
// [POS]: Unit tests of the native edge surface.
use super::*;

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGPathContainsPoint(
        path: *const c_void,
        transform: *const c_void,
        point: NSPoint,
        even_odd: bool,
    ) -> bool;
}

#[test]
fn native_hit_region_agrees_with_the_rendered_contour_through_unfold() {
    let mut samples = 0;
    for (x, y, width, height, notch_width) in [
        (0., 0., 1512., 982., 180.),
        (-1280., 0., 1280., 800., 0.),
        (120., -768., 1024., 768., 0.),
    ] {
        let screen = Screen {
            id: "synthetic".into(),
            frame: Rect {
                x,
                y,
                width,
                height,
            },
            usable: Rect {
                x: x + 40.,
                y: y + 24.,
                width: width - 40.,
                height: height - 60.,
            },
            notch_x: x + (width - notch_width) / 2.,
            notch_width,
            notch_height: if notch_width > 0. { 32. } else { 0. },
        };
        for edge in [Edge::Left, Edge::Right, Edge::Top] {
            for position in [0., 1.] {
                for (w, h) in [(320., 180.), (900., 700.)] {
                    let compact = geometry::layout(&screen, edge, position, false);
                    let expanded = geometry::layout_size(&screen, edge, position, true, w, h);
                    let host = compact.union(expanded).integral();
                    let notch = geometry::excluded_notch(&screen, host, edge, true);
                    let mut native_frame = NSRect::ZERO;
                    let mut resizes = 0;
                    let mut motion = geometry::Unfold::default();
                    for progress in [0., 0.25, 0.5, 0.75, 1.] {
                        motion.value = progress;
                        set_host_frame_if_changed(native_frame, host, |next| {
                            native_frame = next;
                            resizes += 1;
                            Ok(())
                        })
                        .unwrap();
                        assert_eq!(rect(native_frame), host);
                        assert_eq!(
                            resizes, 1,
                            "a stable NSPanel/WebView must not resize during motion"
                        );
                        let shell = motion.frame(compact, expanded).relative_to(host);
                        let top = geometry::content_offset(&screen, edge, true).min(shell.height);
                        samples += check_mask(host, shell, edge, top, notch);
                    }
                }
            }
        }
    }
    eprintln!("native hit/mask grid points checked: {samples}");
}

fn check_mask(host: Rect, shell: Rect, edge: Edge, top: f64, notch: Rect) -> usize {
    let hits = HitRegion::default();
    hits.set_shell(shell, edge, notch, top);
    let rect = NSRect::new(
        NSPoint::new(shell.x, shell.y),
        NSSize::new(shell.width, shell.height),
    );
    let flanks = (notch.width > 0.).then_some((notch.x - shell.x, notch.width, notch.height));
    let mut inside = 0;
    let mut outside = 0;
    crate::native_backdrop::with_control_path(rect, edge.as_str(), top, flanks, |path| {
        let painted = |x, y| unsafe {
            CGPathContainsPoint(path, std::ptr::null(), NSPoint::new(x, y), false)
        };
        for ix in (-1..=(host.width as i32 + 1)).step_by(7) {
            for iy in (-1..=(host.height as i32 + 1)).step_by(7) {
                let (px, py) = (f64::from(ix) + 0.5, f64::from(iy) + 0.5);
                let expected = painted(px, py);
                // Exclude sub-point boundary conventions of the analytic and Core Graphics paths.
                if ![(-0.5, 0.), (0.5, 0.), (0., -0.5), (0., 0.5)]
                    .iter()
                    .all(|(dx, dy)| painted(px + dx, py + dy) == expected)
                {
                    continue;
                }
                assert_eq!(
                    hits.contains(px, py),
                    expected,
                    "{edge:?} {shell:?} at ({px},{py})"
                );
                if expected {
                    inside += 1;
                } else {
                    outside += 1;
                }
            }
        }
        if notch.width > 0. {
            let py = notch.y + notch.height / 2.;
            for (px, expected) in [
                (notch.x - 5., true),
                (notch.x + notch.width / 2., false),
                (notch.x + notch.width + 5., true),
            ] {
                assert_eq!(painted(px, py), expected);
                assert_eq!(hits.contains(px, py), expected);
            }
        }
    });
    assert!(
        inside > 0 && outside > 0,
        "empty sample: {edge:?} {shell:?}"
    );
    inside + outside
}

#[test]
fn cached_screen_polling_is_bounded_while_missing_screens_are_retried() {
    let start = Instant::now();
    for cached in [false, true] {
        for interval in [8, 16, 40, 250, 1000] {
            let mut deadline = start;
            let mut polls = vec![];
            for ms in (0..=2000).step_by(interval) {
                if screen_refresh_due(cached, &mut deadline, start + Duration::from_millis(ms)) {
                    polls.push(ms);
                }
            }
            let gap = if cached {
                1000_usize.div_ceil(interval) * interval
            } else {
                interval
            };
            assert_eq!(polls, (0..=2000).step_by(gap).collect::<Vec<_>>());
        }
    }
}
