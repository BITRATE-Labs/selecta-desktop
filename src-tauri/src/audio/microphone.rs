//! Explicitly chosen WASAPI input. Bound latency to 40 ms, independent of
//! the master clock. The input callback never waits on a slow renderer.
use super::*;
pub(super) fn mute(local: &Mutex<LocalControls>) {
    let mut p = local.lock();
    p.mic = 0;
    p.mic_cue = false;
}
pub(super) fn open(
    host: &cpal::Host,
    name: &str,
    local: Arc<Mutex<LocalControls>>,
    status: Arc<Mutex<Status>>,
) -> Result<(cpal::Stream, Monitor)> {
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
    let read = Monitor::new(rx, rate, RATE, gate.clone());
    let failed = move |_: cpal::StreamError| {
        gate.store(false, Ordering::Release);
        mute(&local);
        let mut s = status.lock();
        s.choice.microphone.clear();
        if !s.continuing {
            s.error = "Microphone disconnected. Choose an input in Audio.".into();
        }
    };
    macro_rules! capture {
        ($ty:ty) => {
            d.build_input_stream(
                &config.config(),
                move |data: &[$ty], _| {
                    for frame in data.chunks_exact(n) {
                        let v = f32::from_sample_(frame[0]);
                        if tx.try_send([v; 2]).is_err() {
                            break;
                        }
                    }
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
