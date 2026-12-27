//! The one way through a damaged file, for every decoder loop. A packet the
//! decoder refuses becomes silence of its own length, so time, cues and grids
//! after it stay right and the sound's name counts the same frames.
use super::*;
use symphonia::core::{
    audio::AudioBufferRef,
    codecs::{CODEC_TYPE_FLAC, CODEC_TYPE_MP3, CodecType, Decoder},
    formats::Packet,
    units::TimeBase,
};

pub(crate) const DAMAGED: &str = "This file is damaged";

pub(crate) struct Packets {
    format: Box<dyn FormatReader>,
    track: u32,
    codec: CodecType,
    base: Option<TimeBase>,
    /// Samples the encoder says it wrote. Other lengths are estimates, or a
    /// recorder's unfinished header.
    pub length: Option<u64>,
    end: Option<u64>,
    first: Option<(u32, u32)>,
    last: Option<(u32, u32)>,
}

impl Packets {
    pub fn new(format: Box<dyn FormatReader>, track: u32, cp: &CodecParameters) -> Self {
        let native = cp
            .time_base
            .is_some_and(|b| b.numer == 1 && Some(b.denom) == cp.sample_rate);
        let counted =
            cp.codec == CODEC_TYPE_FLAC || cp.codec == CODEC_TYPE_MP3 && cp.delay.is_some();
        Self {
            format,
            track,
            codec: cp.codec,
            base: cp.time_base,
            length: cp.n_frames.filter(|_| native && counted),
            end: None,
            first: None,
            last: None,
        }
    }

    /// The next packet of this track, and the time missing before it. The
    /// FLAC reader drops a damaged packet itself. The next one tells.
    pub fn next(&mut self) -> Result<Option<(Packet, u64)>> {
        let mut unreadable = 0;
        loop {
            let packet = match self.format.next_packet() {
                Ok(packet) => packet,
                Err(Error::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                    return Ok(None);
                }
                // The raw AAC reader stops at each false header and has
                // already read past it. The limit is for a reader that has not.
                Err(Error::DecodeError(_) | Error::Unsupported(_)) if unreadable < 1000 => {
                    unreadable += 1;
                    continue;
                }
                Err(e) => return Err(e.into()),
            };
            if self.accepts(&packet) {
                let missing = self.gap_before(&packet);
                return Ok(Some((packet, missing)));
            }
        }
    }

    fn accepts(&mut self, packet: &Packet) -> bool {
        if packet.track_id() != self.track {
            return false;
        }
        if self.codec != CODEC_TYPE_MP3 {
            return true;
        }
        // Tags and garbage between frames can look like a frame of
        // another kind. It is no part of the music and takes no time.
        // Several in a row are music the decoder refuses.
        let Some(kind) = crate::audio_id::mp3_kind(packet.buf()) else {
            return false;
        };
        let row = self.last.replace(kind) == Some(kind);
        *self.first.get_or_insert(kind) == kind || row
    }

    fn gap_before(&mut self, packet: &Packet) -> u64 {
        let mut missing = 0;
        if self.codec == CODEC_TYPE_FLAC
            && let Some(length) = self.length
        {
            let end = packet.ts().saturating_add(packet.dur());
            if end <= length {
                missing = packet.ts().saturating_sub(self.end.unwrap_or(packet.ts()));
            }
            self.end = Some(end);
        }
        missing
    }

    /// Packet time in samples of the decoded sound.
    pub fn samples(&self, time: u64, rate: u32) -> usize {
        let n = self.base.map_or(u128::from(time), |b| {
            let denom = u128::from(b.denom.max(1));
            (u128::from(time) * u128::from(b.numer) * u128::from(rate) + denom / 2) / denom
        });
        n.try_into().unwrap_or(usize::MAX)
    }
}

thread_local!(static DECODING: std::cell::Cell<bool> = const { std::cell::Cell::new(false) });
/// Whether a panic on this thread is only a refused packet, not a crash.
pub fn decoding() -> bool {
    DECODING.get()
}

/// Some decoders index past the end of a damaged packet. That is one more way
/// to refuse it, and must not end the thread that loads every deck.
pub(crate) fn decode<'a>(
    codec: &'a mut dyn Decoder,
    packet: &Packet,
) -> Result<AudioBufferRef<'a>, Error> {
    DECODING.set(true);
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        codec.decode(packet).map(|_| ())
    }));
    DECODING.set(false);
    result.unwrap_or(Err(Error::DecodeError("damaged packet")))?;
    Ok(codec.last_decoded())
}

/// Whether decoding goes on with the next packet. `IoError` here is a packet
/// that ends early, never the disk.
pub(super) fn refused(error: &Error) -> bool {
    matches!(
        error,
        Error::DecodeError(_) | Error::IoError(_) | Error::Unsupported(_)
    )
}
