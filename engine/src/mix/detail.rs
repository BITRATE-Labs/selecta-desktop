//! Fixed 6s output regions with source context on both sides. Regions are
//! independent so the next one can be anywhere on the track.
use super::*;
pub const CHUNK: usize = RATE as usize * 6;
pub const CONTEXT: usize = RATE as usize * 9 / 10;
pub const WINDOW: usize = CHUNK + 2 * CONTEXT;
pub const EDGE: usize = RATE as usize / 10;
pub const SAMPLES: usize = CHUNK + 2 * EDGE;
pub const LEGACY_BYTES: usize = SAMPLES * 8;
pub const BYTES: usize = SAMPLES * 12;
pub const MODEL_RATE: u32 = 44100;
pub const MODEL_FRAMES: usize = 343980;
pub const SCALE: f32 = 16384.;

/// Source needed to prepare one independent Studio region. Room scheduling
/// must include the same context as the local inference worker.
pub fn source_window(frames: usize, i: usize) -> Option<std::ops::Range<usize>> {
    if i >= frames.div_ceil(CHUNK) {
        return None;
    }
    let from = (i * CHUNK).saturating_sub(CONTEXT);
    let until = ((i + 1) * CHUNK + CONTEXT).min(frames);
    Some(from..until)
}

// Slots are written once by background threads. A callback never opens a
// cache file, waits for a job, or starts inference. A recorded move gates
// which contiguous set of slots is audible, even on a later replay.
use super::parts::Estimate;
use sha2::{Digest, Sha256};
use std::sync::OnceLock;
pub fn cache_signature(id: Id, index: usize, bytes: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    // The v1 signature must stay byte-for-byte stable for existing prepared
    // pages, including those required by saved replays.
    h.update(b"Rise-HT-1");
    h.update(id.0);
    h.update((index as u64).to_le_bytes());
    h.update(bytes);
    h.finalize().into()
}

#[derive(Debug)]
struct Region {
    samples: Box<[[i16; 6]]>,
    vocals: u16,
    four: bool,
}
#[derive(Default, Debug)]
pub(crate) struct Store(OnceLock<Box<[OnceLock<Region>]>>);
#[derive(Debug, Clone, Copy, Eq, PartialEq, Serialize, Deserialize)]
pub struct Span {
    pub from: u16,
    pub until: u16,
}
impl Span {
    pub fn valid(self, n: usize) -> bool {
        self.from < self.until && self.until as usize <= n.div_ceil(CHUNK)
    }
    pub fn has(self, i: usize) -> bool {
        i >= self.from as usize && i < self.until as usize
    }
    pub fn regions(self) -> std::ops::Range<usize> {
        self.from as usize..self.until as usize
    }
    pub fn available_for(self, c: &Clip, mask: u8, fx: u8) -> bool {
        if mask <= 7 && fx <= 7 {
            return self.available(c);
        }
        self.valid(c.frames())
            && self.regions().all(|i| {
                c.detail
                    .0
                    .get()
                    .and_then(|slots| slots[i].get())
                    .is_some_and(|r| r.four)
            })
    }
    pub fn available(self, c: &Clip) -> bool {
        self.valid(c.frames()) && self.regions().all(|i| c.detail_ready(i))
    }
}
impl Clip {
    pub fn detail_len(&self) -> usize {
        self.frames().div_ceil(CHUNK)
    }
    fn detail_region(&self, i: usize) -> Option<&[[i16; 6]]> {
        Some(&self.detail.0.get()?.get(i)?.get()?.samples)
    }
    /// The same for this section on every computer that prepared it with this
    /// model. Not a hash of the result: processors round differently, by less
    /// than anyone can hear.
    pub fn detail_fingerprint(&self, i: usize) -> Option<Id> {
        let region = self.detail.0.get()?.get(i)?.get()?;
        region.four.then(|| {
            let mut h = Sha256::new();
            h.update(b"Selecta-HT-2");
            h.update(self.id.0);
            h.update((i as u64).to_le_bytes());
            Id(h.finalize().into())
        })
    }
    pub fn detail_ready(&self, i: usize) -> bool {
        self.detail_region(i).is_some()
    }
    pub fn detail_ranges(&self) -> Vec<Span> {
        let mut spans = Vec::new();
        let mut at = 0;
        while at < self.detail_len() {
            if !self.detail_ready(at) {
                at += 1;
                continue;
            }
            let from = at;
            while self.detail_ready(at) {
                at += 1
            }
            spans.push(Span {
                from: from as u16,
                until: at as u16,
            });
        }
        spans
    }
    /// Half-second ranges in source time. Ignore isolated vocal transients.
    pub fn vocal_ranges(&self) -> Vec<[usize; 2]> {
        let mut out = Vec::new();
        let Some(slots) = self.detail.0.get() else {
            return out;
        };
        let mut start = None;
        for (i, slot) in slots.iter().enumerate() {
            let mask = slot.get().map_or(0, |r| r.vocals);
            for bit in 0..12 {
                let at = i * 12 + bit;
                if mask & (1 << bit) != 0 {
                    start.get_or_insert(at);
                } else if let Some(from) = start.take()
                    && at - from >= 2
                {
                    out.push([from, at]);
                }
            }
        }
        if let Some(from) = start
            && slots.len() * 12 - from >= 2
        {
            out.push([from, slots.len() * 12]);
        }
        out
    }
    pub fn detail_publish(&self, i: usize, bytes: &[u8]) -> Result<()> {
        ensure!(
            i < self.detail_len() && matches!(bytes.len(), BYTES | LEGACY_BYTES),
            "Invalid stem region"
        );
        let slots = self
            .detail
            .0
            .get_or_init(|| (0..self.detail_len()).map(|_| OnceLock::new()).collect());
        slots[i].get_or_init(|| {
            let samples: Box<[[i16; 6]]> = bytes
                .chunks_exact(bytes.len() / SAMPLES)
                .map(|v| {
                    let mut frame = [0; 6];
                    for (sample, pair) in frame.iter_mut().zip(v.as_chunks::<2>().0) {
                        *sample = i16::from_le_bytes(*pair);
                    }
                    frame
                })
                .collect();
            // One bit per half second. Require both audible vocal energy and
            // a meaningful share of the mix to reject quiet stem leakage.
            let mut vocals = 0;
            let base = i * CHUNK;
            for (bin, part) in samples[EDGE..EDGE + CHUNK.min(self.frames() - base)]
                .chunks(CHUNK / 12)
                .enumerate()
            {
                let mut voice = 0.;
                let mut mix = 0.;
                let mut count = 0;
                for k in (0..part.len()).step_by(16) {
                    let [_, _, a, b, ..] = part[k];
                    let [l, r] = self.frame(base + bin * (CHUNK / 12) + k);
                    voice += (a as f32 / SCALE).powi(2) + (b as f32 / SCALE).powi(2);
                    mix += l * l + r * r;
                    count += 2;
                }
                if voice > count as f32 * 0.0001 && voice > mix * 0.045 {
                    vocals |= 1 << bin;
                }
            }
            Region {
                samples,
                vocals,
                four: bytes.len() == BYTES,
            }
        });
        Ok(())
    }
    fn detail_window(&self, i: usize) -> Option<std::ops::Range<usize>> {
        source_window(self.frames(), i)
    }
    pub fn detail_input_ready(&self, i: usize) -> bool {
        self.detail_window(i).is_some_and(|range| {
            !self.remote()
                || (range.start / PAGE..range.end.div_ceil(PAGE)).all(|p| self.page(p).is_some())
        })
    }
    pub fn detail_input(&self, i: usize) -> Result<Vec<u8>> {
        let range = self
            .detail_window(i)
            .ok_or_else(|| anyhow::anyhow!("Invalid stem region"))?;
        let mut out = vec![0; WINDOW * 8];
        let mut offset = CONTEXT.saturating_sub(i * CHUNK) * 8;
        // frame() counts playback misses and substitutes silence for missing pages.
        for p in range.start / PAGE..range.end.div_ceil(PAGE) {
            let page = self
                .page(p)
                .ok_or_else(|| anyhow::anyhow!("Stem input is not buffered"))?;
            let from = range.start.saturating_sub(p * PAGE);
            let until = (range.end - p * PAGE).min(page.len());
            for s in &page[from..until] {
                out[offset..offset + 4].copy_from_slice(&s[0].to_le_bytes());
                out[offset + 4..offset + 8].copy_from_slice(&s[1].to_le_bytes());
                offset += 8;
            }
        }
        Ok(out)
    }
    fn detailed(&self, region: usize, n: usize) -> Option<Estimate> {
        let v = *self.detail_region(region)?.get(n + EDGE - region * CHUNK)?;
        let [l, r, a, b, x, y] = v.map(|x| f32::from(x) / SCALE);
        Some(Estimate {
            drums: [l, r],
            vocal: [a, b],
            bass: [x, y],
        })
    }
    fn point(&self, span: Span, n: usize) -> Option<(Estimate, f32)> {
        let j = n / CHUNK;
        if !span.has(j) || n >= self.frames() {
            return None;
        }
        let here = self.detailed(j, n)?;
        let u = n % CHUNK;
        if u < EDGE && j > 0 {
            let t = u as f32 / EDGE as f32;
            // A listener can lack this neighbour. Then fade to Instant.
            if span.has(j - 1)
                && let Some(last) = self.detailed(j - 1, n)
            {
                return Some((here.blend(last, 0.5 * (1. - t)), 1.));
            }
            return Some((here, t));
        }
        if u >= CHUNK - EDGE && (j + 1) * CHUNK < self.frames() {
            let t = (CHUNK - u) as f32 / EDGE as f32;
            if span.has(j + 1)
                && let Some(next) = self.detailed(j + 1, n)
            {
                return Some((here.blend(next, 0.5 * (1. - t)), 1.));
            }
            return Some((here, t));
        }
        Some((here, 1.))
    }
    pub(super) fn prepared_parts(&self, span: Span, p: f64) -> Option<(Estimate, f32)> {
        if p < 0. || p >= self.frames() as f64 {
            return None;
        }
        let (a, w) = self.point(span, p as usize)?;
        let t = p.fract() as f32;
        if t == 0. {
            return Some((a, w));
        }
        let (b, v) = self.point(span, p as usize + 1).unwrap_or((a, w));
        Some((a.blend(b, t), w + t * (v - w)))
    }
}

/// On the blocking worker only. Measure the same source and the same
/// residual as the player. Do not infer a vocal by hiding the mid band.
#[derive(Deserialize)]
pub struct WaveRegion {
    pub id: Id,
    pub mask: u8,
    pub detail: Option<Span>,
    pub offset: usize,
    pub count: usize,
    pub gain: [f32; 3],
}
impl WaveRegion {
    /// Four bytes per bin as in `Clip::peaks`, and after all of those two
    /// bytes per bin as in `Clip::swings`.
    pub fn measure(&self, c: &Clip) -> Result<Vec<u8>> {
        ensure!(
            self.id == c.id
                && parts::valid(self.mask)
                && self.gain.iter().all(|v| (0.0..=2.0).contains(v))
                && self.detail.is_none_or(|s| s.valid(c.frames())),
            "Invalid part preview"
        );
        let stride = Clip::peak_stride(c.frames());
        ensure!(
            self.offset < c.frames().div_ceil(stride)
                && (1..=CHUNK.div_ceil(stride)).contains(&self.count),
            "Invalid waveform interval"
        );
        let first = self.offset * stride;
        let last = ((self.offset + self.count) * stride).min(c.frames());
        if c.remote() {
            // Do not consume, request or count a miss against any page
            // which the room hasn't delivered yet, including FFT context.
            let end = (last + 12288).min(c.frames()).div_ceil(PAGE);
            if (first.saturating_sub(12288) / PAGE..end).any(|n| c.page(n).is_none()) {
                return Ok(vec![]);
            }
        }
        let mut reader = parts::Reader::default();
        reader.detail = self.detail;
        let data = (first..last)
            .map(|n| {
                let raw = c.frame(n);
                let est = reader.sample(c, n as f64);
                if self.gain == [1.; 3] {
                    return est.select(raw, self.mask);
                }
                let mut s = [0.; 2];
                for (i, g) in self.gain.into_iter().enumerate() {
                    let v = est.select(
                        raw,
                        parts::pack(parts::expand(self.mask) & parts::expand(1 << i)),
                    );
                    for k in 0..2 {
                        s[k] += v[k] * g;
                    }
                }
                s
            })
            .collect::<Vec<_>>();
        let mut out = Clip::bands(&data, stride, &|| true)?
            .as_flattened()
            .to_vec();
        out.extend(Clip::swings(&data, stride).as_flattened());
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn split_pair_is_complementary_and_has_independent_waveform_bins() {
        let c = Clip::new(Id::default(), vec![[0.5; 2]; CHUNK]);
        let bytes = [0, 4, 0, 4, 0, 2, 0, 2, 0, 16, 0, 16].repeat(SAMPLES);
        c.detail_publish(0, &bytes).unwrap();
        let span = Span { from: 0, until: 1 };
        let (e, _) = c.prepared_parts(span, 1234.).unwrap();
        let dry = [0.5; 2];
        for mask in (0..=19).filter(|m| parts::valid(*m)) {
            let inverse = parts::pack(parts::expand(7) & !parts::expand(mask));
            assert_eq!(e.select(dry, mask)[0] + e.select(dry, inverse)[0], 0.5);
        }
        let mut q = WaveRegion {
            id: c.id,
            mask: 8,
            detail: Some(span),
            offset: 0,
            count: 12,
            gain: [1.; 3],
        };
        let bass = q.measure(&c).unwrap();
        assert!(bass.iter().any(|&x| x != 0));
        q.mask = 16;
        assert_ne!(q.measure(&c).unwrap(), bass);
        q.gain = [1., 1., 0.];
        let silent = q.measure(&c).unwrap();
        assert_eq!(silent.len(), 6 * q.count);
        assert!(silent[..4 * q.count].iter().all(|&x| x == 0));
        assert!(silent[4 * q.count..].iter().all(|&x| x == 128));
        // Every part together has the swings of the track itself.
        q.mask = 7;
        q.gain = [1.; 3];
        let whole = q.measure(&c).unwrap();
        assert_eq!(whole[4 * q.count..], *c.swings[..q.count].as_flattened());
        // A part has its own, on the same scale: 0.5 of sound and 0.03 of vocal.
        q.mask = 2;
        let part = q.measure(&c).unwrap()[4 * q.count];
        assert_eq!((whole[4 * q.count], part), (218, 150));
    }
    #[test]
    fn vocal_strips_merge_across_ready_regions_and_skip_leakage() {
        let c = Clip::new(Id::default(), vec![[0.25, 0.25]; CHUNK * 3]);
        let vocal = [0, 0, 0, 0, 0, 8, 0, 8].repeat(SAMPLES);
        c.detail_publish(1, &vocal).unwrap();
        assert_eq!(c.vocal_ranges(), vec![[12, 24]]);
        c.detail_publish(0, &vocal).unwrap();
        c.detail_publish(2, &[0, 0, 0, 0, 8, 0, 8, 0].repeat(SAMPLES))
            .unwrap();
        assert_eq!(c.vocal_ranges(), vec![[0, 24]]);
    }
    fn filled(x: i16) -> Vec<u8> {
        let [a, b] = x.to_le_bytes();
        [a, b, a, b, 0, 0, 0, 0].repeat(SAMPLES)
    }
    #[test]
    fn independent_pages_blend_at_their_seam_and_preserve_an_exact_residual() {
        let id = Id([12; 32]);
        let c = Clip::new(id, vec![[0.4, 0.25]; CHUNK * 3]);
        let mut reader = parts::Reader::default();
        let n = CHUNK + EDGE;
        let quick_head = reader.sample(&c, n as f64).drums;
        let quick_next = reader.sample(&c, 2. * CHUNK as f64).drums;
        c.detail_publish(1, &filled(4096)).unwrap();
        let middle = Span { from: 1, until: 2 };
        assert_eq!(c.detail_ranges(), vec![middle]);
        assert!(c.detail_publish(2, &[0; 9]).is_err());
        assert!(c.detail_publish(3, &filled(0)).is_err());
        assert_eq!(reader.sample(&c, n as f64).drums, quick_head);
        assert_ne!(quick_head, [0.25; 2]);
        reader.detail = Some(middle);
        assert_eq!(reader.sample(&c, n as f64).drums[0], 0.25);
        c.detail_publish(2, &filled(8192)).unwrap();
        // Preparing more after recording doesn't move a saved boundary.
        assert_eq!(reader.sample(&c, 2. * CHUNK as f64).drums, quick_next);
        reader.detail = Some(Span { from: 1, until: 3 });
        let split = reader.sample(&c, 2. * CHUNK as f64);
        assert!((split.drums[0] - 0.375).abs() < 1e-6);
        let dry = c.frame(n);
        let inst = split.select(dry, 4);
        let drums = split.select(dry, 1);
        let vocal = split.select(dry, 2);
        for k in 0..2 {
            assert!((inst[k] + drums[k] + vocal[k] - dry[k]).abs() < 1e-6)
        }
        let mut q = WaveRegion {
            id,
            mask: 2,
            detail: reader.detail,
            offset: n / Clip::peak_stride(c.frames()) + 1,
            count: 32,
            gain: [1.; 3],
        };
        assert!(q.measure(&c).unwrap()[..128].iter().all(|v| *v == 0));
        q.mask = 1;
        let drums = q.measure(&c).unwrap();
        assert!(drums[..128].chunks(4).all(|v| v[0] == 128));
    }
    #[test]
    fn a_section_fades_to_instant_beside_one_a_listener_lacks() {
        let c = Clip::new(Id([13; 32]), vec![[0.4, 0.25]; CHUNK * 3]);
        c.detail_publish(1, &filled(4096)).unwrap();
        let span = Span { from: 0, until: 3 };
        let at = |n: usize| c.prepared_parts(span, n as f64);
        for n in [CHUNK + EDGE / 2, 2 * CHUNK - EDGE / 2] {
            let (parts, weight) = at(n).unwrap();
            assert_eq!((parts.drums[0], weight), (0.25, 0.5));
        }
        assert!(at(CHUNK - 1).is_none() && at(2 * CHUNK).is_none());
        // With both neighbours it stays on Studio.
        c.detail_publish(0, &filled(4096)).unwrap();
        c.detail_publish(2, &filled(4096)).unwrap();
        assert_eq!(at(CHUNK + EDGE / 2).unwrap().1, 1.);
        assert_eq!(at(2 * CHUNK - EDGE / 2).unwrap().1, 1.);
    }
    #[test]
    fn room_input_requires_all_context_and_pads_only_track_edges() {
        let id = Id([40; 32]);
        let frames = CHUNK * 2 + 13;
        let c = Clip::paged(id, frames, vec![]).unwrap();
        let data = (0..frames)
            .map(|n| [n as f32 + 1., -(n as f32)])
            .collect::<Vec<_>>();
        let last = (CHUNK + CONTEXT - 1) / PAGE;
        for (i, page) in data.chunks(PAGE).enumerate() {
            if i != last {
                c.publish(i, page.into()).unwrap();
            }
        }
        assert!(!c.detail_input_ready(0));
        assert!(!c.detail_input_ready(1));
        assert!(c.detail_input_ready(2));
        assert!(c.detail_input(0).is_err());
        assert!(c.detail_input(1).is_err());
        assert!(c.detail_input(2).is_ok());
        assert_eq!(c.misses(), 0);
        c.publish(last, data[last * PAGE..(last + 1) * PAGE].into())
            .unwrap();
        for i in 0..3 {
            assert!(c.detail_input_ready(i));
            let input = c.detail_input(i).unwrap();
            assert_eq!(input.len(), WINDOW * 8);
            for (j, sample) in input.as_chunks::<8>().0.iter().enumerate() {
                let [l, r] = (i * CHUNK + j)
                    .checked_sub(CONTEXT)
                    .and_then(|n| data.get(n).copied())
                    .unwrap_or_default();
                assert_eq!(sample[..4], l.to_le_bytes());
                assert_eq!(sample[4..], r.to_le_bytes());
            }
        }
        assert!(!c.detail_input_ready(usize::MAX));
        assert!(c.detail_input(3).is_err());
        assert_eq!(c.misses(), 0);
    }
    #[test]
    fn room_stems_keep_the_first_published_output() {
        let c = Clip::paged(Id([41; 32]), CHUNK, vec![]).unwrap();
        // Drums, vocals and bass. `filled` makes the older three-part kind.
        let four = |x: i16| {
            let [a, b] = x.to_le_bytes();
            [a, b, a, b, 0, 0, 0, 0, 0, 0, 0, 0].repeat(SAMPLES)
        };
        let bytes = four(-1234);
        assert_eq!(c.detail_fingerprint(0), None);
        c.detail_publish(0, &bytes).unwrap();
        c.detail_publish(0, &four(100)).unwrap();
        assert_eq!(c.detail_region(0).unwrap()[0], [-1234, -1234, 0, 0, 0, 0]);
        // Another processor can round the same section another way.
        let other = Clip::paged(Id([41; 32]), CHUNK, vec![]).unwrap();
        other.detail_publish(0, &four(-1233)).unwrap();
        assert!(c.detail_fingerprint(0).is_some());
        assert_eq!(c.detail_fingerprint(0), other.detail_fingerprint(0));
        assert_eq!(c.detail_fingerprint(1), None);
        let track = Clip::paged(Id([42; 32]), CHUNK, vec![]).unwrap();
        track.detail_publish(0, &bytes).unwrap();
        assert_ne!(c.detail_fingerprint(0), track.detail_fingerprint(0));
        // Older three-part files cannot play the bass by itself.
        let older = Clip::paged(Id([41; 32]), CHUNK, vec![]).unwrap();
        older.detail_publish(0, &vec![7; LEGACY_BYTES]).unwrap();
        assert!(older.detail_ready(0) && older.detail_fingerprint(0).is_none());
    }
    #[test]
    fn remote_preview_never_reads_unprepared_audio() {
        let id = Id([39; 32]);
        let c = Clip::paged(id, CHUNK, vec![]).unwrap();
        let q = WaveRegion {
            id,
            mask: 1,
            detail: None,
            offset: 0,
            count: 10,
            gain: [1.; 3],
        };
        assert!(q.measure(&c).unwrap().is_empty());
        assert_eq!(c.misses(), 0);
    }
}
