//! ASIO is opt-in. The driver, COM guard and stream stay on one thread.
//! Inspect reads the inventory. Applying a patch rechecks that exact layout
//! before requesting any input buffers or sending a single output sample.
use super::*;
mod preflight;
use maolan_asio::{Driver, StreamConfig, stream::event};
pub(super) use preflight::check_driver;
pub(crate) use preflight::probe_entry;
use std::sync::atomic::AtomicU64;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Inventory {
    pub driver: String,
    pub version: i32,
    pub rate: u32,
    pub preferred: usize,
    pub min: usize,
    pub max: usize,
    pub step: i32,
    pub inputs: Vec<String>,
    pub outputs: Vec<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Patch {
    pub device: Inventory,
    pub frames: usize,
    /// Zero-based stereo pairs. None always means disconnected.
    pub master: usize,
    pub phones: Option<usize>,
    pub booth: Option<usize>,
    #[serde(deserialize_with = "read_channels")]
    pub channels: [Option<usize>; DECKS],
    /// A mono ASIO input channel, copied to both sides of the microphone.
    pub mic: Option<usize>,
}
// Older saved patches only identified the first four mixer channels.
fn read_channels<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> std::result::Result<[Option<usize>; DECKS], D::Error> {
    let mut channels = Vec::<Option<usize>>::deserialize(input)?;
    if channels.len() == 4 {
        channels.resize(DECKS, None);
    }
    channels
        .try_into()
        .map_err(|_| serde::de::Error::custom("Invalid mixer channel count"))
}

impl Patch {
    pub fn armed(&self) -> bool {
        self.mic.is_some() || self.channels.iter().any(Option::is_some)
    }
    pub fn count_in(&self) -> usize {
        let lines = self
            .channels
            .iter()
            .flatten()
            .map(|p| p * 2 + 2)
            .max()
            .unwrap_or_default();
        lines.max(self.mic.map_or(0, |v| v + 1))
    }
    pub fn check(&self, inventory: &Inventory) -> Result<()> {
        ensure!(
            &self.device == inventory,
            "ASIO driver or channels changed. Inspect it again"
        );
        let d = &self.device;
        ensure!(
            d.outputs.len() >= 2
                && d.outputs.len() <= 128
                && d.inputs.len() <= 128
                && (32000..=192000).contains(&d.rate),
            "Unsupported ASIO inventory"
        );
        ensure!(
            d.max <= 65536
                && d.min > 0
                && (d.min..=d.max).contains(&self.frames)
                && (self.frames == d.preferred
                    || match d.step {
                        -1 => self.frames.is_power_of_two(),
                        0 => true,
                        step if step > 0 => (self.frames - d.min).is_multiple_of(step as usize),
                        _ => false,
                    }),
            "Choose a supported ASIO buffer size"
        );
        let mut outputs = [false; 64];
        for pair in [Some(self.master), self.phones, self.booth]
            .into_iter()
            .flatten()
        {
            ensure!(
                pair < d.outputs.len() / 2,
                "Choose an available stereo output pair"
            );
            ensure!(
                !outputs[pair],
                "Master, headphones and booth each need a separate pair"
            );
            outputs[pair] = true
        }
        let mut inputs = [false; 128];
        for pair in self.channels.iter().flatten() {
            ensure!(
                *pair < d.inputs.len() / 2,
                "Choose an available line input pair"
            );
            ensure!(!inputs[pair * 2], "Use each input once");
            inputs[pair * 2] = true;
            inputs[pair * 2 + 1] = true;
        }
        if let Some(mic) = self.mic {
            ensure!(
                mic < d.inputs.len() && !inputs[mic],
                "Choose an unused microphone input"
            )
        }
        Ok(())
    }
}
pub fn simulated() -> Inventory {
    Inventory {
        driver: "Virtual 8-channel interface • isolated".into(),
        version: 1,
        rate: 48000,
        preferred: 240,
        min: 48,
        max: 960,
        step: 48,
        inputs: (0..10).map(|i| format!("Source {}", i + 1)).collect(),
        outputs: [
            "Booth L", "Booth R", "Front L", "Front R", "Spare L", "Spare R", "Cue L", "Cue R",
        ]
        .map(str::to_owned)
        .to_vec(),
    }
}
pub fn list() -> Result<Vec<String>> {
    Ok(maolan_asio::drivers()?
        .into_iter()
        .map(|d| d.name)
        .collect())
}
fn driver_info(name: &str) -> Result<maolan_asio::DriverInfo> {
    let mut devices = maolan_asio::drivers()?
        .into_iter()
        .filter(|d| d.name == name);
    let info = devices.next().context("This ASIO driver is unavailable")?;
    ensure!(devices.next().is_none(), "Ambiguous ASIO driver name");
    Ok(info)
}
fn inventory(driver: &Driver, name: &str) -> Result<Inventory> {
    let (ins, outs) = driver.channels()?;
    let sizes = driver.buffer_sizes()?;
    let rate = driver.sample_rate()?;
    ensure!(
        (0..=128).contains(&ins) && (2..=128).contains(&outs),
        "Unsupported channel count"
    );
    ensure!(
        (32000.0..=192000.0).contains(&rate) && rate.fract() == 0.,
        "Set a stable ASIO clock between 32 and 192 kHz"
    );
    ensure!(
        sizes.min > 0 && sizes.max <= 65536 && (sizes.min..=sizes.max).contains(&sizes.preferred),
        "Invalid ASIO buffer range"
    );
    let names = |n, input| {
        (0..n)
            .map(|i| Ok(driver.channel_info(i, input)?.name))
            .collect::<Result<Vec<_>>>()
    };
    Ok(Inventory {
        driver: name.into(),
        version: driver.driver_version(),
        rate: rate as u32,
        preferred: sizes.preferred as usize,
        min: sizes.min as usize,
        max: sizes.max as usize,
        step: sizes.granularity,
        inputs: names(ins, true)?,
        outputs: names(outs, false)?,
    })
}
pub fn inspect(name: &str) -> Result<Inventory> {
    let guard = maolan_asio::com::initialize()
        .map_err(|e| anyhow::anyhow!("Could not initialize Windows audio ({e:?})"))?;
    let driver = Driver::open(&driver_info(name)?, &guard)
        .map_err(|e| anyhow::anyhow!("Could not open {name}. {e}"))?;
    inventory(&driver, name)
}
pub(super) fn opened(state: &mut Status, choice: &Choice, buffer: usize) {
    let p = choice.asio.as_ref().expect("checked ASIO patch");
    state.output_id = super::next_output();
    state.running = true;
    state.separate = p.phones.is_some();
    state.detail = format!(
        "ASIO  •  {}  •  {} Hz  •  {} frames",
        p.device.driver, p.device.rate, buffer
    );
    state.choice = choice.clone();
    state.error.clear();
}

const RESET: u32 = event::RESET_REQUESTED
    | event::BUFFER_SIZE_CHANGED
    | event::RESYNC_REQUESTED
    | event::SAMPLE_RATE_CHANGED;
fn health(events: u32, silence: Duration) -> Result<()> {
    ensure!(events & RESET == 0, "The ASIO driver requested a reset");
    ensure!(
        silence < Duration::from_millis(1400),
        "The ASIO driver stopped delivering buffers"
    );
    Ok(())
}
fn stream_config(patch: &Patch) -> StreamConfig {
    StreamConfig {
        sample_rate: patch.device.rate as f64,
        buffer_size: patch.frames,
        num_inputs: patch.count_in(),
        num_outputs: patch.device.outputs.len(),
    }
}

pub(super) fn run(
    req: &Request,
    source: &Route,
    shared: &Arc<Mutex<Status>>,
    controls: &Arc<Mutex<LocalControls>>,
    rx: &Receiver<Request>,
    backup: &Backup,
) -> Result<Option<Request>> {
    let patch = req.choice.asio.as_ref().context("No ASIO selection")?;
    let name = &patch.device.driver;
    let guard = maolan_asio::com::initialize()
        .map_err(|e| anyhow::anyhow!("Windows audio initialization failed ({e:?})"))?;
    let mut driver = Driver::open(&driver_info(name)?, &guard)
        .map_err(|e| anyhow::anyhow!("Could not open {name}. {e}"))?;
    patch.check(&inventory(&driver, name)?)?;
    let spec = stream_config(patch);
    let gate = Arc::new(AtomicBool::new(true));
    let open = gate.clone();
    let heartbeat = Arc::new(AtomicU64::new(0));
    let counter = heartbeat.clone();
    let mut pump = duplex::Pump::new(source.clone(), patch.clone(), controls.clone());
    pump.desktop = shared.lock().desktop.clone();
    pump.mic_peak = shared.lock().mic_peak.clone();
    pump.handoff = Some(backup.clone());
    let mut observe = shared.lock().pulse.observer(patch.device.rate);

    let mut stream = driver.stream(&spec, move |mut ctx| {
        let asked = Instant::now();
        join_audio_task();
        if open.load(Ordering::Acquire) {
            pump.run(&mut ctx);
        } else {
            for i in 0..ctx.num_outputs() {
                ctx.output(i).fill(0.);
            }
        }
        observe(ctx.frames(), asked);
        counter.fetch_add(1, Ordering::Release);
    })?;
    stream.start()?;
    let started = Instant::now();
    let mut previous = 0;
    let mut last = started;
    let result = loop {
        let event = stream.take_events();
        let count = heartbeat.load(Ordering::Acquire);
        if count != previous {
            if previous == 0 {
                opened(&mut shared.lock(), &req.choice, stream.buffer_size);
                req.answer(Ok(()));
            }
            previous = count;
            last = Instant::now()
        }
        if event & event::OVERLOAD != 0 {
            shared.lock().overloads += 1
        }
        if let Err(e) = health(event, last.elapsed()) {
            break Err(e);
        }
        match rx.recv_timeout(Duration::from_millis(28)) {
            // A Windows microphone is not this driver's. Keep playing.
            Ok(next) if next.mic.is_some() => {
                next.answer(Err(anyhow::anyhow!("Choose the driver's mic input")));
            }
            Ok(next) => break Ok(Some(next)),
            Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break Ok(None),
            Err(crossbeam_channel::RecvTimeoutError::Timeout) => (),
        }
    };
    gate.store(false, Ordering::Release);
    stream.stop().ok();
    result
}
#[cfg(test)]
mod tests;
#[cfg(test)]
mod timing;
