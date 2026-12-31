//! The engine hands off 10 ms blocks with try_send. No compression or
//! socket ever runs on the engine thread.
use super::{Block, Shared, Status, aac};
use crossbeam_channel::Receiver;
use std::{
    collections::VecDeque,
    sync::Arc,
    time::{Duration, Instant},
};

const TICK: Duration = Duration::from_millis(10);
// One full tap of scheduling slack. A 4096-frame driver callback at 48 kHz
// delivers eight or nine consecutive blocks together, about every 85 ms.
const TAP_GRACE: Duration = TICK.saturating_mul(super::TAP_BLOCKS as u32);
const MAX_SILENT_BLOCKS: usize = 10;
const MAX_MS: u64 = 2_000;
const MAX_BYTES: usize = 8 * 1024 * 1024;
const MAX_PACKETS: usize = 200;

#[derive(Default)]
pub(super) struct Clock {
    frames: u64,
    at: Option<Instant>,
    before_burst: Option<(Instant, u64)>,
    last: Option<(f64, u64)>,
    offset: f64,
}
impl Clock {
    pub fn audio(&mut self, now: Instant) {
        if let Some(at) = self.at
            && now - at >= TICK
        {
            self.before_burst = (now - at < TAP_GRACE).then_some((at, self.frames));
        }
        self.frames += 480;
        self.at = Some(now);
    }
    fn stream_ms(&self, now: Instant) -> f64 {
        let Some(at) = self.at else { return 0. };
        let project = |at: Instant, frames: u64| {
            frames as f64 / 48. + (now - at).min(TAP_GRACE).as_secs_f64() * 1000.
        };
        let current = project(at, self.frames);
        // AAC takes a large callback one block at a time. For the first
        // tick, don't let a partial batch move the audio clock backwards.
        if now - at < TICK
            && let Some((before, frames)) = self.before_burst
        {
            return current.max(project(before, frames));
        }
        current
    }
    // Use the encoder's capture interval to smooth delivery jitter. The tap
    // remains authoritative. A new page, or a jump on its clock, gets a fresh
    // anchor right away, without leaving a future timestamp in the queue.
    pub fn video(&mut self, now: Instant, page_ms: f64) -> (u64, bool) {
        let stream = self.stream_ms(now);
        let error = stream - page_ms - self.offset;
        let reset = self
            .last
            .is_none_or(|(page, _)| page_ms < page || error.abs() > 100.);
        if reset {
            self.offset = stream - page_ms;
        } else {
            // Follow oscillator drift without turning delivery jitter into
            // a different frame rate. At 30 fps this slews by at most
            // 1.2 ms per second.
            self.offset += error.clamp(-2., 2.) * 0.02;
        }
        let mut ts = (page_ms + self.offset).round() as u64;
        if let Some((_, last)) = self.last {
            ts = ts.max(last);
        }
        self.last = Some((page_ms, ts));
        (ts, reset)
    }
    /// The time of a picture that did not come from the page.
    pub fn still(&mut self, now: Instant) -> u64 {
        let ts = self.stream_ms(now).round() as u64;
        let Some((_, last)) = &mut self.last else {
            return ts;
        };
        *last = ts.max(*last);
        *last
    }
}

/// A keyframe that is sent again. Its delimiter tells a decoder that this is
/// the next picture and not another part of the same one.
pub(super) fn again(key: &[u8]) -> Vec<u8> {
    const DELIMITER: &[u8] = &[0, 0, 0, 2, 9, 0x10];
    if key.get(4).is_some_and(|nal| nal & 31 == 9) {
        return key.to_vec();
    }
    [DELIMITER, key].concat()
}

pub(super) struct Packet {
    pub ts: u64,
    // One copy, however many destinations it waits for.
    pub data: Arc<Vec<u8>>,
    pub kind: Kind,
    pub at: Instant,
}
pub(super) enum Kind {
    Audio,
    // Only a keyframe carries the decoder setup. It must match this frame,
    // even if the page replaces the encoder while data waits for the network.
    Video(Option<Arc<[u8]>>),
}

#[derive(Default)]
pub(super) struct Queue {
    packets: VecDeque<Packet>,
    bytes: usize,
    pub need_key: bool,
    pub open: bool,
}
impl Queue {
    pub fn duration(&self) -> u64 {
        self.packets
            .front()
            .map_or(0, |p| self.packets.back().unwrap().ts - p.ts)
    }
    pub fn reset(&mut self, status: &mut Status) {
        for packet in self.packets.drain(..) {
            match packet.kind {
                Kind::Audio => status.audio_dropped += 1,
                Kind::Video(_) => status.video_dropped += 1,
            }
        }
        self.bytes = 0;
        self.need_key = true;
    }
    pub fn push(&mut self, packet: Packet, status: &mut Status) {
        if !self.open {
            return;
        }
        // An audio-only stall and a burst of identical video timestamps must
        // be bounded too. Never spend seconds replaying a stale backlog.
        if self.packets.len() >= MAX_PACKETS
            || self.bytes + packet.data.len() > MAX_BYTES
            || self.packets.front().is_some_and(|p| {
                packet.ts.saturating_sub(p.ts) > MAX_MS
                    || packet.at.saturating_duration_since(p.at) > Duration::from_millis(MAX_MS)
            })
        {
            self.reset(status);
        }
        if let Kind::Video(config) = &packet.kind {
            if self.need_key && config.is_none() {
                status.video_dropped += 1;
                return;
            }
            self.need_key = false;
        }
        // AAC needs another block or two to produce its first sample.
        let i = self.packets.partition_point(|p| p.ts <= packet.ts);
        self.bytes += packet.data.len();
        self.packets.insert(i, packet);
    }
    pub fn pop(&mut self, now: Instant, status: &mut Status) -> Option<Packet> {
        let first = self.packets.front()?;
        let age = now.saturating_duration_since(first.at);
        if age > Duration::from_millis(MAX_MS) {
            self.reset(status);
            return None;
        }
        // Leave just enough time for the matching sound to catch up, even
        // when video arrives first. Never hold up audio waiting for a page.
        if matches!(first.kind, Kind::Video(_))
            && age < Duration::from_millis(65)
            && !self.packets.iter().any(|p| matches!(p.kind, Kind::Audio))
        {
            return None;
        }
        let packet = self.packets.pop_front().unwrap();
        self.bytes -= packet.data.len();
        Some(packet)
    }
}

// AVCDecoderConfigurationRecord with four-byte lengths and at least one SPS
// and PPS. High-profile extensions, if present, stay intact.
pub(super) fn valid_config(config: &[u8]) -> bool {
    if !(7..=65_535).contains(&config.len()) || config[0] != 1 || config[4] & 3 != 3 {
        return false;
    }
    parameter_sets(&config[5..], 7)
        .and_then(|rest| parameter_sets(rest, 8))
        .is_some()
}

// The SPS count shares a byte with three reserved bits. The PPS count
// occupies a full byte. Leave any high-profile extension for the decoder.
fn parameter_sets(data: &[u8], nal: u8) -> Option<&[u8]> {
    let (&count, mut rest) = data.split_first()?;
    let count = if nal == 7 { count & 31 } else { count };
    if count == 0 {
        return None;
    }
    for _ in 0..count {
        let (&length, tail) = rest.split_first_chunk::<2>()?;
        let (set, remaining) = tail.split_at_checked(usize::from(u16::from_be_bytes(length)))?;
        if set.first()? & 31 != nal {
            return None;
        }
        rest = remaining;
    }
    Some(rest)
}
pub(super) fn valid_frame(mut data: &[u8], key: bool) -> bool {
    if data.is_empty() || data.len() > 2 * 1024 * 1024 {
        return false;
    }
    let mut idr = false;
    let mut slice = false;
    while !data.is_empty() {
        let Some((&n, tail)) = data.split_first_chunk::<4>() else {
            return false;
        };
        let size = u32::from_be_bytes(n) as usize;
        if size == 0 || size > tail.len() || tail[0] & 0x80 != 0 {
            return false;
        }
        match tail[0] & 31 {
            1 => slice = true,
            5 => idr = true,
            _ => (),
        }
        data = &tail[size..];
    }
    idr == key && (idr || slice)
}

struct TapClock {
    through: Instant,
    padding: bool,
}

impl TapClock {
    fn new(through: Instant) -> Self {
        Self {
            through,
            padding: false,
        }
    }

    // The grace period delays the decision to add silence, never real audio.
    // Once the tap has stopped, feed the encoder at its normal cadence.
    fn poll(&mut self, now: Instant, available: usize, disconnected: bool) -> usize {
        let elapsed = now - self.through;
        let silent = if !disconnected && !self.padding && elapsed < TAP_GRACE {
            0
        } else {
            missing(elapsed, available)
        };
        if available > 0 {
            self.through = now;
            self.padding = false;
        } else if silent > 0 {
            self.padding = true;
            // Catch up in bounded batches. After a suspension discard stale time.
            if elapsed > TAP_GRACE * 2 {
                self.through = now;
            } else {
                self.through += TICK * silent as u32;
            }
        }
        silent
    }
}

fn missing(elapsed: Duration, available: usize) -> usize {
    let ticks = elapsed.as_millis() / TICK.as_millis();
    if ticks < 4 {
        return 0;
    }
    ticks
        .saturating_sub(available as u128)
        .min(MAX_SILENT_BLOCKS as u128) as usize
}

// The tap supplies 480 frames at a time. Keep the unfinished AAC sample
// across blocks, including any silence that bridges a missing callback.
struct Audio {
    encoder: aac::Encoder,
    pcm: [[f32; 2]; aac::FRAMES],
    filled: usize,
}

impl Audio {
    fn new() -> anyhow::Result<Self> {
        Ok(Self {
            encoder: aac::Encoder::new()?,
            pcm: [[0.; 2]; aac::FRAMES],
            filled: 0,
        })
    }

    fn feed(
        &mut self,
        outputs: &[Arc<Shared>],
        now: Instant,
        block: Option<&Block>,
    ) -> anyhow::Result<()> {
        for shared in outputs {
            let mut state = shared.inner.lock();
            if state.cancelled {
                continue;
            }
            state.clock.audio(now);
            state.status.audio_kbps = self.encoder.kbps;
            if block.is_none() {
                state.status.silence += 1;
            }
            shared.wake.notify_one();
        }
        let mut samples = &block.unwrap_or(&[[0.; 2]; 480])[..];
        while !samples.is_empty() {
            let n = samples.len().min(self.pcm.len() - self.filled);
            self.pcm[self.filled..self.filled + n].copy_from_slice(&samples[..n]);
            self.filled += n;
            samples = &samples[n..];
            if self.filled == self.pcm.len() {
                self.encoder.encode(&self.pcm, |frame, data| {
                    let data = Arc::new(data);
                    for shared in outputs {
                        shared.inner.lock().push(Packet {
                            ts: frame / 48,
                            data: data.clone(),
                            kind: Kind::Audio,
                            at: Instant::now(),
                        });
                        shared.wake.notify_one();
                    }
                })?;
                self.filled = 0;
            }
        }
        Ok(())
    }
}

pub(super) fn encode(outputs: &[Arc<Shared>], rx: Receiver<Block>) -> anyhow::Result<()> {
    let mut audio = Audio::new()?;
    let mut clock = TapClock::new(Instant::now());
    let mut disconnected = false;
    while outputs.iter().any(|s| !s.cancelled()) {
        let block = if disconnected {
            std::thread::sleep(TICK);
            None
        } else {
            match rx.recv_timeout(TICK) {
                Ok(block) => Some(block),
                Err(crossbeam_channel::RecvTimeoutError::Timeout) => None,
                Err(crossbeam_channel::RecvTimeoutError::Disconnected) => {
                    disconnected = true;
                    continue;
                }
            }
        };
        let now = Instant::now();
        // Blocks already in the tap count too. A delayed worker must not
        // insert silence for the real audio it is about to receive.
        let available = rx.len() + usize::from(block.is_some());
        for _ in 0..clock.poll(now, available, disconnected) {
            audio.feed(outputs, now, None)?;
        }
        if let Some(block) = &block {
            audio.feed(outputs, now, Some(block))?;
        }
        for shared in outputs {
            shared.keep_picture(now);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn video_during_a_batched_callback_does_not_request_a_new_keyframe() {
        let start = Instant::now();
        for size in [6144, 8192] {
            let mut clock = Clock::default();
            let period = Duration::from_secs_f64(f64::from(size) / 48_000.);
            let ms = period.as_secs_f64() * 1000.;
            for _ in 0..size / 480 {
                clock.audio(start);
            }
            let (first, _) = clock.video(start, 0.);
            let next = start + period;
            assert!(!clock.video(next - Duration::from_millis(33), ms - 33.).1);
            // A video message lands while AAC has taken just the first
            // 10 ms block of the next callback. Capture is still continuous.
            clock.audio(next);
            let (during, reset) = clock.video(next, ms);
            assert!(!reset, "partial callback of {size} frames");
            assert_eq!(during, first + ms.round() as u64);
            let blocks = size * 2 / 480 - size / 480;
            for _ in 1..blocks {
                clock.audio(next);
            }
            let (after, reset) = clock.video(next + Duration::from_millis(33), ms + 33.);
            assert!(!reset);
            assert!(after.abs_diff(during + 33) <= 1);
        }
    }

    #[test]
    fn a_stale_callback_cannot_advance_video_when_audio_resumes() {
        let mut clock = Clock::default();
        let start = Instant::now();
        clock.audio(start);
        let resume = start + Duration::from_secs(2);
        clock.audio(resume);
        assert_eq!(clock.video(resume, 0.), (20, true));
    }

    #[test]
    fn every_stream_cadence_tracks_the_same_48_khz_clock() {
        let start = Instant::now();
        for fps in [15, 20, 24, 25, 30] {
            let mut clock = Clock::default();
            let mut tick = 0;
            let mut last = 0;
            for frame in 0..=fps * 60 {
                let ms = 10. + f64::from(frame) * 1000. / f64::from(fps);
                while f64::from(tick + 1) * 10. <= ms {
                    tick += 1;
                    clock.audio(start + TICK * tick);
                }
                let now = start + Duration::from_secs_f64(ms / 1000.);
                let (ts, reset) = clock.video(now, ms + 75.);
                assert_eq!(reset, frame == 0);
                assert!(ts > last && ts.abs_diff(ms.round() as u64) <= 1);
                last = ts;
            }
            assert_eq!(last, 60_010);
        }
    }

    #[test]
    fn capture_time_tracks_audio_for_an_hour_and_reanchors_after_a_page_reset() {
        let mut clock = Clock::default();
        let start = Instant::now();
        let mut last = 0;
        for tick in 1..=360_000 {
            let ms = tick * 10;
            let now = start + Duration::from_millis(ms);
            clock.audio(now);
            if tick % 3 != 0 {
                continue;
            }
            let (ts, reset) = clock.video(now, ms as f64 * 1.0001 + 75.);
            assert_eq!(reset, last == 0);
            assert!(ts > last && ts.abs_diff(ms) <= 1);
            last = ts;
        }
        for page in [0., 9_999_999., 20.] {
            let now = start + Duration::from_millis(last + 10);
            clock.audio(now);
            let (ts, reset) = clock.video(now, page);
            assert!(reset);
            assert_eq!(ts, last + 10);
            last = ts;
        }
    }
    #[test]
    fn missing_tap_is_padded_but_a_delayed_callback_never_creates_a_backlog() {
        assert_eq!(missing(Duration::from_millis(20), 0), 0);
        assert_eq!(missing(Duration::from_millis(50), 0), 5);
        assert_eq!(missing(Duration::from_millis(50), 1), 4);
        assert_eq!(missing(Duration::from_millis(50), 5), 0);
        assert_eq!(missing(Duration::from_secs(300), 0), 10);
    }
    #[test]
    fn batched_audio_gets_one_tap_of_grace_and_stopped_audio_keeps_time() {
        let start = Instant::now();
        let at = |tick| start + TICK * tick;
        let mut clock = TapClock::new(start);
        for tick in 1..18 {
            assert_eq!(clock.poll(at(tick), 0, false), 0);
        }
        // A burst may wake the reader before its second block is queued.
        assert_eq!(clock.poll(at(18), 1, false), 0);
        assert_eq!(clock.poll(at(18), 17, false), 0);
        assert_eq!(clock.poll(at(37), 0, false), 0);
        assert_eq!(clock.poll(at(38), 0, false), 10);
        assert_eq!(clock.poll(at(39), 0, false), 10);
        assert_eq!(clock.poll(at(42), 0, false), 4);
        assert_eq!(clock.poll(at(43), 1, false), 0);
        assert_eq!(clock.poll(at(51), 0, false), 0);
        assert_eq!(clock.poll(at(51), 0, true), 8);
        assert_eq!(clock.poll(at(30_000), 0, true), 10);
        assert_eq!(clock.poll(at(30_001), 0, true), 0);
    }

    #[test]
    fn tap_gaps_keep_partial_samples_and_the_audio_clock_in_step() {
        let shared = Arc::new(Shared::default());
        shared.inner.lock().queue.open = true;
        let outputs = [shared.clone()];
        let mut audio = Audio::new().unwrap();
        let start = Instant::now();
        let signal = [[0.25, -0.25]; 480];
        // 32 tap blocks fill exactly 15 AAC samples. A gap crosses both
        // sides of a sample boundary, then the tap resumes.
        for tick in 0..32 {
            let block = (!(5..8).contains(&tick)).then_some(&signal);
            audio.feed(&outputs, start + TICK * tick, block).unwrap();
            assert_eq!(audio.filled, (tick as usize + 1) * 480 % aac::FRAMES);
        }
        let mut state = shared.inner.lock();
        assert_eq!(state.status.audio_kbps, audio.encoder.kbps);
        assert_eq!(state.status.silence, 3);
        assert_eq!(state.clock.frames, 32 * 480);
        assert_eq!(state.clock.video(start + TICK * 31, 1.), (320, true));
        assert!(state.queue.packets.len() >= 11);
        for (index, packet) in state.queue.packets.iter().enumerate() {
            assert!(matches!(packet.kind, Kind::Audio));
            assert_eq!(packet.ts, (index * aac::FRAMES / 48) as u64);
        }
    }
    fn packet(ts: u64, at: Instant, kind: Kind) -> Packet {
        Packet {
            ts,
            at,
            kind,
            data: Arc::new(vec![0; 256]),
        }
    }
    #[test]
    fn interleave_by_timestamp_without_waiting_on_stalled_video() {
        let mut q = Queue {
            open: true,
            ..Queue::default()
        };
        let mut status = Status::default();
        let now = Instant::now();
        q.push(packet(80, now, Kind::Video(None)), &mut status);
        assert!(q.pop(now, &mut status).is_none());
        q.push(packet(60, now, Kind::Audio), &mut status);
        q.push(packet(81, now, Kind::Audio), &mut status);
        for ts in [60, 80, 81] {
            assert_eq!(q.pop(now, &mut status).unwrap().ts, ts);
        }
    }
    #[test]
    fn stalled_network_bounds_audio_video_and_identical_timestamps() {
        let mut q = Queue {
            open: true,
            ..Queue::default()
        };
        let mut status = Status::default();
        let now = Instant::now();
        for n in 0..5000 {
            q.push(packet(n * 21, now, Kind::Audio), &mut status);
            assert!(q.duration() <= 2000);
        }
        assert!(status.audio_dropped > 4800 && q.need_key);
        q.push(packet(105_000, now, Kind::Video(None)), &mut status);
        assert_eq!(status.video_dropped, 1);
        for _ in 0..500 {
            q.push(
                packet(105_000, now, Kind::Video(Some(Arc::from([0])))),
                &mut status,
            );
            assert!(q.packets.len() <= MAX_PACKETS && q.bytes <= MAX_BYTES);
        }
        assert!(status.video_dropped > 300);
        assert!(q.pop(now + Duration::from_secs(3), &mut status).is_none());
        assert!(q.packets.is_empty() && q.need_key);
        let mut huge = packet(105_001, now, Kind::Video(Some(Arc::from([0]))));
        huge.data = Arc::new(vec![0; MAX_BYTES]);
        q.push(huge, &mut status);
        q.push(packet(105_002, now, Kind::Audio), &mut status);
        assert_eq!(q.bytes, 256);
        assert!(q.need_key);
    }
}
