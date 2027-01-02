//! The audience mic of a room. One DJ's voice, in room time like the moves:
//! the clock orders it with them, so every computer mixes the same samples at
//! the same frame. In practice the mic stays a local input (external.rs).
use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD as TEXT};
use crossbeam_channel::Sender;

/// Who has the audience mic, and how. Part of the shared board.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct OnAir {
    pub who: Actor,
    /// 1 = on, 2 = talkover.
    pub mode: u8,
}

/// Frames in one piece of voice: 20 ms.
pub const SPOKEN: usize = 960;
type Pcm = [i16; SPOKEN];
/// 20 ms of voice from room frame `at`. The speaker counts in the frames of
/// the mix they hear. The clock moves that to when everyone can have it.
/// Four bits a sample (IMA ADPCM), so eleven copies fit beside the music on
/// the leader's upload. Integers only, and no piece needs the one before it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "(u64, String)", into = "(u64, String)")]
pub struct Spoken {
    pub at: u64,
    pub(crate) data: Arc<[u8]>,
}
/// Where the coder stands: the last value (2 bytes) and its step.
const HEAD: usize = 3;
const BYTES: usize = HEAD + SPOKEN / 2;
impl TryFrom<(u64, String)> for Spoken {
    type Error = anyhow::Error;
    fn try_from((at, text): (u64, String)) -> Result<Self> {
        let data = TEXT.decode(text)?;
        ensure!(
            data.len() == BYTES && usize::from(data[2]) < STEPS.len(),
            "Invalid voice"
        );
        Ok(Self {
            at,
            data: data.into(),
        })
    }
}
impl From<Spoken> for (u64, String) {
    fn from(s: Spoken) -> Self {
        (s.at, TEXT.encode(&s.data))
    }
}
const STEPS: [i32; 89] = [
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66,
    73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449,
    494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272,
    2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493,
    10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];
#[derive(Clone, Copy, Default)]
pub struct Coder {
    last: i32,
    step: i32,
}
impl Coder {
    fn decode(&mut self, code: u8) -> i32 {
        let size = STEPS[self.step as usize];
        let mut d = size >> 3;
        for (bit, part) in [(4, size), (2, size >> 1), (1, size >> 2)] {
            if code & bit != 0 {
                d += part;
            }
        }
        self.last = (self.last + if code & 8 != 0 { -d } else { d }).clamp(-32768, 32767);
        let move_ = [-1, -1, -1, -1, 2, 4, 6, 8][usize::from(code & 7)];
        self.step = (self.step + move_).clamp(0, 88);
        self.last
    }
    fn encode(&mut self, x: i16) -> u8 {
        let mut left = i32::from(x) - self.last;
        let mut code = 0;
        if left < 0 {
            code = 8;
            left = -left;
        }
        let mut size = STEPS[self.step as usize];
        for bit in [4, 2, 1] {
            if left >= size {
                code |= bit;
                left -= size;
            }
            size >>= 1;
        }
        self.decode(code);
        code
    }
}
impl Spoken {
    /// One coder goes through all pieces of a talk.
    pub fn new(at: u64, voice: &Pcm, coder: &mut Coder) -> Self {
        let mut data = Vec::with_capacity(BYTES);
        data.extend((coder.last as i16).to_le_bytes());
        data.push(coder.step as u8);
        for [a, b] in voice.as_chunks::<2>().0 {
            data.push(coder.encode(*a) | coder.encode(*b) << 4);
        }
        Self {
            at,
            data: data.into(),
        }
    }
    pub fn end(&self) -> u64 {
        self.at + SPOKEN as u64
    }
    fn read(&self, out: &mut [f32; SPOKEN]) {
        let mut coder = Coder {
            last: i16::from_le_bytes([self.data[0], self.data[1]]).into(),
            step: self.data[2].into(),
        };
        for (out, codes) in out
            .as_chunks_mut::<2>()
            .0
            .iter_mut()
            .zip(&self.data[HEAD..])
        {
            *out = [codes & 15, codes >> 4].map(|c| coder.decode(c) as f32 / 32768.);
        }
    }
}

/// The room's voice at each frame of the mix.
#[derive(Clone)]
pub(super) struct RoomMic {
    /// Its level, fades and duck.
    pub strip: external::LiveMic,
    /// Pieces that have not begun. A desktop also keeps them for a later
    /// leader or a replay, so the callback that drops one frees no memory.
    pub next: VecDeque<Spoken>,
    pub end: u64,
    from: u64,
    now: Box<[f32; SPOKEN]>,
}
impl Default for RoomMic {
    fn default() -> Self {
        Self {
            strip: Default::default(),
            next: Default::default(),
            end: 0,
            from: 0,
            now: Box::new([0.; SPOKEN]),
        }
    }
}
impl RoomMic {
    pub fn at(&mut self, frame: u64) -> Option<Stereo> {
        let mut piece = None;
        while self.next.front().is_some_and(|s| s.at <= frame) {
            piece = self.next.pop_front();
        }
        if let Some(s) = piece {
            s.read(&mut self.now);
            (self.from, self.end) = (s.at, self.end.max(s.end()));
        }
        // Before any voice `from` and `end` are both 0.
        let i = frame.wrapping_sub(self.from) as usize;
        (self.end > 0 && i < SPOKEN).then(|| [self.now[i]; 2])
    }
}
impl Mixer {
    /// Voice ordered by the clock, before the mix gets to it.
    pub fn hear(&mut self, s: Spoken) {
        self.room_mic.end = s.end();
        self.room_mic.next.push_back(s);
    }
    /// The frame up to which this mix knows what the room's mic says. With
    /// the mic off, that is for ever.
    pub fn heard_through(&self) -> u64 {
        match self.forecast().2.mic {
            Some(_) => self.room_mic.end,
            None => u64::MAX,
        }
    }
    pub fn waiting_voice(&self) -> impl Iterator<Item = &Spoken> {
        self.room_mic.next.iter()
    }
    pub(super) fn forget_voice(&mut self) {
        self.room_mic.next.clear();
    }
}

/// This DJ's own voice, from the audio callback to the room. It never waits:
/// a room that takes nothing for a second loses pieces, not music.
pub struct MicSend {
    pub who: Actor,
    tx: Sender<(u64, Pcm)>,
    at: u64,
    used: usize,
    voice: Pcm,
}
impl MicSend {
    pub fn new(who: Actor, tx: Sender<(u64, Pcm)>) -> Self {
        Self {
            who,
            tx,
            at: 0,
            used: 0,
            voice: [0; SPOKEN],
        }
    }
    /// The voice in a rendered block that began at `frame`.
    pub(crate) fn write(&mut self, frame: u64, out: &[Output]) {
        if frame != self.at + self.used as u64 {
            (self.at, self.used) = (frame, 0);
        }
        for x in out {
            self.voice[self.used] = (x.mic * 32767.) as i16;
            self.used += 1;
            if self.used == SPOKEN {
                let _ = self.tx.try_send((self.at, self.voice));
                self.at += SPOKEN as u64;
                self.used = 0;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_voice_survives_the_trip_and_any_piece_stands_alone() {
        let say = |n: usize| {
            let t = n as f32 / RATE as f32 * std::f32::consts::TAU;
            ((180. * t).sin() * 0.2 + (2100. * t).sin() * 0.06) * (3. * t).sin().abs()
        };
        let mut coder = Coder::default();
        let mut pieces = vec![];
        for i in 0..100 {
            let pcm = std::array::from_fn(|j| (say(i * SPOKEN + j) * 32767.) as i16);
            pieces.push(Spoken::new((i * SPOKEN) as u64, &pcm, &mut coder));
        }
        let text = serde_json::to_string(&pieces).unwrap();
        assert!(text.len() < pieces.len() * 670, "{}", text.len());
        let back: Vec<Spoken> = serde_json::from_str(&text).unwrap();
        assert_eq!(back, pieces);
        let mut mic = RoomMic::default();
        mic.next.extend(back);
        let (mut signal, mut noise) = (0., 0.);
        for n in 0..100 * SPOKEN {
            let y = mic.at(n as u64).unwrap()[0];
            signal += say(n).powi(2);
            noise += (say(n) - y).powi(2);
        }
        assert!(mic.at(100 * SPOKEN as u64).is_none());
        let db = 10. * (signal / noise).log10();
        assert!(db > 30., "{db}");
        // Starting in the middle gives the same samples.
        let mut late = RoomMic::default();
        late.next.extend(pieces[50..].iter().cloned());
        let mut whole = RoomMic::default();
        whole.next.extend(pieces.iter().cloned());
        for n in (50 * SPOKEN + 7..60 * SPOKEN).map(|n| n as u64) {
            assert_eq!(late.at(n), whole.at(n));
        }
        for bad in [r#"[0,"AAAA"]"#, r#"[0,"?"]"#] {
            assert!(serde_json::from_str::<Spoken>(bad).is_err());
        }
    }
}
