//! A short input check for any connected controller. Unmapped notes and CCs
//! matter here too. SysEx, device identifiers and strings never enter a report.
use super::*;
use anyhow::ensure;
use serde_json::{Value, json};
const KEEP: usize = 128;
const INPUTS: usize = 128;

#[derive(Clone, Copy, Serialize)]
struct Event {
    us: u64,
    input: usize,
    status: u8,
    number: u8,
    value: Option<u8>,
}
#[derive(Default)]
pub(super) struct Monitor {
    since: Option<Instant>,
    inputs: Vec<String>,
    count: u64,
    rows: VecDeque<Event>,
}
/// MIDI channel messages are two or three bytes. Pad the two-byte types for
/// the fixed-size callback queue. Mapping accepts Note, Control Change and Pitch Bend.
pub(super) fn channel(msg: &[u8]) -> Option<[u8; 3]> {
    match msg {
        [status @ 0xc0..=0xdf, n @ 0..=127] => Some([*status, *n, 0]),
        [
            status @ (0x80..=0xbf | 0xe0..=0xef),
            n @ 0..=127,
            v @ 0..=127,
        ] => Some([*status, *n, *v]),
        _ => None,
    }
}
impl Monitor {
    pub(super) fn active(&self) -> bool {
        self.since.is_some()
    }
    pub(super) fn read(&mut self, at: Instant, port: &str, msg: &[u8]) -> bool {
        let Some(start) = self.since else {
            return false;
        };
        if at < start {
            return true;
        }
        let [status, number, value] = *msg else {
            return true;
        };
        if !(0x80..=0xef).contains(&status) || number > 127 || value > 127 {
            return true;
        }
        let input = match self.inputs.iter().position(|s| s == port) {
            Some(n) => n + 1,
            None if self.inputs.len() < INPUTS => {
                self.inputs.push(port.to_owned());
                self.inputs.len()
            }
            _ => return true,
        };
        if self.rows.len() == KEEP {
            self.rows.pop_front();
        }
        self.count += 1;
        self.rows.push_back(Event {
            us: at.saturating_duration_since(start).as_micros() as u64,
            input,
            status,
            number,
            value: (!(0xc0..=0xdf).contains(&status)).then_some(value),
        });
        true
    }
}
impl Midi {
    pub fn trace(&self, desk: &Desk, action: &str) -> Result<()> {
        let mut serial = self.serial.lock();
        match action {
            "listen" => {
                desk.check_calibration()?;
                ensure!(
                    !self.measuring() && !self.checking(),
                    "End the current controller check first"
                );
                ensure!(self.state.lock().learn.is_none(), "End MIDI Learn first");
                let inputs: Vec<_> = self.ports.lock().iter().map(|p| p.id.clone()).collect();
                ensure!(
                    !inputs.is_empty(),
                    "Open MIDI Learn and choose Connect / rescan MIDI first."
                );
                self.reset_input(desk);
                let now = Instant::now();
                *self.trace.lock() = Monitor {
                    since: Some(now),
                    inputs,
                    rows: VecDeque::with_capacity(KEEP),
                    count: 0,
                };
            }
            "stop" | "clear" => {
                let active = {
                    let mut t = self.trace.lock();
                    let active = t.since.take().is_some();
                    if action == "clear" {
                        *t = Monitor::default()
                    }
                    active
                };
                if active {
                    self.reset_input(desk)
                } else {
                    return Ok(());
                }
            }
            _ => anyhow::bail!("Unknown MIDI check"),
        }
        // Discard callbacks queued while testing. No held button carries over.
        *serial = Instant::now();
        Ok(())
    }
    pub fn diagnostic(&self) -> Value {
        let active = self.ports.lock().len();
        let (mapped, native, learn) = {
            let state = self.state.lock();
            (
                state.controls.len(),
                state.flx.values().next().map(|d| d.model()),
                state.learn.is_some(),
            )
        };
        let (feedback, notice, delays) = self.diagnostic_status();
        let (listening, count, events) = {
            let trace = self.trace.lock();
            (trace.active(), trace.count, trace.rows.clone())
        };
        json!({"inputs":active,"learned":mapped,"flx10":usize::from(native==Some(super::Model::Flx10)),"model":native,"learning":learn,"lights":feedback,
            "notice":notice,"delayed_resets":delays,"listening":listening,"messages":count,
            "dropped_from_report":count-events.len() as u64,"events":events})
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_channel_messages_enter_the_queue() {
        assert_eq!(channel(&[0xd3, 1]), Some([0xd3, 1, 0]));
        assert_eq!(channel(&[0xcf, 0]), Some([0xcf, 0, 0]));
        assert_eq!(channel(&[0xb9, 127, 64]), Some([0xb9, 127, 64]));
        assert_eq!(channel(&[0x90, 4, 125]), Some([0x90, 4, 125]));
        for msg in [
            &[0xf0, 1, 0xf7][..],
            &[0xfa],
            &[0x92, 45],
            &[0xb9, 255, 1],
            &[0xc9, 1, 3],
            &[0x70, 0, 1],
            &[0xe3, 0, 205],
        ] {
            assert_eq!(channel(msg), None)
        }
    }
    #[test]
    fn anonymous_ordered_tail_with_per_port_numbers_and_no_unbounded_history() {
        let t = Instant::now();
        let mut s = Monitor::default();
        assert!(!s.read(t, "Private A", &[0xb0, 1, 8]));
        s.since = Some(t);
        for n in 0..300 {
            let id = if n % 2 == 0 { "Private A" } else { "Private B" };
            assert!(s.read(t, id, &[0x90, 1, (n % 128) as u8]));
        }
        assert_eq!(s.count, 300);
        assert_eq!(s.rows.len(), KEEP);
        assert_eq!(s.rows[0].input, 1);
        assert_eq!(s.rows[1].input, 2);
        assert_eq!(s.rows[0].value, Some(44));
        assert!(!json!(s.rows).to_string().contains("Private"));
    }
}
