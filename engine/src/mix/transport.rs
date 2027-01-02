//! A wheel reports signed displacement, not audio speed. Spread a small
//! movement across a short span of the sample clock. Preserve the remaining
//! displacement if another pulse arrives before that span has ended.
use super::*;

/// The pointer sends an absolute frame and a small interpolation window.
/// On release, frames is the reverse coast duration. Zero preserves the
/// original 400 ms release in earlier recordings.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct PointerMove {
    pub frames: u16,
    pub level: u8,
    pub overview: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct PointerTail {
    level: u8,
    rest: u16,
    coast: u8,
}

/// A wheel move is spread over at least 25 ms and at most 400 ms.
pub const GLIDE: u32 = 1200;
pub const MAX_GLIDE: u32 = 19200;
const LEASE: u32 = 4320;
const SPIN_STEP: u32 = 240;
const DEFAULT_SPIN_STEPS: u8 = 80;
const MAX_SPIN_STEPS: u8 = 200;

#[derive(Clone, Copy, Default, Debug, PartialEq, Serialize, Deserialize)]
pub struct Jog {
    pub touch: bool,
    pub scratch: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pointer: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tail: Option<PointerTail>,
    pub frames: u32,
    pub velocity: f64,
    pub reverse: bool,
    pub slip: bool,
    pub ghost: Option<f64>,
    pub pin: Option<f64>,
    /// None at rest and in recordings from before 0.8.1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hand: Option<Hand>,
}
/// What a hand did to a deck since it took hold.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Hand {
    /// Where the deck would be without it. Keeps running past a loop or the end.
    pub home: f64,
    /// Frames held on top, and the net turn. Neither counts under Slip.
    pub held: u32,
    pub turn: f64,
    /// Lands on the beat however long it takes, as a mouse drag does.
    pub snap: bool,
    /// Turning the wheel with manual Sync release is always intentional.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub manual: bool,
    /// Give small rim turns time to accumulate once the bend has finished.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub wait: bool,
}
/// 150 ms on top or 3 degrees of the platter is on purpose.
const HOLD: u32 = 7200;
const TURN: f64 = 720.;
impl Hand {
    pub(super) fn on_purpose(self) -> bool {
        !self.snap && (self.manual || self.held >= HOLD || self.turn.abs() >= TURN)
    }
}

impl Jog {
    pub(super) fn pointer_gain(self) -> f32 {
        match self.tail {
            Some(t) => f32::from(t.level) * 0.01,
            None => 0.25,
        }
    }
    pub fn empty(&self) -> bool {
        *self == Self::default()
    }
    pub fn moving(self) -> bool {
        self.touch || self.frames != 0 || self.reverse
    }
    pub fn straight(self) -> bool {
        !self.moving() && self.ghost.is_none()
    }
    pub(super) fn validate(self, len: usize) -> bool {
        self.frames <= MAX_GLIDE
            && self.tail.is_none_or(|t| {
                self.pointer
                    && self.touch
                    && self.scratch
                    && self.frames != 0
                    && t.level <= 100
                    && t.coast <= MAX_SPIN_STEPS
                    && self.frames + u32::from(t.rest) <= LEASE
                    && (t.coast == 0 || (self.frames <= SPIN_STEP && t.rest == 0))
            })
            && self.velocity.abs() <= 16.001
            && self.ghost.is_none_or(|p| (0.0..=len as f64).contains(&p))
            && self.pin.is_none_or(|p| (0.0..len as f64).contains(&p))
            && self
                .hand
                .is_none_or(|h| h.home.is_finite() && h.turn.is_finite())
    }
    fn counts(&self) -> bool {
        self.touch && self.ghost.is_none() && self.hand.is_some_and(|h| !h.snap)
    }
    /// Frames until this hold counts as on purpose. A block ends there.
    pub(super) fn hold_left(&self) -> Option<u64> {
        let held = self.hand.filter(|_| self.counts())?.held;
        (held < HOLD).then(|| u64::from(HOLD - held))
    }
}
impl Deck {
    pub fn sounding(&self) -> bool {
        if self.jog.scratch || self.jog.touch {
            self.jog.frames > 0 && self.jog.velocity != 0.
        } else {
            self.playing
        }
    }
    pub fn velocity(&self, base: f64) -> f64 {
        if self.jog.scratch || self.jog.touch {
            self.jog.velocity
        } else if self.jog.reverse {
            -base
        } else if self.jog.frames != 0 {
            base * (1. + self.jog.velocity)
        } else {
            base
        }
    }
    fn ghost_start(&mut self) {
        if self.playing {
            self.jog.ghost.get_or_insert(self.pos);
        }
    }
    fn ghost_end(&mut self) {
        if let Some(p) = self.jog.ghost.take() {
            self.pos = p.min(self.length as f64);
            if self.pos >= self.length as f64 {
                self.playing = false;
                self.holding = false;
            }
        }
    }
    pub(super) fn reset_motion(&mut self) {
        self.jog = Jog {
            // Loop In survives Play, Pause, a beat jump or fine scrubbing
            // while choosing the end. A new load gets its own empty Jog.
            pin: self.jog.pin,
            slip: self.jog.slip,
            ..Jog::default()
        };
    }
    fn slip_reverse(&mut self, on: bool) -> Result<()> {
        if on {
            ensure!(
                self.playing && !self.jog.touch,
                "Play the deck before Slip Reverse"
            );
            self.cancel_motion();
            self.loop_out = 0.;
            self.ghost_start();
            self.jog.reverse = true;
        } else if self.jog.reverse {
            self.jog.reverse = false;
            self.ghost_end();
        }
        Ok(())
    }
    fn touch_platter(&mut self, down: bool) {
        if down {
            if !self.jog.touch {
                self.cancel_motion();
                self.loop_out = 0.;
                self.jog.touch = true;
                if self.jog.slip {
                    self.ghost_start();
                }
            }
        } else {
            self.jog.touch = false;
            // The record is free again. The rest of a slow turn cannot hold it.
            if self.jog.scratch && self.jog.frames > GLIDE {
                self.glide(self.jog.velocity * f64::from(self.jog.frames), GLIDE);
            }
            if !self.jog.scratch && !self.jog.reverse && !self.looping() {
                self.ghost_end();
            }
        }
    }
    // Repeated velocity commands renew a short lease. A lost pointer
    // or disconnected client cannot leave the transport moving.
    fn scrub(&mut self, x: f64) -> Result<()> {
        ensure!(x.abs() <= 7., "Invalid scrub speed");
        ensure!(
            self.jog.pointer || (!self.jog.touch && !self.jog.reverse),
            "Release the jog wheel first"
        );
        if !self.jog.pointer {
            self.wheel(Op::Touch, 1., 0)?;
            self.jog.pointer = true;
        }
        self.jog.scratch = true;
        self.jog.frames = LEASE;
        self.jog.tail = None;
        self.jog.velocity = x;
        Ok(())
    }
    pub(super) fn pointer_target(&mut self, target: f64, p: PointerMove) -> Result<()> {
        ensure!(
            p.level <= 100 && (384..=2880).contains(&p.frames),
            "Invalid pointer timing"
        );
        // A pause can overtake an overview drag in transit. Its release
        // still carries the final position, but it must not audition audio.
        if p.overview && !self.playing {
            return Ok(());
        }
        let frames = f64::from(p.frames);
        // Resolve from the *current* audio position. A delayed UI clock can
        // never make a stationary finger reverse direction or overshoot.
        let distance = target - self.pos;
        let distant = p.overview && distance.abs() > frames * 3.;
        let speed = if distance.abs() < 0.5 {
            0.
        } else if distant {
            distance.signum()
        } else {
            (distance / frames).clamp(-7., 7.)
        };
        self.wheel(Op::Scrub, speed, 0)?;
        // A large move in a whole-track view auditions the destination, not
        // all the intervening minutes. In detail, travel under the finger.
        if distant {
            self.pos = target - speed * frames;
        }
        self.jog.frames = u32::from(p.frames);
        self.jog.tail = Some(PointerTail {
            level: p.level,
            rest: (LEASE - self.jog.frames) as u16,
            coast: 0,
        });
        Ok(())
    }

    pub(super) fn backspin(&mut self, at: u64, speed: f64, p: PointerMove) -> Result<()> {
        ensure!(
            !p.overview && p.level <= 100 && (-7.0..=-1.0).contains(&speed),
            "Invalid backspin"
        );
        let frames = u32::from(p.frames);
        let coast = if frames == 0 {
            DEFAULT_SPIN_STEPS
        } else {
            let steps = frames / SPIN_STEP;
            ensure!(
                steps * SPIN_STEP == frames && (20..=u32::from(MAX_SPIN_STEPS)).contains(&steps),
                "Choose a backspin between 100 and 1000 ms"
            );
            steps as u8
        };
        ensure!(at < self.length as u64, "Outside the track");
        ensure!(
            self.jog.pointer || !self.jog.moving(),
            "Release the jog wheel first"
        );
        self.wheel(Op::Scrub, speed, 0)?;
        self.pos = at as f64;
        self.jog.frames = SPIN_STEP;
        self.jog.tail = Some(PointerTail {
            level: p.level,
            rest: 0,
            coast,
        });
        Ok(())
    }
    /// Cover a distance at a constant speed of at most 16.
    fn glide(&mut self, distance: f64, frames: u32) {
        let distance = distance.clamp(-16. * 4800., 16. * 4800.);
        let frames = (distance.abs() / 16.).ceil().max(f64::from(frames));
        self.jog.velocity = distance / frames;
        self.jog.frames = frames as u32;
    }
    /// A slow wheel reports far less often than the sound needs. `frames` lasts
    /// until its next report, so that the record moves on between the two. The
    /// distance left over goes into that report, and none of it is lost.
    fn turn_wheel(&mut self, x: f64, frames: u32) {
        let scratch = !self.playing || self.jog.touch;
        if scratch {
            self.loop_out = 0.;
        }
        let tail = if self.jog.scratch == scratch {
            self.jog.velocity * self.jog.frames as f64
        } else {
            0.
        };
        self.jog.scratch = scratch;
        if scratch {
            self.glide(tail + x, frames);
        } else {
            // Rim bend cannot reverse, change pitch settings, or move the grid.
            let frames = frames.max(2160);
            self.jog.frames = frames;
            self.jog.velocity = ((tail + x * 0.16) / f64::from(frames)).clamp(-0.35, 0.35);
        }
    }
    pub(super) fn wheel(&mut self, op: Op, x: f64, glide: u32) -> Result<()> {
        let at_rest = (!self.jog.moving()).then_some(self.pos);
        match op {
            Op::Slip => {
                self.jog.slip = x != 0.;
                if !self.jog.slip && !self.jog.reverse {
                    self.jog.ghost = None
                }
            }
            Op::Reverse => self.slip_reverse(x != 0.)?,
            Op::Touch => self.touch_platter(x != 0.),
            Op::Scrub => self.scrub(x)?,
            Op::Wheel => {
                ensure!(!self.jog.pointer, "Release the waveform first");
                ensure!(x.abs() <= HZ && x != 0., "Invalid wheel motion");
                if self.jog.reverse {
                    return Ok(());
                }
                self.turn_wheel(x, glide);
            }
            Op::LetGo => self.cancel_motion(),
            _ => bail!("Unknown wheel gesture"),
        }
        self.track_hand(at_rest, op, x);
        Ok(())
    }
    /// Remember the first position of a gesture, even when the wheel
    /// keeps moving across several control messages.
    fn track_hand(&mut self, at_rest: Option<f64>, op: Op, x: f64) {
        if let Some(pos) = at_rest
            && self.jog.moving()
        {
            self.jog.hand = Some(Hand {
                home: self.jog.ghost.filter(|_| !self.looping()).unwrap_or(pos),
                held: 0,
                turn: 0.,
                snap: op == Op::Reverse,
                manual: false,
                wait: false,
            });
        }
        if let Some(hand) = &mut self.jog.hand {
            // The rim may still be settling when the mouse takes over.
            hand.snap |= op == Op::Scrub;
            if op == Op::Wheel && self.jog.ghost.is_none() {
                hand.turn += x;
            }
        }
    }
    fn cancel_motion(&mut self) {
        if self.jog.moving() {
            self.ghost_end();
            self.jog = Jog {
                slip: self.jog.slip,
                pin: self.jog.pin,
                hand: self.jog.hand,
                ..Jog::default()
            };
        }
    }
    /// With `snap`, a hand-set loop takes the nearest pad length (1/16 to
    /// 128 beats, doubling) so its passes cannot drift against the master.
    pub(super) fn loop_edge(&mut self, op: Op, x: f64, snap: bool) -> Result<()> {
        let step = beat(self.marks.bpm);
        let grid_edge = x == 1. && self.has_grid == Some(true);
        match op {
            Op::LoopIn => {
                if self.looping() {
                    return self.loop_edge(Op::ResizeLoop, 0.5, false);
                }
                ensure!(
                    self.pos < self.length as f64,
                    "Choose an earlier loop start"
                );
                let mut start = self.pos;
                if grid_edge {
                    let grid = self.marks.grid;
                    let first = (-grid / step).ceil();
                    let last = ((self.length as f64 - 1. - grid) / step).floor();
                    if first <= last {
                        let nearest = ((self.pos - grid) / step - 0.5).ceil();
                        start = (grid + nearest.clamp(first, last) * step).max(0.);
                    }
                }
                self.jog.pin = Some(start);
            }
            Op::LoopOut => {
                if self.looping() {
                    return self.loop_edge(Op::ResizeLoop, 2., false);
                }
                let start = self.jog.pin.context("Press Loop In first")?;
                ensure!(self.pos - start >= step / 16., "Move past the loop start");
                let end = if grid_edge {
                    let available = ((self.length as f64 - start) / step).floor();
                    ensure!(available >= 1., "No full beat fits after Loop In");
                    let beats = ((self.pos - start) / step - 0.5).ceil();
                    start + beats.clamp(1., available.min(128.)) * step
                } else if snap {
                    (-4..=7)
                        .map(|power| start + step * 2f64.powi(power))
                        .take_while(|&end| end <= self.length as f64)
                        .min_by(|a, b| (a - self.pos).abs().total_cmp(&(b - self.pos).abs()))
                        .context("No beat division fits before the end of the track")?
                } else {
                    self.pos
                };
                self.set_loop(start, end)?;
            }
            Op::ResizeLoop => {
                ensure!(self.looping() && (x == 2. || x == 0.5), "Set a loop first");
                let len = (self.loop_out - self.loop_in) * x;
                ensure!(
                    len >= step / 16. - 0.00001 && len <= step * 128. + 0.00001,
                    "Loop size limit reached"
                );
                self.set_loop(self.loop_in, self.loop_in + len)?;
            }
            _ => bail!("Unknown loop gesture"),
        }
        Ok(())
    }
    pub(super) fn set_loop(&mut self, start: f64, end: f64) -> Result<()> {
        ensure!(
            start >= 0. && start + 1. <= end && end <= self.length as f64,
            "Loop ends outside the track"
        );
        self.cancel_motion();
        if self.jog.slip {
            self.ghost_start();
        }
        self.jog.pin = None;
        self.loop_in = start;
        self.loop_out = end;
        if self.pos >= end {
            self.pos = start + (self.pos - start) % (end - start);
        }
        Ok(())
    }
    pub(super) fn exit_loop(&mut self) {
        self.loop_out = 0.;
        self.jog.pin = None;
        if !self.jog.moving() {
            self.ghost_end();
        }
    }
    // Apply at most the current constant-rate interval.
    #[inline]
    pub(super) fn travel(&mut self, speed: f64, base: f64, n: u64) {
        if let Some(ghost) = &mut self.jog.ghost {
            *ghost = (*ghost + base * n as f64).min(self.length as f64);
        }
        let counts = self.jog.counts();
        if let Some(hand) = &mut self.jog.hand {
            hand.home += base * n as f64;
            if counts {
                hand.held = hand.held.saturating_add(n as u32);
            }
        }
        if self.jog.touch || self.jog.scratch || self.jog.reverse {
            self.pos = (self.pos + speed * n as f64).clamp(0., (self.length as f64 - 1.).max(0.));
        } else {
            self.advance(speed * n as f64);
        }
        if self.jog.frames > 0 {
            self.jog.frames = self.jog.frames.saturating_sub(n as u32);
            if self.jog.frames == 0 {
                self.end_wheel_motion();
            }
        }
    }
    #[inline]
    fn end_wheel_motion(&mut self) {
        if let Some(mut tail) = self.jog.tail {
            if tail.rest != 0 {
                // Hold still for the remainder of the normal pointer lease.
                // A missed event still releases on the same sample clock.
                self.jog.frames = u32::from(tail.rest);
                tail.rest = 0;
                self.jog.tail = Some(tail);
                self.jog.velocity = 0.;
                return;
            }
            if tail.coast > 1 && self.pos > 0. {
                self.jog.velocity *= f64::from(tail.coast - 1) / f64::from(tail.coast);
                tail.coast -= 1;
                self.jog.frames = SPIN_STEP;
                self.jog.tail = Some(tail);
                return;
            }
            self.jog.tail = None;
        }
        if self.jog.pointer {
            self.jog.touch = false;
            self.jog.pointer = false;
        }
        let scratched = self.jog.scratch;
        self.jog.scratch = false;
        self.jog.velocity = 0.;
        if !scratched
            && let Some(hand) = &mut self.jog.hand
            && std::mem::take(&mut hand.wait)
            && !hand.snap
            && !hand.on_purpose()
        {
            // Run at normal speed for another 100 ms. Keep the same hand
            // and its net turn until the next pulse or this interval ends.
            self.jog.frames = 4800;
        }
        if scratched && !self.jog.touch && !self.jog.reverse {
            self.ghost_end()
        }
    }
    pub(super) fn travel_span(&mut self, base: f64, mut frames: u64) {
        while frames > 0 {
            let n = if self.jog.frames == 0 {
                frames
            } else {
                frames.min(self.jog.frames as u64)
            };
            self.travel(self.velocity(base), base, n);
            frames -= n;
        }
    }
}
