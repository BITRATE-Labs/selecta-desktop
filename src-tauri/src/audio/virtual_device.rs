//! Loopback lab only. Exercise the same output renderer and clock correction
//! as WASAPI at a virtual hardware rate. Keep disk I/O off the render thread.
use super::*;
use std::{io::Write, path::Path};

const LIMIT_SECONDS: usize = 35;
pub(super) type Device = Arc<Probe>;
pub(super) struct Probe {
    rate: u32,
    trace: Mutex<Option<Trace>>,
}
struct Trace {
    channels: Vec<[f32; 4]>,
    callbacks: Vec<(usize, f64)>,
    overflow: bool,
}
impl Probe {
    pub(super) fn for_trial(name: &str) -> Option<Device> {
        let rate = match name {
            "rates-44-host" | "rates-48-friend" => 44100,
            "rates-44-friend" | "rates-48-host" => RATE,
            _ => return None,
        };
        Some(Arc::new(Self {
            rate,
            trace: Mutex::new(None),
        }))
    }
    pub(super) fn capture(&self, root: &Path, start: bool) -> Result<u32> {
        if start {
            let next = Trace {
                channels: Vec::with_capacity(self.rate as usize * LIMIT_SECONDS),
                callbacks: Vec::with_capacity(LIMIT_SECONDS * 200),
                overflow: false,
            };
            let mut slot = self.trace.lock();
            ensure!(slot.is_none(), "Device trace already running");
            *slot = Some(next);
        } else {
            let data = self.trace.lock().take().context("No device trace")?;
            ensure!(
                !data.overflow && !data.channels.is_empty(),
                "Invalid device trace length"
            );
            let mut file =
                std::io::BufWriter::new(std::fs::File::create_new(root.join("device.f32"))?);
            for n in data.channels.iter().flatten() {
                file.write_all(&n.to_le_bytes())?;
            }
            file.flush()?;
            std::fs::write(
                root.join("device-blocks.json"),
                serde_json::to_vec(&data.callbacks)?,
            )?;
        }
        Ok(self.rate)
    }
}
pub(super) struct DeviceOutput {
    probe: Device,
    renderer: Renderer,
    block: [[f32; 4]; 240],
    offset: u64,
}
impl DeviceOutput {
    pub(super) fn new(probe: Device, route: Route, controls: Arc<Mutex<LocalControls>>) -> Self {
        let renderer = Renderer::new(route, probe.rate, controls);
        renderer.separate.store(true, Ordering::Release);
        Self {
            probe,
            renderer,
            block: [[0.; 4]; 240],
            offset: 0,
        }
    }
    pub(super) fn next(&mut self, clock: u64) -> usize {
        let end = clock * self.probe.rate as u64 / RATE as u64;
        let frames = (end - self.offset) as usize;
        self.offset = end;
        let chunk = &mut self.block[..frames];
        for sample in chunk.iter_mut() {
            let f = self.renderer.next();
            *sample = [f.master[0], f.master[1], f.phones[0], f.phones[1]];
        }
        if let Some(data) = self.probe.trace.lock().as_mut() {
            if data.channels.len() + frames <= data.channels.capacity()
                && data.callbacks.len() < data.callbacks.capacity()
            {
                data.channels.extend_from_slice(chunk);
                data.callbacks
                    .push((frames, self.renderer.speed / self.renderer.base));
            } else {
                data.overflow = true;
            }
        }
        frames
    }
}
