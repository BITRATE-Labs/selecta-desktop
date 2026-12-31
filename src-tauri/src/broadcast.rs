//! Sends the master mix and the Stage picture to one or more RTMP services.
//! Picture and sound are encoded once. Each destination has its own queue,
//! connection and status, so one that drops out never holds up another.
//! A worker holds its stream key only for the lifetime of this session.
//! Keep the tap bounded and use try_send on the audio callback.
mod aac;
mod media;
mod rtmp;
mod service;
mod wire;

#[cfg(test)]
mod tests;

use anyhow::{Result, ensure};
use crossbeam_channel::Receiver;
use media::{Kind, Packet};
use parking_lot::{Condvar, Mutex};
use rtmp::Fault;
use serde::Serialize;
pub use service::{Service, Target};
use std::{
    borrow::Cow,
    collections::VecDeque,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

pub type Block = [[f32; 2]; 480];
/// Without a new picture for this long, the last one goes out again.
const STILL: Duration = Duration::from_secs(1);
pub const TAP_BLOCKS: usize = 20;

pub fn valid_fps(fps: u32) -> bool {
    matches!(fps, 15 | 20 | 24 | 25 | 30)
}

pub fn video_size(kbps: u32) -> Option<(u32, u32)> {
    match kbps {
        2500 | 3000 | 3500 => Some((1280, 720)),
        5000 => Some((1920, 1080)),
        _ => None,
    }
}

pub fn valid_key(key: &str) -> bool {
    (1..=2048).contains(&key.len())
        && key.bytes().all(|b| b.is_ascii_graphic())
        && !key.contains("://")
}

#[derive(Clone, Default, Serialize)]
pub struct Status {
    pub state: &'static str,
    pub error: Option<String>,
    /// RTMP bytes written since publishing, including sequence headers.
    pub sent: u64,
    /// Actual socket throughput over the last two seconds.
    pub kbps: u64,
    /// Negotiated AAC rate. Zero until the tap starts.
    pub audio_kbps: u32,
    pub video_in: u64,
    pub video_sent: u64,
    pub video_dropped: u64,
    /// Encoded AAC packets discarded from the network queue.
    pub audio_dropped: u64,
    /// 10 ms blocks of silence inserted while the audio tap was absent.
    pub silence: u64,
    pub retries: u64,
    pub retry_ms: u64,
    pub queue_ms: u64,
    pub live_ms: u64,
}

/// The state of the whole session is that of its best destination.
pub fn overall(all: &[Status]) -> Status {
    let rank = |s: &&Status| {
        ["live", "reconnecting", "starting"]
            .iter()
            .position(|&state| state == s.state)
            .unwrap_or(3)
    };
    all.iter().min_by_key(rank).cloned().unwrap_or_default()
}

#[derive(Clone, Copy)]
struct Size {
    width: u32,
    height: u32,
    fps: u32,
    kbps: u32,
}

#[derive(Default)]
struct Meter {
    samples: VecDeque<(Instant, u64)>,
}
impl Meter {
    fn add(&mut self, now: Instant, n: u64) {
        self.expire(now);
        if let Some((at, bytes)) = self.samples.back_mut()
            && now - *at < Duration::from_millis(50)
        {
            *bytes += n;
        } else {
            self.samples.push_back((now, n));
        }
    }
    fn expire(&mut self, now: Instant) {
        while self
            .samples
            .front()
            .is_some_and(|(at, _)| now - *at >= Duration::from_secs(2))
        {
            self.samples.pop_front();
        }
    }
    fn kbps(&mut self, now: Instant) -> u64 {
        self.expire(now);
        self.samples.iter().map(|(_, n)| n).sum::<u64>() * 8 / 2000
    }
}
/// A keyframe with its decoder setup.
type Still = (Arc<[u8]>, Arc<Vec<u8>>);
#[derive(Default)]
struct State {
    name: &'static str,
    cancelled: bool,
    cancel_io: Option<Arc<AtomicBool>>,
    clock: media::Clock,
    queue: media::Queue,
    config: Option<Arc<[u8]>>,
    /// The last keyframe, and when a picture came.
    still: Option<Still>,
    drawn: Option<Instant>,
    held: bool,
    status: Status,
    started: Option<Instant>,
    retry: Option<Instant>,
    meter: Meter,
}
impl State {
    /// Every change is one line in the log. Never an address or a key.
    fn turn(&mut self, to: &'static str, why: &str) {
        if self.status.state != to {
            self.status.state = to;
            selecta_room::logs::line(&format!("stream: {} {to}{why}", self.name));
        }
    }
    fn hold(&mut self, held: bool) {
        if self.held != held {
            self.held = held;
            let what = if held {
                "stopped, sending the last one"
            } else {
                "back"
            };
            selecta_room::logs::line(&format!("stream: {} picture {what}", self.name));
        }
    }
    fn push(&mut self, packet: Packet) {
        self.queue.push(packet, &mut self.status);
    }
    fn snapshot(&mut self, now: Instant) -> Status {
        let mut snapshot = self.status.clone();
        snapshot.kbps = self.meter.kbps(now);
        snapshot.queue_ms = self.queue.duration();
        snapshot.retry_ms = self
            .retry
            .map_or(0, |at| at.saturating_duration_since(now).as_millis() as u64);
        if let Some(at) = self.started {
            snapshot.live_ms = (now - at).as_millis() as u64;
        }
        snapshot
    }
}

#[derive(Default)]
struct Shared {
    inner: Mutex<State>,
    wake: Condvar,
}
impl Shared {
    fn cancelled(&self) -> bool {
        self.inner.lock().cancelled
    }
    fn register(&self) -> rtmp::Result<Arc<AtomicBool>> {
        let mut state = self.inner.lock();
        if state.cancelled {
            return Err(Fault::Closed);
        }
        let cancel = Arc::new(AtomicBool::new(false));
        state.cancel_io = Some(cancel.clone());
        Ok(cancel)
    }
    fn finish(&self, error: Option<String>) {
        let cancel = {
            let mut state = self.inner.lock();
            if state.cancelled {
                return;
            }
            state.cancelled = true;
            match &error {
                Some(why) => state.turn("failed", &format!(". {why}")),
                None => state.turn("stopped", ""),
            }
            state.status.error = error;
            state.retry = None;
            state.queue = media::Queue::default();
            state.config = None;
            state.still = None;
            if let Some(start) = state.started.take() {
                state.status.live_ms = start.elapsed().as_millis() as u64;
            }
            state.cancel_io.take()
        };
        if let Some(cancel) = cancel {
            cancel.store(true, Ordering::Release);
        }
        self.wake.notify_all();
    }
    fn video_config(&self, config: &Arc<[u8]>) -> bool {
        let mut state = self.inner.lock();
        if state.cancelled {
            return false;
        }
        state.config = Some(config.clone());
        state.queue.need_key = true;
        self.wake.notify_one();
        true
    }
    fn video(&self, now: Instant, page_ms: f64, key: bool, data: Option<&Arc<Vec<u8>>>) -> bool {
        let mut state = self.inner.lock();
        if state.cancelled {
            return false;
        }
        state.status.video_in += 1;
        let Some(data) = data.filter(|_| state.config.is_some()) else {
            state.status.video_dropped += 1;
            state.queue.need_key = true;
            return false;
        };
        if key {
            state.still = state.config.clone().map(|config| (config, data.clone()));
        }
        state.drawn = Some(now);
        state.hold(false);
        // A stall moves the clock but breaks no picture. A new page or encoder
        // sends its setup first, and that is what asks for a keyframe.
        let (ts, _) = state.clock.video(now, page_ms);
        if state.queue.open {
            let header = if key { state.config.clone() } else { None };
            state.push(Packet {
                ts,
                kind: Kind::Video(header),
                data: data.clone(),
                at: now,
            });
            self.wake.notify_one();
        } else if state.status.retries > 0 {
            state.status.video_dropped += 1;
        }
        true
    }
    /// The page can crash, hang or lose its encoder. Players stay connected
    /// on a still picture while the sound goes on.
    fn keep_picture(&self, now: Instant) {
        let mut state = self.inner.lock();
        if state.cancelled
            || !state.queue.open
            || state
                .drawn
                .is_none_or(|at| now.saturating_duration_since(at) < STILL)
        {
            return;
        }
        let Some((config, key)) = state.still.clone() else {
            return;
        };
        state.drawn = Some(now);
        state.hold(true);
        let ts = state.clock.still(now);
        state.push(Packet {
            ts,
            kind: Kind::Video(Some(config)),
            data: Arc::new(media::again(&key)),
            at: now,
        });
        // The page's next frame may refer to one that never went out.
        state.queue.need_key = true;
        self.wake.notify_one();
    }
    fn connected(&self) {
        let mut state = self.inner.lock();
        if state.cancelled {
            return;
        }
        state.queue.open = true;
        state.queue.need_key = true;
        state.status.error = None;
    }
    fn sent(&self, n: u64, video: bool) {
        let mut state = self.inner.lock();
        if state.cancelled {
            return;
        }
        let now = Instant::now();
        state.meter.add(now, n);
        state.status.sent += n;
        if video {
            state.status.video_sent += 1;
            state.turn("live", "");
            state.started.get_or_insert(now);
        }
    }
    fn next(&self) -> Option<Packet> {
        let mut state = self.inner.lock();
        if state.cancelled {
            return None;
        }
        let State { queue, status, .. } = &mut *state;
        if let Some(packet) = queue.pop(Instant::now(), status) {
            return Some(packet);
        }
        self.wake.wait_for(&mut state, Duration::from_millis(25));
        None
    }
    fn network(&self, target: &Target, size: Size) {
        let name = target.service.name();
        let mut state = self.inner.lock();
        while !state.cancelled && (state.status.audio_kbps == 0 || state.config.is_none()) {
            self.wake.wait(&mut state);
        }
        let mut failures = 0;
        while !state.cancelled {
            let sent_before = state.status.video_sent;
            drop(state);
            let result = rtmp::publish(self, target, size);
            state = self.inner.lock();
            // After a drop, a service can refuse until it has let go of the
            // old connection. Only a key that never worked is final.
            if result == Err(Fault::Refused) && state.status.video_sent == 0 {
                drop(state);
                self.finish(Some(format!(
                    "{name} refused the stream. Check the stream key."
                )));
                return;
            }
            state.cancel_io = None;
            if state.cancelled {
                break;
            }
            state.turn("reconnecting", &format!(" after {result:?}"));
            let State { queue, status, .. } = &mut *state;
            queue.open = false;
            queue.reset(status);
            if status.video_sent > sent_before {
                failures = 0;
            }
            status.retries += 1;
            // Some services hang up on a wrong key without a reply. Once
            // the key has worked, a drop is only a drop.
            status.error = Some(
                if result == Err(Fault::Unanswered) && status.video_sent == 0 {
                    format!("{name} closed the connection. Check the stream key.")
                } else {
                    format!("Could not send to {name}. Trying again.")
                },
            );
            let deadline = Instant::now() + backoff(failures);
            failures += 1;
            state.retry = Some(deadline);
            while !state.cancelled && Instant::now() < deadline {
                self.wake.wait_until(&mut state, deadline);
            }
            state.retry = None;
        }
    }
}

fn backoff(failures: usize) -> Duration {
    Duration::from_secs([1, 2, 5][failures.min(2)])
}

/// One session. Stop and Drop only signal the workers, never wait for DNS,
/// a remote peer or the audio encoder on the calling thread.
pub struct Broadcast {
    outputs: Vec<Arc<Shared>>,
}
impl Drop for Broadcast {
    fn drop(&mut self) {
        self.stop();
    }
}
impl Broadcast {
    pub fn start(
        targets: Vec<Target>,
        audio: Receiver<Block>,
        width: u32,
        height: u32,
        fps: u32,
        kbps: u32,
    ) -> Result<Self> {
        ensure!(
            !targets.is_empty() && targets.iter().all(|t| valid_key(&t.key)),
            "Enter a stream key."
        );
        ensure!(
            audio.capacity().is_some_and(|n| n > 0 && n <= 200),
            "Use a bounded master tap."
        );
        ensure!(
            video_size(kbps) == Some((width, height)) && valid_fps(fps),
            "Choose a supported stream format."
        );
        let size = Size {
            width,
            height,
            fps,
            kbps,
        };
        let stream = Self {
            outputs: targets.iter().map(|_| Arc::default()).collect(),
        };
        for (shared, target) in stream.outputs.iter().zip(&targets) {
            let mut state = shared.inner.lock();
            state.name = target.service.name();
            state.turn("starting", "");
        }
        let sound = stream.outputs.clone();
        thread::Builder::new().name("broadcast-audio".into()).spawn(move || {
            if media::encode(&sound, audio).is_err() {
                for shared in sound {
                    shared.finish(Some("Could not encode audio. Check the Windows Media Feature Pack or send with OBS.".into()));
                }
            }
        })?;
        for (net, target) in stream.outputs.iter().cloned().zip(targets) {
            thread::Builder::new()
                .name("broadcast-send".into())
                .spawn(move || net.network(&target, size))?;
        }
        Ok(stream)
    }
    /// The AVCDecoderConfigurationRecord (WebCodecs decoderConfig.description).
    pub fn video_config(&self, data: &[u8]) -> bool {
        if !media::valid_config(data) {
            return false;
        }
        let config: Arc<[u8]> = Arc::from(data);
        self.each(|shared| shared.video_config(&config))
    }
    /// Capture time on the page's clock, in milliseconds. A valid frame may
    /// still be discarded while offline or waiting for the next keyframe.
    pub fn video<'a>(&self, page_ms: f64, key: bool, data: impl Into<Cow<'a, [u8]>>) -> bool {
        let data = Arc::new(data.into().into_owned());
        let valid = (0. ..=1e12).contains(&page_ms) && media::valid_frame(&data, key);
        let now = Instant::now();
        self.each(|shared| shared.video(now, page_ms, key, valid.then_some(&data)))
    }
    /// Reach every destination. True if any of them still takes part.
    fn each(&self, mut act: impl FnMut(&Shared) -> bool) -> bool {
        self.outputs.iter().fold(false, |any, s| act(s) | any)
    }
    pub fn need_keyframe(&self) -> bool {
        self.outputs.iter().any(|shared| {
            let state = shared.inner.lock();
            state.queue.open && state.queue.need_key
        })
    }
    /// One status for each destination, in the order they were given.
    pub fn status(&self) -> Vec<Status> {
        let now = Instant::now();
        self.outputs
            .iter()
            .map(|shared| shared.inner.lock().snapshot(now))
            .collect()
    }
    pub fn stop(&self) {
        for shared in &self.outputs {
            shared.finish(None);
        }
    }
}
