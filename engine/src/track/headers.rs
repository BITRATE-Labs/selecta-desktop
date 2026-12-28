//! Read-only audio inventory and container-specific layout fields.
use super::*;

/// The read-only inventory uses the same container, tag and codec checks
/// as the collection. It never adds an entry or computes an edit ID.
pub struct AudioHeader {
    pub codec: &'static str,
    pub rate: u32,
    pub channels: usize,
    pub bits: u32,
    pub tempo: bool,
    pub key: bool,
    pub seconds: f64,
}
// Some containers omit the layout and bit depth from the generic header.
// Use the codec's own ALACSpecificConfig or OpusHead, including when ranking
// copies. A missing field must never turn a stereo lossless file into mono.
pub(super) fn stream_layout(cp: &CodecParameters) -> (Option<usize>, Option<u32>) {
    let mut channels = cp.channels.map(|ch| ch.count());
    let mut bits = cp.bits_per_sample;
    if let Some(extra) = cp.extra_data.as_deref() {
        if cp.codec == CODEC_TYPE_ALAC && matches!(extra.len(), 24 | 48) && extra[4] == 0 {
            if (1..=8).contains(&extra[9]) {
                channels = Some(usize::from(extra[9]));
            }
            if (1..=32).contains(&extra[5]) {
                bits = Some(u32::from(extra[5]));
            }
        } else if cp.codec == CODEC_TYPE_OPUS
            && extra.starts_with(b"OpusHead")
            && let Some(&count) = extra.get(9)
        {
            channels = Some(usize::from(count));
        }
    }
    (channels, bits)
}

#[test]
fn apple_lossless_reports_the_encoded_channels_and_depth() {
    let mut cp = CodecParameters::new();
    cp.codec = CODEC_TYPE_ALAC;
    for (size, channels, bits) in [(24, 2, 16), (48, 1, 24)] {
        let mut config = vec![0; size];
        config[5] = bits;
        config[9] = channels;
        cp.extra_data = Some(config.into_boxed_slice());
        assert_eq!(
            stream_layout(&cp),
            (Some(channels.into()), Some(bits.into()))
        );
    }
    cp.extra_data = Some(vec![0; 9].into_boxed_slice());
    assert_eq!(stream_layout(&cp), (None, None));
}

pub fn header(path: &Path) -> Result<AudioHeader> {
    let probe = probe_file(File::open(path)?, path)?;
    let cp = &audio_track(&*probe.format)?.codec_params;
    let codec = if cp.codec == CODEC_TYPE_OPUS {
        "opus"
    } else {
        let desc = symphonia::default::get_codecs()
            .get_codec(cp.codec)
            .ok_or_else(|| anyhow!("Unknown audio"))?;
        let _decoder = symphonia::default::get_codecs().make(cp, &DecoderOptions::default())?;
        desc.short_name
    };
    let rate = cp.sample_rate.unwrap_or_default();
    let (channels, bits) = stream_layout(cp);
    let entry = read_entry(path, Id::default(), probe, size(path))?;
    Ok(AudioHeader {
        codec,
        rate,
        channels: channels.unwrap_or_default(),
        bits: bits.unwrap_or_default(),
        tempo: entry.tagged,
        key: !entry.key.is_empty(),
        seconds: entry
            .meta
            .get("TotalTime")
            .and_then(|n| n.parse().ok())
            .unwrap_or(0.),
    })
}
