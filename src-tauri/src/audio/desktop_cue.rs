//! Local WASAPI render-endpoint loopback, independent of the master and mic.
//! The capture thread owns the Windows stream. Dropping its sender stops it.
use super::*;
use serde_json::{Value, json};

#[derive(Clone, Default)]
pub struct Bus(Arc<Mutex<Option<Feed>>>);
struct Feed {
    device: String,
    level: f32,
    gain: f32,
    read: Monitor,
    _stop: Sender<()>,
}
impl Bus {
    pub fn level(&self, level: f32) -> Result<()> {
        ensure!((0.0..=1.0).contains(&level), "Invalid computer volume");
        let mut state = self.0.lock();
        state.as_mut().context("Computer audio is off")?.level = level;
        Ok(())
    }
    pub fn view(&self) -> Value {
        let state = self.0.lock();
        let Some(f) = &*state else { return Value::Null };
        json!({"device":f.device,"level":f.level,"connected":f.read.gate.load(Ordering::Acquire)})
    }
    pub(super) fn stop(&self) {
        self.0.lock().take();
    }
    pub(super) fn mix(&self, frames: &mut [Output], phones: f32) {
        let Some(mut state) = self.0.try_lock() else {
            return;
        };
        let Some(f) = state.as_mut() else { return };
        let target = phones * f.level;
        for frame in frames {
            f.gain += (target - f.gain).clamp(-1. / 240., 1. / 240.);
            for (out, x) in frame.phones.iter_mut().zip(f.read.next()) {
                *out = (*out + x * f.gain).clamp(-1., 1.);
            }
        }
    }
}

fn validate(s: &Status, device: &str) -> Result<()> {
    ensure!(
        s.running && s.separate,
        "Open a separate headphone output first"
    );
    ensure!(
        device != s.choice.main && device != s.choice.phones,
        "Choose a Windows output other than master or headphones"
    );
    Ok(())
}

impl Audio {
    pub fn desktop_cue(&self, device: String, level: f32) -> Result<()> {
        ensure!(
            !self.isolated && (0.0..=1.0).contains(&level),
            "Invalid computer audio setting"
        );
        let _guard = self.access.lock();
        let bus = {
            let s = self.status.lock();
            if device.is_empty() {
                s.desktop.stop();
                return Ok(());
            }
            validate(&s, &device)?;
            s.desktop.clone()
        };
        if let Some(f) = bus.0.lock().as_mut()
            && f.device == device
            && f.read.gate.load(Ordering::Acquire)
        {
            f.level = level;
            return Ok(());
        }
        let (stop, done) = bounded::<()>(1);
        let (ready, rx) = bounded(1);
        let name = device.clone();
        thread::Builder::new()
            .name("computer-cue".into())
            .spawn(move || match capture(&name) {
                Ok((_stream, read)) => {
                    if ready.send(Ok(read)).is_ok() {
                        let _ = done.recv();
                    }
                }
                Err(e) => {
                    let _ = ready.send(Err(e));
                }
            })?;
        let read = rx
            .recv_timeout(Duration::from_secs(4))
            .context("Windows did not open computer audio")??;
        let s = self.status.lock();
        validate(&s, &device)?;
        ensure!(Arc::ptr_eq(&bus.0, &s.desktop.0), "Audio outputs changed");
        *bus.0.lock() = Some(Feed {
            device,
            level,
            gain: 0.,
            read,
            _stop: stop,
        });
        Ok(())
    }
}

fn capture(name: &str) -> Result<(cpal::Stream, Monitor)> {
    let host = cpal::host_from_id(cpal::HostId::Wasapi)?;
    let mut list = outputs(&host)?
        .into_iter()
        .filter(|(info, _, _)| info.name == name);
    let (info, d, cfg) = list.next().context("Reconnect the computer audio device")?;
    ensure!(
        list.next().is_none(),
        "Give the Windows outputs distinct names"
    );
    ensure!(
        (8000..=192000).contains(&info.rate),
        "Unsupported Windows sample rate"
    );
    let (tx, rx) = bounded((info.rate / 25) as usize);
    let gate = Arc::new(AtomicBool::new(true));
    let read = Monitor::new(rx, info.rate, RATE, gate.clone());
    let failed = move |_: cpal::StreamError| gate.store(false, Ordering::Release);
    // CPAL opens WASAPI loopback when building input on a render endpoint.
    macro_rules! open {
        ($ty:ty) => {
            d.build_input_stream(
                &cfg.config(),
                move |data: &[$ty], _| {
                    for frame in data.chunks_exact(info.channels) {
                        let pair = [frame[0], frame[1]].map(|v| {
                            let x = f32::from_sample_(v);
                            if x.is_finite() { x } else { 0. }
                        });
                        if tx.try_send(pair).is_err() {
                            break;
                        }
                    }
                },
                failed,
                None,
            )?
        };
    }
    let stream = match cfg.sample_format() {
        SampleFormat::F32 => open!(f32),
        SampleFormat::I16 => open!(i16),
        SampleFormat::I32 => open!(i32),
        _ => bail!("Choose a PCM playback device"),
    };
    stream.play()?;
    Ok((stream, read))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "enumerates this computer's Windows outputs"]
    fn windows_pairs() -> Result<()> {
        let host = cpal::host_from_id(cpal::HostId::Wasapi)?;
        for (info, _, _) in outputs(&host)? {
            if info.name.contains("FLX") || info.channels > 2 {
                println!("{} {} channels {} Hz", info.name, info.channels, info.rate);
            }
        }
        Ok(())
    }
    #[test]
    #[ignore = "requires an explicitly selected virtual Windows playback device"]
    fn windows_loopback_silent_stream() -> Result<()> {
        let name = std::env::var("SELECTA_TEST_VIRTUAL_OUTPUT")?;
        let host = cpal::host_from_id(cpal::HostId::Wasapi)?;
        let (_, d, cfg) = outputs(&host)?
            .into_iter()
            .find(|(info, _, _)| info.name == name)
            .context("Missing test output")?;
        ensure!(
            cfg.sample_format() == SampleFormat::F32,
            "Expected float test output"
        );
        let (_capture, read) = capture(&name)?;
        let stream = d.build_output_stream(
            &cfg.config(),
            |data: &mut [f32], _| data.fill(0.),
            |_| {},
            None,
        )?;
        stream.play()?;
        read.rx.recv_timeout(Duration::from_secs(2))?;
        ensure!(read.gate.load(Ordering::Acquire), "Loopback stopped");
        Ok(())
    }
    #[test]
    fn requires_private_phones_and_rejects_feedback() {
        let mut s = Status {
            running: true,
            ..Default::default()
        };
        s.choice.main = "Main".into();
        s.choice.phones = "Phones".into();
        assert!(validate(&s, "PC").is_err());
        s.separate = true;
        assert!(validate(&s, "Main").is_err());
        assert!(validate(&s, "Phones").is_err());
        assert!(validate(&s, "PC").is_ok());
    }
    #[test]
    fn stereo_follows_both_levels_and_never_changes_master_or_booth() {
        let bus = Bus::default();
        let (tx, rx) = bounded(2048);
        for _ in 0..2048 {
            tx.send([0.8, -0.4]).unwrap();
        }
        let (stop, _) = bounded(1);
        let gate = Arc::new(AtomicBool::new(true));
        *bus.0.lock() = Some(Feed {
            device: "PC".into(),
            level: 0.5,
            gain: 0.,
            read: Monitor::new(rx, RATE, RATE, gate.clone()),
            _stop: stop,
        });
        let mut frames = [Output {
            master: [0.2; 2],
            booth: [0.1; 2],
            ..Default::default()
        }; 512];
        bus.mix(&mut frames, 0.5);
        assert!(
            frames
                .iter()
                .all(|f| f.master == [0.2; 2] && f.booth == [0.1; 2])
        );
        assert!((frames[511].phones[0] - 0.2).abs() < 0.001);
        assert!((frames[511].phones[1] + 0.1).abs() < 0.001);
        frames.fill(Output::default());
        bus.mix(&mut frames, 0.);
        assert_eq!(frames[511].phones, [0.; 2]);
        gate.store(false, Ordering::Release);
        frames.fill(Output::default());
        bus.mix(&mut frames, 1.);
        assert!(frames.iter().all(|f| f.phones == [0.; 2]));
        bus.stop();
        assert!(bus.view().is_null());
    }
}
