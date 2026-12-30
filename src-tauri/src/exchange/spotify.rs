//! Rekordbox hides the title and artist of a Spotify track but keeps its ID.
//! The track's public page names both in the tags every link preview reads.
use super::*;
use std::io::Write;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Credit {
    title: String,
    artist: String,
}
pub type Names = BTreeMap<String, Credit>;

/// Spotify tracks that arrived without an artist.
pub fn unnamed(items: &HashMap<String, Exported>) -> HashSet<String> {
    items
        .values()
        .filter(|row| !row.fields.contains_key("Artist"))
        .filter_map(|row| row.fields.get("SpotifyID").cloned())
        .collect()
}

pub fn apply(items: &mut HashMap<String, Exported>, names: &Names) {
    for row in items.values_mut() {
        if !row.fields.contains_key("Artist")
            && let Some(credit) = row.fields.get("SpotifyID").and_then(|id| names.get(id))
        {
            let Credit { title, artist } = credit.clone();
            row.fields.insert("Name".into(), title);
            row.fields.insert("Artist".into(), artist);
        }
    }
}

fn tag(head: &str, name: &str) -> Option<String> {
    let (_, rest) = head.split_once(&format!("{name}\" content=\""))?;
    let (value, _) = rest.split_once('"')?;
    let text = quick_xml::escape::unescape(value).ok()?;
    let text = text.trim();
    (!text.is_empty() && text.chars().count() <= 300 && !text.chars().any(char::is_control))
        .then(|| text.to_owned())
}

fn credit(head: &str) -> Option<Credit> {
    Some(Credit {
        title: tag(head, "og:title")?,
        artist: tag(head, "music:musician_description")?,
    })
}

/// The tags come first in a page of about 300 KB. Hang up after them.
#[derive(Default)]
struct Head(Vec<u8>);
impl Head {
    fn complete(&self) -> bool {
        self.0.windows(7).any(|part| part == b"</head>")
    }
}
impl Write for Head {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if self.complete() {
            return Err(std::io::Error::other("Read enough"));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// `None` when Spotify no longer lists the track.
pub fn look_up(id: &str) -> Result<Option<Credit>> {
    let page = Url::parse(&format!("https://open.spotify.com/track/{id}"))?;
    let mut head = Head::default();
    let status = crate::https::public_file(&page, 1024 * 1024, &mut head);
    if !head.complete() {
        let status = status?;
        ensure!(status == 404, "Spotify is busy");
        return Ok(None);
    }
    Ok(credit(&String::from_utf8_lossy(&head.0)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_track_page_names_the_title_and_every_artist() {
        let page = r#"<head><title>Tide - Song by Lake</title>
            <meta property="og:title" content="Tide &amp; Time - Reed&#x27;s Remix"/>
            <meta name="music:musician_description" content="Lake, Reed"/></head>"#;
        assert_eq!(
            credit(page),
            Some(Credit {
                title: "Tide & Time - Reed's Remix".into(),
                artist: "Lake, Reed".into()
            })
        );
        assert_eq!(
            credit(r#"<meta property="og:title" content="Tide"/>"#),
            None
        );
        assert_eq!(credit(&page.replace("Lake, Reed", " ")), None);
    }

    #[test]
    fn reading_stops_after_the_page_head() {
        let mut head = Head::default();
        assert!(head.write_all(b"<head></he").is_ok() && !head.complete());
        assert!(head.write_all(b"ad><body>").is_ok() && head.complete());
        assert!(head.write_all(b"more").is_err());
    }

    /// Run by hand: it asks Spotify's site.
    #[test]
    #[ignore = "network"]
    fn spotify_still_names_a_public_track() -> Result<()> {
        let found = look_up("4uLU6hMCjMI75M1A2tKUQC")?.context("no credit")?;
        assert_eq!(found.title, "Never Gonna Give You Up");
        assert_eq!(found.artist, "Rick Astley");
        assert_eq!(look_up("1zzzzzzzzzzzzzzzzzzzzz")?, None);
        Ok(())
    }
}
