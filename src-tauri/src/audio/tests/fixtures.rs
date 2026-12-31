use super::*;

/// Control surface only. The closure stands in for the device thread.
pub(super) fn fake(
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
        wanted: Default::default(),
        presses: Default::default(),
    };
    (audio, log)
}
pub(super) fn windows() -> Choice {
    Choice {
        main: "Speakers".into(),
        phones: "Shure".into(),
        ..Default::default()
    }
}
pub(super) fn virtual_asio() -> Choice {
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

pub(super) fn sine(t: f64, hz: f64) -> f32 {
    (0.25 * (std::f64::consts::TAU * hz * t / HZ).sin()) as f32
}
pub(super) fn two_signals() -> Route {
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
    Arc::new(Mutex::new(Source::Live(Arc::new(LiveMutex::new(src)))))
}

pub(super) fn measured_peaks(
    pump: &mut duplex::Pump,
    buffers: &mut duplex::Simulation,
) -> [f32; 4] {
    let mut peaks = [0f32; 4];
    for block in 0..18 {
        pump.run(buffers);
        if block <= 10 {
            continue;
        }
        for (peak, channel) in peaks.iter_mut().zip(&buffers.output) {
            for sample in channel {
                assert!(sample.is_finite());
                *peak = peak.max(sample.abs());
            }
        }
    }
    peaks
}
