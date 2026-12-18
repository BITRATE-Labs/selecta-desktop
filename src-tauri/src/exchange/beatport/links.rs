//! Convert references to a type and a short decimal ID. Neither stored URLs
//! nor arbitrary pasted strings reach a shell, another app or an audio decoder.
use super::*;

pub fn number_id(s: &str) -> Option<&str> {
    ((1..=10).contains(&s.len()) && !s.starts_with('0') && s.bytes().all(|b| b.is_ascii_digit()))
        .then_some(s)
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Link {
    pub kind: &'static str,
    pub id: String,
    pub url: String,
}

impl Link {
    pub fn track(id: &str) -> Option<Self> {
        let id = number_id(id)?.to_owned();
        Some(Self {
            kind: "track",
            url: format!("https://www.beatport.com/track/-/{id}"),
            id,
        })
    }
    pub fn parse(text: &str) -> Option<Self> {
        let text = text.trim();
        if text.len() > 2048
            || text.contains('\\')
            || text.chars().any(char::is_control)
            || text.contains("..")
        {
            return None;
        }
        if number_id(text).is_some() {
            return Self::track(text);
        }
        if let Some(t) = text.strip_prefix("/v4/catalog/tracks/") {
            return Self::track(t.strip_suffix('/').unwrap_or(t));
        }
        if let Some(t) = text
            .strip_prefix("beatport:tracks:")
            .or_else(|| text.strip_prefix("beatport://track/"))
        {
            return Self::track(t);
        }
        let address = if text.starts_with("www.beatport.com/") || text.starts_with("beatport.com/")
        {
            format!("https://{text}")
        } else {
            text.to_string()
        };
        let url = Url::parse(&address).ok()?;
        if url.scheme() != "https"
            || url.port().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
            || !matches!(
                url.host_str(),
                Some("www.beatport.com" | "beatport.com" | "api.beatport.com")
            )
        {
            return None;
        }
        let path = url.path().strip_prefix('/')?;
        let parts = path
            .strip_suffix('/')
            .unwrap_or(path)
            .split('/')
            .collect::<Vec<_>>();
        if url.host_str() == Some("api.beatport.com") {
            return match parts.as_slice() {
                ["v4", "catalog", "tracks", id] => Self::track(id),
                _ => None,
            };
        }
        let parts = match parts.as_slice() {
            [locale, rest @ ..]
                if locale.len() == 2 && locale.bytes().all(|b| b.is_ascii_alphabetic()) =>
            {
                rest
            }
            v => v,
        };
        let (kind, slug, id) = match parts {
            ["library", "playlists" | "playlist", id] => ("library/playlists", "", *id),
            ["track", id] => return Self::track(id),
            [
                kind @ ("track" | "playlist" | "playlists" | "release" | "chart"),
                slug,
                id,
            ] if !slug.is_empty() => {
                // A public playlist page, read from the catalog rather than
                // the account. The account's own lists use library/playlists.
                let kind = match *kind {
                    "playlist" | "playlists" => "curated",
                    "release" => "release",
                    "chart" => "chart",
                    _ => "track",
                };
                let slug = if slug.len() <= 150
                    && slug
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
                {
                    *slug
                } else {
                    "-"
                };
                (kind, slug, *id)
            }
            _ => return None,
        };
        let id = number_id(id)?.to_owned();
        let page = if slug.is_empty() {
            kind.to_owned()
        } else {
            format!(
                "{}/{slug}",
                if kind == "curated" { "playlist" } else { kind }
            )
        };
        Some(Self {
            kind: if kind == "library/playlists" {
                "playlist"
            } else {
                kind
            },
            url: format!("https://www.beatport.com/{page}/{id}"),
            id,
        })
    }
}

pub fn from_xml(loc: &str) -> Option<String> {
    // Plain integers on their own are also library-local keys.
    if !loc.contains([':', '/']) {
        return None;
    }
    let loc = loc
        .strip_prefix("file://localhost/v4/catalog/tracks/")
        .map_or_else(
            || loc.to_owned(),
            |tail| format!("/v4/catalog/tracks/{tail}"),
        );
    Link::parse(&loc)
        .filter(|r| r.kind == "track")
        .map(|r| r.id)
}

// A bare track number (e.g. 03.) or a year must never identify a recording.
pub fn filename(path: &Path) -> Option<&str> {
    let raw = path.file_stem()?.to_str()?;
    let text = raw.strip_prefix('[').unwrap_or(raw);
    let end = text
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(text.len());
    let (digits, after) = text.split_at(end);
    let supported = if raw.starts_with('[') {
        after.starts_with(']')
    } else {
        after.starts_with('_') || after.starts_with(" - ") || after.starts_with('-')
    };
    (supported && end >= 5).then(|| number_id(digits)).flatten()
}
