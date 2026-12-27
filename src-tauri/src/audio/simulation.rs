//! Run the isolated output clock and its virtual device callbacks.
use super::*;

fn change_mic(req: &Request, controls: &Mutex<LocalControls>, shared: &Mutex<Status>) {
    let name = req.mic.as_deref().unwrap_or_default();
    let known = name.is_empty() || name == microphone::TEST;
    if known {
        microphone::mute(controls);
        shared.lock().mic_open = !name.is_empty();
    }
    req.answer(if known {
        Ok(())
    } else {
        Err(anyhow::anyhow!("Reconnect the selected microphone"))
    });
}

fn snapshot_channels(buffers: &duplex::Simulation, shared: &Mutex<Status>) {
    let mut state = shared.lock();
    let values = state
        .simulated
        .get_or_insert_with(|| vec![0.; buffers.output.len()]);
    for (value, channel) in values.iter_mut().zip(&buffers.output) {
        *value = channel[0]
    }
}

fn observe_block(
    block: &[Output],
    observer: Option<&Mutex<InputProbe>>,
    timing: Option<(&Sender<[u64; 3]>, Duration)>,
    start: Instant,
    count: u64,
) {
    if let Some((tx, began)) = timing {
        let _ = tx.try_send([
            count,
            began.as_micros() as u64,
            start.elapsed().as_micros() as u64,
        ]);
    }
    if let Some(p) = observer {
        p.lock().observe(block)
    }
}

pub(super) fn simulate(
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
        output_id: next_output(),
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
                change_mic(&req, &controls, &shared);
            }
            Ok(req) => {
                shared.lock().running = false;
                Source::stop_clip(&source);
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
            snapshot_channels(buffers, &shared);
            count += buffers.output[0].len() as u64;
        } else if let Some(output) = device.as_mut() {
            count += 240;
            pulse(output.next(count), asked);
        } else {
            // No probes, channel allocation or timing work on the real output path.
            let timing = block_log.as_ref().map(|tx| (tx, start.elapsed()));
            let route = source.lock().clone();
            route.render(&mut block);
            pulse(block.len(), asked);
            observe_block(&block, observer.as_deref(), timing, start, count);
            count += 240;
        }
        let next = Duration::from_secs_f64(count as f64 / HZ);
        thread::sleep(next.saturating_sub(start.elapsed()));
    }
}
