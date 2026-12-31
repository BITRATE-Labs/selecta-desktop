//! E1 input inspection. Collection is explicit, in memory and bounded.
//! A separate decoder sees only the selected controller, before overrides. A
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
    pub(super) model: Model,
    since: Instant,
    decoder: Mapping,
    count: u64,
    actions: u64,
    seen: HashSet<(u8, u8)>,
    rows: VecDeque<Row>,
    lamp: Option<usize>,
    key_step: u8,
    external: [bool; selecta_engine::DECKS],
    jumps: JumpCheck,
}
fn report_source(model: Model) -> String {
    let name = model.name();
    match model {
        Model::Denon(_) => format!("Denon DJ {name} MIDI"),
        Model::Kontrol(_) => format!("Traktor Kontrol {name} HID"),
        Model::Numark(_) => format!("Numark {name} MIDI"),
        Model::XdjAz => format!("{name} MIDI E1"),
        _ => format!("DDJ-{name} MIDI E1"),
    }
}
impl Check {
    fn new(model: Model, offsets: [[i16; 8]; 2]) -> Self {
        let mut decoder = Mapping::default();
        decoder.flx.insert("test".into(), model.decoder());
        Self {
            model,
            since: Instant::now(),
            decoder,
            count: 0,
            actions: 0,
            seen: HashSet::new(),
            rows: VecDeque::with_capacity(LIMIT),
            lamp: None,
            key_step: 0,
            external: [false; selecta_engine::DECKS],
            jumps: JumpCheck::new(model, offsets),
        }
    }
    pub(super) fn disconnected(&mut self) {
        self.lamp = None;
        self.key_step = 0;
        self.jumps.disconnect(None);
        self.decoder.down.clear();
        self.decoder.flx.insert("test".into(), self.model.decoder());
    }
    pub(super) fn read(&mut self, msg: &[u8]) {
        let [status, n, value] = *msg else { return };
        if !matches!(status & 0xf0, 0x80 | 0x90 | 0xb0 | 0xe0) || n >= 128 || value >= 128 {
            return;
        }
        if self.model == Model::Flx10
            && (0x90..=0x93).contains(&status)
            && (85..=87).contains(&n)
            && value != 0
        {
            self.external[usize::from(status & 3)] = n == 86;
        }
        let g = self.decoder.parse("test", msg);
        if let Some((deck, "layer")) = g.as_ref().and_then(|g| g.target.split_once('.'))
            && let Some(p) = deck_side(deck)
        {
            self.decoder.routing.layer(p);
        }
        self.count += 1;
        self.actions += u64::from(g.is_some());
        let key = if status < 0x90 { status + 16 } else { status };
        self.seen.insert((key, if key >= 0xe0 { 0 } else { n }));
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
        json!({"model":self.model,"count":self.count,"actions":self.actions,"unique":self.seen.len(),"dropped":self.count-self.rows.len() as u64,
            "jump": self.jumps.view(),
            "last":self.rows.iter().rev().find(|r|r.target.is_some()),
            "tail":self.rows.iter().rev().take(6).collect::<Vec<_>>(),"lamp":self.lamp,"key_step":self.key_step})
    }
}
impl Midi {
    pub fn checking(&self) -> bool {
        self.check.lock().is_some() || self.trace.lock().active()
    }
    pub fn inspection(&self) -> Option<Value> {
        let mut view = self.check.lock().as_ref().map(Check::view)?;
        view["meters"] = json!(self.out.lock().sweep.report);
        Some(view)
    }
    pub fn check_action(&self, desk: &Desk, action: &str, side: Option<usize>) -> Result<Value> {
        let mut serial = self.serial.lock();
        match action {
            "start" => {
                ensure!(!self.measuring(), "Finish wheel calibration first");
                let (model, sampler) = {
                    let state = self.state.lock();
                    ensure!(
                        state.flx.len() == 1,
                        "Connect one supported controller first"
                    );
                    ensure!(
                        state.learn.is_none(),
                        "End MIDI Learn before checking controls"
                    );
                    let decoder = state.flx.values().next().unwrap();
                    (decoder.model(), decoder.sampler())
                };
                ensure!(!self.checking(), "A control check is already running");
                self.set_aside(desk);
                let offsets = desk.jump_pages();
                let mut c = Check::new(model, offsets);
                if sampler {
                    c.decoder
                        .flx
                        .get_mut("test")
                        .unwrap()
                        .layer(&[0x93, 13, 127]);
                }
                c.external = desk.external_channels();
                self.out.lock().sweep.report = Default::default();
                *self.check.lock() = Some(c);
                *serial = Instant::now();
            }
            "sweep" => {
                let mut check = self.check.lock();
                let c = check.as_mut().context("Start the control check first")?;
                ensure!(c.model == Model::Flx10, "Select the FLX10 profile first");
                ensure!(
                    !c.external.contains(&true),
                    "Switch every channel to a USB input first"
                );
                self.out.lock().start_meters()?;
                c.lamp = None;
                c.key_step = 0;
            }
            "light" | "key" => {
                {
                    let mut state = self.check.lock();
                    let check = state.as_mut().context("Start the control check first")?;
                    ensure!(side.is_none_or(|i| i < check.model.decks()), "Unknown deck");
                    if action == "key" {
                        ensure!(
                            check.model == Model::Flx10,
                            "Select the FLX10 profile first"
                        );
                        let steps = feedback::KEY_STEPS.len() as u8;
                        check.key_step = check.key_step % steps + 1;
                        check.lamp = side.or(check.lamp).or(Some(0));
                    } else {
                        check.key_step = 0;
                        check.lamp = side;
                    }
                }
                let mut out = self.out.lock();
                out.cancel_meters();
                out.lights.invalidate();
            }
            "reset_jumps" => {
                let mut check = self.check.lock();
                let c = check.as_mut().context("Start the control check first")?;
                c.jumps.reset(c.count);
            }
            "save" => {
                let (model, count, actions, unique, rows, jumps, key_step) = {
                    let check = self.check.lock();
                    let c = check.as_ref().context("Start the control check first")?;
                    (
                        c.model,
                        c.count,
                        c.actions,
                        c.seen.len(),
                        c.rows.clone(),
                        c.jumps.report(),
                        c.key_step,
                    )
                };
                let meters = self.out.lock().sweep.report;
                drop(serial);
                let folder = desk.root.join("Checks");
                fs::create_dir_all(&folder)?;
                let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
                let name = model.name();
                let source = report_source(model);
                let path = folder.join(format!("{name}-{now}.json"));
                let file = fs::File::create_new(&path)?;
                let report = json!({"source":source,"simulated":!desk.qa.is_empty(),
                    "version":env!("CARGO_PKG_VERSION"),"count":count,"actions":actions,"unique":unique,
                    "dropped":count-rows.len() as u64,"rows":rows,"jumps":jumps,"meters":meters,"key_step":key_step});
                use std::io::Write;
                let mut w = std::io::BufWriter::new(file);
                serde_json::to_writer_pretty(&mut w, &report)?;
                w.flush()?;
                return Ok(json!(path));
            }
            "stop" => {
                if self.check.lock().is_some() {
                    self.give_back(desk);
                    *serial = Instant::now();
                }
            }
            _ => anyhow::bail!("Unknown controller check"),
        }
        Ok(Value::Null)
    }
    pub fn test_lights(
        &self,
        external: &mut [bool; selecta_engine::DECKS],
    ) -> Option<feedback::Panel> {
        let check = self.check.lock();
        let c = check.as_ref()?;
        *external = c.external;
        let i = c.lamp?;
        let mut p = feedback::Panel {
            external: c.external,
            ..Default::default()
        };
        let deck = &mut p.board.decks[i];
        deck.length = 48000 * 180;
        deck.pos = 48000. * 30.;
        deck.marks.bpm = 174.;
        deck.playing = true;
        deck.lock = true;
        p.camelot = true;
        p.lead = Some(i);
        p.key_step = c.key_step;
        // 4A, or Fm. Neither label can be mistaken for the other notation.
        p.key[i] = 18;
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
        let mut b = Check::new(Model::Flx10, [[0; 8]; 2]);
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
    #[test]
    fn jog_key_check_shows_one_known_key_on_one_deck() {
        let m = Midi::new(std::path::PathBuf::from("work/unopened/MIDI.json"));
        assert!(m.test_lights(&mut Default::default()).is_none());
        let mut c = Check::new(Model::Flx10, [[0; 8]; 2]);
        c.lamp = Some(0);
        c.key_step = 5;
        *m.check.lock() = Some(c);
        let p = m.test_lights(&mut Default::default()).unwrap();
        assert_eq!(p.key[0], feedback::key("4A"));
        assert_eq!(p.notation(), feedback::KEY_STEPS[4]);
        assert!(p.board.decks[0].ready() && !p.board.decks[1].ready());
        // A lost controller ends the step.
        m.check.lock().as_mut().unwrap().disconnected();
        assert!(m.test_lights(&mut Default::default()).is_none());
    }
}
