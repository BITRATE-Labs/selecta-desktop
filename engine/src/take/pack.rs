//! Make a finished recording smaller, sample for sample and line for line.
//!
//! `master.flac` is an ordinary 24-bit FLAC file. The mix is 32-bit float, so
//! `master.exact` keeps what 24 bits leave out, where every block starts and
//! the waveform. Together they give back each sample bit for bit. The logs of
//! older versions become the same `.gz` files that new recordings start with.
//!
//! First every smaller copy is written, flushed, read back and compared. Then
//! they all get their names, and only then do the originals go. So one whole
//! recording is there at any moment, and readers open it.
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
/// Everything else a finished recording can have.
const OTHERS: [&str; 7] = [
    "take.json",
    "room.json",
    "writer.json",
    "output-holds.json",
    "output-recovery.json",
    "master-tracks.json",
    "master.wav",
];
const STOPPED: &str = "Stopped";
const DIFFERS: &str = "The copy differs";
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

fn is_original(name: &str) -> bool {
    LOGS.contains(&name) || name.starts_with("master") && name.ends_with(".wav")
}
fn names(root: &Path) -> Result<Vec<String>> {
    let files = fs::read_dir(root)?.map(|f| Ok(f?.file_name().to_string_lossy().into_owned()));
    files.collect()
}

/// The size of what can still be packed. None if it isn't finished, or
/// nothing is left.
pub fn unpacked(root: &Path) -> Option<u64> {
    if !root.join("take.json").is_file() {
        return None;
    }
    let mut names = names(root).ok()?;
    names.retain(|n| is_original(n));
    let size = |n: &String| fs::metadata(root.join(n)).map_or(0, |m| m.len());
    (!names.is_empty()).then(|| names.iter().map(size).sum())
}

/// Copies that never got their name.
pub fn clear(root: &Path) {
    for name in names(root).unwrap_or_default() {
        if let Some(copy) = name.strip_suffix(".tmp")
            && (["master.flac", "master.exact"].contains(&copy) || LOGS.contains(&copy))
        {
            let _ = fs::remove_file(root.join(name));
        }
    }
}

/// About how large the whole recording will be. An error names what in it
/// isn't known or complete. This reads only a small part of it.
pub fn expected(root: &Path) -> Result<u64> {
    let info: Info =
        serde_json::from_slice(&fs::read(root.join("take.json"))?).context("Unknown take.json")?;
    ensure!(
        info.frames > 0 && info.version <= REPLAY_VERSION,
        "Unknown recording format"
    );
    let mut total = 0;
    for name in names(root)? {
        let path = root.join(&name);
        let part = name
            .strip_prefix("master-")
            .and_then(|n| n.strip_suffix(".wav")?.parse::<u32>().ok());
        let size = fs::symlink_metadata(&path)?;
        ensure!(
            size.is_file()
                && (OTHERS.contains(&&*name)
                    || part.is_some() && info.wav
                    || ["master.flac", "master.exact"].contains(&&*name)
                    || LOGS.contains(&name.trim_end_matches(".gz").trim_end_matches(".tmp"))
                    || name.ends_with(".tmp")),
            "Unknown file {name}"
        );
        if LOGS.contains(&&*name) {
            total += sampled_log(&path)?;
        } else if !is_original(&name) && !name.ends_with(".tmp") {
            total += size.len();
        }
    }
    let wav = root.join("master.wav");
    if wav.is_file() {
        ensure!(info.wav, "Unknown file master.wav");
        let (mut from, _) = RecordingAudio::whole_wav(&wav, info.frames)?;
        let (mut out, mut samples, mut read) = (vec![], vec![], 0u64);
        for i in 0..64 {
            samples.clear();
            let at = (info.frames * i / 64) as u32;
            from.load(at, flac::BLOCK, &mut samples)?;
            read += samples.len() as u64;
            pack_block(0, &samples, &mut out);
        }
        total += (out.len() as u64 * info.frames).div_ceil(read);
    }
    Ok(total)
}
/// Eight pieces of a log stand for all of it.
fn sampled_log(path: &Path) -> Result<u64> {
    const PIECE: u64 = 256 << 10;
    let mut file = File::open(path)?;
    let size = file.metadata()?.len();
    let mut packed = GzEncoder::new(Vec::new(), Compression::default());
    let mut read = 0;
    for i in 0..8 {
        file.seek(SeekFrom::Start(size / 8 * i))?;
        read += std::io::copy(&mut (&file).take(PIECE.min(size / 8)), &mut packed)?;
    }
    Ok((packed.finish()?.len() as u64 * size) / read.max(1))
}

/// Read this much at a time: 64 blocks, 5.5 seconds.
const PART: usize = 64 * flac::BLOCK;

/// Pack one finished recording. `go` can hold the work for as long as it
/// likes, and ends it with false. A recording that can't be packed stays as
/// it is. Started again, it goes on where it can.
pub fn pack(root: &Path, go: &dyn Fn() -> bool) -> Result<()> {
    let result = replace(root, go);
    clear(root);
    result
}
fn replace(root: &Path, go: &dyn Fn() -> bool) -> Result<()> {
    let info: Info = serde_json::from_slice(&fs::read(root.join("take.json"))?)?;
    let path = |name: &str| root.join(name);
    // A copy that has its name was compared before. If the original is still
    // there, that happens again.
    let mut named = vec![];
    let mut done = vec![];
    for name in LOGS {
        if path(name).is_file() {
            let (packed, tmp) = (path(&packed_name(name)), path(&format!("{name}.tmp")));
            if packed.is_file() {
                compare_log(&path(name), &packed, go).context(name)?;
            } else {
                write_log(&path(name), &tmp, go).context(name)?;
                compare_log(&path(name), &tmp, go).context(name)?;
                named.push((tmp, packed));
            }
            done.push(path(name));
        }
    }
    let (wav, flac, exact) = (
        path("master.wav"),
        path("master.flac"),
        path("master.exact"),
    );
    if wav.is_file() {
        let (mut from, parts) = RecordingAudio::whole_wav(&wav, info.frames)?;
        if flac.is_file() {
            compare_master(&mut from, &flac, &exact, go)?;
        } else {
            let [new_flac, new_exact] =
                ["master.flac.tmp", "master.exact.tmp"].map(|name| root.join(name));
            write_master(&mut from, &new_flac, &new_exact, go)?;
            compare_master(&mut from, &new_flac, &new_exact, go)?;
            // With the FLAC file in place, both are.
            named.push((new_exact, exact));
            named.push((new_flac, flac.clone()));
        }
        done.push(wav);
        done.extend((2..=parts).map(|n| path(&format!("master-{n}.wav"))));
    }
    // The first file goes first, so any after it were compared too.
    for name in names(root)?
        .iter()
        .filter(|n| n.starts_with("master-") && n.ends_with(".wav"))
    {
        if !done.contains(&path(name)) {
            ensure!(
                flac.is_file() && !path("master.wav").exists(),
                "Unknown file {name}"
            );
            done.push(path(name));
        }
    }
    for (tmp, name) in named {
        ensure!(go(), STOPPED);
        fs::rename(tmp, name)?;
    }
    for old in done {
        ensure!(go(), STOPPED);
        fs::remove_file(old)?;
    }
    Ok(())
}

/// A copy being written. In tests the drive can be full.
struct Copy(File);
impl Write for Copy {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        #[cfg(test)]
        tests::take_space(bytes.len())?;
        self.0.write(bytes)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.0.flush()
    }
}
fn create(path: &Path) -> std::io::Result<BufWriter<Copy>> {
    Ok(BufWriter::with_capacity(1 << 20, Copy(File::create(path)?)))
}
fn end(file: BufWriter<Copy>) -> std::io::Result<()> {
    file.into_inner().map_err(|e| e.into_error())?.0.sync_all()
}

fn write_log(from: &Path, to: &Path, go: &dyn Fn() -> bool) -> Result<()> {
    let from = File::open(from)?;
    let mut log = GzEncoder::new(create(to)?, Compression::default());
    while std::io::copy(&mut (&from).take(1 << 20), &mut log)? > 0 {
        ensure!(go(), STOPPED);
    }
    Ok(end(log.finish()?)?)
}
fn compare_log(old: &Path, new: &Path, go: &dyn Fn() -> bool) -> Result<()> {
    let mut old = File::open(old)?;
    let mut new = GzDecoder::new(BufReader::new(File::open(new)?));
    let (mut a, mut b) = (vec![0; 1 << 20], vec![0; 1 << 20]);
    loop {
        ensure!(go(), STOPPED);
        let n = old.read(&mut a)?;
        if n == 0 {
            // This also reads its own checksum.
            ensure!(new.read(&mut b)? == 0, DIFFERS);
            return Ok(());
        }
        new.read_exact(&mut b[..n]).context(DIFFERS)?;
        ensure!(a[..n] == b[..n], DIFFERS);
    }
}
fn compare_master(
    from: &mut RecordingAudio,
    flac: &Path,
    exact: &Path,
    go: &dyn Fn() -> bool,
) -> Result<()> {
    let mut packed = Packed::open(flac, exact)?.context(DAMAGED)?;
    ensure!(packed.frames == from.frames(), DIFFERS);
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
                DIFFERS
            );
            at += part.len() as u32;
        }
    }
    Ok(())
}

/// Append a frame and the rest of its samples. Returns the frame's size.
fn pack_block(number: u32, samples: &[Stereo], out: &mut Vec<u8>) -> usize {
    let side = |i: usize| samples.iter().map(|s| whole(s[i])).collect::<Vec<_>>();
    let start = out.len();
    flac::frame(number, &side(0), &side(1), out);
    let frame = out.len() - start;
    rest(samples, out);
    frame
}
fn write_master(
    from: &mut RecordingAudio,
    flac: &Path,
    exact: &Path,
    go: &dyn Fn() -> bool,
) -> Result<()> {
    let (mut flac, mut exact) = (create(flac)?, create(exact)?);
    let frames = from.frames();
    flac.write_all(&flac::header(frames.into()))?;
    // Without a picture where some sample isn't a number, like the original.
    let mut wave = Some(Wave::whole(frames));
    let mut blocks = Vec::new();
    let mut samples = Vec::with_capacity(PART);
    let mut block = Vec::new();
    let mut at = 0;
    while at < frames {
        ensure!(go(), STOPPED);
        samples.clear();
        from.load(at, PART, &mut samples)?;
        at += samples.len() as u32;
        if !samples.iter().flatten().all(|x| x.is_finite()) {
            wave = None;
        }
        if let Some(wave) = &mut wave {
            samples.iter().try_for_each(|s| wave.push(*s))?;
        }
        for part in samples.chunks(flac::BLOCK) {
            block.clear();
            let n = pack_block(blocks.len() as u32, part, &mut block);
            flac.write_all(&block[..n])?;
            exact.write_all(&block[n..])?;
            blocks.push([n as u32, (block.len() - n) as u32]);
        }
    }
    let index_at: u64 = blocks.iter().map(|b| u64::from(b[1])).sum();
    let (overview, loud) = match wave {
        Some(wave) => wave.finish()?,
        None => Default::default(),
    };
    let index = Index {
        frames,
        blocks,
        overview,
        loud,
    };
    let mut packed = GzEncoder::new(&mut exact, Compression::default());
    serde_json::to_writer(BufWriter::new(&mut packed), &index)?;
    packed.finish()?;
    exact.write_all(&index_at.to_le_bytes())?;
    end(flac)?;
    Ok(end(exact)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    thread_local! {static SPACE: Cell<usize> = const { Cell::new(usize::MAX) }}
    pub fn take_space(bytes: usize) -> std::io::Result<()> {
        let left = SPACE.get().checked_sub(bytes);
        SPACE.set(left.ok_or(std::io::ErrorKind::StorageFull)?);
        Ok(())
    }
    /// The drive fills up later every time, until it all fits.
    #[test]
    fn a_full_drive_leaves_every_original() {
        let root = std::env::temp_dir().join(format!("selecta-full-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir(&root).unwrap();
        let info = Info {
            version: 9,
            frames: 30_000,
            replay: true,
            wav: true,
            actor: Actor::Solo,
            room_frame: None,
            started: None,
        };
        fs::write(root.join("take.json"), serde_json::to_vec(&info).unwrap()).unwrap();
        for name in &LOGS[..4] {
            let text: String = (0..9_000)
                .map(|i| format!("{{\"at\":{}}}\n", i * i))
                .collect();
            fs::write(root.join(name), text).unwrap();
        }
        let spec = hound::WavSpec {
            channels: 2,
            sample_rate: RATE,
            bits_per_sample: 32,
            sample_format: hound::SampleFormat::Float,
        };
        let mut wav = hound::WavWriter::create(root.join("master.wav"), spec).unwrap();
        (0..60_000).for_each(|i| wav.write_sample((i as f32).sin()).unwrap());
        wav.finalize().unwrap();
        let files = || {
            let mut all: Vec<_> = names(&root).unwrap();
            all.sort();
            all.into_iter()
                .map(|n| (fs::read(root.join(&n)).unwrap(), n))
                .collect::<Vec<_>>()
        };
        let before = files();
        let mut space = 0;
        loop {
            SPACE.set(space);
            let result = pack(&root, &|| true);
            SPACE.set(usize::MAX);
            let Err(e) = result else { break };
            let full = |e: &std::io::Error| e.kind() == std::io::ErrorKind::StorageFull;
            assert!(
                e.chain().any(|e| e.downcast_ref().is_some_and(full)),
                "{e:#}"
            );
            assert!(files() == before, "{space} bytes");
            space += 40_000;
        }
        assert!(space > 200_000 && unpacked(&root).is_none());
        fs::remove_dir_all(root).unwrap();
    }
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
