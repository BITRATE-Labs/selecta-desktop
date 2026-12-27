use super::*;
fn patch() -> Patch {
    Patch {
        device: simulated(),
        frames: 240,
        master: 1,
        phones: Some(3),
        booth: Some(0),
        channels: [Some(0), Some(1), None, None, None, None, None, None],
        mic: Some(8),
    }
}
#[test]
fn saved_four_channel_patches_keep_new_channels_disconnected() {
    let mut data = serde_json::to_value(patch()).unwrap();
    data["channels"].as_array_mut().unwrap().truncate(4);
    let saved: Patch = serde_json::from_value(data).unwrap();
    assert_eq!(saved.channels, patch().channels);
}

fn routing() -> (Route, Arc<LiveMutex>, Arc<Mutex<LocalControls>>) {
    let mut live = Live::default();
    live.mix.phones.cue[1] = true;
    live.mix.phones.level = 1.;
    let l = Arc::new(LiveMutex::new(live));
    let local = LocalControls {
        mic: 1,
        mic_level: 1.,
        input: [1; DECKS],
        booth: 0.5,
        ..Default::default()
    };
    (
        Arc::new(Mutex::new(Source::Live(l.clone()))),
        l,
        Arc::new(Mutex::new(local)),
    )
}
#[test]
fn asio_rejects_duplicate_or_changed_ports_and_any_invalid_indices() {
    let mut p = patch();
    let inventory = simulated();
    p.check(&inventory).unwrap();
    p.device.outputs.swap(0, 1);
    assert!(p.check(&inventory).is_err());
    p.device = inventory.clone();
    for bad in [Some(1), Some(0), Some(4), Some(usize::MAX)] {
        p.phones = bad;
        assert!(p.check(&inventory).is_err());
    }
    p.phones = None;
    for bad in [Some(0), Some(1), Some(4), Some(5), Some(usize::MAX)] {
        p.channels[2] = bad;
        assert!(p.check(&inventory).is_err());
    }
    p.channels = [None; DECKS];
    p.mic = None;
    p.check(&inventory).unwrap();
    assert_eq!(p.count_in(), 0);
    assert!(!p.armed());
    for event in [
        event::SAMPLE_RATE_CHANGED,
        event::BUFFER_SIZE_CHANGED,
        event::RESYNC_REQUESTED,
        event::RESET_REQUESTED,
    ] {
        assert!(health(event, Duration::ZERO).is_err());
    }
    assert!(health(0, Duration::from_secs(2)).is_err());
}
#[test]
fn asio_driver_callbacks_keep_the_master_booth_and_cue_on_their_selected_pairs() {
    let p = patch();
    let (source, live, local) = routing();
    let mut pump = duplex::Pump::new(source, p.clone(), local.clone());
    let mut buffers = duplex::Simulation::new(&p);
    for ch in &mut buffers.output {
        ch.fill(0.999)
    }
    // Past the microphone's 10 ms fade.
    let settle = 1 + 480usize.div_ceil(p.frames);
    for _ in 0..settle {
        pump.run(&mut buffers);
    }
    for (v, want) in buffers.output.iter().zip([
        5. / 32.,
        5.5 / 32.,
        8. / 32.,
        8.8 / 32.,
        0.,
        0.,
        3. / 32.,
        4. / 32.,
    ]) {
        assert!(
            v.iter().all(|x| (x - want).abs() < 1e-6),
            "{:?} vs {want}",
            v[0]
        );
    }
    live.lock().mix.board.master = 0.;
    local.lock().mic = 0;
    for _ in 0..settle {
        pump.run(&mut buffers);
    }
    for (v, want) in
        buffers
            .output
            .iter()
            .zip([0.5 / 32., 1. / 32., 0., 0., 0., 0., 3. / 32., 4. / 32.])
    {
        assert!(v.iter().all(|x| (x - want).abs() < 1e-6));
    }
    for ch in &mut buffers.input {
        ch.fill(f32::NAN)
    }
    pump.run(&mut buffers);
    assert!(buffers.output.iter().flatten().all(|&v| v == 0.));
}
#[test]
fn asio_both_directions_share_a_clock_even_across_partial_callbacks() {
    for rate in [32000, 44100, 48000, 88200, 96000, 192000] {
        let mut p = patch();
        p.device.rate = rate;
        let (source, live, local) = routing();
        let mut pump = duplex::Pump::new(source, p.clone(), local);
        let mut processed = 0;
        for frames in [1, 113, 511, 64, 29, 2500, 2, 1, 5, 1024, 73, 600] {
            p.frames = frames;
            let mut buffers = duplex::Simulation::new(&p);
            pump.run(&mut buffers);
            processed += frames;
            assert_eq!(
                live.lock().mix.frame,
                (processed * 48000 / rate as usize) as u64
            );
            if processed * 48000 / rate as usize > 600 {
                assert!((buffers.output[2][frames - 1] - 0.25).abs() < 1e-5);
                assert!((buffers.output[6][frames - 1] - 3. / 32.).abs() < 1e-5);
            }
        }
    }
}
