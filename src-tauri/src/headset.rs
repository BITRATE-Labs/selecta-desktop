//! Read-only monitor. A dedicated worker samples the same mixer state as
//! the desktop. Neither a slow compositor nor a hidden webview drives audio.
mod draw;
mod steam;
use crate::desk::Desk;
use anyhow::{Result, ensure};
use parking_lot::{Condvar, Mutex};
use selecta_engine::{Board, Clip, DECKS, Levels, Phones};
use serde::{Deserialize, Serialize};
use std::{
    borrow::Cow,
    path::Path,
    sync::{Arc, Weak},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
const WIDTH: usize = 1536;
const HEIGHT: usize = 864;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
pub struct Options {
    width: f32,
    distance: f32,
    height: f32,
    #[serde(default)]
    offset: f32,
    large: bool,
    pair: u8,
    beats: usize,
}
impl Default for Options {
    fn default() -> Self {
        Self {
            width: 1.45,
            distance: 1.45,
            height: 0.04,
            offset: 0.,
            large: false,
            pair: 0,
            beats: 16,
        }
    }
}
impl Options {
    fn valid(&self) -> bool {
        (0.65..=2.8).contains(&self.width)
            && (0.65..=3.5).contains(&self.distance)
            && (-0.7..=0.9).contains(&self.height)
            && (-1.5..=1.5).contains(&self.offset)
            && self.pair <= 6
            && matches!(self.beats, 8 | 16 | 32)
    }
    fn rows(&self) -> &'static [usize] {
        match self.pair {
            1 => &[0, 1],
            2 => &[2, 3],
            3 => &[0, 2],
            4 => &[1, 3],
            5 => &[0, 3],
            6 => &[1, 2],
            _ => &[0, 1, 2, 3],
        }
    }
    fn placement_changed(&self, old: &Self) -> bool {
        (self.width, self.distance, self.height, self.offset)
            != (old.width, old.distance, old.height, old.offset)
    }
}
#[derive(Default)]
pub(crate) struct Frame {
    pub board: Board,
    pub phones: Phones,
    pub levels: Levels,
    pub songs: [(String, String); DECKS],
    pub keys: [String; DECKS],
    pub classic: bool,
    pub clips: [Option<Arc<Clip>>; DECKS],
    pub review: Option<Arc<selecta_engine::take::History>>,
    pub separate: bool,
    pub state: String,
    pub waiting: bool,
    pub recording: Option<u64>,
}
impl Frame {
    fn peaks(&self, i: usize) -> Cow<'_, [[u8; 4]]> {
        self.clips[i]
            .as_ref()
            .map(|c| c.picture().peaks)
            .or_else(|| {
                self.review
                    .as_ref()?
                    .previews
                    .get(&self.board.decks[i].id)
                    .map(Into::into)
            })
            .unwrap_or_default()
    }
}
#[derive(Default, Clone, Serialize)]
pub struct Status {
    requested: bool,
    pub active: bool,
    checking: bool,
    simulated: bool,
    error: String,
    frames: u64,
    pose_count: u64,
}
#[derive(Default, Clone, Copy)]
struct Request {
    preview: bool,
    show: bool,
    center: u64,
    stop: bool,
    cfg: Options,
}
#[derive(Default)]
struct Shared {
    request: Mutex<Request>,
    output: Mutex<(u64, Vec<u8>)>,
    status: Mutex<Status>,
    wake: Condvar,
}
#[derive(Default)]
pub struct Monitor {
    pipe: Arc<Shared>,
    task: Mutex<Option<JoinHandle<()>>>,
}
impl Monitor {
    pub fn status(&self) -> Status {
        self.pipe.status.lock().clone()
    }
    pub fn pixels(&self, last: u64) -> Vec<u8> {
        let image = self.pipe.output.lock();
        if image.0 == last || image.1.is_empty() {
            return Vec::new();
        }
        let mut buf = Vec::with_capacity(8 + image.1.len());
        buf.extend_from_slice(&image.0.to_le_bytes());
        buf.extend_from_slice(&image.1);
        buf
    }
    pub fn configure(
        &self,
        desk: &Arc<Desk>,
        cfg: Options,
        preview: bool,
        show: Option<bool>,
        recenter: bool,
    ) -> Result<()> {
        ensure!(
            crate::flags::on(crate::flags::Flag::SteamVr),
            "The headset display is off in this build"
        );
        ensure!(cfg.valid(), "Choose a valid headset size and position");
        let mut task = self.task.lock();
        let mut req = self.pipe.request.lock();
        ensure!(!req.stop, "Closing the display");
        let show = show.unwrap_or(req.show);
        // Dragging can produce far more updates than the display needs.
        // Apply the latest position on the next frame at the usual cadence.
        let wake = req.preview != preview || req.show != show || recenter;
        let mut status = self.pipe.status.lock();
        if req.show != show {
            status.error.clear();
            status.checking = show;
            status.requested = show;
        }
        if !show {
            status.active = false
        }
        status.simulated = !desk.qa.is_empty();
        drop(status);
        req.preview = preview;
        req.show = show;
        req.cfg = cfg;
        if recenter {
            req.center += 1
        }
        if task.as_ref().is_some_and(JoinHandle::is_finished) {
            *task = None;
        }
        if task.is_none() && (preview || show) {
            let pipe = self.pipe.clone();
            let weak = Arc::downgrade(desk);
            let path = desk.app_dir.clone();
            let lab = !desk.qa.is_empty();
            *task = Some(
                thread::Builder::new()
                    .name("headset-display".into())
                    .spawn(move || {
                        if let Err(e) = worker(&pipe, weak, &path, lab) {
                            pipe.fail(e)
                        }
                    })?,
            );
        }
        if wake {
            self.pipe.wake.notify_one();
        }
        Ok(())
    }
    pub fn stop(&self) {
        self.pipe.request.lock().stop = true;
        self.pipe.wake.notify_all();
        if let Some(task) = self.task.lock().take() {
            let _ = task.join();
        }
    }
}
impl Shared {
    fn fail(&self, e: anyhow::Error) {
        let mut req = self.request.lock();
        req.show = false;
        let mut status = self.status.lock();
        status.active = false;
        status.requested = false;
        status.checking = false;
        status.error = format!("{e:#}");
    }
}

enum Target {
    Steam(steam::Session),
    Test,
}
fn present(
    target: &mut Option<Target>,
    root: &Path,
    lab: bool,
    bytes: &[u8],
    req: Request,
    prior: Request,
) -> Result<bool> {
    let opening = target.is_none();
    if opening {
        *target = Some(if lab {
            steam::test_frame(root, bytes)?;
            Target::Test
        } else {
            Target::Steam(steam::Session::open(root)?)
        });
    }
    let center = opening || req.center != prior.center;
    if let Some(Target::Steam(session)) = target {
        if center && !opening {
            session.recenter()?
        }
        if center || req.cfg.placement_changed(&prior.cfg) {
            session.place(req.cfg)?
        }
        session.present(bytes)?;
    }
    Ok(center)
}
fn worker(pipe: &Shared, desk: Weak<Desk>, root: &Path, lab: bool) -> Result<()> {
    let mut canvas = draw::Canvas::new()?;
    let mut panel = None;
    let mut prior = Request::default();
    let mut bytes = Vec::new();
    let mut frame_count = pipe.status.lock().frames;
    let mut fresh = true;
    let mut meters = Levels::default();
    loop {
        let start = Instant::now();
        let req = {
            let mut state = pipe.request.lock();
            if !state.show && !state.preview && !state.stop {
                drop(state);
                panel = None;
                fresh = true;
                pipe.output.lock().1 = Vec::new();
                state = pipe.request.lock();
                while !state.show && !state.preview && !state.stop {
                    pipe.wake.wait(&mut state);
                }
            }
            *state
        };
        if req.stop {
            break;
        }
        if !req.show {
            panel = None;
        }
        let Some(handle) = desk.upgrade() else { break };
        let view = handle.headset_frame();
        drop(handle);
        if let Some(mut view) = view {
            if fresh {
                meters = view.levels;
                fresh = false;
            } else {
                meters.merge(view.levels);
            }
            view.levels = meters;
            for peak in [
                &mut meters.a,
                &mut meters.b,
                &mut meters.c,
                &mut meters.d,
                &mut meters.e,
                &mut meters.f,
                &mut meters.g,
                &mut meters.h,
                &mut meters.phones,
                &mut meters.master,
            ] {
                *peak *= 0.87;
            }
            canvas.render(&view, req.cfg, &mut bytes);
            frame_count += 1;
            if req.show {
                match present(&mut panel, root, lab, &bytes, req, prior) {
                    Ok(center) => {
                        let mut status = pipe.status.lock();
                        status.active = status.requested;
                        status.checking = false;
                        status.pose_count += u64::from(center);
                    }
                    Err(e) => {
                        panel = None;
                        if !req.preview
                            && let Some(handle) = desk.upgrade()
                        {
                            handle.warn(format!("Headset display · {e:#}"));
                        }
                        pipe.fail(e)
                    }
                }
            }
            if req.preview {
                let mut output = pipe.output.lock();
                std::mem::swap(&mut output.1, &mut bytes);
                output.0 = frame_count;
            }
            pipe.status.lock().frames = frame_count;
            prior = req;
        }
        let period = if req.show { 40 } else { 66 };
        let remaining = Duration::from_millis(period).saturating_sub(start.elapsed());
        let mut next = pipe.request.lock();
        if !next.stop && !remaining.is_zero() {
            pipe.wake.wait_for(&mut next, remaining);
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn invalid_position_and_unknown_layout_do_not_reach_the_driver() {
        let cfg = Options::default();
        assert!(cfg.valid());
        for bad in [
            Options { width: 0., ..cfg },
            Options {
                distance: f32::INFINITY,
                ..cfg
            },
            Options { height: -1., ..cfg },
            Options {
                offset: -1.51,
                ..cfg
            },
            Options {
                offset: 1.51,
                ..cfg
            },
            Options {
                offset: f32::NAN,
                ..cfg
            },
            Options { pair: 7, ..cfg },
            Options { beats: 0, ..cfg },
        ] {
            assert!(!bad.valid())
        }
        for offset in [-1.5, 1.5] {
            let moved = Options { offset, ..cfg };
            assert!(moved.valid() && moved.placement_changed(&cfg));
        }
        for pair in 1..=6 {
            let view = Options { pair, ..cfg };
            assert!(
                view.rows().len() == 2 && view.rows()[0] < view.rows()[1] && view.rows()[1] < DECKS
            );
            assert!(!view.placement_changed(&cfg))
        }
    }
}
