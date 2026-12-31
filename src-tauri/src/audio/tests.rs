mod fixtures;
use super::wasapi::route_frame;
use super::*;
use fixtures::*;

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

#[test]
fn failed_asio_open_returns_to_the_previous_outputs_and_says_why() {
    let (audio, log) = fake(windows(), |c| {
        ensure!(c.asio.is_none(), "The driver is busy.");
        Ok(())
    });
    let why = audio.change(virtual_asio(), || Ok(())).unwrap_err();
    assert_eq!(why.to_string(), "The driver is busy. Still on Speakers.");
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
        "Could not open DDJ-FLX10. Still on Speakers."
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
        let peaks = measured_peaks(&mut pump, &mut buffers);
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
fn a_lost_master_pauses_review_but_a_lost_cue_does_not() -> Result<()> {
    use selecta_engine::take::{History, Recorder};
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("take");
    let mut live = Live::default();
    live.recorder = Some(Recorder::start(
        root.clone(),
        true,
        false,
        Actor::Solo,
        &live.mix,
    )?);
    live.render(&mut [Output::default(); BLOCK]);
    live.recorder.take().unwrap().close()?;
    let history = Arc::new(History::open(&root)?);
    let player = Arc::new(Mutex::new(Player::new(history, Default::default())));
    let route = Arc::new(Mutex::new(Source::Review(player.clone())));
    let backup = Backup::new(route.clone());
    let state = Arc::new(Mutex::new(Status {
        running: true,
        separate: true,
        ..Default::default()
    }));
    let gate = Arc::new(AtomicBool::new(true));
    let lost = Arc::new(AtomicBool::new(false));
    let disconnect = |main| {
        wasapi::loss_handler(main, &state, &backup, &gate, &lost, &route)(
            cpal::StreamError::DeviceNotAvailable,
        );
    };
    player.lock().playing = true;
    let render = || route.lock().render(&mut [Output::default(); 96]);
    render();
    disconnect(false);
    assert!(player.lock().playing);
    assert!(player.lock().playback_issue().is_none());
    assert!(state.lock().running && !gate.load(Ordering::Acquire));
    render();
    disconnect(true);
    assert!(lost.load(Ordering::Acquire));
    assert_eq!(state.lock().error, RETRY_NOTICE);
    assert!(!player.lock().playing);
    backup.stop();
    render();
    assert_eq!(player.lock().cursor, 192);
    state.lock().running = true;
    assert!(
        player
            .lock()
            .playback_issue()
            .unwrap()
            .contains("disconnected")
    );
    player.lock().playing = true;
    render();
    assert_eq!(player.lock().cursor, 288);
    assert!(player.lock().playback_issue().is_none());
    Ok(())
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
fn monitor_patch(rate: u32, frames: usize, phones: bool) -> asio::Patch {
    let mut device = asio::simulated();
    device.rate = rate;
    asio::Patch {
        device,
        frames,
        master: 1,
        phones: phones.then_some(3),
        booth: Some(0),
        channels: [None; DECKS],
        mic: None,
    }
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
                let patch = monitor_patch(rate, 480, true);
                let mut audio = duplex::Simulation::new(&patch);
                let mut pump = duplex::Pump::new(route, patch, Default::default());
                for _ in 0..10 {
                    pump.run(&mut audio);
                    pairs.extend((0..480).map(|i| [2, 3, 6, 7, 0].map(|ch| audio.output[ch][i])));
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
fn a_clip_is_heard_on_one_local_pair_and_nowhere_else() {
    use selecta_engine::take::{MasterSend, Recorder};
    let temp = tempfile::tempdir().unwrap();
    let peak = |pairs: &[[f32; 6]], ch: usize| {
        let tail = &pairs[12_000..];
        tail.iter().map(|s| s[ch].abs()).fold(0., f32::max)
    };
    // Windows speakers with and without Speaker Cue, and a controller
    // with a booth, with and without a pair for headphones.
    for (n, (asio, phones, speaker_cue)) in [
        (false, false, false),
        (false, false, true),
        (true, false, false),
        (true, true, false),
    ]
    .into_iter()
    .enumerate()
    {
        let capture = |clip: bool| {
            let route = two_signals();
            let Source::Live(bus) = route.lock().clone() else {
                unreachable!()
            };
            let dir = temp.path().join(format!("{n}-{clip}"));
            let (tx, rx) = bounded(200);
            {
                let mut live = bus.lock();
                live.master_send = Some(MasterSend::new(tx, Default::default()));
                live.recorder = Some(
                    Recorder::start(dir.clone(), false, true, Actor::Solo, &live.mix).unwrap(),
                );
                if clip {
                    let (tx, rx) = bounded(RATE as usize);
                    for _ in 0..RATE {
                        tx.send([0.5, 0.5]).unwrap();
                    }
                    live.clip.play(1, 0..RATE, rx, phones);
                }
            }
            let mut pairs = Vec::new();
            if asio {
                let patch = monitor_patch(RATE, 480, phones);
                let mut audio = duplex::Simulation::new(&patch);
                let mut pump = duplex::Pump::new(route, patch, Default::default());
                for _ in 0..40 {
                    pump.run(&mut audio);
                    let out = &audio.output;
                    pairs.extend((0..480).map(|i| [2, 3, 6, 7, 0, 1].map(|ch| out[ch][i])));
                }
            } else {
                let mut renderer = Renderer::new(route, RATE, Default::default());
                renderer.speaker_cue = speaker_cue;
                for _ in 0..19_200 {
                    let f = renderer.next();
                    pairs.push([f.master[0], f.master[1], 0., 0., 0., 0.]);
                }
            }
            bus.lock().recorder.take().unwrap().close().unwrap();
            let obs: Vec<_> = rx.try_iter().flatten().collect();
            (pairs, obs, std::fs::read(dir.join("master.wav")).unwrap())
        };
        let (dry, obs, wav) = capture(false);
        let (wet, stream, recorded) = capture(true);
        assert_eq!(obs, stream);
        assert!(wav == recorded);
        assert!(dry.iter().zip(&wet).all(|(a, b)| a[4..] == b[4..]));
        if phones {
            assert!(dry.iter().zip(&wet).all(|(a, b)| a[..2] == b[..2]));
            assert!(peak(&wet, 3) > peak(&dry, 3) + 0.2);
        } else {
            assert!(dry == wet, "An active set keeps all its outputs");
        }
    }
}
#[test]
fn a_clip_cannot_follow_a_device_or_cue_change() {
    let live = Arc::new(LiveMutex::new(Live::default()));
    live.lock().mix.board.master = 1.;
    let source = Source::Live(live.clone());
    let route = Arc::new(Mutex::new(source.clone()));
    let mut block = [Output::default(); BLOCK];
    for (old, new, reopened) in [
        (false, true, false),
        (true, false, false),
        (false, false, true),
        (true, true, true),
    ] {
        let (tx, rx) = bounded(3 * BLOCK);
        for _ in 0..3 * BLOCK {
            tx.send([0.5; 2]).unwrap();
        }
        live.lock().clip.play(2, 0..(3 * BLOCK) as u32, rx, old);
        let render = |frames: &mut [Output], separate| {
            source.render_device(
                frames,
                LineFeed::default(),
                &mut MonitorEq::default(),
                &Default::default(),
                separate,
                false,
            )
        };
        render(&mut block, old);
        assert_eq!(live.lock().clip.position(2), Some(BLOCK as u32));
        if reopened {
            Source::stop_clip(&route);
        }
        render(&mut block, new);
        assert_eq!(live.lock().clip.position(2), None);
        assert!(
            block
                .iter()
                .all(|f| f.master == [0.; 2] && f.phones == [0.; 2])
        );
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
                l.recorder =
                    Some(Recorder::start(dir.clone(), false, true, Actor::Solo, &l.mix).unwrap());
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

        let patch = monitor_patch(rate, 480, true);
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
    let patch = monitor_patch(44100, 217, true);
    let settings = LocalControls {
        booth: 0.5,
        ..Default::default()
    };
    let mut pump = duplex::Pump::new(two_signals(), patch.clone(), Arc::new(Mutex::new(settings)));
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

#[test]
fn nothing_is_reopened_while_music_a_sample_or_the_mic_is_on() {
    let route = two_signals();
    let controls = Mutex::default();
    assert!(!remembered::silent(&route, &controls));
    let Source::Live(live) = route.lock().clone() else {
        unreachable!()
    };
    for deck in &mut live.lock().mix.board.decks {
        deck.playing = false;
    }
    assert!(remembered::silent(&route, &controls));
    controls.lock().mic = 1;
    assert!(!remembered::silent(&route, &controls));
    controls.lock().mic = 0;
    live.lock().mix.board.sampler.mask = 1;
    assert!(!remembered::silent(&route, &controls));
}
