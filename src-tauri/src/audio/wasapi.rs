//! Windows playback endpoints and streams. A cue route must stay separate
//! from the master even if one device disappears.
use super::*;

type Endpoint = (DeviceInfo, cpal::Device, cpal::SupportedStreamConfig);

pub(super) fn outputs(host: &cpal::Host) -> Result<Vec<Endpoint>> {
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

pub(super) const RETRY_NOTICE: &str = "Speakers disconnected. Retrying…";

fn endpoint<'a>(devices: &'a [Endpoint], name: &str) -> Result<&'a Endpoint> {
    let mut it = devices.iter().filter(|d| d.0.name == name);
    let device = it
        .next()
        .context("Output unavailable. Reconnect it or choose another device")?;
    ensure!(
        it.next().is_none(),
        "Duplicate device names. Give the endpoints distinct names in Windows"
    );
    Ok(device)
}

fn master_device<'a>(
    host: &cpal::Host,
    devices: &'a [Endpoint],
    choice: &mut Choice,
) -> Result<&'a Endpoint> {
    if choice.main.is_empty() {
        choice.main = host
            .default_output_device()
            .context("Select an active stereo device")?
            .name()?;
    }
    let device = endpoint(devices, &choice.main)?;
    let main = &device.0;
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
    Ok(device)
}

pub(super) fn loss_handler(
    main_lost: bool,
    state: &Arc<Mutex<Status>>,
    backup: &Backup,
    gate: &Arc<AtomicBool>,
    lost: &Arc<AtomicBool>,
    route: &Route,
) -> impl FnMut(cpal::StreamError) + Send + 'static + use<> {
    let backup = backup.clone();
    let failed = lost.clone();
    let gate = gate.clone();
    let state = state.clone();
    let route = route.clone();
    move |e| {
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
            drop(x);
            Source::pause_review(&route);
        } else if !x.continuing {
            x.error = format!("Phones disconnected. Cue muted. Retry in Audio. {e}");
        }
    }
}

pub(super) fn open(
    mut choice: Choice,
    route: &Route,
    state: &Arc<Mutex<Status>>,
    controls: Arc<Mutex<LocalControls>>,
    backup: Backup,
) -> Result<(Vec<cpal::Stream>, microphone::Plug)> {
    let host = cpal::host_from_id(cpal::HostId::Wasapi)?;
    let devices = outputs(&host)?;
    {
        let mut x = state.lock();
        x.devices = devices.iter().map(|x| x.0.clone()).collect();
        // The meter leaves out the first seconds of a new output, also when a
        // lost one comes back by itself.
        x.pulse = Default::default();
    }
    let (main, d, cfg) = master_device(&host, &devices, &mut choice)?;
    let pair = choice.pair;
    let second = !choice.phones.is_empty();
    let mut streams = vec![];
    let (tx, rx) = bounded::<Stereo>(1920);
    let gate = Arc::new(AtomicBool::new(second || pair > 0));
    let lost = Arc::new(AtomicBool::new(false));
    let on_loss = |main| loss_handler(main, state, &backup, &gate, &lost, route);
    if second {
        let (info, device, config) = endpoint(&devices, &choice.phones)?;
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
    x.output_id = next_output();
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

pub(super) fn route_frame(s: &mut [f32], o: &Output, pair: usize) {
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
