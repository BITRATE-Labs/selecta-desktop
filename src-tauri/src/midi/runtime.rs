//! WinMM endpoints. Only the narrowly recognized, unambiguous model is
//! automatic. All other controllers require Learn or a remembered binding.
use super::{Desk, Midi, Model, Port, feedback, profile, sweep};
use anyhow::{Context, Result, ensure};
use midir::{Ignore, MidiInput, MidiInputConnection, MidiOutput, MidiOutputConnection};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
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
    pub jog_media: bool,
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
    JogMedia(bool),
    FaderStart(bool),
    Ticks(u32),
}
impl Setting {
    pub(super) fn apply(self, mut current: Preferences) -> Result<Preferences> {
        match self {
            Self::Automatic(on) => current.automatic = on,
            Self::Feedback(on) => current.feedback = on,
            Self::Remaining(on) => current.remaining = on,
            Self::JogMedia(on) => current.jog_media = on,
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
            jog_media: true,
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
#[cfg(windows)]
mod screens;
/// How long a controller screen may go without asking for news.
const QUIET: Duration = Duration::from_secs(10);
type Wire = (Instant, Arc<str>, u64, [u8; 3]);
struct Input {
    _connection: MidiInputConnection<()>,
    generation: u64,
    profile: Option<Model>,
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
    pub(super) lights: profile::Lights,
    pub(super) sweep: sweep::Runner,
    external: [bool; selecta_engine::DECKS],
}
impl Output {
    pub(super) fn start_meters(&mut self) -> Result<()> {
        ensure!(
            self.connection.is_some() && self.lights.model() == Model::Flx10,
            "Connect the FLX10 light output first"
        );
        ensure!(!self.sweep.active(), "Meter check already running");
        ensure!(
            !self.external.contains(&true),
            "Switch every channel to a USB input first"
        );
        self.sweep.start(Instant::now());
        Ok(())
    }
    pub(super) fn cancel_meters(&mut self) {
        if !self.sweep.active() {
            return;
        }
        self.sweep.cancel(self.external, |p| {
            if let Some((_, conn)) = self.connection.as_mut() {
                conn.send(&p).map_err(|e| anyhow::anyhow!("{e}"))?;
            }
            Ok(())
        });
        self.lights.invalidate();
    }
    fn close(&mut self) {
        self.cancel_meters();
        self.external = [false; selecta_engine::DECKS];
        if let Some((_, mut conn)) = self.connection.take() {
            self.lights.dark();
            for packet in self.lights.packets() {
                if conn.send(packet).is_err() {
                    break;
                }
            }
        }
        self.lights.invalidate();
    }
    fn paint(
        &mut self,
        panel: Option<feedback::Panel>,
        prefs: Preferences,
        sampler: bool,
    ) -> Result<Duration> {
        let normal = Duration::from_millis(32);
        if let Some(p) = panel {
            self.external = p.external;
        }
        if self.sweep.active() && (panel.is_none() || self.external.contains(&true)) {
            self.cancel_meters();
        }
        let Some((_, conn)) = self.connection.as_mut() else {
            return Ok(normal);
        };
        if self.sweep.active()
            && let Some(delay) = self.sweep.tick(Instant::now(), |packet| {
                conn.send(&packet).map_err(|e| anyhow::anyhow!("{e}"))
            })?
        {
            if !self.sweep.active() {
                self.lights.invalidate();
            }
            return Ok(delay);
        }
        if let Some(p) = panel {
            self.lights.draw(p, prefs, sampler)
        } else {
            self.lights.dark()
        }
        for packet in self.lights.packets() {
            conn.send(packet).map_err(|e| anyhow::anyhow!("{e}"))?;
        }
        Ok(normal)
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
    model: Option<Model>,
    lights: bool,
    notice: String,
    screen_error: bool,
    last: String,
    #[serde(skip)]
    delays: u64,
    /// A recognized controller whose input another application holds.
    #[serde(skip)]
    busy: Option<String>,
    /// Every input label in the last scan, for the log.
    #[serde(skip)]
    seen: Vec<String>,
}
/// The recognized controller as the user sees it. One toast per change.
#[derive(Clone, Debug, Default, PartialEq)]
pub(super) enum Link {
    #[default]
    Absent,
    Busy(String),
    Connected(String),
}
impl Link {
    pub(super) fn announce(&self, before: &Self) -> Option<String> {
        match (before, self) {
            (a, b) if a == b => None,
            (_, Self::Busy(label)) => Some(format!(
                "{label} input unavailable. Close any application using this port."
            )),
            (Self::Busy(_), Self::Connected(label)) => Some(format!("{label} connected.")),
            _ => None,
        }
    }
}
impl Status {
    pub(super) fn link(&self) -> Link {
        match (&self.model, &self.device, &self.busy) {
            (Some(_), Some(device), _) => Link::Connected(device.clone()),
            (_, _, Some(label)) => Link::Busy(label.clone()),
            _ => Link::Absent,
        }
    }
}
/// Two supported controllers: the one in use keeps its profile, so a second one
/// can be plugged in and mapped mid-set. False if neither is in use yet.
fn keep_in_use(found: &mut [(String, &mut Option<Model>)], in_use: impl Fn(&str) -> bool) -> bool {
    let mut using = false;
    for (id, profile) in found {
        if profile.is_some() && !using && in_use(id) {
            using = true;
        } else {
            **profile = None;
        }
    }
    using
}
impl Midi {
    pub fn prefs(&self) -> Preferences {
        *self.settings.lock()
    }
    pub fn model(&self) -> Option<Model> {
        self.runtime.lock().model
    }
    pub(super) fn diagnostic_status(&self) -> (bool, bool, u64) {
        let s = self.runtime.lock();
        (s.lights, !s.notice.is_empty(), s.delays)
    }
    pub fn report(&self) -> Value {
        *self.asked.lock() = Instant::now();
        let status = self.runtime.lock().clone();
        let ports = self.ports.lock().clone();
        let settings = self.prefs();
        let check = self.inspection();
        let pickup = self.pickup.lock().preferences.clone();
        let pinned = self.patch.lock().manual();
        let state = self.state.lock();
        json!({"ports":ports,"device":state.controller(),"mapping":&*state,"profile":status,"settings":settings,"pickup":pickup,"check":check,"pinned":pinned})
    }
    pub(crate) fn configure(&self, desk: &Arc<Desk>, change: Setting) -> Result<()> {
        {
            let _write = self.writer.lock();
            let previous = self.prefs();
            let settings = change.apply(previous)?;
            self.preferences
                .record_options("midi.", &previous, &settings);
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
                ensure!(!self.checking(), "Finish checking controls first");
                let state = self.state.lock();
                ensure!(
                    !state.flx.is_empty(),
                    "Connect a supported controller first"
                );
                ensure!(
                    state.learn.is_none(),
                    "End MIDI Learn before measuring a turn"
                );
                drop(state);
                self.set_aside(desk);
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
                self.give_back(desk);
                *s = Instant::now();
                drop(s);
                return self.configure(desk, Setting::Ticks(measured));
            }
            "cancel" => {
                // The MIDI panel sends cancel on every close.
                if !self.measuring() {
                    return Ok(());
                }
                self.give_back(desk);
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
        // Combine consecutive detents, keeping the original stale-input deadline.
        // Reversals must clamp separately at the ends of the list.
        if op == "browse"
            && let Some((_, last)) = q.back_mut()
            && last.op == op
            && last.side == side
            && last.value.signum() == value.signum()
        {
            last.value = last.value.saturating_add(value);
            return;
        }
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
        let aside = self.aside();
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
        if self.state.lock().flx.contains_key(port)
            && let Some(turn) = self.runtime.lock().turn.as_mut()
        {
            turn.read(msg);
        }
        // A controller that connects reports every position. Nobody moved them.
        let offer = !self.pickup.lock().dumping(at);
        let Some(g) = self.state.lock().read(port, msg, offer) else {
            return Ok(());
        };
        if aside {
            self.pickup.lock().observe(port, &g);
        }
        // The controller reports where its switches are when it connects.
        // That is nobody turning on a microphone. An Off after an On is a
        // hand on the switch, whenever it comes.
        if g.target == "mix.mic" {
            let mut pickup = self.pickup.lock();
            let was_on = std::mem::replace(&mut pickup.mic_on, g.value > 0.);
            let report = pickup.reporting(at);
            drop(pickup);
            if report && g.value > 0. && !aside {
                desk.mic_switch_waits();
            }
            if report && (g.value > 0. || !was_on) {
                return Ok(());
            }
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
    /// MIDI Learn, a check, a measured turn or Diagnostics has the controller.
    /// The music plays on and nothing here moves it, except to let go.
    pub(crate) fn aside(&self) -> bool {
        self.measuring() || self.checking() || self.state.lock().learn.is_some()
    }
    pub(super) fn set_aside(&self, desk: &Desk) {
        *self.asked.lock() = Instant::now();
        self.pickup.lock().switches.clear();
        self.boundary(desk);
    }
    /// Whichever tool had the controller is done. Call with `serial` held and
    /// drop what arrived before.
    pub(super) fn give_back(&self, desk: &Desk) {
        self.state.lock().learn = None;
        self.trace.lock().stop();
        self.runtime.lock().turn = None;
        if self.check.lock().take().is_some() {
            let mut out = self.out.lock();
            out.cancel_meters();
            out.lights.invalidate();
        }
        self.boundary(desk);
        let live = desk.on_air();
        let (waits, switches) = {
            let mut p = self.pickup.lock();
            (p.rejoin(live), std::mem::take(&mut p.switches))
        };
        // Applying a switch now could change the sound, so the DJ does it.
        let missed = switches
            .iter()
            .any(|(target, x)| desk.switch(target, *x).is_some_and(|now| now != *x));
        let mut news = String::from("Controller back.");
        if waits {
            news += " Match faders and knobs to the screen.";
        }
        if missed {
            news += " Move changed switches away and back.";
        }
        if waits || missed {
            desk.warn(news);
        }
    }
    fn boundary(&self, desk: &Desk) {
        self.state.lock().boundary();
        self.runtime.lock().last.clear();
        self.navigation.lock().clear();
        desk.let_go();
    }
    pub fn test_packets(&self, panel: Option<feedback::Panel>) -> Vec<[u8; 3]> {
        let Some(panel) = panel else { return vec![] };
        let (model, sampler) = {
            let state = self.state.lock();
            let Some(decoder) = state.flx.values().next() else {
                return vec![];
            };
            (decoder.model(), decoder.sampler())
        };
        let mut lights = model.lights();
        lights.draw(panel, self.prefs(), sampler);
        lights.packets().to_vec()
    }
    pub fn test_ports(&self) {
        let port = self.mock_input();
        let model = self
            .patch
            .lock()
            .input_model(&port.id, &port.label)
            .unwrap_or_default();
        let mut state = self.state.lock();
        state.flx.clear();
        state.flx.insert(port.id.clone(), model.decoder());
        state.restore(&self.path);
        drop(state);
        let mut status = self.runtime.lock();
        status.device = Some(port.label.clone());
        status.model = Some(model);
        drop(status);
        *self.ports.lock() = vec![
            port,
            Port {
                id: "lab-spare".into(),
                label: "Spare (simulated)".into(),
            },
        ];
    }
    /// Connected again, and about to report every position.
    #[cfg(test)]
    pub(crate) fn test_replug(&self) {
        self.test_ports();
        self.pickup.lock().begin_dump();
    }
    /// The controller screen stopped asking.
    #[cfg(test)]
    pub(crate) fn test_quiet(&self) {
        *self.asked.lock() -= QUIET;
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
    pub(crate) fn isolated(desk: &Desk) -> bool {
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
        #[cfg(windows)]
        screens::start(desk);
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
            let mut link = Link::Absent;
            while let Some(desk) = weak.upgrade() {
                let m = &desk.midi;
                if m.runtime.lock().exiting {
                    break;
                }
                let scan = m.rescan(&desk);
                if let Err(e) = &scan {
                    m.runtime.lock().notice = e.to_string()
                }
                let s = m.runtime.lock().clone();
                let now = s.link();
                if let Some(message) = now.announce(&link) {
                    desk.warn(message)
                }
                link = now;
                crate::logs::changed(
                    "midi",
                    &format!(
                        "midi: controller {:?} {:?} · profiles {} · open {} · lights {} · seen [{}] · {}",
                        link,
                        s.model,
                        crate::flags::on(crate::flags::Flag::Flx),
                        m.ports.lock().len(),
                        s.lights,
                        s.seen.join(", "),
                        s.notice
                    ),
                );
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
                let mut delay = Duration::from_millis(32);
                if m.runtime.lock().lights {
                    let p = desk.feedback_panel();
                    let sampler = m.state.lock().flx.values().any(profile::Decoder::sampler);
                    let prefs = m.prefs();
                    let mut out = m.out.lock();
                    match out.paint(p, prefs, sampler) {
                        Ok(next) => delay = next,
                        Err(e) => {
                            out.close();
                            let mut s = m.runtime.lock();
                            s.lights = false;
                            s.notice = format!("Controller feedback paused. {e}");
                        }
                    }
                }
                drop(desk);
                thread::sleep(delay);
            }
        });
    }
    fn tick(&self, desk: &Desk) {
        let Some(mut serial) = self.serial.try_lock() else {
            return;
        };
        if !self.aside() {
            desk.repeat_jumps(Instant::now())
        } else if self.asked.lock().elapsed() > QUIET {
            // The screen is gone. The DJ needs the controller back.
            self.give_back(desk);
            *serial = Instant::now();
            crate::logs::line("midi: the controller screen stopped, so its controller is back");
        }
    }
    /// The controller is gone, or its messages were lost.
    pub(crate) fn reset_input(&self, desk: &Desk) {
        let measuring = {
            let mut runtime = self.runtime.lock();
            runtime.last.clear();
            runtime.turn.take().is_some()
        };
        if measuring {
            let live = desk.on_air();
            self.pickup.lock().rejoin(live);
        }
        let mut s = self.state.lock();
        s.down.clear();
        s.suppressed.clear();
        if let Some(m) = s.learn.as_mut() {
            m.interrupted();
        }
        for f in s.flx.values_mut() {
            f.reset()
        }
        drop(s);
        self.navigation.lock().clear();
        if let Some(check) = self.check.lock().as_mut() {
            check.disconnected()
        }
        self.out.lock().cancel_meters();
        desk.release_hardware();
    }
    /// Only learned inputs are gone. The controller still has the mix, its
    /// microphone switch and its layers.
    pub(crate) fn lost_spares(&self, desk: &Desk, gone: &[String]) {
        let mut s = self.state.lock();
        s.down.retain(|k| !gone.contains(&k.port));
        s.suppressed.retain(|k| !gone.contains(&k.port));
        if let Some(m) = s.learn.as_mut() {
            m.interrupted();
        }
        drop(s);
        self.pickup.lock().lost(gone);
        desk.let_go();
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
        let mut seen = vec![];
        let mut busy = None;
        if enabled {
            let scan = MidiInput::new("Selecta inputs")?;
            for p in scan.ports() {
                let Ok(name) = scan.port_name(&p) else {
                    continue;
                };
                seen.push(name.clone());
                let native = if pref.automatic {
                    patch.input_model(&p.id(), &name)
                } else {
                    None
                };
                if native.is_some() {
                    matches += 1;
                }
                if native.is_some() || run.manual || remembered.contains(&p.id()) {
                    wanted.push((p, name, native))
                }
            }
        }
        let mut notice = String::new();
        if enabled && pref.automatic && patch.manual() && matches == 0 {
            notice = "Waiting for the selected input. Use MIDI ports to change it.".into();
        }
        if matches > 1 {
            let using = {
                let links = self.open.lock();
                let mut found: Vec<_> = wanted.iter_mut().map(|(p, _, m)| (p.id(), m)).collect();
                keep_in_use(&mut found, |id| {
                    links.ins.get(id).is_some_and(|open| open.profile.is_some())
                })
            };
            notice = if using {
                "Another supported controller is connected. To switch, choose it in MIDI ports."
            } else {
                "Multiple supported controllers. Choose one in MIDI ports."
            }
            .into();
            wanted.retain(|(p, _, profile)| {
                profile.is_some() || run.manual || remembered.contains(&p.id())
            });
        }
        let mut ports = vec![];
        let mut device = None;
        let mut active_model = None;
        let mut fresh = false;
        {
            let mut since = self.serial.lock();
            let mut links = self.open.lock();
            let (mut gone, mut main) = (vec![], false);
            links.ins.retain(|id, open| {
                let keep = wanted
                    .iter()
                    .any(|(p, _, pro)| p.id() == *id && open.profile == *pro);
                if !keep {
                    gone.push(id.clone());
                    main |= open.profile.is_some();
                }
                keep
            });
            if main {
                let mut state = self.state.lock();
                state
                    .flx
                    .retain(|k, _| links.ins.get(k).is_some_and(|v| v.profile.is_some()));
                state.restore(&self.path);
                drop(state);
                self.reset_input(desk);
            } else if !gone.is_empty() {
                self.lost_spares(desk, &gone);
            }
            if !gone.is_empty() {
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
                            if let Some(model) = profile {
                                let mut state = self.state.lock();
                                state.flx.insert(id.clone(), model.decoder());
                                state.restore(&self.path);
                                fresh = true;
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
                            if profile.is_some() {
                                busy = Some(label.clone())
                            }
                            notice = format!(
                                "{label} input unavailable. Close any application using this port."
                            );
                            continue;
                        }
                    }
                }
                if profile.is_some() {
                    active_model = profile;
                    device = Some(label.clone())
                }
                ports.push(Port { id, label });
            }
        }
        *self.ports.lock() = ports;
        let mut out = self.out.lock();
        let mut desired = None;
        // The output is also needed with lights off, to ask for positions.
        if let Some(model) = active_model
            && patch.has_output()
        {
            let scan = MidiOutput::new("Selecta lights")?;
            let mut endpoints = scan.ports().into_iter().filter(|p| {
                scan.port_name(p)
                    .is_ok_and(|n| patch.accepts_lights(&p.id(), &n, model))
            });
            if let Some(p) = endpoints.next()
                && endpoints.next().is_none()
            {
                desired = Some((scan, p, model))
            } else if pref.feedback {
                notice = "Choose the controller’s light output in MIDI ports.".into()
            }
        }
        let lights = desired.as_ref().filter(|_| pref.feedback);
        if out
            .connection
            .as_ref()
            .map(|(id, _)| (id.clone(), out.lights.model()))
            != lights.map(|(_, p, model)| (p.id(), *model))
        {
            out.close();
            if pref.feedback
                && let Some((scan, port, model)) = desired.take()
            {
                out.lights = model.lights();
                match scan.connect(&port, "Selecta lights") {
                    Ok(conn) => {
                        out.connection = Some((port.id(), conn));
                        fresh = true;
                    }
                    Err(_) => notice = "Light output busy.".into(),
                }
            }
        }
        // A new input or output: adopt the hardware's switch and fader positions.
        // The reply is ordinary input and goes through the usual mapping.
        if fresh && let Some(request) = active_model.and_then(Model::state_request) {
            self.pickup.lock().begin_dump();
            let sent = if let Some((_, conn)) = out.connection.as_mut() {
                conn.send(request).is_ok()
            } else if let Some((scan, port, _)) = desired
                && let Ok(mut conn) = scan.connect(&port, "Selecta positions")
            {
                conn.send(request).is_ok()
            } else {
                false
            };
            if sent {
                crate::logs::line("midi: asked the controller for its control positions");
            }
        }
        let mut status = self.runtime.lock();
        status.device = device;
        status.model = active_model;
        status.lights = out.connection.is_some();
        status.notice = notice;
        status.busy = busy;
        status.seen = seen;
        Ok(())
    }
}
#[cfg(test)]
#[test]
fn a_second_supported_controller_leaves_the_one_in_use_alone() {
    let mut pair = [Some(Model::Flx4), Some(Model::Flx10)];
    let ids = ["new", "used"].map(str::to_owned);
    let mut settle = |used: &str| {
        let mut found: Vec<_> = ids.iter().cloned().zip(pair.iter_mut()).collect();
        let using = keep_in_use(&mut found, |id| id == used);
        (using, pair)
    };
    assert_eq!(settle("used"), (true, [None, Some(Model::Flx10)]));
    assert_eq!(settle("neither"), (false, [None, None]));
}
