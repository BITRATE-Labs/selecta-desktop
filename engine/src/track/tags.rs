//! Build a library entry from the file name, container, then tag revisions.
//! Later tags may replace earlier ones. Count embedded artwork separately
//! so it cannot inflate the audio bitrate.
use super::*;
use symphonia::core::meta::{MetadataRevision, StandardTagKey as Key, Tag};

pub(super) fn read_entry(
    path: &Path,
    id: Id,
    mut probe: symphonia::core::probe::ProbeResult,
    size: Option<u64>,
) -> Result<Entry> {
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    let (artist, title) = stem.split_once(" - ").unwrap_or(("", &stem));
    let mut entry = Entry {
        id,
        path: path.into(),
        title: title.into(),
        artist: artist.into(),
        key: String::new(),
        marks: Marks::default(),
        tagged: false,
        has_grid: false,
        meta: Default::default(),
    };
    let form = aiff::Form::read(path, true)?;
    if let Some(name) = form.name {
        entry.title = name;
    }
    if let Some(artist) = form.author {
        entry.artist = artist;
    }
    let track = audio_track(&*probe.format)?;
    let duration = entry.audio_fields(&track.codec_params, form.frames);
    if let Some(bytes) = size {
        entry.meta.insert("Size".into(), bytes.to_string());
    }
    if let Some(ext) = path.extension() {
        entry
            .meta
            .insert("Kind".into(), ext.to_string_lossy().to_uppercase());
    }
    let mut covers = 0;
    if let Some(meta) = probe.metadata.get()
        && let Some(r) = meta.current()
    {
        covers += entry.apply_revision(r)
    }
    if let Some(r) = probe.format.metadata().current() {
        covers += entry.apply_revision(r)
    }
    if let Some(r) = form.id3 {
        covers += entry.apply_revision(&r)
    }
    if let Some(bytes) = size
        && duration > 0.
    {
        let kbps = bytes.saturating_sub(covers as u64) as f64 * 0.008 / duration;
        let kbps = (kbps.round() as u64).to_string();
        entry.meta.insert("BitRate".into(), kbps);
    }
    entry.fallback_track_number(&stem, form.beatport);
    Ok(entry)
}

impl Entry {
    // A tag link or a number in the file name takes priority. The UFID
    // may refer to an older release of the same recording.
    fn fallback_track_number(&mut self, stem: &str, embedded: Option<String>) {
        if self.meta.contains_key("BeatportTag") || ufid::in_name(stem) {
            return;
        }
        let id = embedded
            .or_else(|| ufid::number(std::io::BufReader::new(File::open(&self.path).ok()?)));
        if let Some(id) = id {
            self.meta.insert("BeatportTag".into(), id);
            self.meta.insert("BeatportTagFrame".into(), "UFID".into());
        }
    }

    fn audio_fields(&mut self, cp: &CodecParameters, frames: Option<u64>) -> f64 {
        let fields = &mut self.meta;
        let mut duration = 0.;
        if let Some(codec) = symphonia::default::get_codecs().get_codec(cp.codec) {
            fields.insert("AudioCodec".into(), codec.short_name.into());
        } else if cp.codec == CODEC_TYPE_OPUS {
            fields.insert("AudioCodec".into(), "opus".into());
        }
        let (channels, bits) = stream_layout(cp);
        if let Some(bits) = bits {
            fields.insert("BitsPerSample".into(), bits.to_string());
        }
        if let Some(ch) = channels {
            fields.insert("Channels".into(), ch.to_string());
        }
        if let Some(rate) = cp.sample_rate {
            fields.insert("SampleRate".into(), rate.to_string());
            if let Some(n) = frames.or(cp.n_frames).filter(|_| rate > 0) {
                duration = n as f64 / rate as f64;
                fields.insert("TotalTime".into(), duration.to_string());
            }
        }
        duration
    }

    fn apply_revision(&mut self, revision: &MetadataRevision) -> usize {
        let art = revision.visuals().iter().map(|v| v.data.len()).sum();
        for tag in revision.tags() {
            self.apply_tag(tag);
        }
        art
    }

    fn identify_tag(&mut self, key: &str, value: &str) {
        if matches!(key, "isrc" | "tsrc") {
            self.meta.insert("ISRC".into(), value.to_owned());
        } else if let Some(id) = track_number(key, value) {
            self.meta.insert("BeatportTag".into(), id.to_owned());
        }
    }

    fn apply_tag(&mut self, tag: &Tag) {
        let value = tag.value.to_string().trim_matches('\0').trim().to_owned();
        if value.is_empty() {
            return;
        }
        let key = tag.key.to_ascii_lowercase();
        let key = key.strip_prefix("txxx:").unwrap_or(&key).trim();
        self.identify_tag(key, &value);
        if tag.std_key == Some(Key::Comment) && (playback_comment(&value) || store_receipt(&value))
        {
            return;
        }
        if let Some(column) = library_column(tag.std_key) {
            if tag.std_key == Some(Key::ReleaseDate) {
                self.release_day(&value);
            }
            let value = if column == "Year" {
                value.chars().take(4).collect()
            } else {
                value
            };
            self.meta.insert(column.into(), value);
            return;
        }
        match tag.std_key {
            Some(Key::Artist) => self.artist = value,
            Some(Key::TrackTitle) => self.title = value,
            Some(Key::Bpm) => self.tagged_tempo(&value),
            _ => match key {
                "bpm" | "tbpm" | "tempo" => self.tagged_tempo(&value),
                "artist" | "tpe1" => self.artist = value,
                "title" | "tit2" => self.title = value,
                "initialkey" | "tkey" | "key" | "initial key" => self.key = value,
                _ => (),
            },
        }
    }

    fn tagged_tempo(&mut self, value: &str) {
        if let Ok(n) = value.parse::<f64>()
            && (30.0..=360.).contains(&n)
        {
            self.marks.bpm = n;
            self.tagged = true;
        }
    }

    fn release_day(&mut self, value: &str) {
        // Keep the release day for library filters, independently
        // of the recording year or a partial year-only tag.
        if let Some(day) = value.get(..10)
            && day.bytes().enumerate().all(|(i, b)| match i {
                4 | 7 => b == b'-',
                _ => b.is_ascii_digit(),
            })
        {
            self.meta.insert("ReleaseDate".into(), day.to_owned());
        }
    }
}

// Leave the comment slot free for a real note in a later tag.
fn store_receipt(value: &str) -> bool {
    let mut words = value.split_whitespace();
    let (Some(first), Some(at), Some(store), None) =
        (words.next(), words.next(), words.next(), words.next())
    else {
        return false;
    };
    let store = store.strip_suffix('.').unwrap_or(store);
    first.eq_ignore_ascii_case("purchased")
        && at.eq_ignore_ascii_case("at")
        && [
            "beatport",
            "beatport.com",
            "www.beatport.com",
            "www.beatport",
        ]
        .iter()
        .any(|name| store.eq_ignore_ascii_case(name))
}

// ID3 stores gapless timing (iTunSMPB) and level data (iTunNORM) in
// comment frames. The decoder can return just the payload without its label.
fn playback_comment(value: &str) -> bool {
    let mut words = value.split_ascii_whitespace();
    let mut timing = false;
    for i in 0..12 {
        let Some(word) = words.next() else {
            return i == 10 && !timing;
        };
        if i == 3 {
            timing = word.len() == 16;
        }
        let width = if i == 3 && timing { 16 } else { 8 };
        if word.len() != width || !word.bytes().all(|c| c.is_ascii_hexdigit()) {
            return false;
        }
    }
    timing && words.next().is_none()
}

fn library_column(key: Option<Key>) -> Option<&'static str> {
    Some(match key? {
        Key::Album => "Album",
        Key::Genre => "Genre",
        Key::Label => "Label",
        Key::Comment => "Comments",
        Key::TrackNumber => "TrackNumber",
        Key::DiscNumber => "DiscNumber",
        Key::Composer => "Composer",
        Key::Remixer => "Remixer",
        Key::ContentGroup => "Grouping",
        Key::Rating => "Rating",
        Key::ReleaseDate | Key::Date => "Year",
        _ => return None,
    })
}

fn track_number<'a>(key: &str, value: &'a str) -> Option<&'a str> {
    let id = match key {
        "beatport_track_id" | "beatporttrackid" | "beatport_trackid" | "beatport id"
        | "beatport track id" | "beatport_id" | "beatportid" => value,
        "url" | "www" | "woas" | "woaf" | "track_url" | "beatport_url" | "beatport_track_url"
            if value.starts_with("https://www.beatport.com/track/")
                || value.starts_with("https://beatport.com/track/") =>
        {
            // Store just the public number, dropping any query or fragment.
            value
                .split(['?', '#'])
                .next()?
                .trim_end_matches('/')
                .rsplit('/')
                .next()?
        }
        _ => return None,
    };
    ufid::valid_number(id).then_some(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn player_data_is_not_a_dj_comment() {
        assert!(store_receipt("Purchased at Beatport"));
        assert!(store_receipt("  purchased  at  Beatport.com. "));
        assert!(!store_receipt("Purchased at Beatport - start on 16"));
        assert!(!store_receipt("Purchased at Beatport Live"));
        let mut fields = ["0000000a"; 12];
        fields[3] = "0000000000012345";
        let timing = fields.join(" ");
        let level = "00000ABC ".repeat(10);
        assert!(playback_comment(&timing));
        assert!(playback_comment(&level));
        assert!(!playback_comment("deadbeef 1234abcd"));
        assert!(!playback_comment(&format!("Cue after {timing}")));
        assert!(!playback_comment(&format!("{level}end")));
    }

    #[test]
    fn beatport_fields_and_links_store_only_the_same_track_number() {
        let key = "beatport_track_id";
        assert_eq!(track_number(key, "1234567"), Some("1234567"));
        for value in ["", "01234567", "track-1234567", "12345678901"] {
            assert_eq!(track_number(key, value), None);
        }
        let link = "https://www.beatport.com/track/signal/1234567/?ref=test#section";
        assert_eq!(track_number("track_url", link), Some("1234567"));
        assert_eq!(track_number("comment", link), None);
        assert_eq!(
            track_number("url", "https://beatport.com/label/1234567"),
            None
        );
    }
}
