//! Explicitly chosen WASAPI input for the audience mic. Its stream comes and
//! goes beside the output, which never stops for it. Latency is bound to 40 ms
//! and the input callback never waits on a slow renderer.
use super::*;
use std::sync::atomic::AtomicU32;

/// The simulated desk's only microphone. It has a name and no sound.
pub(super) const TEST: &str = "Test microphone";

/// Kept for this computer. After a restart nothing opens until a press.
#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
#[serde(default)]
pub struct Saved {
    pub device: String,
    /// How it last went on air: 1 = on, 2 = talkover.
    pub mode: u8,
}
impl Default for Saved {
    fn default() -> Self {
        Self {
            device: String::new(),
            mode: 2,
        }
    }
}

pub(super) fn mute(local: &Mutex<LocalControls>) {
    let mut p = local.lock();
    p.mic = 0;
    p.mic_cue = false;
}

const FADE: f32 = 1. / 240.;
/// Reads the queue at the mixer's rate. The two device clocks drift, so the
/// read speed leans to keep the queue half full. A dry queue fades out and
/// waits to be half full again instead of clicking.
pub(super) struct Feed {
    rx: Receiver<Stereo>,
    gate: Arc<AtomicBool>,
    stream: DeviceRate<1>,
    speed: f64,
    trim: f64,
    frac: f64,
    half: usize,
    flowing: bool,
    level: f32,
    last: Stereo,
}
impl Feed {
    fn new(rx: Receiver<Stereo>, rate: u32, gate: Arc<AtomicBool>) -> Self {
        let mut stream = DeviceRate::new(rate, RATE);
        // The filter is also needed at equal rates, for the drift.
        stream.follow(true);
        Self {
            half: rx.capacity().unwrap_or(2) / 2,
            rx,
            gate,
            stream,
            speed: f64::from(rate) / HZ,
            trim: 0.,
            frac: 1.,
            flowing: false,
            level: 0.,
            last: [0.; 2],
        }
    }
    pub fn open(&self) -> bool {
        self.gate.load(Ordering::Acquire)
    }
    pub fn read(&mut self, frames: &mut [ExternalFrame]) {
        if self.flowing {
            // Device blocks make the level jump, so follow its average. Full or
            // empty reads 0.2% faster or slower, which covers any real clock.
            let off = (self.rx.len() as f64 / self.half as f64 - 1.).clamp(-1., 1.);
            self.trim += (off * 0.002 - self.trim) * (frames.len() as f64 / HZ);
        }
        for frame in frames {
            while self.frac >= 1. {
                self.frac -= 1.;
                if !self.flowing && self.rx.len() >= self.half {
                    self.flowing = true;
                    // Start on time, whatever piled up while nobody read.
                    for _ in self.half..self.rx.len() {
                        let _ = self.rx.try_recv();
                    }
                }
                match self.flowing.then(|| self.rx.try_recv()) {
                    Some(Ok(s)) => self.last = s,
                    _ => self.flowing = false,
                }
                let step = if self.flowing { FADE } else { -FADE };
                self.level = (self.level + step).clamp(0., 1.);
                self.stream.push([self.last.map(|x| x * self.level)]);
            }
            frame.mic = self.stream.at(self.frac)[0];
            self.frac += self.speed * (1. + self.trim);
        }
    }
}

/// The renderer's end. The old feed goes back to be freed on the audio control
/// thread, never in the callback.
pub(super) struct Socket {
    next: Receiver<Option<Box<Feed>>>,
    old: Sender<Option<Box<Feed>>>,
    feed: Option<Box<Feed>>,
}
impl Socket {
    pub fn feed(&mut self) -> Option<&mut Feed> {
        if let Ok(next) = self.next.try_recv() {
            let old = std::mem::replace(&mut self.feed, next);
            // Room for two: the control thread empties this before each swap.
            let _ = self.old.try_send(old);
        }
        self.feed.as_deref_mut()
    }
}
pub(super) struct Plug {
    next: Sender<Option<Box<Feed>>>,
    waiting: Receiver<Option<Box<Feed>>>,
    old: Receiver<Option<Box<Feed>>>,
}
impl Plug {
    fn swap(&self, feed: Option<Box<Feed>>) {
        self.old.try_iter().for_each(drop);
        // A stopped output never took the last one.
        self.waiting.try_iter().for_each(drop);
        let _ = self.next.try_send(feed);
    }
}
pub(super) fn socket() -> (Plug, Socket) {
    let (next, waiting) = bounded(1);
    let (give, old) = bounded(2);
    (
        Plug {
            next,
            waiting: waiting.clone(),
            old,
        },
        Socket {
            next: waiting,
            old: give,
            feed: None,
        },
    )
}

/// Held by the audio control thread.
#[derive(Default)]
pub(super) struct Mic {
    stream: Option<cpal::Stream>,
    plug: Option<Plug>,
}
impl Mic {
    /// A new output is open. Bring an open mic across, muted.
    pub fn replug(
        &mut self,
        plug: Plug,
        device: Option<String>,
        local: &Arc<Mutex<LocalControls>>,
        status: &Arc<Mutex<Status>>,
    ) {
        self.plug = Some(plug);
        self.stream = None;
        // Closed until it opens here, so the next press tries again.
        status.lock().mic_open = false;
        if let Some(name) = device
            && let Err(e) = self.open(&name, local, status)
        {
            status.lock().mic_error = format!("Microphone unavailable. {e}");
        }
    }
    /// The current mic keeps working if the new one does not open.
    pub fn open(
        &mut self,
        name: &str,
        local: &Arc<Mutex<LocalControls>>,
        status: &Arc<Mutex<Status>>,
    ) -> Result<()> {
        let host = cpal::host_from_id(cpal::HostId::Wasapi)?;
        let (stream, feed) = capture(&host, name, local.clone(), status.clone())?;
        stream.play()?;
        self.close(local, status);
        let mut s = status.lock();
        s.mic_gate = feed.gate.clone();
        s.mic_open = true;
        s.mic_error.clear();
        drop(s);
        if let Some(plug) = &self.plug {
            plug.swap(Some(Box::new(feed)))
        }
        self.stream = Some(stream);
        Ok(())
    }
    pub fn close(&mut self, local: &Mutex<LocalControls>, status: &Mutex<Status>) {
        mute(local);
        if self.stream.is_none() {
            return;
        }
        // Let the renderer finish the 10 ms fade first.
        thread::sleep(Duration::from_millis(25));
        status.lock().mic_open = false;
        if let Some(plug) = &self.plug {
            plug.swap(None)
        }
        self.stream = None;
    }
    /// Release a mic that was unplugged or closed from another thread.
    pub fn tidy(&mut self, local: &Mutex<LocalControls>, status: &Mutex<Status>) {
        if self.stream.is_some() && !status.lock().mic_open {
            self.close(local, status);
        }
    }
}

fn capture(
    host: &cpal::Host,
    name: &str,
    local: Arc<Mutex<LocalControls>>,
    status: Arc<Mutex<Status>>,
) -> Result<(cpal::Stream, Feed)> {
    let mut matches = host
        .input_devices()?
        .filter(|d| d.name().is_ok_and(|s| s == name));
    let d = matches
        .next()
        .context("Reconnect the selected microphone")?;
    ensure!(
        matches.next().is_none(),
        "Give the microphones distinct names in Windows"
    );
    let config = d.default_input_config()?;
    let rate = config.sample_rate().0;
    let n = usize::from(config.channels());
    ensure!(
        (8000..=192000).contains(&rate) && (1..=64).contains(&n),
        "Unsupported microphone format"
    );
    let (tx, rx) = bounded((rate / 25) as usize);
    let gate = Arc::new(AtomicBool::new(true));
    let read = Feed::new(rx, rate, gate.clone());
    let peak = status.lock().mic_peak.clone();
    let failed = move |_: cpal::StreamError| unplugged(&gate, &local, &status);
    macro_rules! capture {
        ($ty:ty) => {
            d.build_input_stream(
                &config.config(),
                move |data: &[$ty], _| {
                    let mut loudest = 0f32;
                    let mut full = false;
                    for frame in data.chunks_exact(n) {
                        let v = f32::from_sample_(frame[0]);
                        loudest = loudest.max(v.abs());
                        full = full || tx.try_send([v; 2]).is_err();
                    }
                    note(&peak, loudest);
                },
                failed,
                None,
            )?
        };
    }
    let stream = match config.sample_format() {
        SampleFormat::F32 => capture!(f32),
        SampleFormat::I16 => capture!(i16),
        SampleFormat::I32 => capture!(i32),
        SampleFormat::U16 => capture!(u16),
        _ => bail!("Choose a PCM microphone"),
    };
    Ok((stream, read))
}
/// The loudest sample since the screen last looked. Positive floats sort as
/// their bits do.
pub(super) fn note(peak: &AtomicU32, value: f32) {
    if value.is_finite() {
        peak.fetch_max(value.abs().to_bits(), Ordering::Relaxed);
    }
}
fn unplugged(gate: &Arc<AtomicBool>, local: &Mutex<LocalControls>, status: &Mutex<Status>) {
    gate.store(false, Ordering::Release);
    let mut s = status.lock();
    // A mic that was replaced says nothing about the one in use.
    if s.mic_open && Arc::ptr_eq(&s.mic_gate, gate) {
        s.mic_open = false;
        s.mic_error = "Microphone unplugged. Music keeps playing.".into();
        drop(s);
        mute(local);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A voice and the clock it was recorded with.
    fn voice(n: u64) -> f32 {
        (0.3 * (std::f64::consts::TAU * 220. * n as f64 / HZ).sin()) as f32
    }
    fn feed(capacity: usize) -> (Sender<Stereo>, Feed) {
        let (tx, rx) = bounded(capacity);
        (tx, Feed::new(rx, RATE, Arc::new(AtomicBool::new(true))))
    }

    #[test]
    fn two_clocks_200_ppm_apart_never_click_or_drift_away() {
        for ppm in [-200., 200.] {
            let (tx, mut feed) = feed(1920);
            let (mut sent, mut lost, mut low, mut high) = (0u64, 0, usize::MAX, 0);
            let mut out = vec![];
            // A minute, in the 10 ms blocks both devices use.
            for block in 1..6_000u64 {
                let due = (block as f64 * 480. * (1. + ppm / 1e6)) as u64;
                while sent < due {
                    lost += usize::from(tx.try_send([voice(sent); 2]).is_err());
                    sent += 1;
                }
                for _ in 0..5 {
                    let mut frames = [ExternalFrame::default(); 96];
                    feed.read(&mut frames);
                    out.extend(frames.map(|f| f.mic[0]));
                }
                if block > 3000 {
                    low = low.min(feed.rx.len());
                    high = high.max(feed.rx.len());
                }
            }
            assert_eq!(lost, 0, "{ppm}");
            assert!(low > 200 && high < 1500, "{ppm}: {low} to {high}");
            // A 220 Hz tone at 0.3 moves 0.0087 a sample at most.
            let step = out[4800..]
                .windows(2)
                .map(|w| (w[1] - w[0]).abs())
                .fold(0., f32::max);
            assert!(step < 0.0092, "{ppm}: {step}");
            assert!(out[4800..].iter().any(|x| *x > 0.29));
        }
    }

    #[test]
    fn a_stalled_microphone_fades_out_and_back() {
        let (tx, mut feed) = feed(1920);
        let mut out = vec![];
        for block in 0..60u64 {
            if !(20..30).contains(&block) {
                for n in 0..480 {
                    let _ = tx.try_send([voice(block * 480 + n); 2]);
                }
            }
            let mut frames = [ExternalFrame::default(); 480];
            feed.read(&mut frames);
            out.extend(frames.map(|f| f.mic[0]));
        }
        let step = out
            .windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0., f32::max);
        assert!(step < 0.0125, "{step}");
        assert!(out[27 * 480..30 * 480].iter().all(|x| x.abs() < 1e-3));
        assert!(out[40 * 480..].iter().any(|x| *x > 0.29));
    }

    fn live_mic() -> (Route, Arc<Mutex<LocalControls>>, Renderer, Plug) {
        let mut src = Live::default();
        src.mix.board.master = 1.;
        let route = Arc::new(Mutex::new(Source::Live(Arc::new(Mutex::new(src)))));
        let controls: Arc<Mutex<LocalControls>> = Arc::new(Mutex::new(LocalControls {
            mic_level: 1.,
            ..Default::default()
        }));
        let mut renderer = Renderer::new(route.clone(), RATE, controls.clone());
        let (plug, socket) = socket();
        renderer.mic = Some(socket);
        (route, controls, renderer, plug)
    }

    #[test]
    fn swapping_microphones_never_stops_the_output_or_clicks() {
        let (route, controls, mut renderer, plug) = live_mic();
        let Source::Live(live) = route.lock().clone() else {
            unreachable!()
        };
        let (first, feed_a) = feed(1920);
        let (second, feed_b) = feed(1920);
        plug.swap(Some(Box::new(feed_a)));
        let mut waiting = Some(feed_b);
        let mut out = vec![];
        for block in 0..400u64 {
            for n in 0..480 {
                let _ = first.try_send([voice(block * 480 + n); 2]);
                let _ = second.try_send([-voice(block * 480 + n); 2]);
            }
            match block {
                50 | 250 => controls.lock().mic = 1,
                // What opening another microphone does: mute, fade, swap.
                150 => mute(&controls),
                152 => plug.swap(waiting.take().map(Box::new)),
                350 => mute(&controls),
                352 => plug.swap(None),
                _ => (),
            }
            let before = live.lock().mix.frame;
            out.extend((0..480).map(|_| renderer.next().master[0]));
            assert_eq!(live.lock().mix.frame, before + 480, "block {block}");
        }
        let step = out
            .windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0., f32::max);
        assert!(step < 0.0125, "{step}");
        let loudest = |blocks: std::ops::Range<usize>| {
            out[blocks.start * 480..blocks.end * 480]
                .iter()
                .fold(0f32, |a, b| a.max(b.abs()))
        };
        assert!(loudest(0..50) < 1e-6);
        assert!(loudest(60..150) > 0.28 && loudest(260..350) > 0.28);
        assert!(loudest(155..250) < 1e-3 && loudest(355..400) < 1e-3);
        // Both feeds came back to be freed here, not in the callback.
        assert_eq!(plug.old.try_iter().flatten().count(), 1);
    }

    #[test]
    fn unplugging_mutes_only_the_microphone_in_use() {
        let local = Mutex::new(LocalControls {
            mic: 2,
            mic_cue: true,
            ..Default::default()
        });
        let status = Mutex::new(Status {
            running: true,
            mic_open: true,
            ..Default::default()
        });
        status.lock().choice.microphone = "Studio mic".into();
        unplugged(&Arc::new(AtomicBool::new(true)), &local, &status);
        assert!(status.lock().mic_open && local.lock().mic == 2);
        let gate = status.lock().mic_gate.clone();
        unplugged(&gate, &local, &status);
        let s = status.lock();
        assert_eq!(s.mic_error, "Microphone unplugged. Music keeps playing.");
        // It is still the chosen one, Off, and the output carries on.
        assert!(!s.mic_open && s.running && s.error.is_empty());
        assert_eq!(s.choice.microphone, "Studio mic");
        assert!(local.lock().mic == 0 && !local.lock().mic_cue);
    }

    /// A virtual cable stands in for a microphone, never a real one.
    #[test]
    #[ignore = "requires explicitly selected virtual Windows devices"]
    fn windows_mic_opens_beside_a_running_output() -> Result<()> {
        let device = |name: &str| std::env::var(name).with_context(|| name.to_owned());
        let output = device("SELECTA_TEST_VIRTUAL_OUTPUT")?;
        let cable = device("SELECTA_TEST_VIRTUAL_CABLE")?;
        let name = device("SELECTA_TEST_VIRTUAL_MIC")?;
        let host = cpal::host_from_id(cpal::HostId::Wasapi)?;
        let (_, d, cfg) = outputs(&host)?
            .into_iter()
            .find(|(info, _, _)| info.name == cable)
            .context("Missing cable")?;
        let (rate, channels) = (cfg.sample_rate().0, usize::from(cfg.channels()));
        let mut at = 0u32;
        let tone = d.build_output_stream(
            &cfg.config(),
            move |data: &mut [f32], _| {
                for frame in data.chunks_exact_mut(channels) {
                    let turn = f64::from(at % rate) * 220. / f64::from(rate);
                    frame.fill((0.3 * (turn * std::f64::consts::TAU).sin()) as f32);
                    at += 1;
                }
            },
            |_| {},
            None,
        )?;
        tone.play()?;

        let (route, controls, _, _) = live_mic();
        let Source::Live(live) = route.lock().clone() else {
            unreachable!()
        };
        let status = Arc::new(Mutex::new(Status::default()));
        let choice = Choice {
            main: output,
            ..Default::default()
        };
        let backup = Backup::new(route.clone());
        let (_streams, plug) = open(choice, &route, &status, controls.clone(), backup)?;
        thread::sleep(Duration::from_millis(500));
        let mut mic = Mic::default();
        mic.replug(plug, None, &controls, &status);
        // The longest the mix stood still, watched from another thread.
        let watched = live.clone();
        let (stop, stopped) = bounded::<()>(0);
        let watch = thread::spawn(move || {
            let (mut frame, mut since) = (0, Instant::now());
            let mut longest = Duration::ZERO;
            while stopped.try_recv() != Err(crossbeam_channel::TryRecvError::Disconnected) {
                let now = watched.lock().mix.frame;
                if now != frame {
                    frame = now;
                    since = Instant::now();
                }
                longest = longest.max(since.elapsed());
                thread::sleep(Duration::from_millis(1));
            }
            longest
        });
        let mut slowest = Duration::ZERO;
        for _ in 0..5 {
            let began = Instant::now();
            mic.open(&name, &controls, &status)?;
            slowest = slowest.max(began.elapsed());
            controls.lock().mic = 1;
            thread::sleep(Duration::from_millis(400));
            live.lock().monitor_levels = Default::default();
            thread::sleep(Duration::from_millis(400));
            let heard = live.lock().monitor_levels.master;
            let peak = f32::from_bits(status.lock().mic_peak.swap(0, Ordering::Relaxed));
            ensure!(heard > 0.2 && peak > 0.2, "heard {heard}, peak {peak}");
            mic.close(&controls, &status);
            thread::sleep(Duration::from_millis(100));
        }
        drop(stop);
        let longest = watch.join().unwrap();
        println!("longest gap {longest:?}, slowest opening {slowest:?}");
        ensure!(longest < Duration::from_millis(60), "the output stopped");
        ensure!(status.lock().running && status.lock().error.is_empty());
        Ok(())
    }

    #[test]
    fn the_first_setting_is_talkover_and_an_old_file_still_reads() {
        assert_eq!(Saved::default().mode, 2);
        let old: Saved = serde_json::from_str(r#"{"device":"Studio mic"}"#).unwrap();
        assert_eq!((old.device.as_str(), old.mode), ("Studio mic", 2));
    }
}
