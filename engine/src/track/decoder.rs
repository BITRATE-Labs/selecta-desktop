//! Decode on the loader thread. Track packet time independently of the
//! selected edit window so a refused packet never moves later audio.
use super::*;
use symphonia::core::{
    audio::{AudioBufferRef, SampleBuffer},
    codecs::{CODEC_TYPE_AAC, CODEC_TYPE_MP3},
    formats::Packet,
};

/// Decode and hash the local edit before publishing it. Remote clients can
/// then fetch validated pages in any order around the requested playhead.
pub fn decode(entry: &Entry) -> Result<Arc<Clip>> {
    decode_while(entry, &|| true)
}
/// Stop superseded requests during hashing, decoding or waveform measurement.
/// A cancelled load never supplies a partial clip to the mixer or room.
pub fn decode_while(entry: &Entry, current: &dyn Fn() -> bool) -> Result<Arc<Clip>> {
    decode_bounded_while(entry, MAX_FRAMES, current)
}

/// An explicit deck load may overlap decoding and rate conversion. Other
/// callers, including speculative reads and analysis, stay on their worker.
pub fn decode_deck(entry: &Entry, current: &dyn Fn() -> bool) -> Result<Arc<Clip>> {
    decode_into(entry, convert::Convert::deck(), current)?.clip(entry.id, current)
}

/// The same decoder and exact-file check with a lower whole-track limit for
/// speculative loads. Never publish a partial edit as a ready track.
pub fn decode_bounded_while(
    entry: &Entry,
    limit: usize,
    current: &dyn Fn() -> bool,
) -> Result<Arc<Clip>> {
    ensure!((1..=MAX_FRAMES).contains(&limit), "Invalid preload budget");
    decode_into(entry, convert::Convert::bounded(limit), current)?.clip(entry.id, current)
}

pub(super) fn decode_frames(
    entry: &Entry,
    keep: Range<usize>,
    current: &dyn Fn() -> bool,
) -> Result<Decoded> {
    decode_into(entry, convert::Convert::new(keep), current)
}

pub(super) fn decode_into(
    entry: &Entry,
    raw: convert::Convert<'_>,
    current: &dyn Fn() -> bool,
) -> Result<Decoded> {
    ensure!(current(), "Selection changed");
    let (id, probe) = source(&entry.path, current)?;
    decode_probe(entry, id, probe, raw, current)
}

pub(super) fn decode_probe(
    entry: &Entry,
    id: Id,
    probe: symphonia::core::probe::ProbeResult,
    raw: convert::Convert<'_>,
    current: &dyn Fn() -> bool,
) -> Result<Decoded> {
    ensure!(
        id == entry.id,
        "File changed. Re-import this folder to select the new edit"
    );
    let format = probe.format;
    let track = audio_track(&*format)?;
    let track_id = track.id;
    let params = track.codec_params.clone();
    if params.codec == CODEC_TYPE_OPUS {
        return decode_opus(entry, format, track_id, &params, raw, current);
    }
    let mut codec = symphonia::default::get_codecs().make(&params, &DecoderOptions::default())?;
    let mut stream = packets::Packets::new(format, track_id, &params);
    let mut samples = Samples::new(raw, &entry.path)?;
    let mut refusal = None;
    loop {
        ensure!(current(), "Selection changed");
        if samples.consumed >= samples.window.end {
            break;
        }
        let Some((packet, gap)) = stream.next()? else {
            break;
        };
        samples.missing += gap;
        let buf = match packets::decode(&mut *codec, &packet) {
            Err(e) if packets::refused(&e) => {
                samples.missing += packet.dur();
                refusal.get_or_insert(e);
                continue;
            }
            x => x?,
        };
        samples.append(buf, &packet, &stream, &entry.path, &params)?;
    }
    if samples.rate == 0 {
        // A kind of audio Selecta can't play is no damage.
        match refusal {
            Some(e @ Error::Unsupported(_)) => return Err(e.into()),
            _ => bail!(packets::DAMAGED),
        }
    }
    samples.finish(entry, current, &stream)
}

struct Samples<'a> {
    raw: convert::Convert<'a>,
    declared: Option<usize>,
    window: Range<usize>,
    rate: u32,
    consumed: usize,
    // Packet time not decoded since the last good packet.
    missing: u64,
    lost: usize,
    mp3_trim: Option<mp3::Trim>,
    interleaved: Option<SampleBuffer<f32>>,
    packet_pcm: Vec<Stereo>,
}

impl<'a> Samples<'a> {
    fn new(raw: convert::Convert<'a>, path: &Path) -> Result<Self> {
        let declared = aiff::Form::read(path, false)?.frames.map(|n| n as usize);
        Ok(Self {
            raw,
            declared,
            window: 0..declared.unwrap_or(usize::MAX),
            rate: 0,
            consumed: 0,
            missing: 0,
            lost: 0,
            mp3_trim: None,
            interleaved: None,
            packet_pcm: Vec::new(),
        })
    }

    /// Only the first accepted packet establishes the clock and edit window.
    fn begin(
        &mut self,
        path: &Path,
        params: &CodecParameters,
        packet: &Packet,
        rate: u32,
    ) -> Result<()> {
        self.rate = rate;
        if params.codec == CODEC_TYPE_MP3 {
            self.mp3_trim = mp3::Trim::new(packet.trim_start(), packet.block_dur(), rate);
        }
        let edit = params.codec == CODEC_TYPE_AAC
            && path.extension().is_some_and(|s| {
                matches!(
                    s.to_string_lossy().to_ascii_lowercase().as_str(),
                    "m4a" | "mp4" | "m4b"
                )
            });
        if edit && let Some(range) = edit_list::range(path, rate, usize::MAX) {
            self.window = range;
        }
        let expected = self
            .declared
            .or(params.n_frames.map(|n| n as usize))
            .unwrap_or(0);
        self.raw.reserve(rate, expected.min(self.window.len()))
    }

    fn append(
        &mut self,
        buf: AudioBufferRef<'_>,
        packet: &Packet,
        stream: &packets::Packets,
        path: &Path,
        params: &CodecParameters,
    ) -> Result<()> {
        let spec = *buf.spec();
        let channels = spec.channels.count();
        ensure!(matches!(channels, 1 | 2), "Use mono or stereo audio");
        ensure!(
            spec.rate >= 8000 && (self.rate == 0 || self.rate == spec.rate),
            "Unsupported sample-rate change"
        );
        if self.rate == 0 {
            self.begin(path, params, packet, spec.rate)?;
        }
        self.fill_gap(stream)?;
        // Decoder capacity is in frames, scratch capacity in samples.
        // A later packet may be longer or have a different channel count.
        let frames = buf.capacity();
        let samples = match &mut self.interleaved {
            Some(s) if s.capacity() / channels >= frames => s,
            slot => slot.insert(SampleBuffer::new(frames as u64, spec)),
        };
        samples.copy_interleaved_ref(buf);
        let count =
            (samples.samples().len() / channels).min(self.window.end.saturating_sub(self.consumed));
        let skip = self.window.start.saturating_sub(self.consumed).min(count);
        self.consumed += count;
        let heard = &samples.samples()[skip * channels..count * channels];
        let valid = heard.iter().all(|x| x.is_finite());
        if channels == 2 && valid {
            return self.raw.append(heard.as_chunks::<2>().0);
        }
        // Only mono expansion and a damaged packet need a second buffer.
        self.packet_pcm.clear();
        if valid {
            self.packet_pcm.extend(heard.iter().map(|&x| [x; 2]));
        } else {
            self.packet_pcm.resize(count - skip, [0.; 2]);
            self.lost += count - skip;
        }
        self.raw.append(&self.packet_pcm)
    }

    /// Count only the silence that falls in the playable part of the edit.
    fn fill_gap(&mut self, stream: &packets::Packets) -> Result<()> {
        let count = stream.samples(self.missing, self.rate);
        let end = self.consumed.saturating_add(count).min(self.window.end);
        let heard = end.saturating_sub(self.consumed.max(self.window.start));
        self.consumed = end.max(self.consumed);
        let mut left = heard;
        while left > 0 {
            let n = left.min(4096);
            self.raw.append(&[[0.; 2]; 4096][..n])?;
            left -= n;
        }
        self.lost += heard;
        self.missing = 0;
        Ok(())
    }

    fn finish(
        mut self,
        entry: &Entry,
        current: &dyn Fn() -> bool,
        stream: &packets::Packets,
    ) -> Result<Decoded> {
        self.fill_gap(stream)?;
        // Ends before the encoder's count. A few samples are its rounding.
        let short = stream
            .length
            .unwrap_or(0)
            .saturating_sub(self.consumed as u64) as usize;
        if short >= self.rate as usize {
            self.lost += short;
        }
        ensure!(
            self.declared.is_none_or(|n| n == self.consumed),
            "Incomplete AIFF audio"
        );
        let mut audio = self.raw.finish()?;
        audio.mp3_trim = self.mp3_trim;
        audio.lost = (self.lost as u64 * u64::from(RATE) / u64::from(self.rate)) as usize;
        entry.marks.validate(audio.frames)?;
        ensure!(current(), "Selection changed");
        Ok(audio)
    }
}

// Symphonia demuxes the audio track even when the first stream is video.
// Honor the container trim or the identification header's pre-skip once.
fn decode_opus(
    entry: &Entry,
    format: Box<dyn FormatReader>,
    track_id: u32,
    cp: &CodecParameters,
    mut raw: convert::Convert<'_>,
    current: &dyn Fn() -> bool,
) -> Result<Decoded> {
    let head = cp
        .extra_data
        .as_deref()
        .filter(|b| b.starts_with(b"OpusHead") && b.len() >= 19);
    let channels = head.map_or_else(|| cp.channels.map_or(0, |c| c.count()), |h| h[9] as usize);
    ensure!(
        matches!(channels, 1 | 2) && head.is_none_or(|h| h[18] == 0),
        "Use a mono or stereo Opus stream"
    );
    let mut skip = head.map_or_else(
        || cp.delay.unwrap_or_default() as usize,
        |h| u16::from_le_bytes([h[10], h[11]]) as usize,
    );
    let gain = head.map_or(1., |h| {
        10f32.powf(i16::from_le_bytes([h[16], h[17]]) as f32 / (20. * 256.))
    });
    let mut decoder =
        opus_decoder::OpusDecoder::new(RATE, channels).map_err(|e| anyhow!("Opus setup: {e:?}"))?;
    let mut buffer = vec![0.; decoder.max_frame_size_per_channel() * channels];
    let start = raw.start();
    raw.reserve(RATE, 0)?;
    let mut packet_pcm = Vec::new();
    let mut final_trim = 0;
    let mut stream = packets::Packets::new(format, track_id, cp);
    let (mut lost, mut decoded) = (0, false);
    while let Some((packet, _)) = stream.next()? {
        ensure!(current(), "Selection changed");
        let good = decoder.decode_float(packet.buf(), &mut buffer, false);
        let good = good.ok().filter(|n| {
            let heard = &buffer[..n * channels];
            heard.iter().all(|x| (x * gain).is_finite())
        });
        decoded |= good.is_some();
        let n = good.unwrap_or_else(|| {
            buffer.fill(0.);
            let n = stream.samples(packet.block_dur(), RATE);
            n.min(buffer.len() / channels)
        });
        let lo = skip.max(packet.trim_start() as usize).min(n);
        skip = skip.saturating_sub(lo);
        final_trim = packet.trim_end();
        let hi = n.saturating_sub(final_trim as usize).max(lo);
        packet_pcm.clear();
        for x in buffer[lo * channels..hi * channels].chunks_exact(channels) {
            packet_pcm.push([x[0] * gain, x[channels - 1] * gain])
        }
        if good.is_none() {
            lost += packet_pcm.len();
        }
        raw.append(&packet_pcm)?;
    }
    ensure!(decoded, packets::DAMAGED);
    let mut audio = raw.finish()?;
    audio.lost = lost;
    if final_trim == 0
        && let Some(trim) = padding::tail(&entry.path, track_id)
    {
        audio.frames = audio.frames.saturating_sub(trim);
        audio.data.truncate(audio.frames.saturating_sub(start));
    }
    entry.marks.validate(audio.frames)?;
    ensure!(current(), "Selection changed");
    Ok(audio)
}
