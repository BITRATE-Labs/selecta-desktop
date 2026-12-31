use super::*;
use crossbeam_channel::{Receiver, TryRecvError, bounded};
use std::time::Duration;

#[derive(Clone, Copy, Deserialize)]
pub struct DropPoint {
    pub id: Id,
    pub at: f64,
    pub bpm: f64,
}

#[derive(Clone, Copy, Deserialize)]
pub struct DropRequest {
    pub token: u64,
    pub side: usize,
    pub rev: u64,
    pub reference: DropPoint,
    pub candidate: DropPoint,
    pub tempo: f64,
    pub lead: f64,
    pub gain: f32,
    pub blend: f32,
    #[serde(default)]
    pub offset: u32,
}

impl DropRequest {
    pub fn reference_clip(&self, mix: &Mixer) -> Result<Arc<Clip>> {
        let d = mix
            .board
            .decks
            .get(self.side)
            .context("Choose a reference deck")?;
        ensure!(
            d.ready() && d.id == self.reference.id && d.rev == self.rev,
            "Reference deck changed"
        );
        mix.clips[self.side]
            .as_ref()
            .filter(|c| c.id == d.id && c.data.len() == d.length && !c.remote())
            .cloned()
            .context("Preview needs fully loaded local audio")
    }
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DropPlan {
    pub frames: u32,
    pub lead: u32,
    pub reference_start: f64,
    pub candidate_start: f64,
}

struct Reader {
    deck: Deck,
    source: Option<Arc<Clip>>,
    voice: Voice,
    bank: stretch::Bank,
    speed: f64,
    start: f64,
}
impl Reader {
    fn new(clip: Arc<Clip>, speed: f64, start: f64) -> Self {
        Self {
            deck: Deck {
                id: clip.id,
                length: clip.frames(),
                playing: true,
                lock: true,
                ..Deck::default()
            },
            source: Some(clip),
            voice: Voice::default(),
            bank: stretch::Bank::default(),
            speed,
            start,
        }
    }
    fn read(&mut self, frame: u32) -> Stereo {
        self.deck.pos = self.start + self.speed * f64::from(frame);
        self.voice
            .process(
                &self.deck,
                &self.source,
                self.speed,
                &mut self.bank,
                (self.deck.parts, 0),
                false,
            )
            .combined()
    }
}

type Packet = [[Stereo; 2]; BLOCK];
const LEASE: u32 = 5 * RATE;
const FADE: u32 = RATE / 200;

// The native worker renders both voices into one bounded queue. In the
// browser the AudioWorklet already runs the same voices for every deck.
// Render just the requested quantum there, without a thread or blocking.
enum Source {
    Queued(Receiver<Packet>),
    Worklet(Box<[Reader; 2]>),
}

pub struct DropPreview {
    /// Explicit local monitor choice at start. Never fall back on device loss.
    pub speaker_cue: bool,
    pub plan: DropPlan,
    request: DropRequest,
    source: Source,
    block: Packet,
    index: usize,
    at: u32,
    lease: u32,
    eq: MonitorEq,
    gain: f32,
    blend: f32,
    /// For the candidate, if the reference deck is matched too.
    match_gain: f32,
}

fn validate_levels(gain: f32, blend: f32) -> Result<()> {
    ensure!(
        (0.0..=1.0).contains(&gain) && (0.0..=1.0).contains(&blend),
        "Invalid preview levels"
    );
    Ok(())
}

impl DropPreview {
    pub fn prepare(req: DropRequest, a: Arc<Clip>, b: Arc<Clip>) -> Result<Box<Self>> {
        Self::start(req, a, b, false)
    }

    /// Already decoded clips on the browser's single audio thread.
    pub fn for_worklet(req: DropRequest, a: Arc<Clip>, b: Arc<Clip>) -> Result<Box<Self>> {
        Self::start(req, a, b, true)
    }

    fn start(req: DropRequest, a: Arc<Clip>, b: Arc<Clip>, worklet: bool) -> Result<Box<Self>> {
        validate_levels(req.gain, req.blend)?;
        ensure!(
            req.token > 0
                && (30.0..=360.0).contains(&req.tempo)
                && (0.0..=128.0).contains(&req.lead),
            "Invalid preview timing"
        );
        for (p, c) in [(req.reference, &a), (req.candidate, &b)] {
            ensure!(
                c.id == p.id && !c.remote() && c.data.len() == c.frames(),
                "Preview needs local audio"
            );
            ensure!(
                (0.0..c.frames() as f64).contains(&p.at) && (30.0..=360.0).contains(&p.bpm),
                "Invalid preview point"
            );
        }
        let ra = req.tempo / req.reference.bpm;
        let rb = req.tempo / req.candidate.bpm;
        let lead = (req.lead * beat(req.tempo))
            .round()
            .min(req.reference.at / ra)
            .min(req.candidate.at / rb)
            .floor() as u32;
        let reference_start = (req.reference.at - f64::from(lead) * ra).max(0.);
        let candidate_start = (req.candidate.at - f64::from(lead) * rb).max(0.);
        let frames = ((a.frames() as f64 - reference_start) / ra)
            .min((b.frames() as f64 - candidate_start) / rb)
            .ceil() as u32;
        ensure!(req.offset < frames, "Preview has ended");
        let plan = DropPlan {
            frames,
            lead,
            reference_start,
            candidate_start,
        };
        let match_gain = b.loudness().map_or(1., loudness::gain);
        let source = if worklet {
            Source::Worklet(Box::new([
                Reader::new(a, ra, reference_start),
                Reader::new(b, rb, candidate_start),
            ]))
        } else {
            Source::Queued(Self::prime(req, plan, a, b)?)
        };
        Ok(Box::new(Self {
            speaker_cue: false,
            plan,
            request: req,
            source,
            block: [[[0.; 2]; 2]; BLOCK],
            index: BLOCK,
            at: req.offset,
            lease: LEASE,
            eq: MonitorEq::default(),
            gain: req.gain,
            blend: req.blend,
            match_gain,
        }))
    }
    fn prime(
        req: DropRequest,
        plan: DropPlan,
        a: Arc<Clip>,
        b: Arc<Clip>,
    ) -> Result<Receiver<Packet>> {
        let frames = plan.frames;
        let (tx, rx) = bounded(20);
        let (ready, wait) = bounded(1);
        std::thread::Builder::new()
            .name("drop-preview".into())
            .spawn(move || {
                let mut left = Reader::new(a, req.tempo / req.reference.bpm, plan.reference_start);
                let mut right = Reader::new(b, req.tempo / req.candidate.bpm, plan.candidate_start);
                let mut at = req.offset;
                let mut primed = false;
                while at < frames {
                    let mut block = [[[0.; 2]; 2]; BLOCK];
                    for pair in &mut block {
                        if at >= frames {
                            break;
                        }
                        *pair = [left.read(at), right.read(at)];
                        at += 1;
                    }
                    if tx.send_timeout(block, Duration::from_secs(5)).is_err() {
                        return;
                    }
                    if !primed && (tx.len() >= 3 || at == frames) {
                        if ready.send(()).is_err() {
                            return;
                        }
                        primed = true;
                    }
                }
            })?;
        wait.recv_timeout(Duration::from_secs(5))
            .context("Preview could not start")?;
        Ok(rx)
    }
    pub fn token(&self) -> u64 {
        self.request.token
    }
    pub fn position(&self) -> Option<u32> {
        (self.lease > 0 && self.at < self.plan.frames).then_some(self.at)
    }
    pub fn heartbeat(&mut self) {
        if self.position().is_some() {
            self.lease = LEASE;
        }
    }
    pub fn stop(&mut self) {
        self.lease = 0;
    }
    pub fn levels(&mut self, gain: f32, blend: f32) -> Result<()> {
        validate_levels(gain, blend)?;
        self.request.gain = gain;
        self.request.blend = blend;
        Ok(())
    }
    pub(crate) fn render(&mut self, mix: &Mixer, out: &mut [Output]) {
        if self.position().is_none() {
            return;
        }
        let reference = mix.board.decks.get(self.request.side).filter(|d| {
            d.ready() && d.id == self.request.reference.id && d.rev == self.request.rev
        });
        let Some(deck) = reference else {
            self.stop();
            return;
        };
        let [ga, gb] = deck.match_gain.map_or([1.; 2], |g| [g, self.match_gain]);
        let step = 1. / FADE as f32;
        let mut filter = self.eq.filter(&mix.phones.eq);
        for dst in out {
            if self.lease == 0 || self.at >= self.plan.frames {
                break;
            }
            self.lease -= 1;
            let [a, b] = match &mut self.source {
                Source::Worklet(pair) => [pair[0].read(self.at), pair[1].read(self.at)],
                Source::Queued(rx) => {
                    if self.index == BLOCK {
                        match rx.try_recv() {
                            Ok(block) => {
                                self.block = block;
                                self.index = 0;
                            }
                            Err(TryRecvError::Empty) => {
                                dst.phones = [0.; 2];
                                continue;
                            }
                            Err(TryRecvError::Disconnected) => {
                                self.lease = 0;
                                break;
                            }
                        }
                    }
                    self.index += 1;
                    self.block[self.index - 1]
                }
            };
            self.gain += (self.request.gain - self.gain).clamp(-step, step);
            self.blend += (self.request.blend - self.blend).clamp(-step, step);
            let fade = (self.at - self.request.offset)
                .min(self.plan.frames - self.at)
                .min(FADE) as f32
                * step;
            let gain = fade * 0.65 * mix.phones.level * self.gain;
            dst.phones = filter(std::array::from_fn(|i| {
                gain * ((1. - self.blend) * ga * a[i] + self.blend * gb * b[i])
            }))
            .map(|v| v.clamp(-1., 1.));
            self.at += 1;
        }
    }
}
