//! WinMM endpoints. Only the narrowly recognized, unambiguous model is
//! automatic. All other controllers require Learn or a remembered binding.
use super::{Desk, Midi, Port, feedback};
use anyhow::{Context, Result, ensure};
use midir::{Ignore, MidiInput, MidiInputConnection, MidiOutput, MidiOutputConnection};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs,
    sync::{
        Arc, Weak,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(default)]
pub struct Preferences {
    pub automatic: bool,
    pub feedback: bool,
    pub remaining: bool,
    pub fader_start: bool,
    pub ticks: u32,
}
// A panel may still have the previous poll when two controls are adjusted.
// Accept one intent at a time instead of an entire stale snapshot.
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Setting {
    Automatic(bool),
    Feedback(bool),
    Remaining(bool),
    FaderStart(bool),
    Ticks(u32),
}
impl Setting {
    pub(super) fn apply(self, mut current: Preferences) -> Result<Preferences> {
        match self {
            Self::Automatic(on) => current.automatic = on,
            Self::Feedback(on) => current.feedback = on,
            Self::Remaining(on) => current.remaining = on,
            Self::FaderStart(on) => current.fader_start = on,
            Self::Ticks(n) => {
                ensure!(
                    (120..=24000).contains(&n),
                    "Use 120 to 24000 jog counts per turn"
                );
                current.ticks = n;
            }
        }
        Ok(current)
    }
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            automatic: true,
            feedback: true,
            remaining: false,
            fader_start: false,
            ticks: 3600,
        }
    }
}
#[derive(Serialize)]
pub struct Nav {
    pub op: String,
    pub side: usize,
    pub value: i32,
}
type Wire = (Instant, Arc<str>, u64, [u8; 3]);
struct Input {
    _connection: MidiInputConnection<()>,
    generation: u64,
    profile: bool,
}
#[derive(Default)]
pub(super) struct Links {
    ins: HashMap<String, Input>,
    sender: Option<crossbeam_channel::Sender<Wire>>,
    overflow: Arc<AtomicBool>,
    sequence: u64,
}
#[derive(Default)]
pub(super) struct Output {
    connection: Option<(String, MidiOutputConnection)>,
    pub(super) lights: feedback::Driver,
}
impl Output {
    fn close(&mut self) {
        if let Some((_, mut conn)) = self.connection.take() {
            self.lights.dark();
            for packet in &self.lights.packets {
                if conn.send(packet).is_err() {
                    break;
                }
            }
        }
        self.lights.invalidate();
    }
    fn paint(&mut self, panel: Option<feedback::Panel>, prefs: Preferences) -> Result<()> {
        let Some((_, conn)) = self.connection.as_mut() else {
            return Ok(());
        };
        if let Some(p) = panel {
            self.lights.draw(p, prefs)
        } else {
            self.lights.dark()
        }
        for packet in &self.lights.packets {
            conn.send(packet).map_err(|e| anyhow::anyhow!("{e}"))?;
        }
        Ok(())
    }
}
#[derive(Default, Serialize, Clone, Copy)]
struct Turn {
    side: Option<u8>,
    ticks: i32,
}
impl Turn {
    fn read(&mut self, msg: &[u8]) {
        if let [s @ 0xb0..=0xb3, 0x21..=0x23, v @ 0..=127] = msg {
            let delta = i32::from(*v) - 64;
            if delta != 0 && *self.side.get_or_insert(s & 3) == s & 3 {
                self.ticks = self.ticks.saturating_add(delta)
            }
        }
    }
}
#[derive(Default, Serialize, Clone)]
pub(super) struct Status {
    turn: Option<Turn>,
    pub(super) stopped: bool,
    manual: bool,
    exiting: bool,
    device: Option<String>,
    lights: bool,
    notice: String,
    last: String,
    #[serde(skip)]
    delays: u64,
}
impl Midi {
    pub fn prefs(&self) -> Preferences {
        *self.settings.lock()
    }
    pub(super) fn diagnostic_status(&self) -> (bool, bool, u64) {
        let s = self.runtime.lock();
        (s.lights, !s.notice.is_empty(), s.delays)
    }
    pub fn report(&self) -> Value {
        let status = self.runtime.lock().clone();
        let ports = self.ports.lock().clone();
        let settings = self.prefs();
        let check = self.inspection();
        json!({"ports":ports,"mapping":&*self.state.lock(),"profile":status,"settings":settings,"check":check,"pinned":self.patch.lock().manual()})
    }
    pub(crate) fn configure(&self, desk: &Arc<Desk>, change: Setting) -> Result<()> {
        {
            let _write = self.writer.lock();
            let settings = change.apply(self.prefs())?;
            let f = self.path.with_file_name("controller.json");
            fs::write(
                f.with_extension("tmp"),
                serde_json::to_vec_pretty(&settings)?,
            )?;
            fs::rename(f.with_extension("tmp"), f)?;
            *self.settings.lock() = settings;
        }
        if matches!(change, Setting::Automatic(_) | Setting::Feedback(_)) && !Self::isolated(desk) {
            self.runtime.lock().stopped = false;
            self.rescan(desk)?;
        }
        Ok(())
    }
    pub fn calibrate(&self, desk: &Arc<Desk>, action: &str) -> Result<()> {
        let mut s = self.serial.lock();
        match action {
            "start" => {
                desk.check_calibration()?;
                ensure!(!self.checking(), "Finish checking controls first");
                let state = self.state.lock();
                ensure!(!state.flx.is_empty(), "Connect a DDJ-FLX10 first");
                ensure!(
                    state.learn.is_none(),
                    "End MIDI Learn before measuring a turn"
                );
                drop(state);
                self.reset_input(desk);
                self.runtime.lock().turn = Some(Turn::default());
            }
            "use" => {
                let measured = self
                    .runtime
                    .lock()
                    .turn
                    .context("Start a new turn first")?
                    .ticks
                    .unsigned_abs();
                ensure!(
                    (120..=24000).contains(&measured),
                    "Measure one complete turn on one wheel"
                );
                self.reset_input(desk);
                *s = Instant::now();
                drop(s);
                return self.configure(desk, Setting::Ticks(measured));
            }
            "cancel" => {
                // The MIDI panel sends cancel on every close. Preserve live
                // buttons, input routing and dual control outside calibration.
                if !self.measuring() {
                    return Ok(());
                }
                self.reset_input(desk);
            }
            _ => anyhow::bail!("Unknown calibration step"),
        }
        *s = Instant::now();
        Ok(())
    }
    pub fn measuring(&self) -> bool {
        self.runtime.lock().turn.is_some()
    }
    pub fn navigate(&self, op: &str, side: usize, value: i32) {
        let mut q = self.navigation.lock();
        if q.len() == 64 {
            q.clear();
            return;
        }
        q.push_back((
            Instant::now(),
            Nav {
                op: op.to_owned(),
                side,
                value,
            },
        ));
    }
    pub fn drain(&self, live: bool) -> Vec<Nav> {
        let mut q = self.navigation.lock();
        // Never act on a delayed Load after a stalled WebView or review.
        let stale = q
            .front()
            .is_some_and(|(at, _)| at.elapsed() > Duration::from_millis(450));
        if !live || stale {
            q.clear();
            return vec![];
        }
        q.drain(..).map(|(_, n)| n).collect()
    }
    pub fn feed(&self, desk: &Desk, port: &str, msg: &[u8]) -> Result<()> {
        self.received(desk, Instant::now(), port, msg)
    }
    fn received(&self, desk: &Desk, at: Instant, port: &str, msg: &[u8]) -> Result<()> {
        if self.trace.lock().read(at, port, msg) {
            return Ok(());
        }
        if let Some(check) = self.check.lock().as_mut() {
            if self.state.lock().flx.contains_key(port) {
                check.read(msg)
            }
            return Ok(());
        }
        if self.measuring() {
            if self.state.lock().flx.contains_key(port)
                && let Some(turn) = self.runtime.lock().turn.as_mut()
            {
                turn.read(msg);
            }
            return Ok(());
        }
        let gesture = self.state.lock().parse(port, msg);
        if let Some(g) = gesture {
            self.runtime.lock().last = g.target.clone();
            desk.midi_gesture(g)?
        }
        Ok(())
    }
    pub fn test_ports(&self) {
        let port = self.mock_input();
        let mut state = self.state.lock();
        state.flx.clear();
        state.flx.entry(port.id.clone()).or_default();
        self.runtime.lock().device = Some(port.label.clone());
        *self.ports.lock() = vec![
            port,
            Port {
                id: "lab-spare".into(),
                label: "Spare (simulated)".into(),
            },
        ];
    }
    pub fn test_message(&self, desk: &Desk, port: &str, packets: Vec<[u8; 3]>) -> Result<()> {
        ensure!(
            matches!(port, "lab-flx" | "lab-alt" | "lab-spare") && packets.len() <= 1024,
            "Unknown test input"
        );
        let _s = self.serial.lock();
        for msg in packets {
            self.feed(desk, port, &msg)?
        }
        Ok(())
    }
    pub(super) fn isolated(desk: &Desk) -> bool {
        !desk.qa.is_empty() || desk.root.join(".isolated").is_file()
    }
    pub fn start(desk: &Arc<Desk>) {
        if Self::isolated(desk) {
            if desk.flx_fixture() {
                desk.midi.test_ports();
                let weak = Arc::downgrade(desk);
                thread::spawn(move || {
                    while let Some(d) = weak.upgrade() {
                        d.midi.tick(&d);
                        drop(d);
                        thread::sleep(Duration::from_millis(20));
                    }
                });
            }
            return;
        }
        let weak = Arc::downgrade(desk);
        let (tx, rx) = crossbeam_channel::bounded::<Wire>(1024);
        desk.midi.open.lock().sender = Some(tx);
        // No disk IO, MIDI sends, audio locks or UI calls in a device callback.
        thread::spawn(move || {
            while let Ok((at, id, epoch, msg)) = rx.recv() {
                let Some(desk) = weak.upgrade() else { break };
                let m = &desk.midi;
                let mut ordered = m.serial.lock();
                // A control hit during inspection must never be processable live,
                // even if dispatch was stalled just as the check ended.
                if at < *ordered {
                    continue;
                }
                let links = m.open.lock();
                if !links
                    .ins
                    .get(id.as_ref())
                    .is_some_and(|p| p.generation == epoch)
                {
                    continue;
                }
                let lost = links.overflow.swap(false, Ordering::AcqRel);
                drop(links);
                if lost || at.elapsed() > Duration::from_millis(300) {
                    m.runtime.lock().delays += 1;
                    while rx.try_recv().is_ok() {}
                    m.reset_input(&desk);
                    *ordered = Instant::now();
                    desk.warn("MIDI input delayed. Held controls released. Press again.".into());
                    continue;
                }
                if let Err(e) = m.received(&desk, at, &id, &msg) {
                    desk.warn(e.to_string())
                }
            }
        });
        let weak = Arc::downgrade(desk);
        thread::spawn(move || {
            while let Some(desk) = weak.upgrade() {
                let m = &desk.midi;
                if m.runtime.lock().exiting {
                    break;
                }
                if let Err(e) = m.rescan(&desk) {
                    m.runtime.lock().notice = e.to_string()
                }
                drop(desk);
                thread::sleep(Duration::from_millis(1250));
            }
        });
        let weak = Arc::downgrade(desk);
        thread::spawn(move || {
            while let Some(desk) = weak.upgrade() {
                let m = &desk.midi;
                if m.runtime.lock().exiting {
                    break;
                }
                m.tick(&desk);
                if m.runtime.lock().lights {
                    let p = desk.feedback_panel();
                    let mut out = m.out.lock();
                    if let Err(e) = out.paint(p, m.prefs()) {
                        out.close();
                        let mut s = m.runtime.lock();
                        s.lights = false;
                        s.notice = format!("FLX10 feedback paused. {e}");
                    }
                }
                drop(desk);
                thread::sleep(Duration::from_millis(32));
            }
        });
    }
    fn tick(&self, desk: &Desk) {
        if let Some(_s) = self.serial.try_lock()
            && !self.measuring()
            && !self.checking()
        {
            desk.repeat_jumps(Instant::now())
        }
    }
    pub(super) fn reset_input(&self, desk: &Desk) {
        {
            let mut runtime = self.runtime.lock();
            runtime.turn = None;
            runtime.last.clear();
        }
        let mut s = self.state.lock();
        s.down.clear();
        s.suppressed.clear();
        if let Some(m) = s.learn.as_mut() {
            m.interrupted();
        }
        for f in s.flx.values_mut() {
            *f = Default::default()
        }
        drop(s);
        self.navigation.lock().clear();
        if let Some(check) = self.check.lock().as_mut() {
            check.disconnected()
        }
        desk.release_hardware();
    }
    pub fn shutdown(&self, desk: &Desk) {
        let _guard = self.guard.lock();
        self.runtime.lock().exiting = true;
        let _s = self.serial.lock();
        self.open.lock().ins.clear();
        self.out.lock().close();
        self.reset_input(desk);
    }
    pub fn connect(&self, weak: Weak<Desk>, enable: bool) -> Result<()> {
        let desk = weak.upgrade().context("Application closed")?;
        ensure!(
            !Self::isolated(&desk),
            "No physical ports in an isolated rehearsal"
        );
        {
            let mut s = self.runtime.lock();
            s.stopped = !enable;
            s.manual = enable;
        }
        self.rescan(&desk)
    }
    pub(super) fn rescan(&self, desk: &Desk) -> Result<()> {
        let _g = self.guard.lock();
        let run = self.runtime.lock().clone();
        if run.exiting {
            return Ok(());
        }
        let pref = self.prefs();
        let patch = self.patch.lock().clone();
        let remembered: HashSet<_> = self
            .state
            .lock()
            .controls
            .values()
            .map(|k| k.key.port.clone())
            .collect();
        let enabled = !run.stopped && (run.manual || pref.automatic || !remembered.is_empty());
        let mut wanted = vec![];
        let mut matches = 0;
        if enabled {
            let scan = MidiInput::new("Selecta inputs")?;
            for p in scan.ports() {
                let Ok(name) = scan.port_name(&p) else {
                    continue;
                };
                let native = pref.automatic && patch.accepts(true, &p.id(), &name);
                if native {
                    matches += 1;
                }
                if native || run.manual || remembered.contains(&p.id()) {
                    wanted.push((p, name, native))
                }
            }
        }
        let mut notice = String::new();
        if enabled && pref.automatic && patch.manual() && matches == 0 {
            notice = "Waiting for the selected input. Use MIDI ports to change it.".into();
        }
        if matches > 1 {
            notice =
                "Multiple FLX10 inputs. Choose one in MIDI ports to enable control and lights."
                    .into();
            for (_, _, profile) in &mut wanted {
                *profile = false
            }
            wanted.retain(|(p, _, _)| run.manual || remembered.contains(&p.id()));
        }
        let mut ports = vec![];
        let mut device = None;
        {
            let mut since = self.serial.lock();
            let mut links = self.open.lock();
            let before = links.ins.len();
            links.ins.retain(|id, open| {
                wanted
                    .iter()
                    .any(|(p, _, pro)| p.id() == *id && open.profile == *pro)
            });
            if before != links.ins.len() {
                let mut state = self.state.lock();
                state
                    .flx
                    .retain(|k, _| links.ins.get(k).is_some_and(|v| v.profile));
                drop(state);
                self.reset_input(desk);
                *since = Instant::now();
            }
            for (port, label, profile) in wanted {
                let id = port.id();
                if !links.ins.contains_key(&id) {
                    let tx = links.sender.clone().context("MIDI unavailable")?;
                    let overflow = links.overflow.clone();
                    let mut input = MidiInput::new("Selecta")?;
                    input.ignore(Ignore::TimeAndActiveSense);
                    let source: Arc<str> = Arc::from(id.as_str());
                    links.sequence += 1;
                    let epoch = links.sequence;
                    let connection = input.connect(
                        &port,
                        "Selecta",
                        move |_, msg, _| {
                            if let Some(data) = super::trace::channel(msg)
                                && tx
                                    .try_send((Instant::now(), source.clone(), epoch, data))
                                    .is_err()
                            {
                                overflow.store(true, Ordering::Release);
                            }
                        },
                        (),
                    );
                    match connection {
                        Ok(conn) => {
                            if profile {
                                self.state.lock().flx.insert(id.clone(), Default::default());
                            }
                            links.ins.insert(
                                id.clone(),
                                Input {
                                    _connection: conn,
                                    generation: epoch,
                                    profile,
                                },
                            );
                        }
                        Err(_) => {
                            notice = format!(
                                "{label} input unavailable. Close any application using this port."
                            );
                            continue;
                        }
                    }
                }
                if profile {
                    device = Some(label.clone())
                }
                ports.push(Port { id, label });
            }
        }
        *self.ports.lock() = ports;
        let mut out = self.out.lock();
        let mut desired = None;
        if device.is_some() && pref.feedback && patch.has_output() {
            let scan = MidiOutput::new("Selecta lights")?;
            let mut endpoints = scan.ports().into_iter().filter(|p| {
                scan.port_name(p)
                    .is_ok_and(|n| patch.accepts(false, &p.id(), &n))
            });
            if let Some(p) = endpoints.next()
                && endpoints.next().is_none()
            {
                desired = Some((scan, p))
            } else {
                notice =
                    "FLX10 input active. Choose an available light output in MIDI ports.".into()
            }
        }
        if out.connection.as_ref().map(|(id, _)| id.clone())
            != desired.as_ref().map(|(_, p)| p.id())
        {
            out.close();
            if let Some((scan, port)) = desired {
                match scan.connect(&port, "Selecta lights") {
                    Ok(conn) => out.connection = Some((port.id(), conn)),
                    Err(_) => notice = "FLX10 input active. Output port busy.".into(),
                }
            }
        }
        let mut status = self.runtime.lock();
        status.device = device;
        status.lights = out.connection.is_some();
        status.notice = notice;
        Ok(())
    }
}
