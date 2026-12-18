//! WASAPI streams are pinned to the devices selected at open. No default-device
//! fallback is allowed for a disconnected cue endpoint.
mod asio;
mod duplex;
mod signals;
mod virtual_device;
use anyhow::{Context, Result, bail, ensure};
use cpal::{
    FromSample, SampleFormat,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use crossbeam_channel::{Receiver, Sender, bounded};
use parking_lot::Mutex;
use selecta_engine::{
    rate::DeviceRate,
    take::{Live, Player},
    *,
};
use selecta_room::scheduler::audio as join_audio_task;
use serde::{Deserialize, Serialize};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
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
}
pub type Route = Arc<Mutex<Source>>;

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Choice {
    pub main: String,
    pub phones: String,
    pub pair: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asio: Option<asio::Patch>,
}
impl Choice {
    pub fn armed(&self) -> bool {
        self.asio.as_ref().is_some_and(asio::Patch::armed)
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
    pub choice: Choice,
    pub devices: Vec<DeviceInfo>,
    pub running: bool,
    pub separate: bool,
    pub detail: String,
    pub error: String,
    pub overloads: u64,
    #[serde(skip)]
    pulse: Arc<signals::Pulse>,
    #[serde(skip)]
    pub simulated: Option<Vec<f32>>,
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
pub struct Audio {
    test_device: Option<virtual_device::Device>,
    trial_times: Option<Receiver<[u64; 3]>>,
    pub probe: Option<Arc<Mutex<InputProbe>>>,
    pub status: Arc<Mutex<Status>>,
    pub local: Arc<Mutex<LocalControls>>,
    isolated: bool,
    access: Arc<Mutex<()>>,
    tx: Sender<Request>,
}
struct Request {
    choice: Choice,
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
    pub fn new(source: Route, scenario: &str, speakers: f32) -> Self {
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
        let (ready, opened) = bounded(1);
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
                    );
                    return;
                }
                let mut streams = None;
                let mut next = None;
                while let Some(req) = next.take().or_else(|| rx.recv().ok()) {
                    drop(streams.take());
                    {
                        let mut state = shared.lock();
                        let devices = std::mem::take(&mut state.devices);
                        *state = Status {
                            devices,
                            detail: "Opening audio…".into(),
                            ..Default::default()
                        };
                    }
                    let result = if req.choice.asio.is_some() {
                        asio::run(&req, &source, &shared, &controls, &rx).map(|following| {
                            next = following;
                        })
                    } else {
                        open(req.choice.clone(), &source, &shared, controls.clone()).map(|v| {
                            streams = Some(v);
                            req.answer(Ok(()));
                        })
                    };
                    if let Err(e) = result {
                        let mut x = shared.lock();
                        x.running = false;
                        x.separate = false;
                        x.detail = "Audio stopped".into();
                        x.error = format!("{e}. Cue muted. Reopen the outputs.");
                        x.choice.asio = None;
                        controls.lock().mic = 0;
                        req.answer(Err(anyhow::anyhow!("{}", x.error)));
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
                choice: Choice::default(),
                done: None,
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
        }
    }
    pub fn armed(&self) -> bool {
        self.status.lock().choice.armed()
    }
    pub fn mic_enabled(&self) -> bool {
        self.status
            .lock()
            .choice
            .asio
            .as_ref()
            .is_some_and(|p| p.mic.is_some())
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
        let mut p = self.local.lock();
        match name {
            "input" if matches!(value, 0. | 1. | 2.) => p.input[i] = value as u8,
            "line" if i >= 2 => p.line[i] = value > 0.,
            "mic" if matches!(value, 0. | 1. | 2.) => p.mic = value as u8,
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
            .map_err(|_| anyhow::anyhow!("ASIO inspection failed"))?
    }
    pub fn change(&self, c: Choice) -> Result<()> {
        let _guard = self.access.lock();
        if let Some(ref p) = c.asio {
            ensure!(
                crate::flags::on(crate::flags::Flag::Asio),
                "ASIO is off in this build"
            );
            ensure!(
                c.main.is_empty() && c.phones.is_empty() && c.pair == 0,
                "Choose a single Windows audio driver"
            );
            if self.isolated {
                p.check(&asio::simulated())?
            } else {
                p.check(&p.device)?
            }
        }
        // A fresh physical switch or explicit UI action is required after
        // arming a new microphone route.
        self.local.lock().mic = 0;
        let (done, rx) = bounded(1);
        self.tx
            .try_send(Request {
                choice: c,
                done: Some(done),
            })
            .map_err(|_| anyhow::anyhow!("Wait for audio setup"))?;
        rx.recv().context("Audio setup stopped")?
    }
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
        ..Default::default()
    };
    *shared.lock() = virtual_pairs();
    let mut pulse = shared.lock().pulse.observer();
    let _ = ready.send(());
    let start = Instant::now();
    let mut block = [Output::default(); 240];
    let mut count = 0u64;
    let mut patched = None;
    loop {
        match rx.try_recv() {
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
                pulse = shared.lock().pulse.observer();
                req.answer(Ok(()));
            }
            Err(crossbeam_channel::TryRecvError::Disconnected) => break,
            _ => (),
        }
        if let Some((pump, buffers)) = &mut patched {
            pulse(buffers.output[0].len());
            pump.run(buffers);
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
            pulse(output.next(count));
        } else {
            pulse(block.len());
            // No probes, channel allocation or timing work on the real output path.
            let before = block_log.as_ref().map(|_| start.elapsed());
            let route = source.lock().clone();
            route.render(&mut block);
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

fn open(
    mut choice: Choice,
    route: &Route,
    state: &Arc<Mutex<Status>>,
    controls: Arc<Mutex<LocalControls>>,
) -> Result<Vec<cpal::Stream>> {
    let host = cpal::host_from_id(cpal::HostId::Wasapi)?;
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
    let on_loss = |main_lost: bool| {
        let gate = gate.clone();
        let state = state.clone();
        move |e: cpal::StreamError| {
            gate.store(false, Ordering::Release);
            let mut x = state.lock();
            x.separate = false;
            if main_lost {
                x.running = false
            }
            x.error = format!(
                "{} disconnected. Cue muted. Reopen outputs. {e}",
                if main_lost { "Master" } else { "Phones" }
            );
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
    let mut render = Renderer::new(route.clone(), main.rate, controls);
    let enabled = gate.clone();
    streams.push(build(
        d,
        cfg,
        Some(state.lock().pulse.clone()),
        move |s| {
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
    x.running = true;
    x.separate = gate.load(Ordering::Acquire);
    x.detail = format!("WASAPI  •  {} Hz  •  {} ch", main.rate, main.channels);
    for stream in &streams {
        stream.play()?
    }
    Ok(streams)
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
    let mut observe = pulse.map(|p| p.observer());
    macro_rules! run {
        ($ty:ty) => {
            device.build_output_stream(
                &spec,
                move |data: &mut [$ty], _| {
                    join_audio_task();
                    if let Some(observe) = observe.as_mut() {
                        observe(data.len() / n);
                    }
                    for frame in data.chunks_exact_mut(n) {
                        let mut s = [0f32; 64];
                        fill(&mut s[..n]);
                        for (dst, sample) in frame.iter_mut().zip(s) {
                            *dst = <$ty as FromSample<f32>>::from_sample_(sample);
                        }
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
// Apply this *after* device-rate conversion. It never reaches the mixer,
// recording, booth, headphone feed, room, spectrum or OBS tap.
struct Speakers {
    gain: f32,
    target: f32,
    step: f32,
    frames: u32,
    left: u32,
}
impl Speakers {
    fn new(rate: u32, gain: f32) -> Self {
        Self {
            gain,
            target: gain,
            step: 0.,
            frames: (rate / 200).max(1),
            left: 0,
        }
    }
    fn set(&mut self, gain: f32) {
        if gain != self.target {
            self.target = gain;
            self.left = self.frames;
            self.step = (gain - self.gain) / self.frames as f32;
        }
    }
    fn output(&mut self, sample: Stereo) -> Stereo {
        if self.left > 0 {
            self.left -= 1;
            self.gain = if self.left == 0 {
                self.target
            } else {
                self.gain + self.step
            };
        }
        sample.map(|v| (v * self.gain).clamp(-1., 1.))
    }
}
struct Renderer {
    route: Route,
    controls: Arc<Mutex<LocalControls>>,
    speakers: Speakers,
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
                src.render(&mut self.block);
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
    use super::*;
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
                channels: [None; 4],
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
            channels: [None; 4],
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
