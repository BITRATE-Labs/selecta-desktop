//! Play on when the room's next message is late. The decks that play go on by
//! themselves, which is what the room does too, unless somebody moved
//! something. A second mix follows on the room thread, only as far as the
//! room has confirmed. When a move turns out to belong in the part already
//! played, a copy of it mixes that part again and takes over in 5 ms.
//! Copying a mixer takes 20 ms, so the sound never waits for that.
//! For desktops on another network. The host's own desk is never late, and a
//! page has no time to mix everything twice.
use super::*;
use selecta_engine::{mix::Spoken, take::Live};

/// A connection without news for three seconds ends.
const FREE: u64 = 3 * RATE as u64;
/// Mixed at a time, between two looks at the socket.
const STEP: u64 = 4_800;
/// Frames between two corrections. A sweep is many late moves.
const APART: u64 = 4_800;

#[derive(Default)]
pub(super) struct Ahead {
    /// Everything it has mixed is confirmed.
    sure: Option<Box<Mixer>>,
    /// Moves that belong in what was already played, and all that came after
    /// the first of them: a recording takes them in order.
    late: Vec<Event>,
    /// The live mix lacks something the sure one has.
    missed: bool,
    /// The sure mix is the room's exact one, and the live one is not yet.
    exact: bool,
    /// The live mix was corrected here, and this often.
    last: u64,
    pub corrected: u64,
}
/// Mix on to `target`, with the moves that wait in the mixer.
pub(super) fn advance(mix: &mut Mixer, target: u64) {
    let mut out = [Output::default(); BLOCK];
    loop {
        while mix.due().is_some() {}
        if mix.frame >= target {
            return;
        }
        let n = mix.slice_len((target - mix.frame) as usize);
        mix.render(&mut out[..n]);
    }
}
fn allow(sure: bool, live: &mut Live) {
    let held = |d: &Deck| d.jog.touch || d.jog.scratch;
    let hand = live.mix.board.decks.iter().any(held);
    if let Some(clock) = &mut live.clock {
        clock.free = if sure && !hand { FREE } else { 0 };
    }
}
impl Ahead {
    /// Begin with a copy of the mix that is about to go live.
    pub fn start(&mut self, mix: Mixer) {
        *self = Self {
            last: mix.frame,
            sure: Some(Box::new(mix)),
            corrected: self.corrected,
            ..Self::default()
        };
    }
    /// The device may play on while there is a sure mix. Nobody can guess what
    /// a hand on a record does next, so then it waits for the room, once: what
    /// comes after has that much more time.
    pub fn allow(&self, live: &mut Live) {
        allow(self.sure.is_some(), live);
    }
    /// The connection is over. Returns the mix up to the last frame known.
    pub fn stop(&mut self) -> Option<Box<Mixer>> {
        (self.missed, self.exact, self.late) = (false, false, vec![]);
        self.sure.take()
    }
    /// How far the sure mix is, if there is one.
    pub fn frame(&self) -> Option<u64> {
        self.sure.as_ref().map(|m| m.frame)
    }
    /// The last move the room sent, played or not.
    pub fn sequence(&self, live: &Live) -> u64 {
        self.sure
            .as_deref()
            .unwrap_or(&live.mix)
            .accepted_sequence()
    }
    pub fn heard_through(&self, live: &Live) -> u64 {
        self.sure.as_deref().unwrap_or(&live.mix).heard_through()
    }
    pub fn forget_samples(&mut self) {
        if let Some(sure) = &mut self.sure {
            sure.keep_samples(&[]);
        }
    }
    /// The room's exact mix has caught up with the sure one. The live mix gets
    /// it from there at the next step.
    pub fn become_exact(&mut self, mix: Mixer) -> Result<Mixer> {
        let sure = self.sure.as_mut().context("No mix to replace")?;
        let old = sure.become_exact(mix)?;
        (self.missed, self.exact) = (true, true);
        Ok(old)
    }
    pub fn commit(&mut self, live: &mut Live, p: Prepared, clips: &rejoin::Clips) -> Result<()> {
        let e = p.event;
        let known = self.sure.as_deref().unwrap_or(&live.mix);
        ensure!(
            known.accepted_sequence() + 1 == e.seq && e.at >= known.frame,
            InterruptionKind::ControlOrder
        );
        if let Some(sure) = &mut self.sure {
            rejoin::bind(sure, &e.board.sampler, clips)?;
            sure.queue(p.clone())?;
        }
        if self.missed || e.at < live.mix.frame {
            self.missed = true;
            self.late.push(e);
            return Ok(());
        }
        rejoin::bind(&mut live.mix, &e.board.sampler, clips)?;
        live.mix.queue(p)
    }
    pub fn hear(&mut self, live: &mut Live, s: Spoken) -> Result<()> {
        let known = self.sure.as_deref().unwrap_or(&live.mix);
        ensure!(s.at >= known.frame, InterruptionKind::ControlOrder);
        if let Some(sure) = &mut self.sure {
            sure.hear(s.clone());
        }
        if s.at < live.mix.frame {
            self.missed = true;
            live.note_voice(&s);
        } else {
            live.hear(s);
        }
        Ok(())
    }
    /// Follow the room, and correct the live mix if it missed something.
    /// Returns a mixer to free where nobody waits for it.
    pub fn step(&mut self, live: &LiveMutex) -> Result<Option<Mixer>> {
        let Some(sure) = &mut self.sure else {
            return Ok(None);
        };
        let (confirmed, frame) = {
            let mut l = live.lock();
            allow(true, &mut l);
            let through = l.clock.as_ref().map_or(0, |c| c.through);
            (through.min(l.mix.frame), l.mix.frame)
        };
        advance(sure, confirmed.min(sure.frame + STEP));
        if !self.missed || sure.frame < confirmed || frame < self.last + APART {
            return Ok(None);
        }
        let mut next = (**sure).clone();
        advance(&mut next, frame);
        // What the device played meanwhile, but for the last few blocks.
        let frame = live.lock().mix.frame;
        advance(&mut next, frame);
        let mut l = live.lock();
        l.at_boundary();
        advance(&mut next, l.mix.frame);
        // The live mix makes the rest itself, when it gets there.
        let made = self.late.partition_point(|e| e.seq <= next.seq);
        let old = l.correct(next, self.late.drain(..made))?;
        self.late.clear();
        allow(true, &mut l);
        self.last = l.mix.frame;
        self.missed = false;
        if std::mem::take(&mut self.exact) {
            l.exact = Some(l.mix.frame);
        } else {
            self.corrected += 1;
        }
        Ok(Some(old))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What taking a copy costs the sound, which waits for it.
    #[test]
    #[ignore = "prints a time"]
    fn how_long_a_copy_takes() {
        let clip = Arc::new(Clip::new(Id([1; 32]), vec![[0.1; 2]; 480_000]));
        let mut mix = Mixer::default();
        for i in 0..DECKS {
            let d = &mut mix.board.decks[i];
            (d.id, d.length, d.playing, d.fader, d.lock, d.pitch) =
                (clip.id, clip.frames(), true, 1., true, 4.);
            d.marks.bpm = 174.;
            mix.clips[i] = Some(clip.clone());
        }
        let time = |what: &str, work: &mut dyn FnMut()| {
            let mut all: Vec<_> = (0..200)
                .map(|_| {
                    let t = Instant::now();
                    work();
                    t.elapsed().as_micros()
                })
                .collect();
            all.sort_unstable();
            println!("{what}: median {} us, worst {} us", all[100], all[199]);
        };
        let mut held = vec![];
        time("one block of 96", &mut || {
            mix.render(&mut [Output::default(); 96]);
        });
        time("a copy", &mut || held.push(mix.clone()));
        time("letting one go", &mut || drop(held.pop()));
    }
}
