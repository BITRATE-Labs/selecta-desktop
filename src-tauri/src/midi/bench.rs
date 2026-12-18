//! E1 input inspection. Collection is explicit, in memory and bounded.
//! A separate decoder sees only the selected FLX10, before overrides. A
//! physical test cannot teach a binding or send a transport command.
use super::*;
mod taps;
use anyhow::ensure;
use serde_json::{Value, json};
use std::time::{SystemTime, UNIX_EPOCH};
use taps::JumpCheck;
const LIMIT: usize = 4096;
#[derive(Clone, Serialize)]
struct Row {
    us: u64,
    bytes: [u8; 3],
    target: Option<String>,
    value: Option<f64>,
    fine: bool,
    down: bool,
    bank: Option<(u8, u8)>,
}
pub(super) struct Check {
    since: Instant,
    decoder: Mapping,
    count: u64,
    actions: u64,
    seen: HashSet<(u8, u8)>,
    rows: VecDeque<Row>,
    lamp: Option<usize>,
    jumps: JumpCheck,
}
impl Check {
    fn new(offsets: [[i16; 8]; 2]) -> Self {
        let mut decoder = Mapping::default();
        decoder.flx.insert("test".into(), Default::default());
        Self {
            since: Instant::now(),
            decoder,
            count: 0,
            actions: 0,
            seen: HashSet::new(),
            rows: VecDeque::with_capacity(LIMIT),
            lamp: None,
            jumps: JumpCheck::new(offsets),
        }
    }
    pub(super) fn disconnected(&mut self) {
        self.lamp = None;
        self.jumps.disconnect(None);
        self.decoder.down.clear();
        self.decoder.flx.insert("test".into(), Default::default());
    }
    pub(super) fn read(&mut self, msg: &[u8]) {
        let [status, n, value] = *msg else { return };
        if !matches!(status & 0xf0, 0x80 | 0x90 | 0xb0) || n >= 128 || value >= 128 {
            return;
        }
        let g = self.decoder.parse("test", msg);
        self.count += 1;
        self.actions += u64::from(g.is_some());
        let key = if status < 0x90 { status + 16 } else { status };
        self.seen.insert((key, n));
        self.jumps
            .read(key, n, status >= 0x90 && value > 0, g.is_some());
        if self.rows.len() == LIMIT {
            self.rows.pop_front();
        }
        self.rows.push_back(Row {
            us: self.since.elapsed().as_micros() as u64,
            bytes: [status, n, value],
            value: g.as_ref().map(|a| a.value),
            fine: g.as_ref().is_some_and(|a| a.fine),
            down: g.as_ref().is_some_and(|a| a.down),
            bank: g.as_ref().and_then(|a| a.bank),
            target: g.map(|a| a.target),
        });
    }
    pub(super) fn view(&self) -> Value {
        json!({"count":self.count,"actions":self.actions,"unique":self.seen.len(),"dropped":self.count-self.rows.len() as u64,
            "jump": self.jumps.view(),
            "last":self.rows.iter().rev().find(|r|r.target.is_some()),
            "tail":self.rows.iter().rev().take(6).collect::<Vec<_>>(),"lamp":self.lamp})
    }
}
impl Midi {
    pub fn checking(&self) -> bool {
        self.check.lock().is_some() || self.trace.lock().active()
    }
    pub fn inspection(&self) -> Option<Value> {
        self.check.lock().as_ref().map(Check::view)
    }
    pub fn check_action(&self, desk: &Desk, action: &str, side: Option<usize>) -> Result<Value> {
        let mut serial = self.serial.lock();
        match action {
            "start" => {
                desk.check_calibration()?;
                ensure!(!self.measuring(), "Finish wheel calibration first");
                {
                    let state = self.state.lock();
                    ensure!(state.flx.len() == 1, "Connect one DDJ-FLX10 input first");
                    ensure!(
                        state.learn.is_none(),
                        "End MIDI Learn before checking controls"
                    );
                }
                ensure!(!self.checking(), "A control check is already running");
                self.reset_input(desk);
                let offsets = desk.jump_pages();
                *self.check.lock() = Some(Check::new(offsets));
                *serial = Instant::now();
            }
            "light" => {
                desk.check_calibration()?;
                ensure!(side.is_none_or(|i| i < 4), "Unknown deck");
                self.check
                    .lock()
                    .as_mut()
                    .context("Start the control check first")?
                    .lamp = side;
                self.out.lock().lights.invalidate();
            }
            "reset_jumps" => {
                let mut check = self.check.lock();
                let c = check.as_mut().context("Start the control check first")?;
                c.jumps.reset(c.count);
            }
            "save" => {
                let (count, actions, unique, rows, jumps) = {
                    let check = self.check.lock();
                    let c = check.as_ref().context("Start the control check first")?;
                    (
                        c.count,
                        c.actions,
                        c.seen.len(),
                        c.rows.clone(),
                        c.jumps.report(),
                    )
                };
                drop(serial);
                let folder = desk.root.join("Checks");
                fs::create_dir_all(&folder)?;
                let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
                let path = folder.join(format!("FLX10-{now}.json"));
                let file = fs::File::create_new(&path)?;
                let report = json!({"source":"DDJ-FLX10 MIDI E1","simulated":!desk.qa.is_empty(),
                    "version":env!("CARGO_PKG_VERSION"),"count":count,"actions":actions,"unique":unique,
                    "dropped":count-rows.len() as u64,"rows":rows,"jumps":jumps});
                use std::io::Write;
                let mut w = std::io::BufWriter::new(file);
                serde_json::to_writer_pretty(&mut w, &report)?;
                w.flush()?;
                return Ok(json!(path));
            }
            "stop" => {
                if self.check.lock().take().is_some() {
                    // Discard partial high bytes and unmatched releases at
                    // the boundary between the check and the live decoder.
                    self.reset_input(desk);
                    *serial = Instant::now();
                    self.out.lock().lights.invalidate();
                }
            }
            _ => anyhow::bail!("Unknown controller check"),
        }
        Ok(Value::Null)
    }
    pub fn test_lights(&self) -> Option<feedback::Panel> {
        let i = self.check.lock().as_ref()?.lamp?;
        let mut p = feedback::Panel::default();
        let deck = &mut p.board.decks[i];
        deck.length = 48000 * 180;
        deck.pos = 48000. * 30.;
        deck.marks.bpm = 174.;
        deck.playing = true;
        deck.lock = true;
        p.camelot = true;
        p.lead = Some(i);
        p.key[i] = 2;
        p.phones.cue[i] = true;
        p.cue_bits[i] = 255;
        p.level[i] = 0.25;
        Some(p)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bench_is_bounded_pairs_bytes_and_does_not_log_non_controller_data() {
        let mut b = Check::new([[0; 8]; 2]);
        b.read(&[0xf2, 1, 2]);
        b.read(&[0x90, 13, 250]);
        b.read(&[0x90, 13]);
        assert_eq!(b.count, 0);
        for _ in 0..2050 {
            b.read(&[0xb3, 19, 64]);
            b.read(&[0xb3, 51, 1]);
        }
        assert_eq!(b.rows.len(), LIMIT);
        let view = b.view();
        assert_eq!(view["unique"], 2);
        assert_eq!(view["dropped"], 4);
        assert_eq!(view["last"]["target"], "d.fader");
        assert_eq!(view["last"]["fine"], true);
        assert!((view["last"]["value"].as_f64().unwrap() - 8193. / 16383.).abs() < 1e-8);
    }
}
