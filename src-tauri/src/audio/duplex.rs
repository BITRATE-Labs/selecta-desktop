//! The same buffer adapter handles ASIO callbacks and the isolated test
//! interface. It never infers routing from a device name or the pair order.
use super::{asio::Patch, *};

pub(super) trait Buffers {
    fn frames(&self) -> usize;
    fn input(&self, ch: usize) -> &[f32];
    fn output(&mut self, ch: usize) -> &mut [f32];
}
impl Buffers for maolan_asio::CallbackContext<'_> {
    fn frames(&self) -> usize {
        self.frames()
    }
    fn input(&self, ch: usize) -> &[f32] {
        self.input(ch)
    }
    fn output(&mut self, ch: usize) -> &mut [f32] {
        self.output(ch)
    }
}
pub(super) struct Simulation {
    pub input: Vec<Vec<f32>>,
    pub output: Vec<Vec<f32>>,
}
impl Simulation {
    pub fn new(p: &Patch) -> Self {
        Self {
            input: (0..p.count_in())
                .map(|i| vec![(i + 1) as f32 / 32.; p.frames])
                .collect(),
            output: vec![vec![0.; p.frames]; p.device.outputs.len()],
        }
    }
}
impl Buffers for Simulation {
    fn frames(&self) -> usize {
        self.output[0].len()
    }
    fn input(&self, ch: usize) -> &[f32] {
        &self.input[ch]
    }
    fn output(&mut self, ch: usize) -> &mut [f32] {
        &mut self.output[ch]
    }
}
const CHUNK: usize = 240;
pub(super) struct Pump {
    pub desktop: desktop_cue::Bus,
    pub mic_peak: Arc<AtomicU32>,
    /// The silent clock that kept the mix running while this driver opened.
    pub handoff: Option<Backup>,
    source: Route,
    patch: Patch,
    settings: Arc<Mutex<LocalControls>>,
    local: LocalControls,
    input: Vec<ExternalFrame>,
    block: Vec<Output>,
    phase: u32,
    inputs: DeviceRate<{ DECKS + 1 }>,
    outputs: DeviceRate<3>,
    speakers: super::Speakers,
    eq: MonitorEq,
}

impl Pump {
    pub fn new(source: Route, patch: Patch, settings: Arc<Mutex<LocalControls>>) -> Self {
        let local = *settings.lock();
        Self {
            desktop: Default::default(),
            mic_peak: Default::default(),
            handoff: None,
            source,
            inputs: DeviceRate::new(patch.device.rate, RATE),
            outputs: DeviceRate::new(RATE, patch.device.rate),
            speakers: super::Speakers::new(patch.device.rate, local.speakers),
            eq: MonitorEq::default(),
            patch,
            settings,
            local,
            phase: 0,
            input: vec![ExternalFrame::default(); BLOCK],
            block: vec![Output::default(); BLOCK],
        }
    }
    fn frame(&self, s: &impl Buffers, n: usize) -> ExternalFrame {
        ExternalFrame {
            channels: self.patch.channels.map(|pair| match pair {
                None => [0.; 2],
                Some(ch) => [s.input(2 * ch)[n], s.input(2 * ch + 1)[n]],
            }),
            mic: self.patch.mic.map_or([0.; 2], |ch| [s.input(ch)[n]; 2]),
        }
    }
    pub fn run(&mut self, buffers: &mut impl Buffers) {
        if let Some(clock) = self.handoff.take() {
            clock.stop();
        }
        let frames = buffers.frames();
        for i in 0..self.patch.device.outputs.len() {
            buffers.output(i).fill(0.)
        }
        if let Some(p) = self.settings.try_lock() {
            self.local = *p;
            self.speakers.set(p.speakers);
        }
        let rate = self.patch.device.rate;
        for first in (0..frames).step_by(CHUNK) {
            let end = frames.min(first + CHUNK);
            let source = self.source.lock().clone();
            let ratio = source.clock_ratio();
            self.inputs.follow(ratio.is_some());
            self.outputs.follow(ratio.is_some());
            let step = (f64::from(RATE) * ratio.unwrap_or(1.)).round() as u32;
            let has_input =
                self.patch.mic.is_some() || self.patch.channels.iter().any(Option::is_some);
            let mut n = 0;
            let mut loudest = 0f32;
            // Convert each selected input to the mixer clock using the
            // same fractional time for all channels. Never drop a partial
            // output block at the end of a callback.
            let mut phase = self.phase;
            for index in first..end {
                if has_input {
                    let frame = self.frame(buffers, index);
                    loudest = loudest.max(frame.mic[0].abs());
                    self.inputs.push(std::array::from_fn(|i| {
                        let pair = if i == DECKS {
                            frame.mic
                        } else {
                            frame.channels[i]
                        };
                        pair.map(|x| if x.is_finite() { x } else { 0. })
                    }));
                }
                phase += step;
                while phase >= rate {
                    phase -= rate;
                    if has_input {
                        let frame = self.inputs.at(1. - phase as f64 / step as f64);
                        self.input[n] = ExternalFrame {
                            channels: std::array::from_fn(|i| frame[i]),
                            mic: frame[DECKS],
                        };
                    }
                    n += 1;
                }
            }
            microphone::note(&self.mic_peak, loudest);
            let line = LineFeed {
                frames: &self.input[..n],
                controls: self.local,
                channels: self.patch.channels.map(|p| p.is_some()),
                mic: self.patch.mic.is_some(),
            };
            source.render_device(
                &mut self.block[..n],
                line,
                &mut self.eq,
                &self.desktop,
                self.patch.phones.is_some(),
                false,
            );
            let mut consumed = 0;
            for index in first..end {
                self.phase += step;
                while self.phase >= rate {
                    self.phase -= rate;
                    let output = self.block[consumed];
                    self.outputs
                        .push([output.master, output.phones, output.booth]);
                    consumed += 1;
                }
                let [master, phones, booth] = self.outputs.at(self.phase as f64 / rate as f64);
                let mut write = |pair: usize, data: Stereo| {
                    buffers.output(2 * pair)[index] = data[0].clamp(-1., 1.);
                    buffers.output(2 * pair + 1)[index] = data[1].clamp(-1., 1.);
                };
                write(self.patch.master, self.speakers.output(master));
                if let Some(p) = self.patch.phones {
                    write(p, phones)
                }
                if let Some(p) = self.patch.booth {
                    write(p, booth)
                }
            }
            debug_assert_eq!(phase, self.phase);
            debug_assert_eq!(consumed, n);
        }
    }
}
