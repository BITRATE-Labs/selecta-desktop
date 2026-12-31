//! Monitor and microphone controls stay local, even in a shared room.
use super::*;
fn silent(live: &Live) -> bool {
    let idle =
        |b: &Board| b.decks.iter().all(|d| !d.playing && !d.jog.moving()) && b.sampler.mask == 0;
    idle(&live.mix.board) && idle(&live.mix.forecast().2)
}

impl Desk {
    /// Whether a jump from the controller would be heard now.
    pub(crate) fn on_air(&self) -> bool {
        let mode = self.mode.lock();
        mode.session().is_ok_and(|s| self.sounds(s))
    }
    fn sounds(&self, s: &Session) -> bool {
        self.audio.input_live() || s.status.lock().with_djs() || !silent(&s.live.lock())
    }
    /// Whether a new session is still silent. None until it takes moves and
    /// a room has said who is in it.
    pub(crate) fn starts_quiet(&self) -> Option<bool> {
        let mode = self.mode.try_lock()?;
        let Ok(s) = mode.session() else {
            return Some(false);
        };
        let settled = {
            let status = s.status.lock();
            status.online && (status.role == Actor::Solo || status.group.is_some())
        };
        settled.then(|| !self.sounds(s))
    }
    /// An audio switch nobody confirmed must not cut sound. `strict` also
    /// protects a recording the DJ started. An automatic one carries on
    /// through a switch, and so does a room. An output that already stopped loses nothing.
    pub(in crate::desk) fn interruptible(&self, s: &Session, strict: bool) -> Result<()> {
        if !self.audio.status.lock().running {
            return Ok(());
        }
        let input = self.audio.input_live();
        let live = s.live.lock();
        // The interface looks for this sentence to ask the DJ.
        ensure!(
            !input
                && silent(&live)
                && (!strict || live.recorder.as_ref().is_none_or(|r| r.automatic)),
            "Something started playing or recording. Audio unchanged."
        );
        Ok(())
    }

    pub(super) fn midi_monitor(
        &self,
        s: &Session,
        port: &str,
        g: &Gesture,
        action: Monitor,
    ) -> Result<()> {
        let mut live = s.live.lock();
        let phones = &mut live.mix.phones;
        let level = match action {
            Monitor::Level { .. } => Some(phones.level),
            Monitor::Blend { .. } => Some(phones.blend),
            _ => None,
        };
        if let Some(target) = level
            && !self.midi.take_axis(port, g, f64::from(target), None)
        {
            return Ok(());
        }
        action.apply(phones)
    }

    pub(super) fn midi_axis(
        &self,
        port: &str,
        g: &Gesture,
        name: &str,
        i: usize,
        board: &Board,
    ) -> bool {
        let d = board.decks[i];
        let target = match name {
            "booth" | "miclow" | "michigh" | "miclevel" => {
                midi::local_axis(name, &self.audio.local.lock())
            }
            _ => midi::board_axis(name, i, board),
        };
        let held = d.pickup_bpm().filter(|_| name == "pitch");
        let held = held.map(|bpm| ((bpm / d.marks.bpm - 1.) * 100. / d.range + 1.) / 2.);
        target.is_none_or(|target| self.midi.take_axis(port, g, target, held))
    }

    // Same as the footer's button, on air the way it last was.
    pub(super) fn midi_mic_button(&self) -> Result<()> {
        if !self.audio.mic_enabled() {
            self.warn("Choose a microphone in Audio first.".into());
            return Ok(());
        }
        let on = self.mic_on_air();
        let mode = f64::from(self.audio.saved_mic().mode);
        self.mic_switch(if on { 0. } else { mode })
    }

    pub(super) fn midi_local(&self, name: &str, i: usize, x: f64, center: f64) -> Result<()> {
        if name == "input" && x == 1. && !self.audio.input_enabled(i) {
            self.warn(format!("No ASIO input assigned to deck {}", i + 1));
        }
        if name == "mic" && x != 0. && !self.audio.mic_enabled() {
            self.warn("Mic switch moved. Choose a microphone in Audio to use it here.".into());
            return Ok(());
        }
        if name == "mic" {
            return self.mic_switch(x);
        }
        self.audio.local_control(
            name,
            i,
            if matches!(name, "miclow" | "michigh") {
                1. + center
            } else {
                x
            },
        )
    }
}
