//! WASAPI streams are pinned to the devices selected at open. No default-device
//! fallback is allowed for a disconnected cue endpoint.
mod asio;
pub(crate) use asio::probe_entry;
mod desktop_cue;
mod duplex;
mod microphone;
pub use microphone::Saved as SavedMic;
mod signals;
mod virtual_device;
use anyhow::{Context, Result, bail, ensure};
use cpal::{
    FromSample, SampleFormat,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use crossbeam_channel::{Receiver, Sender, bounded};
use parking_lot::Mutex;
use selecta_desk::Speakers;
use selecta_engine::{
    rate::DeviceRate,
    take::{Live, Player},
    *,
};
use selecta_room::scheduler::audio as join_audio_task;
use serde::{Deserialize, Serialize};
pub use signals::Beat;
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

#[derive(Clone)]
pub enum Source {
    Live(Arc<Mutex<Live>>),
    Review(Arc<Mutex<Player>>),
}
impl Source {
    /// Device-rate correction follows only the room clock. All decks, headphones
    /// and the output pairs use one conversion phase. Recorded frames stay native.
    fn clock_ratio(&self) -> Option<f64> {
        match self {
            Self::Live(l) => l.lock().clock.as_ref().map(|g| g.ratio()),
            Self::Review(_) => None,
        }
    }
    pub fn render(&self, frames: &mut [Output]) {
        match self {
            Self::Live(l) => l.lock().render(frames),
            Self::Review(r) => r.lock().render(frames),
        }
    }
    fn render_device(
        &self,
        frames: &mut [Output],
        line: LineFeed<'_>,
        eq: &mut MonitorEq,
        desktop: &desktop_cue::Bus,
        separate: bool,
        speaker_cue: bool,
    ) -> bool {
        match self {
            Self::Live(l) => {
                let mut live = l.lock();
                let previewing = live.drop_preview.as_mut().is_some_and(|preview| {
                    if preview.speaker_cue != speaker_cue || !(separate || speaker_cue) {
                        preview.stop();
                    }
                    preview.position().is_some()
                });
                live.render_local(frames, line);
                // The recorder, Stage and OBS have already taken the clean master.
                eq.speakers(frames, &live.mix.phones.eq);
                desktop.mix(frames, live.mix.phones.level);
                live.monitor_spectrum.write(frames);
                let h = &live.mix.phones;
                previewing
                    || h.cue.contains(&true)
                    || h.sampler
                    || (line.mic && line.controls.mic_cue)
            }
            Self::Review(p) => {
                *eq = MonitorEq::default();
                p.lock().render(frames);
                for frame in frames {
                    frame.booth = frame.master.map(|v| v * line.controls.booth);
                }
                false
            }
        }
    }
}
pub type Route = Arc<Mutex<Source>>;

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Choice {
    /// The Windows microphone this computer remembers. See `Status::mic_open`.
    #[serde(default)]
    pub microphone: String,
    #[serde(default)]
    pub speaker_cue: bool,
    pub main: String,
    pub phones: String,
    pub pair: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asio: Option<asio::Patch>,
}
impl Choice {
    /// Driver inputs stay connected until the driver is reopened without them.
    pub fn wired(&self) -> bool {
        self.asio.as_ref().is_some_and(asio::Patch::armed)
    }
    fn same_outputs(&self, other: &Self) -> bool {
        self.asio.is_none()
            && other.asio.is_none()
            && (&self.main, &self.phones, self.pair, self.speaker_cue)
                == (&other.main, &other.phones, other.pair, other.speaker_cue)
    }
}
#[derive(Clone, Serialize)]
pub struct DeviceInfo {
    pub name: String,
    pub channels: usize,
    pub rate: u32,
}
#[derive(Clone, Default, Serialize)]
pub struct Status {
    #[serde(skip)]
    pub desktop: desktop_cue::Bus,
    pub choice: Choice,
    pub devices: Vec<DeviceInfo>,
    pub microphones: Vec<String>,
    pub running: bool,
    pub continuing: bool,
    pub separate: bool,
    pub detail: String,
    pub error: String,
    pub overloads: u64,
    /// The chosen Windows microphone is open, perhaps muted.
    pub mic_open: bool,
    pub mic_error: String,
    #[serde(skip)]
    mic_gate: Arc<AtomicBool>,
    #[serde(skip)]
    mic_peak: Arc<AtomicU32>,
    #[serde(skip)]
    pulse: Arc<signals::Pulse>,
    #[serde(skip)]
    pub simulated: Option<Vec<f32>>,
}
impl Status {
    // Only a previously opened WASAPI master can opt into recovery.
    // Never resolve a new default device or retry an explicit failed switch.
    fn retry_output(&self) -> Option<Choice> {
        (self.continuing
            && !self.running
            && self.choice.asio.is_none()
            && !self.choice.main.is_empty())
        .then(|| self.choice.clone())
    }
    pub fn mixing(&self) -> bool {
        self.running || self.continuing
    }
    /// After a failed switch, keep trying the Windows output that worked before it.
    fn keep_trying(&mut self, req: &Request) -> bool {
        if !req.fallback || req.choice.asio.is_some() || !self.continuing {
            return false;
        }
        self.choice = req.choice.clone();
        self.error = RETRY_NOTICE.into();
        self.retry_output().is_some()
    }
}
#[derive(Default)]
pub struct InputProbe {
    epoch: Option<Instant>,
    armed: Option<Instant>,
    received_ms: f64,
    pub result: Option<(f64, Stereo, f64)>,
    pub peak: f32,
}
impl InputProbe {
    pub fn arm(&mut self) -> f64 {
        let now = Instant::now();
        self.armed = Some(now);
        self.result = None;
        self.received_ms = 0.;
        now.duration_since(*self.epoch.get_or_insert(now))
            .as_secs_f64()
            * 1000.
    }
    pub fn pressed(&mut self) {
        if let Some(begin) = self.armed {
            self.received_ms = begin.elapsed().as_secs_f64() * 1000.;
        }
    }
    fn observe(&mut self, block: &[Output]) {
        for f in block {
            self.peak = self.peak.max(f.master[0].abs()).max(f.master[1].abs());
            if (f.phones[0] != 0. || f.phones[1] != 0.)
                && let Some(sent) = self.armed.take()
            {
                self.result = Some((
                    sent.elapsed().as_secs_f64() * 1000.,
                    f.phones,
                    self.received_ms,
                ));
            }
        }
    }
}
// WASAPI normally drives the mixer. If its pinned endpoint goes away,
// keep producing native-rate master packets without opening another device.
#[derive(Clone)]
struct Backup {
    active: Arc<Mutex<bool>>,
    wake: Sender<()>,
}
impl Backup {
    fn new(route: Route) -> Self {
        let active = Arc::new(Mutex::new(false));
        let clock = active.clone();
        let (wake, rx) = bounded(1);
        thread::Builder::new()
            .name("master-clock".into())
            .spawn(move || {
                let mut block = [Output::default(); 240];
                while rx.recv().is_ok() {
                    join_audio_task();
                    let mut deadline = Instant::now();
                    loop {
                        let running = clock.lock();
                        if !*running {
                            break;
                        }
                        // Hold the handoff lock for just one block. A returning
                        // device takes ownership before its first render.
                        let src = route.lock().clone();
                        let ratio = src.clock_ratio().unwrap_or(1.);
                        if matches!(src, Source::Live(_)) {
                            src.render(&mut block)
                        }
                        drop(running);
                        deadline += Duration::from_secs_f64(block.len() as f64 / (HZ * ratio));
                        let now = Instant::now();
                        if now.saturating_duration_since(deadline) > Duration::from_millis(40) {
                            deadline = now;
                        }
                        match rx.recv_timeout(deadline.saturating_duration_since(now)) {
                            Err(crossbeam_channel::RecvTimeoutError::Disconnected) => return,
                            Ok(()) => deadline = Instant::now(),
                            _ => {}
                        }
                    }
                }
            })
            .expect("master clock thread");
        Self { active, wake }
    }
    fn start(&self) {
        let mut active = self.active.lock();
        if !*active {
            *active = true;
            let _ = self.wake.try_send(());
        }
    }
    fn stop(&self) {
        *self.active.lock() = false;
    }
}

/// The scenario for the tray: no audio thread and no devices.
pub const TRAY: &str = "tray";

pub struct Audio {
    test_device: Option<virtual_device::Device>,
    trial_times: Option<Receiver<[u64; 3]>>,
    pub probe: Option<Arc<Mutex<InputProbe>>>,
    pub status: Arc<Mutex<Status>>,
    pub local: Arc<Mutex<LocalControls>>,
    isolated: bool,
    access: Arc<Mutex<()>>,
    tx: Sender<Request>,
    saved_mic: Arc<Mutex<SavedMic>>,
    // The latest mic and cue press, so a slow opening cannot undo a newer one.
    presses: [AtomicU64; 2],
}
#[derive(Default)]
struct Request {
    choice: Choice,
    /// Open this microphone, or close it when empty. The output plays on.
    mic: Option<String>,
    /// Reopening the previous output after a failed switch.
    fallback: bool,
    done: Option<Sender<Result<()>>>,
}
impl Request {
    fn answer(&self, result: Result<()>) {
        if let Some(ch) = &self.done {
            let _ = ch.try_send(result);
        }
    }
}

impl Audio {
    pub(crate) fn lab_blocks(&self) -> Result<Vec<[u64; 3]>> {
        let rx = self.trial_times.as_ref().context("Missing lab clock")?;
        Ok(rx.try_iter().collect())
    }
    pub(crate) fn capture_device(&self, root: &std::path::Path, start: bool) -> Result<u32> {
        self.test_device
            .as_ref()
            .context("Virtual device unavailable")?
            .capture(root, start)
    }
    pub fn new(source: Route, scenario: &str, speakers: f32, mic: SavedMic) -> Self {
        let saved_mic = Arc::new(Mutex::new(mic));
        let qa = !scenario.is_empty() && scenario != "probe";
        let probe = (scenario == "response").then(|| Arc::new(Mutex::new(InputProbe::default())));
        let observer = probe.clone();
        let test_device = virtual_device::Probe::for_trial(scenario);
        let tap = test_device.clone();
        // One bounded observation channel for the explicit motion lab only.
        let (block_log, trial_times) = if scenario == "motion-one" {
            let (tx, rx) = bounded(24_000);
            (Some(tx), Some(rx))
        } else {
            (None, None)
        };
        let (tx, rx) = bounded::<Request>(2);
        let status = Arc::new(Mutex::new(Status::default()));
        if scenario == TRAY {
            // Nothing receives a request, so no device can ever open.
            return Self {
                test_device,
                trial_times,
                probe,
                status,
                local: Arc::new(Mutex::new(LocalControls::default())),
                isolated: true,
                access: Arc::new(Mutex::new(())),
                tx,
                saved_mic,
                presses: Default::default(),
            };
        }
        let (ready, opened) = bounded(1);
        let remembered = saved_mic.clone();
        let shared = status.clone();
        let local = Arc::new(Mutex::new(LocalControls {
            speakers,
            ..Default::default()
        }));
        let controls = local.clone();
        let access = Arc::new(Mutex::new(()));
        thread::Builder::new()
            .name("windows-audio".into())
            .spawn(move || {
                if qa {
                    simulate(
                        source,
                        shared,
                        observer,
                        controls,
                        rx,
                        TrialOutput {
                            tap,
                            block_log,
                            ready,
                        },
                        &remembered,
                    );
                    return;
                }
                let backup = Backup::new(source.clone());
                let mut streams = None;
                let mut next = None;
                let mut recoverable = false;
                let mut mic = microphone::Mic::default();
                loop {
                    let mut req = if let Some(req) = next.take() {
                        req
                    } else {
                        match rx.recv_timeout(Duration::from_secs(3)) {
                            Ok(req) => req,
                            Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break,
                            Err(crossbeam_channel::RecvTimeoutError::Timeout) => {
                                mic.tidy(&controls, &shared);
                                if recoverable {
                                    let retry = shared.lock().retry_output();
                                    if let Some(choice) = retry {
                                        drop(streams.take());
                                        microphone::mute(&controls);
                                        let was = open_mic_name(&shared);
                                        // Keep the backup rendering through failed attempts.
                                        // The first real output callback takes the clock back.
                                        if let Ok((v, plug)) = open(
                                            choice,
                                            &source,
                                            &shared,
                                            controls.clone(),
                                            backup.clone(),
                                        ) {
                                            streams = Some(v);
                                            mic.replug(plug, was, &controls, &shared);
                                        } else {
                                            backup.start();
                                            let mut x = shared.lock();
                                            x.running = false;
                                            x.continuing = true;
                                            x.separate = false;
                                            x.error = RETRY_NOTICE.into();
                                        }
                                    }
                                }
                                continue;
                            }
                        }
                    };
                    if let Some(name) = &req.mic {
                        req.answer(if name.is_empty() {
                            mic.close(&controls, &shared);
                            Ok(())
                        } else {
                            mic.open(name, &controls, &shared)
                        });
                        continue;
                    }
                    if req.choice.asio.is_none() {
                        req.choice.microphone = remembered.lock().device.clone();
                    }
                    let was = open_mic_name(&shared);
                    mic.close(&controls, &shared);
                    recoverable = false;
                    // An ASIO stream has already closed itself by now. Its status has not.
                    let switching = shared.lock().mixing();
                    drop(streams.take());
                    if switching {
                        // Hold the room, recording and decks on one clock until
                        // the new device renders its first block.
                        backup.start();
                    }
                    {
                        let mut state = shared.lock();
                        let devices = std::mem::take(&mut state.devices);
                        let microphones = std::mem::take(&mut state.microphones);
                        *state = Status {
                            devices,
                            microphones,
                            choice: Choice {
                                microphone: req.choice.microphone.clone(),
                                ..Default::default()
                            },
                            detail: "Opening audio…".into(),
                            ..Default::default()
                        };
                    }
                    let result = if req.choice.asio.is_some() {
                        asio::run(&req, &source, &shared, &controls, &rx, &backup).map(
                            |following| {
                                next = following;
                            },
                        )
                    } else {
                        open(
                            req.choice.clone(),
                            &source,
                            &shared,
                            controls.clone(),
                            backup.clone(),
                        )
                        .map(|(v, plug)| {
                            streams = Some(v);
                            recoverable = true;
                            mic.replug(plug, was, &controls, &shared);
                            req.answer(Ok(()));
                        })
                    };
                    if let Err(e) = result {
                        if switching {
                            backup.start();
                        }
                        let mut x = shared.lock();
                        x.desktop.stop();
                        x.running = false;
                        x.separate = false;
                        x.continuing = *backup.active.lock();
                        x.detail = if x.continuing {
                            "Master running without speakers"
                        } else {
                            "Audio stopped"
                        }
                        .into();
                        x.error = format!("{e}. Cue muted. Retry in Audio.");
                        x.choice.asio = None;
                        recoverable = x.keep_trying(&req);
                        controls.lock().mic = 0;
                        req.answer(Err(e));
                    }
                }
            })
            .expect("audio control thread");
        if qa {
            // A lab action can query the cue route as soon as Desk::new
            // returns. Only the virtual device needs a startup handshake.
            opened.recv().expect("virtual audio setup stopped");
        } else {
            let _ = tx.send(Request::default());
        }
        Self {
            test_device,
            trial_times,
            probe,
            status,
            tx,
            local,
            access,
            isolated: qa,
            saved_mic,
            presses: Default::default(),
        }
    }
    /// An input that could be heard: driver inputs, or a Windows mic that is
    /// on or cued. An open mic that is Off counts as nothing.
    pub fn armed(&self) -> bool {
        self.status.lock().choice.wired() || self.mic_live()
    }
    /// Whether the audience, or the DJ's headphones, get the mic now.
    pub fn mic_view(&self) -> serde_json::Value {
        let (local, chosen) = (*self.local.lock(), self.mic_enabled());
        serde_json::json!({
            "on_air": chosen && local.mic > 0,
            "in_headphones": chosen && local.mic_cue,
        })
    }
    fn mic_live(&self) -> bool {
        let local = *self.local.lock();
        (local.mic > 0 || local.mic_cue) && self.mic_enabled()
    }
    /// A room and a replay have no place for a live input. The first sentence
    /// is the one `src/stop-rules.ts` can offer to clear.
    pub fn inputs_off(&self) -> Result<()> {
        ensure!(
            !self.status.lock().choice.wired(),
            "Disconnect line and mic inputs in Audio first"
        );
        ensure!(
            !self.mic_live(),
            "Turn off your microphone and line inputs first"
        );
        Ok(())
    }
    pub fn mic_ready(&self) -> bool {
        let s = self.status.lock();
        s.mic_open || s.choice.asio.as_ref().is_some_and(|p| p.mic.is_some())
    }
    /// Open the chosen microphone, muted. Decks play on.
    pub fn open_mic(&self) -> Result<()> {
        let _guard = self.access.lock();
        if self.mic_ready() {
            return Ok(());
        }
        let name = self.status.lock().choice.microphone.clone();
        ensure!(!name.is_empty(), "Choose a microphone in Audio first");
        self.set_mic(name)
    }
    /// Remember a microphone and open it, muted. Empty forgets it.
    pub fn choose_mic(&self, name: &str) -> Result<()> {
        let _guard = self.access.lock();
        ensure!(
            self.status.lock().choice.asio.is_none(),
            "Choose the driver's mic input under Local line and mic inputs"
        );
        self.set_mic(name.to_owned())?;
        self.status.lock().choice.microphone = name.to_owned();
        self.status.lock().mic_error.clear();
        self.saved_mic.lock().device = name.to_owned();
        Ok(())
    }
    fn set_mic(&self, name: String) -> Result<()> {
        self.send(Request {
            mic: Some(name),
            ..Default::default()
        })
    }
    /// At once for anyone listening. The audio thread lets the device go.
    pub fn close_mic(&self) {
        self.mic_off();
        self.local.lock().mic_cue = false;
        // Nothing to say otherwise, least of all to a running ASIO driver.
        if std::mem::take(&mut self.status.lock().mic_open) {
            // A busy audio thread tidies it up within three seconds.
            let _ = self.tx.try_send(Request {
                mic: Some(String::new()),
                ..Default::default()
            });
        }
    }
    pub fn mic_off(&self) {
        for press in &self.presses {
            press.fetch_add(1, Ordering::AcqRel);
        }
        self.local.lock().mic = 0;
    }
    /// A ticket for a press that may have to wait for the device.
    pub fn press(&self, cue: bool) -> u64 {
        self.presses[usize::from(cue)].fetch_add(1, Ordering::AcqRel) + 1
    }
    pub fn latest(&self, cue: bool, ticket: u64) -> bool {
        self.presses[usize::from(cue)].load(Ordering::Acquire) == ticket
    }
    pub fn saved_mic(&self) -> SavedMic {
        self.saved_mic.lock().clone()
    }
    /// Remember how it went on air. True when that is new.
    pub fn mic_mode(&self, mode: u8) -> bool {
        std::mem::replace(&mut self.saved_mic.lock().mode, mode) != mode
    }
    /// The loudest input sample since the last call.
    pub fn mic_peak(&self) -> f32 {
        let peak = self.status.lock().mic_peak.clone();
        f32::from_bits(peak.swap(0, Ordering::Relaxed))
    }
    /// The same outputs with another microphone need no new output stream.
    pub fn only_mic_changes(&self, c: &Choice) -> bool {
        let s = self.status.lock();
        c.same_outputs(&s.choice) && c.microphone != s.choice.microphone
    }
    pub fn mic_enabled(&self) -> bool {
        let s = self.status.lock();
        !s.choice.microphone.is_empty() || s.choice.asio.as_ref().is_some_and(|p| p.mic.is_some())
    }
    /// A microphone or line input that can be heard now.
    pub fn input_live(&self) -> bool {
        let local = *self.local.lock();
        (local.mic > 0 && self.mic_enabled())
            || (0..DECKS).any(|i| local.input[i] == 1 && self.input_enabled(i))
    }
    pub fn input_enabled(&self, i: usize) -> bool {
        self.status
            .lock()
            .choice
            .asio
            .as_ref()
            .is_some_and(|p| p.channels[i].is_some())
    }
    pub fn local_control(&self, name: &str, i: usize, value: f64) -> Result<()> {
        ensure!(i < DECKS && value.is_finite(), "Invalid local input");
        if name == "mic" && value > 0. && !self.mic_enabled() {
            return Ok(());
        }
        if name == "miccue" && value > 0. {
            ensure!(
                {
                    let s = self.status.lock();
                    s.separate || (s.running && s.choice.speaker_cue)
                },
                "Choose a cue output first"
            );
            ensure!(self.mic_enabled(), "Choose a microphone first");
        }
        if matches!(name, "mic" | "miccue") {
            ensure!(value <= 0. || self.mic_ready(), "The microphone is closed");
            self.press(name == "miccue");
        }
        let mut p = self.local.lock();
        match name {
            "input" if matches!(value, 0. | 1. | 2.) => p.input[i] = value as u8,
            "line" if i >= 2 => p.line[i] = value > 0.,
            "mic" if matches!(value, 0. | 1. | 2.) => p.mic = value as u8,
            "miccue" => p.mic_cue = value > 0.,
            "booth" => p.booth = value.clamp(0., 1.) as f32,
            "miclow" => p.mic_low = value.clamp(0., 2.) as f32,
            "michigh" => p.mic_high = value.clamp(0., 2.) as f32,
            "miclevel" => p.mic_level = value.clamp(0., 1.5) as f32,
            _ => bail!("Unknown external signal control"),
        }
        Ok(())
    }
    pub fn drivers(&self) -> Result<Vec<String>> {
        if !crate::flags::on(crate::flags::Flag::Asio) {
            Ok(vec![])
        } else if self.isolated {
            Ok(vec![asio::simulated().driver])
        } else {
            asio::list()
        }
    }
    pub fn inspect(&self, name: String) -> Result<asio::Inventory> {
        ensure!(
            crate::flags::on(crate::flags::Flag::Asio),
            "ASIO is off in this build"
        );
        let _guard = self.access.lock();
        if let Some(p) = &self.status.lock().choice.asio
            && p.device.driver == name
        {
            return Ok(p.device.clone());
        }
        if self.isolated {
            ensure!(name == asio::simulated().driver, "Unknown virtual driver");
            return Ok(asio::simulated());
        }
        thread::spawn(move || asio::inspect(&name))
            .join()
            .unwrap_or_else(|_| bail!("ASIO inspection failed"))
            .map_err(|e| self.unchanged(e))
    }
    /// The new driver failed before the working output was closed.
    fn unchanged(&self, why: anyhow::Error) -> anyhow::Error {
        let s = self.status.lock();
        if s.running {
            kept(&s.choice, &why)
        } else {
            why
        }
    }
    /// List the Windows outputs again, for one plugged in after launch.
    /// The open streams are untouched.
    pub fn refresh(&self) -> Result<()> {
        if self.isolated {
            self.status.lock().microphones = vec![microphone::TEST.into()];
            return Ok(());
        }
        // A fresh thread, as for ASIO inspection: never the caller's COM state.
        let (found, inputs) = thread::spawn(|| -> Result<(Vec<DeviceInfo>, Vec<String>)> {
            let host = cpal::host_from_id(cpal::HostId::Wasapi)?;
            let inputs = host
                .input_devices()
                .into_iter()
                .flatten()
                .filter_map(|d| d.name().ok())
                .collect();
            Ok((outputs(&host)?.into_iter().map(|d| d.0).collect(), inputs))
        })
        .join()
        .map_err(|_| anyhow::anyhow!("Could not list audio outputs"))??;
        let mut s = self.status.lock();
        s.devices = found;
        s.microphones = inputs;
        Ok(())
    }
    /// `ready` runs after any driver check, just before the working output closes.
    pub fn change(&self, c: Choice, ready: impl Fn() -> Result<()>) -> Result<()> {
        let _guard = self.access.lock();
        ensure!(
            !c.speaker_cue || (c.asio.is_none() && c.phones.is_empty() && c.pair == 0),
            "Choose one cue output"
        );
        let previous = {
            let s = self.status.lock();
            // A lost Windows output that is being retried counts too.
            (s.running || s.retry_output().is_some()).then(|| s.choice.clone())
        };
        if let Some(ref p) = c.asio {
            ensure!(
                crate::flags::on(crate::flags::Flag::Asio),
                "ASIO is off in this build"
            );
            ensure!(
                c.main.is_empty() && c.phones.is_empty() && c.pair == 0 && c.microphone.is_empty(),
                "Choose a single Windows audio driver"
            );
            if self.isolated {
                p.check(&asio::simulated())?
            } else {
                p.check(&p.device)?;
                // Do not open a second instance of an active single-client driver.
                let current = self.status.lock().choice.asio.clone();
                if current
                    .as_ref()
                    .is_none_or(|a| a.device.driver != p.device.driver)
                {
                    asio::check_driver(p).map_err(|e| self.unchanged(e))?;
                }
            }
        }
        ready()?;
        // A fresh physical switch or explicit UI action is required after
        // arming a new microphone route.
        microphone::mute(&self.local);
        let Err(e) = self.request(c, false) else {
            return Ok(());
        };
        let Some(previous) = previous else {
            bail!("{e}. Cue muted. Retry in Audio.")
        };
        if let Err(again) = self.request(previous.clone(), true) {
            if self.status.lock().retry_output().is_some() {
                bail!("{e}. Selecta keeps trying {}.", previous.main)
            }
            bail!("{e}. The previous output did not reopen ({again}). Choose one in Audio.")
        }
        Err(kept(&previous, &e))
    }
    fn request(&self, choice: Choice, fallback: bool) -> Result<()> {
        self.send(Request {
            choice,
            fallback,
            ..Default::default()
        })
    }
    fn send(&self, request: Request) -> Result<()> {
        let (done, rx) = bounded(1);
        self.tx
            .try_send(Request {
                done: Some(done),
                ..request
            })
            .map_err(|_| anyhow::anyhow!("Wait for audio setup"))?;
        rx.recv().context("Audio setup stopped")?
    }
}

/// The Windows microphone to bring across to a new output.
fn open_mic_name(status: &Mutex<Status>) -> Option<String> {
    let s = status.lock();
    s.mic_open.then(|| s.choice.microphone.clone())
}

fn kept(previous: &Choice, why: &anyhow::Error) -> anyhow::Error {
    let name = match &previous.asio {
        Some(p) => &p.device.driver,
        None if previous.main.is_empty() => "the previous output",
        None => &previous.main,
    };
    let why = why.to_string();
    anyhow::anyhow!(
        "Still playing through {name} because the new output did not open: {}.",
        why.trim_end_matches('.')
    )
}

struct TrialOutput {
    tap: Option<virtual_device::Device>,
    block_log: Option<Sender<[u64; 3]>>,
    ready: Sender<()>,
}

fn simulate(
    source: Route,
    shared: Arc<Mutex<Status>>,
    observer: Option<Arc<Mutex<InputProbe>>>,
    controls: Arc<Mutex<LocalControls>>,
    rx: Receiver<Request>,
    trial: TrialOutput,
    remembered: &Mutex<SavedMic>,
) {
    let TrialOutput {
        tap,
        block_log,
        ready,
    } = trial;
    let scheduled = join_audio_task();
    let mut device =
        tap.map(|p| virtual_device::DeviceOutput::new(p, source.clone(), controls.clone()));
    let virtual_pairs = || Status {
        running: true,
        separate: true,
        detail: if scheduled {
            "Isolated render • virtual pairs • MMCSS"
        } else {
            "Isolated render • virtual pairs"
        }
        .into(),
        choice: Choice {
            microphone: remembered.lock().device.clone(),
            ..Default::default()
        },
        ..Default::default()
    };
    *shared.lock() = virtual_pairs();
    let mut pulse = shared.lock().pulse.observer(RATE);
    let _ = ready.send(());
    let start = Instant::now();
    let mut block = [Output::default(); 240];
    let mut count = 0u64;
    let mut patched = None;
    loop {
        match rx.try_recv() {
            Ok(req) if req.mic.is_some() => {
                let name = req.mic.as_deref().unwrap_or_default();
                let known = name.is_empty() || name == microphone::TEST;
                if known {
                    microphone::mute(&controls);
                    shared.lock().mic_open = !name.is_empty();
                }
                req.answer(if known {
                    Ok(())
                } else {
                    Err(anyhow::anyhow!("Reconnect the selected microphone"))
                });
            }
            Ok(req) => {
                if let Some(p) = &req.choice.asio {
                    patched = Some((
                        duplex::Pump::new(source.clone(), p.clone(), controls.clone()),
                        duplex::Simulation::new(p),
                    ));
                    *shared.lock() = Status::default();
                    asio::opened(&mut shared.lock(), &req.choice, p.frames)
                } else {
                    patched = None;
                    *shared.lock() = virtual_pairs();
                }
                let hz = req.choice.asio.as_ref().map_or(RATE, |p| p.device.rate);
                pulse = shared.lock().pulse.observer(hz);
                req.answer(Ok(()));
            }
            Err(crossbeam_channel::TryRecvError::Disconnected) => break,
            _ => (),
        }
        let asked = Instant::now();
        if let Some((pump, buffers)) = &mut patched {
            pump.run(buffers);
            pulse(buffers.output[0].len(), asked);
            let mut state = shared.lock();
            let values = state
                .simulated
                .get_or_insert_with(|| vec![0.; buffers.output.len()]);
            for (value, channel) in values.iter_mut().zip(&buffers.output) {
                *value = channel[0]
            }
            count += buffers.output[0].len() as u64;
        } else if let Some(output) = device.as_mut() {
            count += 240;
            pulse(output.next(count), asked);
        } else {
            // No probes, channel allocation or timing work on the real output path.
            let before = block_log.as_ref().map(|_| start.elapsed());
            let route = source.lock().clone();
            route.render(&mut block);
            pulse(block.len(), asked);
            if let (Some(tx), Some(began)) = (&block_log, before) {
                let _ = tx.try_send([
                    count,
                    began.as_micros() as u64,
                    start.elapsed().as_micros() as u64,
                ]);
            }
            if let Some(p) = &observer {
                p.lock().observe(&block)
            }
            count += 240;
        }
        let next = Duration::from_secs_f64(count as f64 / HZ);
        thread::sleep(next.saturating_sub(start.elapsed()));
    }
}

fn outputs(
    host: &cpal::Host,
) -> Result<Vec<(DeviceInfo, cpal::Device, cpal::SupportedStreamConfig)>> {
    let mut devices = vec![];
    for d in host.output_devices()? {
        if let (Ok(name), Ok(cfg)) = (d.name(), d.default_output_config())
            && cfg.channels() >= 2
        {
            devices.push((
                DeviceInfo {
                    name,
                    channels: cfg.channels() as usize,
                    rate: cfg.sample_rate().0,
                },
                d,
                cfg,
            ));
        }
    }
    Ok(devices)
}

const RETRY_NOTICE: &str = "Speakers disconnected. Retrying while the master mix continues.";

fn open(
    mut choice: Choice,
    route: &Route,
    state: &Arc<Mutex<Status>>,
    controls: Arc<Mutex<LocalControls>>,
    backup: Backup,
) -> Result<(Vec<cpal::Stream>, microphone::Plug)> {
    let host = cpal::host_from_id(cpal::HostId::Wasapi)?;
    let devices = outputs(&host)?;
    state.lock().devices = devices.iter().map(|x| x.0.clone()).collect();
    if choice.main.is_empty() {
        choice.main = host
            .default_output_device()
            .context("Select an active stereo device")?
            .name()?;
    }
    let find = |name: &str| -> Result<usize> {
        let mut it = devices.iter().enumerate().filter(|(_, d)| d.0.name == name);
        let i = it
            .next()
            .context("Output unavailable. Reconnect it or choose another device")?
            .0;
        ensure!(
            it.next().is_none(),
            "Duplicate device names. Give the endpoints distinct names in Windows"
        );
        Ok(i)
    };
    let (main, d, cfg) = &devices[find(&choice.main)?];
    ensure!(
        (8000..=384000).contains(&main.rate),
        "Unsupported master output rate"
    );
    let pair = choice.pair;
    let second = !choice.phones.is_empty();
    ensure!(
        pair == 0 || (!second && pair * 2 + 1 < main.channels),
        "Select an unused stereo pair"
    );
    ensure!(
        !second || choice.main != choice.phones,
        "Headphones need a different endpoint or channel pair"
    );
    let mut streams = vec![];
    let (tx, rx) = bounded::<Stereo>(1920);
    let gate = Arc::new(AtomicBool::new(second || pair > 0));
    let lost = Arc::new(AtomicBool::new(false));
    let on_loss = |main_lost: bool| {
        let backup = backup.clone();
        let failed = lost.clone();
        let gate = gate.clone();
        let state = state.clone();
        move |e: cpal::StreamError| {
            gate.store(false, Ordering::Release);
            let mut x = state.lock();
            x.separate = false;
            x.desktop.stop();
            if main_lost {
                failed.store(true, Ordering::Release);
                backup.start();
                x.running = false;
                x.continuing = true;
                x.error = RETRY_NOTICE.into();
                return;
            }
            if x.continuing {
                return;
            }
            x.error = format!("Phones disconnected. Cue muted. Retry in Audio. {e}");
        }
    };
    if second {
        let (info, device, config) = &devices[find(&choice.phones)?];
        ensure!(
            (8000..=384000).contains(&info.rate),
            "Unsupported headphone output rate"
        );
        let mut read = Monitor::new(rx, main.rate, info.rate, gate.clone());
        streams.push(build(
            device,
            config,
            None,
            move |s| {
                let v = read.next();
                s[..2].copy_from_slice(&v);
            },
            on_loss(false),
        )?);
    }
    let (plug, socket) = microphone::socket();
    let mut render = Renderer::new(route.clone(), main.rate, controls);
    render.mic = Some(socket);
    render.desktop = state.lock().desktop.clone();
    render.speaker_cue = choice.speaker_cue;
    render.separate = gate.clone();
    let enabled = gate.clone();
    let mut handoff = Some(backup.clone());
    let failed = lost.clone();
    streams.push(build(
        d,
        cfg,
        Some(state.lock().pulse.clone()),
        move |s| {
            if failed.load(Ordering::Acquire) {
                return;
            }
            if let Some(clock) = handoff.take() {
                clock.stop();
            }
            let f = render.next();
            let active = enabled.load(Ordering::Acquire);
            route_frame(s, &f, if active { pair } else { 0 });
            if active && second {
                let _ = tx.try_send(f.phones);
            }
        },
        on_loss(true),
    )?);
    let mut x = state.lock();
    x.choice = choice;
    x.running = !lost.load(Ordering::Acquire);
    if x.running && (!second || gate.load(Ordering::Acquire)) {
        x.error.clear();
    }
    x.continuing = !x.running;
    x.separate = gate.load(Ordering::Acquire);
    x.detail = format!("WASAPI  •  {} Hz  •  {} ch", main.rate, main.channels);
    for stream in &streams {
        stream.play()?
    }
    Ok((streams, plug))
}

fn route_frame(s: &mut [f32], o: &Output, pair: usize) {
    s.fill(0.);
    s[..2].copy_from_slice(&o.master);
    if pair > 0 && pair * 2 + 1 < s.len() {
        s[pair * 2..pair * 2 + 2].copy_from_slice(&o.phones);
    }
}
fn build(
    device: &cpal::Device,
    cfg: &cpal::SupportedStreamConfig,
    pulse: Option<Arc<signals::Pulse>>,
    mut fill: impl FnMut(&mut [f32]) + Send + 'static,
    err: impl FnMut(cpal::StreamError) + Send + 'static,
) -> Result<cpal::Stream> {
    let n = cfg.channels() as usize;
    ensure!((2..=64).contains(&n), "Unsupported channel layout");
    let spec = cfg.config();
    let mut observe = pulse.map(|p| p.observer(cfg.sample_rate().0));
    macro_rules! run {
        ($ty:ty) => {
            device.build_output_stream(
                &spec,
                move |data: &mut [$ty], _| {
                    let asked = Instant::now();
                    join_audio_task();
                    for frame in data.chunks_exact_mut(n) {
                        let mut s = [0f32; 64];
                        fill(&mut s[..n]);
                        for (dst, sample) in frame.iter_mut().zip(s) {
                            *dst = <$ty as FromSample<f32>>::from_sample_(sample);
                        }
                    }
                    if let Some(observe) = observe.as_mut() {
                        observe(data.len() / n, asked);
                    }
                },
                err,
                None,
            )?
        };
    }
    Ok(match cfg.sample_format() {
        SampleFormat::F32 => run!(f32),
        SampleFormat::I16 => run!(i16),
        SampleFormat::I32 => run!(i32),
        SampleFormat::U16 => run!(u16),
        _ => bail!("Select a floating-point or PCM output"),
    })
}

// Small pull cache limits callback locking. Playback positions stay at 48 kHz.
// EQ runs at mixer rate. Speaker volume follows device-rate conversion.
struct Renderer {
    separate: Arc<AtomicBool>,
    desktop: desktop_cue::Bus,
    speaker_cue: bool,
    cue_mix: f32,
    mic: Option<microphone::Socket>,
    route: Route,
    controls: Arc<Mutex<LocalControls>>,
    speakers: Speakers,
    eq: MonitorEq,
    block: [Output; 96],
    at: usize,
    speed: f64,
    base: f64,
    frac: f64,
    output: DeviceRate<2>,
}
impl Renderer {
    fn new(route: Route, rate: u32, controls: Arc<Mutex<LocalControls>>) -> Self {
        let speakers = Speakers::new(rate, controls.lock().speakers);
        Self {
            route,
            controls,
            speakers,
            eq: MonitorEq::default(),
            desktop: Default::default(),
            speaker_cue: false,
            separate: Arc::new(AtomicBool::new(false)),
            cue_mix: 0.,
            mic: None,
            block: [Output::default(); 96],
            at: 96,
            speed: HZ / rate as f64,
            base: HZ / rate as f64,
            frac: 1.,
            output: DeviceRate::new(RATE, rate),
        }
    }
    fn next(&mut self) -> Output {
        while self.frac >= 1. {
            if self.at == self.block.len() {
                if let Some(c) = self.controls.try_lock() {
                    self.speakers.set(c.speakers);
                }
                let src = self.route.lock().clone();
                let ratio = src.clock_ratio();
                self.output.follow(ratio.is_some());
                self.speed = self.base * ratio.unwrap_or(1.);
                let mic = self.mic.as_mut().and_then(microphone::Socket::feed);
                let selected = if let Some(mic) = mic {
                    let controls = *self.controls.lock();
                    let mut frames = [ExternalFrame::default(); 96];
                    mic.read(&mut frames);
                    src.render_device(
                        &mut self.block,
                        LineFeed {
                            frames: &frames,
                            mic: mic.open(),
                            controls,
                            ..Default::default()
                        },
                        &mut self.eq,
                        &self.desktop,
                        self.separate.load(Ordering::Acquire),
                        self.speaker_cue,
                    )
                } else {
                    src.render_device(
                        &mut self.block,
                        LineFeed::default(),
                        &mut self.eq,
                        &self.desktop,
                        self.separate.load(Ordering::Acquire),
                        self.speaker_cue,
                    )
                };
                // Crossfade the device copy over 5 ms after all master taps.
                if self.speaker_cue {
                    let target = if selected { 1. } else { 0. };
                    for frame in &mut self.block {
                        self.cue_mix += (target - self.cue_mix).clamp(-1. / 240., 1. / 240.);
                        for (sample, cue) in frame.master.iter_mut().zip(frame.phones) {
                            *sample += (cue - *sample) * self.cue_mix;
                        }
                    }
                }
                self.at = 0;
            }
            let sample = self.block[self.at];
            self.output.push([sample.master, sample.phones]);
            self.at += 1;
            self.frac -= 1.;
        }
        let [master, phones] = self.output.at(self.frac);
        self.frac += self.speed;
        Output {
            // The hardware receives bounded levels even when a band-limited
            // reconstruction overshoots between two full-scale samples.
            master: self.speakers.output(master),
            phones: phones.map(|x| x.clamp(-1., 1.)),
            ..Default::default()
        }
    }
}

struct Monitor {
    rx: Receiver<Stereo>,
    rate: f64,
    frac: f64,
    stream: DeviceRate<1>,
    gate: Arc<AtomicBool>,
}
impl Monitor {
    fn new(rx: Receiver<Stereo>, master_rate: u32, rate: u32, gate: Arc<AtomicBool>) -> Self {
        Self {
            rx,
            rate: master_rate as f64 / rate as f64,
            frac: 1.,
            stream: DeviceRate::new(master_rate, rate),
            gate,
        }
    }
    fn next(&mut self) -> Stereo {
        if !self.gate.load(Ordering::Acquire) {
            return [0.; 2];
        }
        while self.frac >= 1. {
            self.stream.push([self.rx.try_recv().unwrap_or_default()]);
            self.frac -= 1.;
        }
        let value = self.stream.at(self.frac)[0].map(|x| x.clamp(-1., 1.));
        self.frac += self.rate;
        value
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn recovery_preserves_routes_and_never_selects_the_default() {
        let mut s = super::Status {
            continuing: true,
            ..Default::default()
        };
        assert!(s.retry_output().is_none());
        s.choice.main = "Virtual Desktop".into();
        s.choice.phones = "Shure".into();
        // Repeated failed lookups must not consume or change the route.
        for gap in [18, 59] {
            for _ in (0..gap).step_by(3) {
                assert_eq!(s.retry_output().unwrap().main, "Virtual Desktop");
            }
        }
        let r = s.retry_output().unwrap();
        assert_eq!(
            (r.main.as_str(), r.phones.as_str()),
            ("Virtual Desktop", "Shure")
        );
        s.running = true;
        assert!(s.retry_output().is_none());
        s.running = false;
        s.continuing = false;
        assert!(s.retry_output().is_none());
    }

    use super::*;
    /// Control surface only. The closure stands in for the device thread.
    fn fake(
        choice: Choice,
        mut open: impl FnMut(&Choice) -> Result<()> + Send + 'static,
    ) -> (Audio, Receiver<Choice>) {
        let (tx, rx) = bounded::<Request>(2);
        let (seen, log) = bounded(8);
        let status = Arc::new(Mutex::new(Status {
            running: true,
            choice,
            ..Default::default()
        }));
        let shared = status.clone();
        thread::spawn(move || {
            while let Ok(req) = rx.recv() {
                *shared.lock() = Status::default();
                let result = open(&req.choice);
                if result.is_ok() {
                    let mut s = shared.lock();
                    s.running = true;
                    s.choice = req.choice.clone();
                } else {
                    let mut s = shared.lock();
                    s.continuing = true;
                    s.keep_trying(&req);
                }
                seen.send(req.choice.clone()).unwrap();
                req.answer(result);
            }
        });
        let audio = Audio {
            test_device: None,
            trial_times: None,
            probe: None,
            status,
            local: Default::default(),
            isolated: true,
            access: Default::default(),
            tx,
            saved_mic: Default::default(),
            presses: Default::default(),
        };
        (audio, log)
    }
    fn windows() -> Choice {
        Choice {
            main: "Speakers".into(),
            phones: "Shure".into(),
            ..Default::default()
        }
    }
    fn virtual_asio() -> Choice {
        Choice {
            asio: Some(asio::Patch {
                device: asio::simulated(),
                frames: 240,
                master: 0,
                phones: Some(1),
                booth: None,
                channels: [None; DECKS],
                mic: None,
            }),
            ..Default::default()
        }
    }

    #[test]
    fn failed_asio_open_returns_to_the_previous_outputs_and_says_why() {
        let (audio, log) = fake(windows(), |c| {
            ensure!(c.asio.is_none(), "The driver is busy.");
            Ok(())
        });
        let why = audio.change(virtual_asio(), || Ok(())).unwrap_err();
        assert_eq!(
            why.to_string(),
            "Still playing through Speakers because the new output did not open: The driver is busy."
        );
        assert!(log.recv().unwrap().asio.is_some());
        let back = log.recv().unwrap();
        assert_eq!(
            (back.main, back.phones),
            ("Speakers".into(), "Shure".into())
        );
        assert!(audio.status.lock().running);
        assert!(log.try_recv().is_err());
    }

    #[test]
    fn failed_windows_open_returns_to_asio() {
        let (audio, _log) = fake(virtual_asio(), |c| {
            ensure!(c.asio.is_some(), "Output unavailable");
            Ok(())
        });
        assert!(audio.change(windows(), || Ok(())).is_err());
        assert!(audio.status.lock().choice.asio.is_some());
    }

    #[test]
    fn a_lost_windows_output_is_still_retried_after_a_failed_asio_switch() {
        let (audio, log) = fake(windows(), |_| bail!("Unplugged"));
        {
            let mut s = audio.status.lock();
            s.running = false;
            s.continuing = true;
        }
        let why = audio.change(virtual_asio(), || Ok(())).unwrap_err();
        assert_eq!(why.to_string(), "Unplugged. Selecta keeps trying Speakers.");
        assert!(log.recv().unwrap().asio.is_some());
        assert_eq!(log.recv().unwrap().main, "Speakers");
        let retry = audio.status.lock().retry_output().unwrap();
        assert_eq!(
            (retry.main, retry.phones),
            ("Speakers".into(), "Shure".into())
        );
        // An output the DJ chose that never opened is not retried.
        let (audio, _log) = fake(virtual_asio(), |_| bail!("Unplugged"));
        assert!(audio.change(windows(), || Ok(())).is_err());
        assert!(audio.status.lock().retry_output().is_none());
    }

    #[test]
    fn closing_a_closed_microphone_never_reaches_the_running_driver() {
        let (audio, log) = fake(virtual_asio(), |_| Ok(()));
        audio.close_mic();
        assert!(log.recv_timeout(Duration::from_millis(100)).is_err());
        audio.status.lock().mic_open = true;
        audio.close_mic();
        assert!(log.recv_timeout(Duration::from_secs(5)).is_ok());
    }

    #[test]
    fn a_microphone_that_does_not_reopen_with_the_output_is_closed() {
        let (audio, _log) = fake(windows(), |_| Ok(()));
        audio.status.lock().mic_open = true;
        assert!(audio.mic_ready());
        let (plug, _socket) = microphone::socket();
        microphone::Mic::default().replug(
            plug,
            Some("No such microphone here".into()),
            &audio.local,
            &audio.status,
        );
        assert!(!audio.mic_ready());
        let why = audio.status.lock().mic_error.clone();
        assert!(why.starts_with("Microphone unavailable."), "{why}");
    }

    #[test]
    fn a_failure_before_the_switch_says_what_still_plays() {
        let (audio, _log) = fake(windows(), |_| Ok(()));
        let why = || anyhow::anyhow!("Could not open DDJ-FLX10.");
        assert_eq!(
            audio.unchanged(why()).to_string(),
            "Still playing through Speakers because the new output did not open: Could not open DDJ-FLX10."
        );
        audio.status.lock().running = false;
        assert_eq!(
            audio.unchanged(why()).to_string(),
            "Could not open DDJ-FLX10."
        );
    }

    #[test]
    fn a_deck_started_during_the_driver_check_keeps_the_output() {
        let (audio, log) = fake(windows(), |_| Ok(()));
        let busy = || bail!("Decks started playing. Audio unchanged.");
        assert!(audio.change(virtual_asio(), busy).is_err());
        assert!(log.try_recv().is_err());
        assert_eq!(audio.status.lock().choice.main, "Speakers");
    }

    #[test]
    fn first_asio_block_takes_the_clock_from_the_backup() {
        let route = two_signals();
        let Source::Live(live) = route.lock().clone() else {
            unreachable!()
        };
        let backup = Backup::new(route.clone());
        backup.start();
        let began = Instant::now();
        while live.lock().mix.frame < 960 {
            assert!(began.elapsed() < Duration::from_secs(5), "mix froze");
            thread::sleep(Duration::from_millis(2));
        }
        let patch = virtual_asio().asio.unwrap();
        let mut buffers = duplex::Simulation::new(&patch);
        let mut pump = duplex::Pump::new(route, patch, Default::default());
        pump.handoff = Some(backup.clone());
        pump.run(&mut buffers);
        assert!(!*backup.active.lock());
        let at = live.lock().mix.frame;
        thread::sleep(Duration::from_millis(25));
        assert_eq!(live.lock().mix.frame, at);
        pump.run(&mut buffers);
        assert_eq!(live.lock().mix.frame, at + 240);
    }

    fn sine(t: f64, hz: f64) -> f32 {
        (0.25 * (std::f64::consts::TAU * hz * t / HZ).sin()) as f32
    }
    fn two_signals() -> Route {
        let mut src = Live::default();
        src.mix.phones.cue[1] = true;
        src.mix.phones.level = 1.;
        for i in 0..2 {
            let id = Id([i as u8 + 1; 32]);
            let data = (0..24_000)
                .map(|n| {
                    if i == 0 {
                        [sine(n as f64, 15000.), 0.]
                    } else {
                        [0., sine(n as f64, 9000.)]
                    }
                })
                .collect();
            src.mix.clips[i] = Some(Arc::new(Clip::new(id, data)));
            let deck = &mut src.mix.board.decks[i];
            deck.id = id;
            deck.rev = 1;
            deck.playing = true;
            deck.length = 24000;
        }
        Arc::new(Mutex::new(Source::Live(Arc::new(Mutex::new(src)))))
    }

    #[test]
    fn flx10_four_outputs_keep_a_closed_fader_cue_private_at_44100() {
        let mut device = asio::simulated();
        device.driver = "DDJ-FLX10 ASIO Driver".into();
        device.outputs = (1..=4).map(|n| format!("OUT {n}")).collect();
        device.rate = 44100;
        device.preferred = 256;
        device.min = 256;
        device.max = 256;
        device.step = 0;
        let patch = asio::Patch {
            device,
            frames: 256,
            master: 0,
            phones: Some(1),
            booth: None,
            channels: [None; DECKS],
            mic: None,
        };
        patch.check(&patch.device).unwrap();
        let route = two_signals();
        let Source::Live(bus) = route.lock().clone() else {
            unreachable!()
        };
        bus.lock().mix.board.decks[1].fader = 0.;
        let local = LocalControls {
            speakers: 1.,
            ..Default::default()
        };
        let mut pump = duplex::Pump::new(route, patch.clone(), Arc::new(Mutex::new(local)));
        let mut buffers = duplex::Simulation::new(&patch);
        for selected in [true, false, true] {
            bus.lock().mix.phones.cue[1] = selected;
            let mut peaks = [0f32; 4];
            for block in 0..18 {
                pump.run(&mut buffers);
                if block > 10 {
                    for (peak, channel) in peaks.iter_mut().zip(&buffers.output) {
                        for sample in channel {
                            assert!(sample.is_finite());
                            *peak = peak.max(sample.abs());
                        }
                    }
                }
            }
            assert!(peaks[0] > 0.1 && peaks[1] < 0.001, "master {peaks:?}");
            assert!(
                peaks[2] < 0.001
                    && if selected {
                        peaks[3] > 0.1
                    } else {
                        peaks[3] < 0.001
                    },
                "cue {peaks:?}"
            );
        }
    }

    #[test]
    fn lost_monitor_keeps_room_obs_and_take_on_one_clock() -> Result<()> {
        use selecta_engine::take::{MasterSend, Recorder, RoomClock};
        let dir = tempfile::tempdir()?;
        let route = two_signals();
        let Source::Live(live) = route.lock().clone() else {
            unreachable!()
        };
        let (tx, rx) = bounded(32);
        {
            let mut l = live.lock();
            let mut clock = RoomClock::waiting();
            clock.start(24000, 4608);
            l.clock = Some(clock);
            l.mix.board.decks[0].fader = 1.;
            l.mix.board.decks[1].fader = 0.;
            l.master_send = Some(MasterSend::new(tx, Default::default()));
            l.recorder = Some(Recorder::start(
                dir.path().join("take"),
                false,
                true,
                Actor::Solo,
                &l.mix,
            )?);
        }
        let backup = Backup::new(route.clone());
        assert!(rx.recv_timeout(Duration::from_millis(20)).is_err());
        for _ in 0..2 {
            backup.start();
            backup.start();
            for _ in 0..5 {
                let block = rx.recv_timeout(Duration::from_secs(2))?;
                assert!(block.iter().any(|v| v[0].abs() > 0.001));
                assert!(block.iter().all(|v| v[1].abs() < 0.00001));
            }
            backup.stop();
            let at = live.lock().mix.frame;
            thread::sleep(Duration::from_millis(25));
            assert_eq!(live.lock().mix.frame, at);
            live.lock().render(&mut [Output::default(); 96]);
            assert_eq!(live.lock().mix.frame, at + 96);
        }
        let mut l = live.lock();
        let rec = l.recorder.take().unwrap();
        assert_eq!(rec.accepted_frames(), l.mix.frame);
        assert!(l.mix.frame >= 4800);
        assert_eq!(rec.close()?.frames, l.mix.frame);
        Ok(())
    }

    #[test]
    fn drop_preview_stops_before_speaker_cue_can_monitor_it() -> Result<()> {
        let route = two_signals();
        let Source::Live(live) = route.lock().clone() else {
            unreachable!()
        };
        let point = |i| DropPoint {
            id: Id([i; 32]),
            at: 1000.,
            bpm: 120.,
        };
        let request = DropRequest {
            token: 1,
            side: 0,
            rev: 1,
            reference: point(1),
            candidate: point(2),
            tempo: 120.,
            lead: 0.,
            gain: 1.,
            blend: 1.,
            offset: 0,
        };
        {
            let mut l = live.lock();
            l.mix.phones.cue[1] = false;
            l.mix.phones.cue[0] = true;
            l.mix.board.decks[1].fader = 0.;
            l.drop_preview = Some(DropPreview::prepare(
                request,
                request.reference_clip(&l.mix)?,
                l.mix.clips[1].clone().unwrap(),
            )?);
        }
        let mut renderer = Renderer::new(route, RATE, Default::default());
        renderer.separate.store(true, Ordering::Release);
        for _ in 0..480 {
            renderer.next();
        }
        assert!(
            live.lock()
                .drop_preview
                .as_ref()
                .unwrap()
                .position()
                .unwrap()
                > 0
        );
        renderer.separate.store(false, Ordering::Release);
        renderer.speaker_cue = true;
        for _ in 0..480 {
            assert_eq!(renderer.next().master[1], 0.);
        }
        assert_eq!(live.lock().drop_preview.as_ref().unwrap().position(), None);
        // A new audition explicitly started on the local pair works without a channel CUE.
        {
            let mut l = live.lock();
            l.mix.phones.cue[0] = false;
            let mut preview = DropPreview::prepare(
                request,
                request.reference_clip(&l.mix)?,
                l.mix.clips[1].clone().unwrap(),
            )?;
            preview.speaker_cue = true;
            l.drop_preview = Some(preview);
        }
        let mut peak = 0f32;
        for _ in 0..1600 {
            peak = peak.max(renderer.next().master[1].abs());
        }
        assert!(peak > 0.01, "local preview missing: {peak}");
        let mut clean = selecta_engine::spectrum::buffer();
        live.lock().spectrum.read(false, &mut clean);
        assert!(clean.iter().rev().take(960).all(|v| v[1].abs() < 0.001));
        live.lock().drop_preview.as_mut().unwrap().stop();
        for _ in 0..960 {
            renderer.next();
        }
        assert_eq!(renderer.cue_mix, 0.);
        Ok(())
    }

    #[test]
    fn speaker_cue_switches_only_the_local_pair_and_restores_master() {
        let route = two_signals();
        let Source::Live(bus) = route.lock().clone() else {
            unreachable!()
        };
        let mut clean = selecta_engine::spectrum::buffer();
        bus.lock().spectrum.read(false, &mut clean);
        let mut renderer = Renderer::new(route, RATE, Default::default());
        renderer.speaker_cue = true;
        for selected in [true, false] {
            bus.lock().mix.phones.cue[1] = selected;
            let mut peaks = [0f32; 2];
            for i in 0..2400 {
                let frame = renderer.next();
                if i > 1200 {
                    for (peak, v) in peaks.iter_mut().zip(frame.master) {
                        *peak = peak.max(v.abs());
                    }
                }
            }
            assert!(peaks[usize::from(selected)] > 0.15, "{peaks:?}");
            assert!(peaks[usize::from(!selected)] < 0.001, "{peaks:?}");
            bus.lock().spectrum.read(false, &mut clean);
            let tail = clean.iter().rev().take(960);
            assert!(tail.clone().any(|v| v[0].abs() > 0.15));
            assert!(tail.into_iter().all(|v| v[1].abs() < 0.001));
        }
    }

    #[test]
    fn graphic_monitor_eq_follows_speakers_without_a_cue_or_headphone_volume() {
        let route = two_signals();
        let Source::Live(bus) = route.lock().clone() else {
            unreachable!()
        };
        {
            let mut live = bus.lock();
            let phones = &mut live.mix.phones;
            phones.level = 0.;
            phones.cue.fill(false);
            phones.eq.graphic = true;
            phones.eq.points[7].gain = -9.;
        }
        let mut spectrum = selecta_engine::spectrum::buffer();
        let mut dry = selecta_engine::spectrum::buffer();
        bus.lock().monitor_spectrum.read(false, &mut spectrum);
        bus.lock().spectrum.read(false, &mut dry);
        let mut renderer = Renderer::new(route, 48000, Default::default());
        let mut peak = 0f32;
        for i in 0..2400 {
            let frame = renderer.next();
            assert_eq!(frame.phones, [0.; 2]);
            if i > 1200 {
                peak = peak.max(frame.master[0].abs());
            }
        }
        // The 15 kHz speaker tone starts at 0.2 and passes the 8 kHz shelf once.
        assert!((0.065..0.09).contains(&peak), "{peak}");
        bus.lock().monitor_spectrum.read(false, &mut spectrum);
        bus.lock().spectrum.read(false, &mut dry);
        let tail_peak = |b: &[Stereo]| {
            b.iter()
                .rev()
                .take(960)
                .map(|v| v[0].abs())
                .fold(0.0f32, f32::max)
        };
        assert!((0.065..0.09).contains(&tail_peak(&spectrum)));
        assert!(tail_peak(&dry) > 0.18);
    }
    #[test]
    fn monitor_eq_changes_each_local_pair_once_and_leaves_exports_and_booth_dry() {
        use selecta_engine::take::{MasterSend, Recorder};
        let temp = tempfile::tempdir().unwrap();
        for rate in [44100, 48000] {
            let capture = |cut: bool, asio: bool| {
                let route = two_signals();
                let Source::Live(bus) = route.lock().clone() else {
                    unreachable!()
                };
                let dir = temp.path().join(format!("{rate}-{cut}-{asio}"));
                let (tx, rx) = bounded(64);
                {
                    let mut live = bus.lock();
                    if cut {
                        for band in 0..3 {
                            live.mix.phones.eq.set(band, -6.).unwrap();
                        }
                    }
                    live.master_send = Some(MasterSend::new(tx, Default::default()));
                    live.recorder = Some(
                        Recorder::start(dir.clone(), false, true, Actor::Solo, &live.mix).unwrap(),
                    );
                }
                let mut pairs = Vec::new();
                if asio {
                    let mut patch = asio::Patch {
                        device: asio::simulated(),
                        frames: 480,
                        master: 1,
                        phones: Some(3),
                        booth: Some(0),
                        channels: [None; DECKS],
                        mic: None,
                    };
                    patch.device.rate = rate;
                    let mut audio = duplex::Simulation::new(&patch);
                    let mut pump = duplex::Pump::new(route, patch, Default::default());
                    for _ in 0..10 {
                        pump.run(&mut audio);
                        pairs.extend(
                            (0..480).map(|i| [2, 3, 6, 7, 0].map(|ch| audio.output[ch][i])),
                        );
                    }
                } else {
                    let mut renderer = Renderer::new(route, rate, Default::default());
                    for _ in 0..4800 {
                        let f = renderer.next();
                        pairs.push([f.master[0], f.master[1], f.phones[0], f.phones[1], 0.]);
                    }
                }
                bus.lock().recorder.take().unwrap().close().unwrap();
                let obs: Vec<_> = rx.try_iter().flatten().collect();
                (pairs, obs, std::fs::read(dir.join("master.wav")).unwrap())
            };
            for asio in [false, true] {
                let (dry, obs, wav) = capture(false, asio);
                let (wet, stream, recorded) = capture(true, asio);
                assert_eq!(obs, stream);
                assert_eq!(wav, recorded);
                assert!(obs.iter().any(|s| s[0].abs() > 0.05));
                for ch in [0, 3] {
                    assert!(dry.iter().any(|s| s[ch].abs() > 0.05));
                }
                assert!(!asio || dry.iter().any(|s| s[4].abs() > 0.05));
                for (a, b) in dry.iter().zip(wet) {
                    for ch in [0, 3] {
                        assert!((a[ch] * 10f32.powf(-6. / 20.) - b[ch]).abs() < 1e-5);
                    }
                    assert_eq!([b[1], b[2]], [0., 0.]);
                    assert_eq!(a[4], b[4]);
                }
            }
        }
    }
    #[test]
    fn speaker_mute_only_changes_the_local_pair() {
        use selecta_engine::take::{MasterSend, Recorder};
        for rate in [44100, 48000] {
            let temp = tempfile::tempdir().unwrap();
            let capture = |muted: bool| {
                let route = two_signals();
                let Source::Live(bus) = route.lock().clone() else {
                    unreachable!()
                };
                let dir = temp.path().join(if muted { "quiet" } else { "normal" });
                let (tx, rx) = bounded(64);
                {
                    let mut l = bus.lock();
                    l.master_send = Some(MasterSend::new(tx, Default::default()));
                    l.recorder = Some(
                        Recorder::start(dir.clone(), false, true, Actor::Solo, &l.mix).unwrap(),
                    );
                }
                let controls: Arc<Mutex<LocalControls>> = Default::default();
                let mut renderer = Renderer::new(route, rate, controls.clone());
                let mut devices = Vec::new();
                for n in 0..4800 {
                    if muted && n == 1200 {
                        controls.lock().speakers = 0.;
                    }
                    devices.push(renderer.next());
                }
                let recorder = bus.lock().recorder.take().unwrap();
                recorder.close().unwrap();
                let stream: Vec<_> = rx.try_iter().flatten().collect();
                (
                    devices,
                    stream,
                    std::fs::read(dir.join("master.wav")).unwrap(),
                )
            };
            let (normal, obs, wav) = capture(false);
            let (quiet, stream, recorded) = capture(true);
            assert_eq!(obs, stream);
            assert_eq!(wav, recorded);
            assert!(obs.len() > 3600 && obs[2000..].iter().any(|v| v[0].abs() > 0.05));
            assert!(normal[2000..].iter().any(|v| v.master[0].abs() > 0.05));
            assert!(quiet[2000..].iter().all(|v| v.master == [0.; 2]));
            assert!(quiet[2000..].iter().any(|v| v.phones[1].abs() > 0.05));
            assert!(
                normal
                    .iter()
                    .zip(quiet.iter())
                    .all(|(a, b)| a.phones == b.phones)
            );

            let mut patch = asio::Patch {
                device: asio::simulated(),
                frames: 480,
                master: 1,
                phones: Some(3),
                booth: Some(0),
                channels: [None; DECKS],
                mic: None,
            };
            patch.device.rate = rate;
            let mut pump = duplex::Pump::new(
                two_signals(),
                patch.clone(),
                Arc::new(Mutex::new(LocalControls {
                    speakers: 0.,
                    ..Default::default()
                })),
            );
            let mut audio = duplex::Simulation::new(&patch);
            pump.run(&mut audio);
            pump.run(&mut audio);
            assert!(audio.output[2].iter().all(|v| *v == 0.));
            assert!(audio.output[0].iter().any(|v| v.abs() > 0.05));
            assert!(audio.output[7].iter().any(|v| v.abs() > 0.05));
        }
    }
    #[test]
    fn converted_device_signals_preserve_treble_and_isolation() {
        let mut renderer = Renderer::new(two_signals(), 44100, Default::default());
        let delay = renderer.output.delay() as f64;
        assert_eq!(delay, 72.);
        let mut patch = asio::Patch {
            device: asio::simulated(),
            frames: 217,
            master: 1,
            phones: Some(3),
            booth: Some(0),
            channels: [None; DECKS],
            mic: None,
        };
        patch.device.rate = 44100;
        let settings = LocalControls {
            booth: 0.5,
            ..Default::default()
        };
        let mut pump =
            duplex::Pump::new(two_signals(), patch.clone(), Arc::new(Mutex::new(settings)));
        let mut audio = duplex::Simulation::new(&patch);
        let mut error = 0f32;
        for chunk in 0..50 {
            pump.run(&mut audio);
            for j in 0..patch.frames {
                let n = chunk * patch.frames + j;
                let frame = renderer.next();
                assert_eq!(frame.master[1], 0.);
                assert_eq!(frame.phones[0], 0.);
                for i in [1, 3, 4, 5, 6] {
                    assert_eq!(audio.output[i][j], 0.);
                }
                if n > 220 {
                    let t = n as f64 * HZ / 44100. - delay;
                    let u = (n + 1) as f64 * HZ / 44100. - 1. - delay;
                    for (x, y) in [
                        (frame.master[0], 0.8 * sine(t, 15000.)),
                        (frame.phones[1], sine(t, 9000.)),
                        (audio.output[0][j], 0.5 * sine(u, 15000.)),
                        (audio.output[2][j], 0.8 * sine(u, 15000.)),
                        (audio.output[7][j], sine(u, 9000.)),
                    ] {
                        error = error.max((x - y).abs());
                    }
                }
            }
        }
        println!(
            "44.1 kHz WASAPI and ASIO callback paths. Worst test signal error {error}. Filter delay {delay} frames at 48 kHz"
        );
        assert!(error < 0.0001);
    }
    #[test]
    fn separated_device_mutes_even_with_pending_samples() {
        let (tx, rx) = bounded(4);
        let gate = Arc::new(AtomicBool::new(true));
        let mut mon = Monitor::new(rx, 48000, 44100, gate.clone());
        tx.send([-0.5, 0.2]).unwrap();
        tx.send([0.8, 0.4]).unwrap();
        assert_eq!(mon.next(), [-0.5, 0.2]);
        gate.store(false, Ordering::Release);
        for _ in 0..256 {
            assert_eq!(mon.next(), [0.; 2])
        }
    }
    #[test]
    fn cue_never_folds_to_stereo() {
        let f = Output {
            master: [0.1, 0.2],
            phones: [-0.4, -0.8],
            ..Default::default()
        };
        let mut s = [1.; 4];
        route_frame(&mut s, &f, 1);
        assert_eq!(s, [0.1, 0.2, -0.4, -0.8]);
        route_frame(&mut s, &f, 0);
        assert_eq!(s, [0.1, 0.2, 0., 0.]);
        route_frame(&mut s[..2], &f, 1);
        assert_eq!(&s[..2], &f.master);
    }
}
