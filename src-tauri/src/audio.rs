//! WASAPI streams are pinned to the devices selected at open. No default-device
//! fallback is allowed for a disconnected cue endpoint.
mod asio;
pub(crate) use asio::probe_entry;
mod controls;
mod desktop_cue;
mod duplex;
mod remembered;
pub use remembered::Outputs;
use remembered::wanted_back;
mod microphone;
pub use microphone::Saved as SavedMic;
mod signals;
mod simulation;
use simulation::simulate;
mod virtual_device;
mod wasapi;
use anyhow::{Context, Result, bail, ensure};
use cpal::{
    FromSample, SampleFormat,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use crossbeam_channel::{Receiver, Sender, bounded};
use parking_lot::Mutex;
use selecta_desk::Speakers;
use selecta_engine::{rate::DeviceRate, take::Player, *};
use selecta_room::{LiveMutex, scheduler::audio as join_audio_task};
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
use wasapi::{RETRY_NOTICE, open, outputs};

#[derive(Clone)]
pub enum Source {
    Live(Arc<LiveMutex>),
    Review(Arc<Mutex<Player>>),
}
impl Source {
    /// A live mix can continue on the backup clock. A review has no
    /// destination without the speakers. Keep its place until the next Play.
    fn pause_review(route: &Route) {
        let source = route.lock().clone();
        if let Self::Review(player) = source {
            player.lock().interrupt_output();
        }
    }

    fn stop_clip(route: &Route) {
        let source = route.lock().clone();
        match source {
            Self::Live(l) => l.lock().clip.cancel(),
            Self::Review(p) => p.lock().clip.cancel(),
        }
    }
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
                if live.clip.on_phones() != separate
                    || (!separate
                        && speaker_cue
                        && (live.mix.phones.cue.contains(&true) || live.mix.phones.sampler))
                {
                    live.clip.cancel();
                }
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
                let mut player = p.lock();
                if player.clip.on_phones() != separate {
                    player.clip.cancel();
                }
                player.render(frames);
                for frame in frames {
                    frame.booth = frame.booth.map(|v| v * line.controls.booth);
                }
                false
            }
        }
    }
}
pub type Route = Arc<Mutex<Source>>;

// Keep a delayed Play request tied to the output it advertised, even if
// another device has the same name and the same number of channel pairs.
fn next_output() -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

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
    pub fn lined(&self) -> bool {
        self.asio
            .as_ref()
            .is_some_and(|p| p.channels.iter().any(Option::is_some))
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
    pub output_id: u64,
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
    /// The Windows outputs this computer remembers.
    wanted: Arc<Mutex<Outputs>>,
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
    /// Open the remembered outputs, or what there is instead of them.
    wanted: bool,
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
    pub fn new(
        source: Route,
        scenario: &str,
        speakers: f32,
        mic: SavedMic,
        outputs: Outputs,
    ) -> Self {
        let saved_mic = Arc::new(Mutex::new(mic));
        let wanted = Arc::new(Mutex::new(outputs));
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
                wanted,
                presses: Default::default(),
            };
        }
        let (ready, opened) = bounded(1);
        let remembered = saved_mic.clone();
        let chosen = wanted.clone();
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
                let mut refused = None;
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
                                        Source::stop_clip(&source);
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
                                let wanted = chosen.lock().clone();
                                if wanted_back(&wanted, &source, &shared, &controls, &mut refused) {
                                    next = Some(Request {
                                        wanted: true,
                                        ..Default::default()
                                    });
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
                    Source::stop_clip(&source);
                    let result = if req.choice.asio.is_some() {
                        asio::run(&req, &source, &shared, &controls, &rx, &backup).map(
                            |following| {
                                next = following;
                            },
                        )
                    } else {
                        let open = |mut choice: Choice| {
                            choice.microphone.clone_from(&req.choice.microphone);
                            let (controls, backup) = (controls.clone(), backup.clone());
                            open(choice, &source, &shared, controls, backup)
                        };
                        if req.wanted {
                            let wanted = chosen.lock().clone();
                            let (opened, failed) = wanted.open(open);
                            refused = failed;
                            if opened.is_ok() {
                                let mut x = shared.lock();
                                x.error = wanted.missing(&x.choice);
                            }
                            opened
                        } else {
                            refused = None;
                            open(req.choice.clone())
                        }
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
                        drop(x);
                        Source::pause_review(&source);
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
            let _ = tx.send(Request {
                wanted: true,
                ..Default::default()
            });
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
            wanted,
            presses: Default::default(),
        }
    }
    /// An input that could be heard: driver inputs, or a Windows mic that is
    /// on or cued. An open mic that is Off counts as nothing.
    pub fn armed(&self) -> bool {
        self.status.lock().choice.wired() || self.mic_live()
    }
    /// Whether the audience, or the DJ's headphones, get the mic now.
    pub fn mic_view(&self, on_air: bool) -> serde_json::Value {
        let chosen = self.mic_enabled();
        serde_json::json!({
            "on_air": chosen && on_air,
            "in_headphones": chosen && self.local.lock().mic_cue,
        })
    }
    fn mic_live(&self) -> bool {
        let local = *self.local.lock();
        (local.mic > 0 || local.mic_cue) && self.mic_enabled()
    }
    /// A room has no place for a line input, and a practice replay for any.
    /// The last sentence is the one `src/stop-rules.ts` can offer to clear.
    pub fn inputs_off(&self, replay: bool) -> Result<()> {
        let choice = self.status.lock().choice.clone();
        ensure!(!choice.lined(), "Disconnect line inputs in Audio first");
        ensure!(
            !(replay && choice.wired()),
            "Disconnect line and mic inputs in Audio first"
        );
        ensure!(
            !self.mic_live(),
            "Turn off your microphone and line inputs first"
        );
        Ok(())
    }
}

/// The Windows microphone to bring across to a new output.
fn open_mic_name(status: &Mutex<Status>) -> Option<String> {
    let s = status.lock();
    s.mic_open.then(|| s.choice.microphone.clone())
}

struct TrialOutput {
    tap: Option<virtual_device::Device>,
    block_log: Option<Sender<[u64; 3]>>,
    ready: Sender<()>,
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
use selecta_engine::take::Live;
#[cfg(test)]
mod tests;
