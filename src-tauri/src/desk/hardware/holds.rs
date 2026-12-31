//! Release held gestures on both layers, including repeats and lost controllers.
use super::*;

impl Desk {
    pub(in crate::desk) fn dual(&self, i: usize) -> Result<()> {
        ensure!(i < 4, "Dual control requires a hardware deck");
        let l = i & 1;
        let owners = {
            let mode = self.mode.lock();
            let s = mode.session()?;
            let board = s.planned();
            let (me, shared) = {
                let status = s.status.lock();
                (status.role, status.shared_control())
            };
            let mut p = self.pads.lock();
            if !p.dual[l] {
                for n in [l, l + 2] {
                    let d = board.decks[n];
                    ensure!(
                        !self.audio.input_enabled(n) || self.audio.local.lock().input[n] != 1,
                        "Switch deck {} to a computer input first",
                        n + 1
                    );
                    ensure!(
                        d.ready(),
                        "Load decks {} and {} for dual control",
                        l + 1,
                        l + 3
                    );
                    ensure!(
                        shared || d.owner.is_none() || d.owner == Some(me),
                        "Your friend owns deck {}",
                        n + 1
                    );
                    p.links[n] = (d.id, d.rev);
                }
            }
            let mut owners = [0; DECKS];
            for n in [l, l + 2] {
                p.repeats[n] = None;
                owners[n] = std::mem::take(&mut p.owners[n]);
            }
            p.dual[l] = !p.dual[l];
            owners
        };
        self.release_holds(owners);
        Ok(())
    }

    /// Repeat only the held four-beat command, never a pending play/load.
    /// Late timer ticks are discarded instead of catching up in a burst.
    pub fn repeat_jumps(&self, now: Instant) {
        let due = {
            let mut p = self.pads.lock();
            if p.repeats.iter().all(Option::is_none) {
                return;
            }
            let mut due = [None; DECKS];
            for (i, slot) in p.repeats.iter_mut().enumerate() {
                let Some(repeat) = slot else { continue };
                if now >= repeat.until
                    || now.saturating_duration_since(repeat.next) > Duration::from_millis(300)
                {
                    *slot = None;
                } else if now >= repeat.next {
                    due[i] = Some(repeat.change);
                    repeat.next = now + Duration::from_millis(168);
                }
            }
            due
        };
        for m in due.into_iter().flatten() {
            let valid = {
                let mode = self.mode.lock();
                mode.session().is_ok_and(|s| {
                    let board = s.planned();
                    let d = board.decks[m.side];
                    let limit = d.pos + m.value * beat(d.marks.bpm);
                    d.ready()
                        && (d.id, d.rev) == (m.id, m.rev)
                        && (0.0..d.length as f64).contains(&limit)
                        && s.status.lock().online
                })
            };
            if !valid || self.control(m).is_err() {
                self.pads.lock().repeats[m.side] = None;
            }
        }
    }
    pub(super) fn owned_hold(&self, i: usize, mask: u8, down: bool) {
        let mut p = self.pads.lock();
        let paired = i < 4 && p.dual[i & 1] && mask & (PREVIEW | MOTION) != 0;
        for j in [i, i ^ 2] {
            if j == i || paired {
                if down {
                    p.owners[j] |= mask
                } else {
                    p.owners[j] &= !mask
                }
            }
        }
    }
    /// The controller is gone.
    pub fn release_hardware(&self) {
        self.midi.clear_positions();
        // A missing controller cannot send the OFF edge of the mic switch.
        self.audio.mic_off();
        self.leave_air(&self.mode.lock());
        self.let_go();
        let mut p = self.pads.lock();
        p.layer = [false; DECKS];
        p.dual = [false; 2];
    }
    /// End everything the controller holds down.
    pub(crate) fn let_go(&self) {
        self.voice_keys.talk(false);
        self.visuals.hold_black(false);
        let owners = {
            let mut p = self.pads.lock();
            p.repeats = [None; DECKS];
            p.layer_key = [false; 2];
            p.shift = [false; DECKS];
            std::mem::take(&mut p.owners)
        };
        self.release_holds(owners)
    }
    fn release_holds(&self, owners: [u8; DECKS]) {
        let mode = self.mode.lock();
        let Ok(s) = mode.session() else { return };
        let board = s.planned();
        for (i, bits) in owners.into_iter().enumerate() {
            let d = &board.decks[i];
            if !d.ready() {
                continue;
            }
            for (flag, op) in [
                (PREVIEW, Op::CueOff),
                (MOTION, Op::LetGo),
                (PAD_FX, Op::PadFx),
                (PIANO, Op::Keyboard),
            ] {
                if bits & flag != 0 {
                    let _ = s.request(Change::new(i, op, 0.).on(d));
                }
            }
        }
    }

    pub(crate) fn set_layer_key(&self, side: usize, decks: [usize; 2], down: bool) {
        let mut p = self.pads.lock();
        p.layer_key[side] = down;
        if down {
            for i in decks {
                p.repeats[i] = None;
            }
        }
    }

    pub(crate) fn release_channels(&self, mask: u8, current: [usize; 2], remapped: bool) {
        let mut releases = [0; DECKS];
        {
            let mut p = self.pads.lock();
            let mut release = mask;
            for i in 0..4 {
                if mask & (1 << i) != 0 && p.dual[i & 1] {
                    release |= 1 << (i ^ 2);
                    if remapped {
                        p.dual[i & 1] = false;
                    }
                }
            }
            for (i, slot) in releases.iter_mut().enumerate() {
                if release & (1 << i) != 0 {
                    p.repeats[i] = None;
                    p.shift[i] = false;
                    *slot = std::mem::take(&mut p.owners[i]);
                }
                p.layer[i] = current.contains(&i);
            }
        }
        self.release_holds(releases);
    }

    pub(super) fn handle_repeat(&self, i: usize, d: &Deck, by: f64, down: bool) -> Result<()> {
        if !down {
            let mut p = self.pads.lock();
            if p.repeats[i].is_some_and(|r| r.change.value == by) {
                p.repeats[i] = None
            }
            return Ok(());
        }
        let change = input::tag(Change::new(i, Op::BeatJump, by).on(d));
        self.control(change)?;
        let now = Instant::now();
        self.pads.lock().repeats[i] = Some(selecta_desk::Repeat {
            change,
            next: now + Duration::from_millis(215),
            until: now + Duration::from_secs(10),
        });
        Ok(())
    }
}
