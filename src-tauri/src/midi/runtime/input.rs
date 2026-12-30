//! Route MIDI input while respecting pickup, diagnostics and microphone state.
use super::{Desk, Instant, Midi, Result};
impl Midi {
    pub fn feed(&self, desk: &Desk, port: &str, msg: &[u8]) -> Result<()> {
        self.received(desk, Instant::now(), port, msg)
    }
    fn sampler_layer(&self, port: &str, msg: &[u8]) {
        if matches!(msg, [0x93 | 0x83, 13, _]) {
            let mut state = self.state.lock();
            if let Some(d) = state.flx.get_mut(port) {
                let sampler = d.sampler();
                d.layer(msg);
                if sampler != d.sampler() {
                    self.pickup.lock().sampler_changed(state.routing.slots[3]);
                }
            }
        }
    }

    fn observe_input(&self, at: Instant, port: &str, msg: &[u8]) -> bool {
        self.trace.lock().read(at, port, msg);
        if let Some(check) = self.check.lock().as_mut()
            && self
                .state
                .lock()
                .flx
                .get(port)
                .is_some_and(|d| d.model() == check.model)
        {
            check.read(msg)
        }
        if let Some(decoder) = self.state.lock().flx.get_mut(port)
            && let Some(turn) = self.runtime.lock().turn.as_mut()
        {
            return decoder.measure(turn, msg, at);
        }
        false
    }

    fn mic_report(&self, desk: &Desk, at: Instant, value: f64, aside: bool) -> bool {
        // The controller reports where its switches are when it connects.
        // That is nobody turning on a microphone. An Off after an On is a
        // hand on the switch, whenever it comes.
        let mut pickup = self.pickup.lock();
        let was_on = std::mem::replace(&mut pickup.mic_on, value > 0.);
        let report = pickup.reporting(at);
        drop(pickup);
        if report && value > 0. && !aside {
            desk.mic_switch_waits();
        }
        report && (value > 0. || !was_on)
    }

    pub(super) fn received(&self, desk: &Desk, at: Instant, port: &str, msg: &[u8]) -> Result<()> {
        self.sampler_layer(port, msg);
        let aside = self.aside();
        if self.observe_input(at, port, msg) {
            return Ok(());
        }
        // A controller that connects reports every position. Nobody moved them.
        let offer = !self.pickup.lock().dumping(at);
        let Some(mut g) = self.state.lock().read(port, msg, offer) else {
            return Ok(());
        };
        {
            let mut pickup = self.pickup.lock();
            pickup.preferences.shape_input(&mut g);
            if aside {
                pickup.observe(port, &g);
            }
        }
        if g.target == "mix.mic" && self.mic_report(desk, at, g.value, aside) {
            return Ok(());
        }
        if aside {
            // Turning the microphone off always works. The switch says it once.
            let off = match g.target.as_str() {
                "mix.mic" => g.value == 0.,
                "mix.micbutton" => desk.mic_on_air(),
                _ => false,
            };
            if !off && !matches!(g.target.split_once('.'), Some((_, "layer" | "leave"))) {
                return Ok(());
            }
        }
        self.runtime.lock().last = g.target.clone();
        if self.deck_select(desk, &g)? {
            return Ok(());
        }
        desk.midi_gesture(port, g)
    }
}
