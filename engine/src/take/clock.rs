//! Ordered control messages place a lower bound on the next possible move.
//! Never let the audio thread run beyond it. When the link stalls, all deck
//! clocks hold together. No network work or allocation in the callback.
use super::*;

// Both the room clock and the device renderer use these 48 kHz intervals.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
pub enum Playout {
    #[default]
    Standard,
    Short,
    Extra,
    Internet,
}
impl Playout {
    pub const fn frames(self) -> u64 {
        match self {
            Self::Standard => 960,
            Self::Short => 576,
            Self::Extra => 1920,
            // Twelve 8 ms intervals. Even after transit this covers a
            // six-interval arrival gap and an extra device callback.
            Self::Internet => 4608,
        }
    }
    /// A timing report has already spent roughly half a round trip on
    /// the network. Hold it for the remaining part of the common delay.
    /// Keep at least 56 ms of confirmed sound for path jitter.
    pub fn transit(self, round_trip_ms: u64) -> u64 {
        if self == Self::Internet {
            round_trip_ms.min(80) * 24
        } else {
            0
        }
    }
    pub const fn pulse(self) -> u64 {
        match self {
            Self::Standard | Self::Extra => 192,
            Self::Short => 96,
            Self::Internet => 384,
        }
    }
}

/// First interruptions since connecting. Kept in fixed storage by the callback.
#[derive(Default, Debug, Clone, Copy, Serialize, Deserialize)]
pub struct ClockWait {
    pub frame: u64,
    pub through: u64,
    pub frames: u64,
    pub deck_mask: u8,
    pub recording: bool,
    /// First confirmation following this gap, in the sender's frame units.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_through: Option<u64>,
    /// Wall time between consuming the two confirmations on this client.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pulse_interval_us: Option<u64>,
}
#[derive(Default, Debug)]
pub struct RoomClock {
    pub through: u64,
    pub target: u64,
    /// How far the device may play past `through`. The room thread allows it
    /// while it has a sure mix to go back to (`stage::ahead`).
    pub free: u64,
    pub held: u64,
    pub gaps: u64,
    pub during_play: u64,
    /// Confirmed mixer frames processed after the device already emitted
    /// silence. These count as an interruption even when the WAV is intact.
    pub recovered: u64,
    pub waits: [ClockWait; 16],
    pub running: bool,
    primed: bool,
    short: bool,
    smoothed: f64,
    speed: f64,
    catching: bool,
}
impl RoomClock {
    /// How late playing music may be before a part of it is left out.
    pub const LATE: u64 = 14_400;
    /// True only while the last output callback was waiting for confirmation.
    pub fn waiting_for_timing(&self) -> bool {
        self.running && self.short
    }
    pub fn waiting() -> Self {
        Self {
            speed: 1.,
            ..Self::default()
        }
    }
    pub fn start(&mut self, through: u64, target: u64) {
        self.through = through;
        self.target = target;
        self.speed = 1.;
        self.primed = false;
        self.short = false;
        self.catching = false;
        self.running = true;
        self.smoothed = target as f64;
    }
    /// Compare the leader's scheduling interval with local delivery. This
    /// runs on the control thread, outside the device callback. Never fill
    /// the following interval a second time while the callback is waiting.
    pub fn confirm(&mut self, through: u64, elapsed: std::time::Duration) {
        if self.short
            && let Some(wait) = self.waits.get_mut(self.gaps as usize - 1)
            && wait.through == self.through
            && wait.frames != 0
            && wait.next_through.is_none()
            && through > wait.through
        {
            wait.next_through = Some(through);
            wait.pulse_interval_us = Some(elapsed.as_micros().min(u64::MAX as u128) as u64);
        }
        self.through = through;
    }
    pub(super) fn can_render(&mut self, frame: u64, n: usize) -> bool {
        let ahead = self.through.saturating_sub(frame);
        if !self.running {
            return false;
        }
        if !self.primed {
            if ahead < self.target {
                return false;
            }
            self.primed = true;
        }
        if self.through + self.free < frame + n as u64 || self.catching {
            self.held += n as u64;
            self.gaps += u64::from(!self.short);
            self.short = true;
            return false;
        }
        self.short = false;
        // Only the device sample-rate converter follows quartz drift.
        // The mixer and every recorder keep exactly the same 48 kHz frames.
        // A device running fast can drain a 12 ms buffer before a 3 ms
        // deadband responds. Follow sustained drift sooner in short mode.
        let (average_s, deadband, settle_s) = if self.target == Playout::Short.frames() {
            (0.4, 48., 2.5)
        } else if self.target >= Playout::Extra.frames() {
            // A 20 ms device period observes every fifth 4 ms report.
            // Average for longer to keep the quantized arrival phase out of
            // the rate estimate. The larger reserve allows a slower response.
            (3., 72., 12.)
        } else {
            (0.8, 144., 5.)
        };
        self.smoothed += (ahead as f64 - self.smoothed) * (n as f64 / (HZ * average_s)).min(1.);
        let diff = self.smoothed - self.target as f64;
        let outside = diff.signum() * (diff.abs() - deadband).max(0.);
        self.speed = 1. + (outside / (HZ * settle_s)).clamp(-0.003, 0.003);
        true
    }
    pub(super) fn note_wait(&mut self, mix: &Mixer, n: usize, recording: bool) {
        if !self.running || !self.primed || !self.short {
            return;
        }
        let mask = mix
            .board
            .decks
            .iter()
            .enumerate()
            .fold(0, |m, (i, d)| m | (u8::from(d.sounding()) << i));
        if mask != 0 {
            self.during_play += n as u64
        }
        if let Some(wait) = self.waits.get_mut(self.gaps as usize - 1) {
            if wait.frames == 0 {
                *wait = ClockWait {
                    frame: mix.frame,
                    through: self.through,
                    deck_mask: mask,
                    recording,
                    ..ClockWait::default()
                }
            }
            wait.frames += n as u64;
        }
    }
    pub fn ratio(&self) -> f64 {
        self.speed
    }
    /// Frames to mix now, unheard, to return to the usual reserve. A short
    /// backlog is left to the device rate. A longer one is confirmed sound
    /// the device had no time for: the link or the device stalled, or the
    /// link was slow while this mix started. Music that plays online may be
    /// up to 300 ms late. It goes on where it was, and the device rate brings
    /// it back within two minutes. A jump would be heard by everyone.
    fn recovery_chunk(&mut self, frame: u64, playing: bool) -> usize {
        let ahead = self.through.saturating_sub(frame);
        let extra = ahead.saturating_sub(self.target);
        let late = if playing && self.target > Playout::Extra.frames() {
            Self::LATE
        } else {
            2_880
        };
        self.catching =
            self.running && extra > 0 && (self.catching || ahead >= 4_800.max(self.target + late));
        if !self.catching {
            return 0;
        }
        let frames = extra.min(240);
        self.catching = extra > frames;
        self.recovered += frames;
        self.smoothed = self.target as f64;
        self.speed = 1.;
        frames as usize
    }
}

impl Live {
    /// Room control thread only. Render the already ordered interval once,
    /// including controls, DSP and recording. A late block must never be sent
    /// to the device a second time. The caller releases the lock between chunks.
    pub fn recover_confirmed_chunk(&mut self) -> usize {
        let playing = self.mix.board.decks.iter().any(Deck::sounding);
        let Some(clock) = self.clock.as_mut() else {
            return 0;
        };
        let n = clock.recovery_chunk(self.mix.frame, playing);
        if n != 0 {
            if let Some(recorder) = &mut self.recorder {
                recorder.note_recovery(n);
            }
            // Nobody hears this. Keep it from what plays in real time: the
            // software output already had the silence.
            let clock = self.clock.take();
            let local = (
                self.master_send.take(),
                self.stream_send.take(),
                self.audition.take(),
                std::mem::take(&mut self.clip),
            );
            self.render(&mut [Output::default(); 240][..n]);
            (self.master_send, self.stream_send, self.audition, self.clip) = local;
            self.clock = clock;
            self.ramp = Ramp::from(self.ramp.last);
        }
        n
    }
    /// Room control thread only. Replace a late join's settled mix with the
    /// room's exact one, at the same frame. What the device plays and the WAV
    /// fade over in 5 ms. Returns the replaced mix, to drop once the device
    /// has the lock again.
    pub fn become_exact(&mut self, exact: Mixer) -> Result<Mixer> {
        let old = self.mix.become_exact(exact)?;
        self.exact = Some(self.mix.frame);
        Ok(self.fade_from(old))
    }
    /// Room control thread only. Moves that came late are in `next`, which has
    /// mixed them where they belong, up to this same frame. A recording has
    /// them from here on, as they were heard.
    pub fn correct(&mut self, next: Mixer, late: impl Iterator<Item = Event>) -> Result<Mixer> {
        ensure!(
            next.frame == self.mix.frame,
            "The two mixes are at different frames"
        );
        let old = self.mix.take_over(next);
        if let Some(r) = &mut self.recorder {
            let (at, board) = (self.mix.frame, self.mix.heard_board());
            late.for_each(|e| r.event(Event { at, board, ..e }));
        }
        Ok(self.fade_from(old))
    }
    /// A piece of the room's voice this mix is already past.
    pub fn note_voice(&mut self, s: &Spoken) {
        if let Some(r) = &mut self.recorder {
            r.voice(s);
        }
    }
    fn fade_from(&mut self, mut old: Mixer) -> Mixer {
        let mut tail = Box::new([Output::default(); Ramp::FRAMES as usize]);
        let mut at = 0;
        while at < tail.len() {
            let n = old.slice_len(tail.len() - at);
            old.render(&mut tail[at..at + n]);
            at += n;
        }
        self.over = Over {
            tail: Some(tail),
            left: Ramp::FRAMES,
        };
        old
    }
}

/// How the mix that was replaced went on, faded out over the new one.
#[derive(Default)]
pub(super) struct Over {
    /// Kept afterwards: the callback never frees memory.
    tail: Option<Box<[Output; Ramp::FRAMES as usize]>>,
    left: u16,
}
impl Over {
    pub(super) fn apply(&mut self, out: &mut [Output]) {
        let Some(tail) = &self.tail else { return };
        for x in out.iter_mut().take(usize::from(self.left)) {
            let old = &tail[usize::from(Ramp::FRAMES - self.left)];
            self.left -= 1;
            x.blend(old, f32::from(self.left) / f32::from(Ramp::FRAMES));
        }
    }
}

/// Joins the sound on both sides of a stall in 5 ms, without a click.
#[derive(Default)]
pub(super) struct Ramp {
    last: Output,
    from: Output,
    left: u16,
    silent: bool,
}
impl Ramp {
    const FRAMES: u16 = 240;
    fn from(last: Output) -> Self {
        Self {
            last,
            from: last,
            left: Self::FRAMES,
            silent: false,
        }
    }
    /// `silent`: the device got no sound because the clock held it.
    pub(super) fn apply(&mut self, out: &mut [Output], silent: bool) {
        if silent != self.silent {
            self.silent = silent;
            self.from = self.last;
            self.left = Self::FRAMES;
        }
        for x in out.iter_mut().take(usize::from(self.left)) {
            self.left -= 1;
            x.blend(&self.from, f32::from(self.left) / f32::from(Self::FRAMES));
        }
        if let Some(x) = out.last() {
            self.last = *x;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    /// The exact mix can take over while the device plays, while the clock
    /// holds it, or just before a stretch nobody hears.
    #[test]
    fn a_recording_does_not_click_when_the_exact_mix_takes_over() {
        for case in 0..3 {
            let name = format!("selecta-exact-{case}-{}", std::process::id());
            let root = std::env::temp_dir().join(name);
            let audio = (0..48_000)
                .map(|i| [(i as f32 * 60. * std::f32::consts::TAU / 48_000.).sin() * 0.5; 2])
                .collect();
            let clip = Arc::new(Clip::new(Id([1; 32]), audio));
            // Half a cycle of 60 Hz apart, the worst place to cut.
            let mix = |pos: f64| {
                let mut m = Mixer::default();
                m.board.output.rider = false;
                m.board.decks[0] = Deck {
                    id: clip.id,
                    length: clip.data.len(),
                    fader: 1.,
                    rev: 1,
                    playing: true,
                    pos,
                    ..Default::default()
                };
                m.clips[0] = Some(clip.clone());
                m
            };
            let (settled, mut exact) = (mix(1_000.), mix(1_400.));
            let rec = Recorder::start(root.clone(), false, true, Actor::Dj(2), &settled).unwrap();
            let mut l = Live {
                mix: settled,
                recorder: Some(rec),
                clock: Some(RoomClock::waiting()),
                ..Default::default()
            };
            l.clock.as_mut().unwrap().start(2_440, 480);
            let mut buf = [Output::default(); 96];
            for _ in 0..25 {
                l.render(&mut buf);
                exact.render(&mut buf);
            }
            if case == 1 {
                l.render(&mut buf);
                assert_eq!(l.clock.as_ref().unwrap().gaps, 1);
            }
            drop(l.become_exact(exact).unwrap());
            l.clock.as_mut().unwrap().through = 20_000;
            if case == 2 {
                while l.recover_confirmed_chunk() > 0 {}
            }
            while l.mix.frame < 9_600 {
                l.render(&mut buf);
            }
            assert_eq!(
                l.recorder.take().unwrap().close().unwrap().frames,
                l.mix.frame
            );
            let mut wav = hound::WavReader::open(root.join("master.wav")).unwrap();
            let wav: Vec<f32> = wav
                .samples::<f32>()
                .step_by(2)
                .map(Result::unwrap)
                .collect();
            std::fs::remove_dir_all(&root).unwrap();
            let step = |w: &[f32]| w.windows(2).fold(0f32, |s, x| s.max((x[1] - x[0]).abs()));
            assert!(wav.iter().any(|x| x.abs() > 0.1));
            let (near, usual) = (step(&wav[2_300..2_800]), step(&wav[4_000..]));
            assert!(near < usual * 3., "case {case}: {near} against {usual}");
        }
    }
    #[test]
    fn online_reserve_accounts_for_the_path_without_losing_beat_order() {
        let mode = Playout::Internet;
        for rtt in [0u64, 16, 38, 55, 73, 80, 165, u64::MAX] {
            let flight = mode.transit(rtt);
            let reserve = mode.frames() - flight;
            assert!(reserve >= Playout::Extra.frames());
            let mut c = RoomClock::waiting();
            c.start(0, reserve);
            let mut frame = 0;
            let mut first = None;
            for at in (0..48000u64).step_by(48) {
                let through = at.saturating_sub(flight) / mode.pulse() * mode.pulse();
                c.confirm(through, std::time::Duration::from_millis(1));
                if c.can_render(frame, 48) {
                    frame += 48;
                    first.get_or_insert(at);
                    assert!(frame <= through);
                }
            }
            assert!(first.unwrap().abs_diff(mode.frames()) <= mode.pulse());
            assert_eq!(c.gaps, 0);
        }
        assert_eq!(Playout::Extra.transit(80), 0);
    }
    #[test]
    fn internet_reserve_survives_six_intervals_between_confirmations() {
        // One measured gap was 45.24 ms. With 8 ms pulses, hold five
        // successive reports so the interval to the next one is 48 ms.
        // Move the gap across all phases of a 5 ms output callback.
        let mode = Playout::Internet;
        let reserve = mode.frames() - mode.transit(105);
        for first_lost in 21..61 {
            let mut c = RoomClock::waiting();
            c.start(reserve, reserve);
            let mut frame = 0;
            for ms in (0..700u64).step_by(5) {
                let i = ms * 48 / mode.pulse();
                if !(first_lost..first_lost + 5).contains(&i) {
                    c.confirm(
                        reserve + i * mode.pulse(),
                        std::time::Duration::from_millis(5),
                    );
                }
                assert!(
                    c.can_render(frame, 240),
                    "device held at {ms} ms, loss at pulse {first_lost}"
                );
                frame += 240;
                assert!(frame <= c.through);
            }
        }
    }

    #[test]
    fn extra_playout_covers_a_delayed_confirmation_without_guessing() {
        // 5 ms callbacks. Move a 32 ms delivery interruption across every
        // offset in the cycle of 4 ms pulses and 5 ms device periods.
        for mode in [Playout::Standard, Playout::Extra] {
            for offset in 0..20 {
                let mut c = RoomClock::waiting();
                let first = mode.frames();
                c.start(first, first);
                let mut rendered = 0;
                for ms in (0..500).step_by(5) {
                    let blocked_at = 200 + offset;
                    let allowed = if (blocked_at..blocked_at + 32).contains(&ms) {
                        blocked_at * 48 - 1
                    } else {
                        ms * 48
                    };
                    let t = first + allowed / mode.pulse() * mode.pulse();
                    if t > c.through {
                        c.confirm(t, std::time::Duration::from_millis(5));
                    }
                    if c.can_render(rendered, 240) {
                        rendered += 240;
                        assert!(rendered <= c.through);
                    }
                }
                assert_eq!(rendered + c.held, 24000);
                if mode == Playout::Extra {
                    assert_eq!(c.gaps, 0, "offset {offset}");
                } else {
                    assert!(c.held > 0, "control case must expose the stall");
                }
            }
        }
    }

    #[test]
    fn twenty_minutes_of_device_drift_keep_a_shared_clock() {
        for (mode, block) in [
            (Playout::Extra, 192),
            (Playout::Extra, 240),
            (Playout::Extra, 384),
            (Playout::Extra, 512),
            (Playout::Extra, 768),
            (Playout::Extra, 960),
            (Playout::Extra, 1024),
            (Playout::Standard, 240),
            (Playout::Standard, 480),
            (Playout::Standard, 512),
            (Playout::Short, 96),
            (Playout::Short, 128),
            (Playout::Short, 192),
            (Playout::Short, 240),
            (Playout::Short, 256),
            (Playout::Short, 320),
        ] {
            let (target, pulse) = (mode.frames(), mode.pulse());
            for ppm in [-500., -125., 0., 125., 500.] {
                let mut c = RoomClock::waiting();
                c.start(target, target);
                let mut cursor = 0.0f64;
                let mut elapsed = 0.0f64;
                let mut worst = 0.0f64;
                for k in 0..57_600_000 / block {
                    let now = elapsed as u64;
                    // Each room clock mode with an additional 0 to 2 ms delivery lag.
                    let delay = if k == 0 { 0 } else { (k * 31) % 97 };
                    c.through = target + now.saturating_sub(delay) / pulse * pulse;
                    let pos = cursor as u64;
                    let n = block as f64 * c.ratio();
                    assert!(
                        c.can_render(pos, (cursor + n) as usize - pos as usize),
                        "{mode:?}, {block} frames, {ppm} ppm at {k}"
                    );
                    if elapsed >= 120. * HZ {
                        worst = worst.max((c.ratio() - (1. - ppm / 1e6)).abs());
                    }
                    cursor += n;
                    elapsed += block as f64 / (1. + ppm / 1e6);
                    assert!((elapsed - cursor).abs() < 600., "{ppm} ppm at {k}");
                }
                assert_eq!(c.gaps, 0);
                let delta = (c.ratio() - (1. - ppm / 1e6)).abs();
                assert!(
                    delta < 0.00008,
                    "{mode:?} {block} {ppm} ppm ended at {delta}"
                );
                if mode == Playout::Extra {
                    assert!(worst < 0.00008, "{mode:?} {block} {ppm} ppm peak {worst}");
                }
            }
        }
    }
    #[test]
    fn split_confirmations_catch_up_to_the_reserve_and_no_further() {
        let mut clock = RoomClock::waiting();
        clock.start(960, 960);
        assert!(clock.can_render(0, 960));
        assert!(!clock.can_render(960, 10_800));
        let mut frame = 960;
        for confirmed in [6_720, 12_720, 18_720] {
            clock.confirm(confirmed, std::time::Duration::from_millis(120));
            loop {
                let chunk = clock.recovery_chunk(frame, true);
                if chunk == 0 {
                    break;
                }
                frame += chunk as u64;
                assert!(frame + 960 <= confirmed);
                // The device stays silent until the mix is back.
                assert_eq!(clock.can_render(frame, 240), !clock.catching);
            }
            assert_eq!(frame + 960, confirmed);
            assert_eq!(clock.recovered, frame - 960);
        }
    }
    #[test]
    fn only_a_long_backlog_is_caught_up_with() {
        for (ahead, caught) in [
            (1_680, 0),
            (4_799, 0),
            (4_800, 3_840),
            (9_000, 8_040),
            (96_000, 95_040),
        ] {
            let mut clock = RoomClock::waiting();
            clock.start(960, 960);
            assert!(clock.can_render(0, 960));
            clock.confirm(960 + ahead, std::time::Duration::from_millis(180));
            let mut frame = 960;
            while let n @ 1.. = clock.recovery_chunk(frame, true) {
                frame += n as u64;
            }
            assert_eq!((frame - 960, clock.recovered), (caught, caught));
        }
    }
    /// 96 ms of reserve, and a device that took nothing for a while.
    #[test]
    fn online_music_goes_on_after_a_short_stall_and_returns_to_the_reserve() {
        let target = Playout::Internet.frames();
        for (stall, playing, skipped) in [
            (2_880, true, 0),
            (14_304, true, 0),
            (14_400, true, 14_400),
            (2_880, false, 2_880),
        ] {
            let mut clock = RoomClock::waiting();
            clock.start(target, target);
            let mut frame = 0;
            for _ in 0..100 {
                assert!(clock.can_render(frame, 480));
                frame += 480;
                clock.confirm(frame + target, std::time::Duration::from_millis(10));
            }
            clock.confirm(
                frame + target + stall,
                std::time::Duration::from_millis(200),
            );
            while let n @ 1.. = clock.recovery_chunk(frame, playing) {
                frame += n as u64;
            }
            assert_eq!(clock.recovered, skipped, "{stall} {playing}");
            // Nobody hears 0.3 %, and nothing is left out later either.
            let (mut at, mut through) = (frame as f64, clock.through as f64);
            for _ in 0..12_000 {
                assert!((clock.ratio() - 1.).abs() <= 0.003);
                assert_eq!(clock.recovery_chunk(at as u64, playing), 0);
                let next = at + 480. * clock.ratio();
                assert!(clock.can_render(at as u64, next as usize - at as usize));
                at = next;
                through += 480.;
                clock.confirm(through as u64, std::time::Duration::from_millis(10));
            }
            assert_eq!(clock.gaps, 0);
            let late = through - at - target as f64;
            assert!(late.abs() < 200., "{late} frames late after two minutes");
        }
    }
    #[test]
    fn late_watermark_never_lets_a_single_deck_run_ahead() {
        let mut l = Live {
            clock: Some(RoomClock::waiting()),
            ..Default::default()
        };
        let mut buf = [Output::default(); 96];
        l.clock.as_mut().unwrap().start(480, 480);
        for _ in 0..5 {
            l.render(&mut buf)
        }
        assert_eq!(l.mix.frame, 480);
        l.mix.board.decks[1].playing = true;
        l.mix.board.decks[1].length = 1000;
        for _ in 0..10 {
            l.render(&mut buf)
        }
        assert_eq!(l.mix.frame, 480);
        assert_eq!(l.mix.board.decks[1].pos, 0.);
        assert_eq!(l.clock.as_ref().unwrap().gaps, 1);
        assert_eq!(l.clock.as_ref().unwrap().held, 960);
        let c = l.clock.as_ref().unwrap();
        assert_eq!(c.during_play, 960);
        assert_eq!(c.waits[0].frame, 480);
        assert_eq!(c.waits[0].deck_mask, 2);
        assert_eq!(c.waits[0].frames, 960);
        let clock = l.clock.as_mut().unwrap();
        clock.confirm(576, std::time::Duration::from_micros(28260));
        clock.confirm(576, std::time::Duration::from_millis(4));
        assert_eq!(clock.waits[0].next_through, Some(576));
        assert_eq!(clock.waits[0].pulse_interval_us, Some(28260));
        l.render(&mut buf);
        assert_eq!(l.mix.board.decks[1].pos, 96.);
    }
}
