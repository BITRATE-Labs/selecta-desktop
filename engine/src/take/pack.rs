//! Make a finished recording smaller, sample for sample and row for row.
//!
//! `master.flac` is an ordinary 24-bit FLAC file. The mix is 32-bit float, so
//! `master.exact` keeps what 24 bits leave out, where every block starts and
//! the waveform. Together they give back each sample bit for bit. The logs
//! become `.gz` files. An original goes only after its smaller copy was read
//! back and compared, and until then readers use the original.
use super::excerpt::{RecordingAudio, Wave};
use super::*;
use std::io::{Seek, SeekFrom};
use symphonia::core::{
    audio::{AudioBufferRef, Signal},
    codecs::{CODEC_TYPE_FLAC, CodecParameters, Decoder, DecoderOptions},
    formats::Packet,
};

const LOGS: [&str; 6] = [
    "moves.jsonl",
    "levels.jsonl",
    "display.jsonl",
    "readers.jsonl",
    "voice.jsonl",
    "overviews.json",
];
const STOPPED: &str = "Stopped";
const DAMAGED: &str = "The recording is damaged";
/// The largest 24-bit sample. It also stands for everything above.
const FULL: i32 = (1 << 23) - 1;

/// The end of `master.exact`, before its own eight-byte position.
#[derive(Serialize, Deserialize)]
struct Index {
    frames: u32,
    /// How many bytes each block takes in both files.
    blocks: Vec<[u32; 2]>,
    overview: Vec<[u8; 4]>,
    loud: Vec<f32>,
}

/// The first 24 bits, without rounding up.
fn whole(x: f32) -> i32 {
    ((x * 8_388_608.) as i32).clamp(-FULL, FULL)
}
fn sound(whole: i32) -> f32 {
    whole as f32 / 8_388_608.
}
/// How many of the float's last bits the whole number has no room for. None
/// where it says too little: near zero, and at full scale and above.
fn missing(whole: i32) -> Option<u32> {
    let size = whole.unsigned_abs();
    (size != 0 && size != FULL as u32).then(|| size.leading_zeros() - 8)
}
/// Appends the rest of these samples, or nothing if 24 bits said it all.
fn rest(samples: &[Stereo], out: &mut Vec<u8>) {
    let same = |x: &f32| sound(whole(*x)).to_bits() == x.to_bits();
    if samples.iter().flatten().all(same) {
        return;
    }
    let mut bits = flac::Bits::new(out);
    for x in samples.iter().flatten() {
        if let Some(n) = missing(whole(*x)) {
            bits.put(x.to_bits(), n);
        } else if same(x) {
            bits.put(0, 1);
        } else {
            bits.put(1, 1);
            bits.put(x.to_bits(), 32);
        }
    }
    bits.pad();
}
struct Rest<'a> {
    bytes: std::slice::Iter<'a, u8>,
    held: u64,
    count: u32,
}
impl Rest<'_> {
    fn take(&mut self, bits: u32) -> Result<u32> {
        while self.count < bits {
            self.held = self.held << 8 | u64::from(*self.bytes.next().context(DAMAGED)?);
            self.count += 8;
        }
        self.count -= bits;
        Ok((self.held >> self.count & ((1 << bits) - 1)) as u32)
    }
    fn restore(&mut self, whole: i32) -> Result<f32> {
        let plain = sound(whole);
        Ok(match missing(whole) {
            Some(n) => f32::from_bits(plain.to_bits() | self.take(n)?),
            None if self.take(1)? == 0 => plain,
            None => f32::from_bits(self.take(32)?),
        })
    }
}

/// The packed stereo mix.
pub(super) struct Packed {
    flac: File,
    exact: File,
    decoder: symphonia::default::codecs::FlacDecoder,
    /// Where each block starts in both files, and the end of the last.
    starts: Vec<[u64; 2]>,
    pub frames: u32,
    pub overview: Vec<[u8; 4]>,
    pub loud: Vec<f32>,
    block: Vec<Stereo>,
    held: Option<usize>,
}
impl Packed {
    /// `flac` is there only once both files are complete.
    pub fn open(flac: &Path, exact: &Path) -> Result<Option<Self>> {
        let mut flac = match File::open(flac) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            file => file?,
        };
        let mut exact = File::open(exact)?;
        let mut last = [0; 8];
        let end = exact.seek(SeekFrom::End(-8))?;
        exact.read_exact(&mut last)?;
        let at = u64::from_le_bytes(last);
        exact.seek(SeekFrom::Start(at))?;
        let packed = (&exact).take(end.checked_sub(at).context(DAMAGED)?);
        let index: Index =
            serde_json::from_reader(BufReader::new(GzDecoder::new(BufReader::new(packed))))?;
        let mut head = vec![0; flac::header(0).len()];
        flac.read_exact(&mut head)?;
        let mut next = [head.len() as u64, 0];
        let mut starts = vec![next];
        starts.extend(index.blocks.iter().map(|sizes| {
            next = [0, 1].map(|i| next[i] + u64::from(sizes[i]));
            next
        }));
        ensure!(
            index.blocks.len() == index.frames.div_ceil(flac::BLOCK as u32) as usize
                && next == [flac.metadata()?.len(), at]
                && head == flac::header(index.frames.into()),
            DAMAGED
        );
        let mut format = CodecParameters::new();
        format
            .for_codec(CODEC_TYPE_FLAC)
            .with_extra_data(head[8..].into());
        Ok(Some(Self {
            flac,
            exact,
            decoder: symphonia::default::codecs::FlacDecoder::try_new(
                &format,
                &DecoderOptions::default(),
            )?,
            starts,
            frames: index.frames,
            overview: index.overview,
            loud: index.loud,
            block: Vec::with_capacity(flac::BLOCK),
            held: None,
        }))
    }
    fn read(&mut self, i: usize) -> Result<()> {
        self.held = None;
        let (from, to) = (self.starts[i], self.starts[i + 1]);
        let mut bytes = [0, 1].map(|f| vec![0; (to[f] - from[f]) as usize]);
        for (f, file) in [&mut self.flac, &mut self.exact].into_iter().enumerate() {
            if !bytes[f].is_empty() {
                file.seek(SeekFrom::Start(from[f]))?;
                file.read_exact(&mut bytes[f])?;
            }
        }
        let [frame, exact] = bytes;
        let packet = Packet::new_from_boxed_slice(0, 0, flac::BLOCK as u64, frame.into());
        let AudioBufferRef::S32(sound32) = self.decoder.decode(&packet)? else {
            anyhow::bail!(DAMAGED);
        };
        let frames = (self.frames as usize - i * flac::BLOCK).min(flac::BLOCK);
        ensure!(sound32.frames() == frames, DAMAGED);
        let pairs = sound32.chan(0).iter().zip(sound32.chan(1));
        let pairs = pairs.map(|(l, r)| [l >> 8, r >> 8]);
        self.block.clear();
        if exact.is_empty() {
            self.block.extend(pairs.map(|p| p.map(sound)));
        } else {
            let mut rest = Rest {
                bytes: exact.iter(),
                held: 0,
                count: 0,
            };
            for [l, r] in pairs {
                self.block.push([rest.restore(l)?, rest.restore(r)?]);
            }
        }
        self.held = Some(i);
        Ok(())
    }
    /// From this frame to the end of its block.
    pub fn from(&mut self, at: u32) -> Result<&[Stereo]> {
        let i = at as usize / flac::BLOCK;
        if self.held != Some(i) {
            self.read(i)?;
        }
        Ok(&self.block[at as usize % flac::BLOCK..])
    }
}

/// The bytes to spare for packing this recording. None if it isn't finished,
/// or nothing is left to pack.
pub fn unpacked(root: &Path) -> Option<u64> {
    if !root.join("take.json").is_file() {
        return None;
    }
    let files = fs::read_dir(root).ok()?.flatten().filter(|f| {
        let name = f.file_name();
        let name = name.to_string_lossy();
        LOGS.contains(&&*name) || name.starts_with("master") && name.ends_with(".wav")
    });
    let sizes: Vec<u64> = files.map(|f| f.metadata().map_or(0, |m| m.len())).collect();
    (!sizes.is_empty()).then(|| sizes.iter().sum())
}

/// Pack one finished recording. `go` can hold the work for as long as it
/// likes, and ends it with false. What is done by then stays done.
pub fn pack(root: &Path, go: &(dyn Fn() -> bool + Sync)) -> Result<()> {
    let info: Info = serde_json::from_slice(&fs::read(root.join("take.json"))?)?;
    let done = || {
        for name in LOGS {
            if root.join(name).is_file() {
                pack_log(root, name, &info, go).with_context(|| name)?;
            }
        }
        pack_master(root, &info, go).context("master")
    };
    let result = done();
    for name in LOGS.iter().chain(&["master.flac", "master.exact"]) {
        let _ = fs::remove_file(root.join(format!("{name}.tmp")));
    }
    result
}

/// Level rows as text again.
struct RowText<'a> {
    rows: std::slice::Iter<'a, Row>,
    text: std::io::Cursor<Vec<u8>>,
}
impl Read for RowText<'_> {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        if self.text.position() == self.text.get_ref().len() as u64
            && let Some(row) = self.rows.next()
        {
            self.text = std::io::Cursor::new(serde_json::to_vec(row)?);
            self.text.get_mut().push(b'\n');
        }
        self.text.read(out)
    }
}

fn pack_log(root: &Path, name: &str, info: &Info, go: &(dyn Fn() -> bool + Sync)) -> Result<()> {
    let old = root.join(name);
    // Before version 7 every audio block had its own row, 500 a second. They
    // are joined on reading, so that is all there is to keep.
    let mut rows = Vec::new();
    let joined = name == "levels.jsonl" && info.version < 7;
    if joined {
        rows = history::levels(root, u64::MAX, info.version, None, Some(go))?;
        let end = rows.iter().try_fold(0, |at, r| {
            (r.at == at && r.n > 0).then(|| at + u64::from(r.n))
        });
        ensure!(end == Some(info.frames), "Gap in captured levels");
    }
    let text = || -> Result<Box<dyn Read + '_>> {
        Ok(if joined {
            Box::new(RowText {
                rows: rows.iter(),
                text: Default::default(),
            })
        } else {
            Box::new(File::open(&old)?)
        })
    };
    let new = root.join(packed_name(name));
    let mut found = new.clone();
    if !new.is_file() {
        found = root.join(format!("{name}.tmp"));
        let mut log = create_log(&found)?;
        let mut from = text()?;
        while std::io::copy(&mut from.by_ref().take(1 << 20), &mut log)? > 0 {
            ensure!(go(), STOPPED);
        }
        end_log(log)?.sync_all()?;
    }
    let mut packed = GzDecoder::new(BufReader::new(File::open(&found)?));
    let (mut a, mut b) = (vec![0; 1 << 16], vec![0; 1 << 16]);
    let mut from = BufReader::with_capacity(1 << 20, text()?);
    loop {
        let n = from.read(&mut a)?;
        ensure!(go(), STOPPED);
        if n == 0 {
            // This also reads its own checksum.
            ensure!(packed.read(&mut b)? == 0, "The copy differs");
            break;
        }
        packed.read_exact(&mut b[..n])?;
        ensure!(a[..n] == b[..n], "The copy differs");
    }
    if found != new {
        fs::rename(&found, &new)?;
    }
    drop(from);
    Ok(fs::remove_file(old)?)
}

/// Read this much at a time: 64 blocks, 5.5 seconds.
const PART: usize = 64 * flac::BLOCK;

fn pack_master(root: &Path, info: &Info, go: &(dyn Fn() -> bool + Sync)) -> Result<()> {
    let [wav, flac, exact] =
        ["wav", "flac", "exact"].map(|e| root.join("master").with_extension(e));
    let done = flac.is_file();
    if wav.is_file() {
        let (mut from, parts) = RecordingAudio::whole_wav(&wav, info.frames)?;
        let [new_flac, new_exact] = if done {
            [flac.clone(), exact.clone()]
        } else {
            ["master.flac.tmp", "master.exact.tmp"].map(|name| root.join(name))
        };
        if !done {
            write_master(&mut from, &new_flac, &new_exact, go)?;
        }
        let mut packed = Packed::open(&new_flac, &new_exact)?.context(DAMAGED)?;
        ensure!(packed.frames == from.frames(), "The copy differs");
        let mut samples = Vec::with_capacity(PART);
        let mut at = 0;
        while at < packed.frames {
            ensure!(go(), STOPPED);
            samples.clear();
            from.load(at, PART, &mut samples)?;
            for part in samples.chunks(flac::BLOCK) {
                let copy = packed.from(at)?;
                let same = |(a, b): (&Stereo, &Stereo)| a.map(f32::to_bits) == b.map(f32::to_bits);
                ensure!(
                    copy.len() == part.len() && part.iter().zip(copy).all(same),
                    "The copy differs"
                );
                at += part.len() as u32;
            }
        }
        drop(packed);
        if !done {
            // With the FLAC file in place, both are.
            fs::rename(new_exact, &exact)?;
            fs::rename(new_flac, &flac)?;
        }
        drop(from);
        fs::remove_file(&wav)?;
        for n in 2..=parts {
            fs::remove_file(root.join(format!("master-{n}.wav")))?;
        }
    } else if done {
        // The first file goes first, so these were compared too.
        for n in 2.. {
            if fs::remove_file(root.join(format!("master-{n}.wav"))).is_err() {
                break;
            }
        }
    }
    Ok(())
}

fn write_master(
    from: &mut RecordingAudio,
    flac: &Path,
    exact: &Path,
    go: &(dyn Fn() -> bool + Sync),
) -> Result<()> {
    let create = |path| File::create(path).map(|f| BufWriter::with_capacity(1 << 20, f));
    let (mut flac, mut exact) = (create(flac)?, create(exact)?);
    let frames = from.frames();
    flac.write_all(&flac::header(frames.into()))?;
    let mut wave = Wave::whole(frames);
    let mut blocks = Vec::new();
    let mut samples = Vec::with_capacity(PART);
    let (mut frame, mut left) = (Vec::new(), Vec::new());
    let mut at = 0;
    while at < frames {
        ensure!(go(), STOPPED);
        samples.clear();
        from.load(at, PART, &mut samples)?;
        at += samples.len() as u32;
        for s in &samples {
            wave.push(*s)?;
        }
        for part in samples.chunks(flac::BLOCK) {
            frame.clear();
            left.clear();
            let side = |i: usize| part.iter().map(|s| whole(s[i])).collect::<Vec<_>>();
            flac::frame(blocks.len() as u32, &side(0), &side(1), &mut frame);
            rest(part, &mut left);
            flac.write_all(&frame)?;
            exact.write_all(&left)?;
            blocks.push([frame.len() as u32, left.len() as u32]);
        }
    }
    let end: u64 = blocks.iter().map(|b| u64::from(b[1])).sum();
    let (overview, loud) = wave.finish()?;
    let index = Index {
        frames,
        blocks,
        overview,
        loud,
    };
    let mut packed = GzEncoder::new(&mut exact, Compression::default());
    serde_json::to_writer(BufWriter::new(&mut packed), &index)?;
    packed.finish()?;
    exact.write_all(&end.to_le_bytes())?;
    for file in [flac, exact] {
        file.into_inner().map_err(|e| e.into_error())?.sync_all()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Every float comes back, not only those a mix is likely to have.
    #[test]
    fn each_sample_keeps_all_its_bits() {
        let mut seed = 1u32;
        let mut any = || {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            seed
        };
        let one = f32::from_bits(0x3f7f_ffff);
        let mut samples = vec![
            [0., -0.],
            [1., -1.],
            [one, -one],
            [sound(FULL), sound(-FULL)],
            [f32::MIN_POSITIVE, f32::from_bits(1)],
            [f32::MAX, -7.5],
        ];
        for _ in 0..50_000 {
            samples.push([f32::from_bits(any()), any() as f32 / u32::MAX as f32 - 0.5]);
        }
        let mut out = vec![];
        rest(&samples, &mut out);
        let mut left = Rest {
            bytes: out.iter(),
            held: 0,
            count: 0,
        };
        for x in samples.iter().flatten() {
            let back = left.restore(whole(*x)).unwrap();
            assert_eq!(back.to_bits(), x.to_bits(), "{x}");
        }
        assert!(left.bytes.next().is_none());
        // Nothing is stored where 24 bits are enough.
        out.clear();
        rest(&[[0.5, -0.25], [0., sound(-7)]], &mut out);
        assert!(out.is_empty());
    }
}
