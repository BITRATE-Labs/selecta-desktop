//! The task decides what endpoint to use. Never follow a continuation URL,
//! send a bearer to storage, or expose signed locations to the WebView.
//! Every response is untrusted: unknown fields are ignored, missing optional
//! fields stay empty and a malformed row is skipped and counted.
use super::*;
use beatport::{SavedList, TrackInfo};
use url::Url;

const PAGE: usize = 50;
pub(super) const LIMIT: usize = 5000;
const MAX_LISTS: usize = 2000;

/// A field the parser reads and the names it accepts, first match wins.
pub(super) struct Field {
    pub what: &'static str,
    pub names: &'static [&'static str],
    pub required: bool,
}
const fn spec(what: &'static str, names: &'static [&'static str], required: bool) -> Field {
    Field {
        what,
        names,
        required,
    }
}
// Every name the Beatport parser reads. The connection check reports which
// of these a live response lacks, so a mismatch is fixed here and only here.
pub(super) const ROWS: Field = spec(
    "page rows",
    &["results", "items", "data", "tracks", "playlists"],
    true,
);
pub(super) const NEXT: Field = spec(
    "page next",
    &["next", "next_cursor", "next_page", "has_more", "has_next"],
    false,
);
pub(super) const TOTAL: Field = spec("page count", &["count", "total", "total_count"], false);
pub(super) const LIST_ID: Field = spec("playlist id", &["id", "playlist_id"], true);
pub(super) const LIST_NAME: Field = spec("playlist name", &["name", "title"], true);
pub(super) const LIST_COUNT: Field = spec(
    "playlist track count",
    &["track_count", "tracks_count", "count"],
    false,
);
pub(super) const LIST_UPDATED: Field = spec(
    "playlist updated",
    &["updated_date", "updated_at", "updated", "modified_date"],
    false,
);
pub(super) const ENTRY_TRACK: Field = spec("entry track", &["track"], false);
pub(super) const POSITION: Field = spec("entry position", &["position", "order"], false);
pub(super) const TRACK_ID: Field = spec("track id", &["id", "track_id"], true);
pub(super) const TRACK_NAME: Field = spec("track name", &["name", "title"], true);
pub(super) const MIX: Field = spec("track mix", &["mix_name", "mix"], false);
pub(super) const ARTISTS: Field = spec("track artists", &["artists"], false);
pub(super) const KEY: Field = spec("track key", &["key"], false);
pub(super) const BPM: Field = spec("track bpm", &["bpm"], false);
pub(super) const LENGTH: Field = spec("track length", &["length_ms", "duration_ms"], false);
pub(super) const ISRC: Field = spec("track isrc", &["isrc"], false);
pub(super) const RELEASE_DATE: Field = spec(
    "track release date",
    &["release_date", "publish_date"],
    false,
);
pub(super) const GENRE: Field = spec("track genre", &["genre"], false);
pub(super) const RELEASE: Field = spec("track release", &["release"], false);
/// Where the connection check looks for each field.
pub(super) const PAGE_FIELDS: &[&Field] = &[&ROWS, &NEXT, &TOTAL];
pub(super) const LIST_FIELDS: &[&Field] = &[&LIST_ID, &LIST_NAME, &LIST_COUNT, &LIST_UPDATED];
pub(super) const ENTRY_FIELDS: &[&Field] = &[&POSITION];
pub(super) const TRACK_FIELDS: &[&Field] = &[
    &TRACK_ID,
    &TRACK_NAME,
    &MIX,
    &ARTISTS,
    &KEY,
    &BPM,
    &LENGTH,
    &ISRC,
    &RELEASE_DATE,
    &GENRE,
    &RELEASE,
];

pub(super) fn named<'a>(v: &'a Value, f: &Field) -> Option<(&'static str, &'a Value)> {
    f.names
        .iter()
        .find_map(|n| v.get(n).filter(|x| !x.is_null()).map(|x| (*n, x)))
}
pub(super) fn pick<'a>(v: &'a Value, f: &Field) -> &'a Value {
    named(v, f).map_or(&Value::Null, |(_, x)| x)
}
fn text(value: &Value, max: usize) -> String {
    let s = value.as_str().unwrap_or("");
    s.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .filter(|c| !c.is_control())
        .take(max)
        .collect()
}
fn id(value: &Value) -> Result<String> {
    let s = if let Some(n) = value.as_u64() {
        n.to_string()
    } else {
        value.as_str().unwrap_or("").to_string()
    };
    ensure!(
        number_id(&s).is_some(),
        "Beatport returned an invalid track or playlist ID."
    );
    Ok(s)
}
/// The track inside a playlist entry, or the row itself in a flat list.
pub(super) fn inner(raw: &Value) -> &Value {
    let t = pick(raw, &ENTRY_TRACK);
    if t.is_object() { t } else { raw }
}
pub(super) fn track(raw: &Value) -> Result<TrackInfo> {
    let r = inner(raw);
    let mut name = text(pick(r, &TRACK_NAME), 200);
    let mix = text(pick(r, &MIX), 100);
    ensure!(!name.is_empty(), "An entry has no title.");
    if !mix.is_empty() && !name.ends_with(&format!("({mix})")) {
        name.push_str(&format!(" ({mix})"));
    }
    let artists = pick(r, &ARTISTS).as_array().map_or_else(String::new, |a| {
        a.iter()
            .take(24)
            .map(|s| text(&s["name"], 100))
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(", ")
    });
    let k = pick(r, &KEY);
    let key = match (k["camelot_number"].as_u64(), k["camelot_letter"].as_str()) {
        (Some(n @ 1..=12), Some(letter @ ("A" | "B"))) => format!("{n}{letter}"),
        _ if k.is_string() => text(k, 30),
        _ => text(&k["name"], 30),
    };
    let bpm = pick(r, &BPM)
        .as_f64()
        .filter(|v| (30.0..=360.0).contains(v))
        .unwrap_or(0.);
    let seconds = pick(r, &LENGTH)
        .as_f64()
        .filter(|v| (1.0..=5_400_000.).contains(v))
        .unwrap_or_default()
        / 1000.;
    let mut release_date = text(pick(r, &RELEASE_DATE), 32);
    if release_date.is_empty() {
        release_date = text(pick(pick(r, &RELEASE), &RELEASE_DATE), 32);
    }
    let genre = pick(r, &GENRE);
    Ok(TrackInfo {
        release_date,
        genre: text(
            if genre.is_string() {
                genre
            } else {
                &genre["name"]
            },
            100,
        ),
        id: id(pick(r, &TRACK_ID))?,
        title: name,
        artist: artists,
        label: text(&pick(r, &RELEASE)["label"]["name"], 120),
        key,
        bpm,
        seconds,
        isrc: text(pick(r, &ISRC), 32),
    })
}
/// One playlist as the account lists it.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Remote {
    pub id: String,
    pub name: String,
    pub count: Option<u64>,
    /// Update date and track count. None when Beatport gives neither, so
    /// the playlist is read on every sync.
    pub version: Option<String>,
}
pub(super) fn list_info(raw: &Value) -> Result<Remote> {
    let v = raw.get("playlist").filter(|p| p.is_object()).unwrap_or(raw);
    let name = text(pick(v, &LIST_NAME), 160);
    ensure!(!name.is_empty(), "Beatport did not return a playlist name.");
    let count = pick(v, &LIST_COUNT).as_u64();
    let updated = text(pick(v, &LIST_UPDATED), 42);
    let version = (!updated.is_empty() || count.is_some()).then(|| {
        format!(
            "{updated}|{}",
            count.map_or(String::new(), |n| n.to_string())
        )
    });
    Ok(Remote {
        id: id(pick(v, &LIST_ID))?,
        name,
        count,
        version,
    })
}

#[derive(Clone, Debug, PartialEq)]
enum Step {
    Page(usize),
    Cursor(String),
}
impl Step {
    fn path(&self, base: &str) -> String {
        match self {
            Self::Page(n) => format!("{base}?page={n}&per_page={PAGE}"),
            Self::Cursor(c) => format!(
                "{base}?cursor={}&per_page={PAGE}",
                url::form_urlencoded::byte_serialize(c.as_bytes()).collect::<String>()
            ),
        }
    }
}
fn cursor(raw: &str) -> Option<String> {
    ((1..=256).contains(&raw.len())
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_=.~+/".contains(&b)))
    .then(|| raw.to_owned())
}
struct PageData<'a> {
    rows: &'a [Value],
    next: Option<Step>,
    total: Option<u64>,
}
// A continuation is never followed as a URL. Only a cursor value is taken
// from it; otherwise the next page number is asked for.
pub(super) fn rows(data: &Value) -> Option<&[Value]> {
    let mut rows = named(data, &ROWS).map(|(_, v)| v);
    if let Some(inner) = rows.filter(|v| v.is_object()) {
        rows = named(inner, &ROWS).map(|(_, v)| v);
    }
    rows.and_then(Value::as_array)
        .or_else(|| data.as_array())
        .map(Vec::as_slice)
}
fn page_data(data: &Value, page: usize) -> Result<PageData<'_>> {
    let rows = rows(data).context("Beatport returned an unknown page format.")?;
    ensure!(
        rows.len() <= 500,
        "Beatport returned too many entries in one page."
    );
    let next = match named(data, &NEXT) {
        Some(("next_cursor", v)) => v.as_str().and_then(cursor).map(Step::Cursor),
        Some((_, Value::String(s))) if !s.is_empty() => Some(
            Url::parse(s)
                .or_else(|_| Url::parse("https://api.beatport.com/").and_then(|b| b.join(s)))
                .ok()
                .and_then(|u| {
                    u.query_pairs()
                        .find(|(k, _)| k == "cursor")
                        .and_then(|(_, c)| cursor(&c))
                })
                .map_or(Step::Page(page + 1), Step::Cursor),
        ),
        Some((_, Value::Bool(true) | Value::Number(_))) => Some(Step::Page(page + 1)),
        _ => None,
    };
    ensure!(
        !rows.is_empty() || next.is_none(),
        "Beatport returned an incomplete page."
    );
    Ok(PageData {
        rows,
        next,
        total: pick(data, &TOTAL).as_u64(),
    })
}
fn read_page(data: &Value, lists: bool) -> Result<Value> {
    let page = page_data(data, 1)?;
    let values: Vec<Value> = if lists {
        page.rows
            .iter()
            .filter_map(|r| list_info(r).ok())
            .map(|r| json!({"id":r.id,"name":r.name,"count":r.count}))
            .collect()
    } else {
        page.rows
            .iter()
            .filter_map(|t| track(t).ok())
            .map(|t| json!(t))
            .collect()
    };
    Ok(json!({"rows":values,"more":page.next.is_some(),"total":page.total}))
}

/// Reads one paged response. Each request path is relative to /v4.
pub(super) type Get<'a> = dyn FnMut(&str) -> Result<Value> + 'a;
struct Walk {
    total: Option<u64>,
    // The count did not change from page to page.
    stable: bool,
    truncated: bool,
}
fn walk(get: &mut Get, base: &str, max: usize, each: &mut dyn FnMut(&Value)) -> Result<Walk> {
    let mut step = Step::Page(1);
    let (mut total, mut stable, mut seen) = (None, true, 0);
    for n in 1..=1000 {
        let data = get(&step.path(base))?;
        let page = page_data(&data, n)?;
        if n == 1 {
            total = page.total;
        } else if page.total != total {
            stable = false;
        }
        for row in page.rows {
            seen += 1;
            if seen > max {
                return Ok(Walk {
                    total,
                    stable,
                    truncated: true,
                });
            }
            each(row);
        }
        match page.next {
            None => {
                return Ok(Walk {
                    total,
                    stable,
                    truncated: false,
                });
            }
            Some(next) => {
                ensure!(next != step, "Beatport repeated a page.");
                step = next;
            }
        }
    }
    bail!("Beatport returned too many pages.")
}

/// A playlist read in one pass: rows in order, skipped entries counted.
pub(super) struct Read {
    pub items: Vec<TrackInfo>,
    pub skipped: usize,
    pub listed: Option<u64>,
}
// Integrity without reading everything twice: the count must stay the same
// on every page, positions (when given) must run without gaps, and rows plus
// skipped entries must add up to the count. Only a list that fails one of
// these is read a second time, and the second read must pass.
pub(super) fn read_tracks(get: &mut Get, base: &str) -> Result<Read> {
    for attempt in 0..2 {
        let mut items = Vec::new();
        let (mut skipped, mut previous, mut ordered) = (0, None::<u64>, true);
        let walk = walk(get, base, LIMIT, &mut |row| {
            if let Some(p) = pick(row, &POSITION).as_u64() {
                ordered &= previous.is_none_or(|q| q.checked_add(1) == Some(p));
                previous = Some(p);
            }
            match track(row) {
                Ok(t) => items.push(t),
                Err(_) => skipped += 1,
            }
        })?;
        let complete = walk.truncated
            || walk
                .total
                .is_none_or(|n| n == (items.len() + skipped) as u64);
        if walk.stable && ordered && complete {
            let listed = walk.total.or(walk.truncated.then_some(LIMIT as u64 + 1));
            return Ok(Read {
                items,
                skipped,
                listed,
            });
        }
        if attempt == 1 {
            break;
        }
    }
    bail!("Changed during sync")
}
/// Every playlist the account lists, in Beatport's order.
pub(super) fn read_playlists(get: &mut Get) -> Result<(Vec<Remote>, usize)> {
    for attempt in 0..2 {
        let mut lists: Vec<Remote> = Vec::new();
        let mut skipped = 0;
        let mut seen = std::collections::HashSet::new();
        let walk = walk(
            get,
            "/my/playlists/",
            MAX_LISTS,
            &mut |row| match list_info(row) {
                Ok(r) => {
                    if seen.insert(r.id.clone()) {
                        lists.push(r)
                    }
                }
                Err(_) => skipped += 1,
            },
        )?;
        ensure!(
            !walk.truncated,
            "This account has more than 2,000 playlists."
        );
        let complete = walk
            .total
            .is_none_or(|n| n == (lists.len() + skipped) as u64);
        if walk.stable && complete {
            return Ok((lists, skipped));
        }
        if attempt == 1 {
            break;
        }
    }
    bail!("Changed during sync")
}

pub(super) fn api_status(status: u32) -> Result<()> {
    match status {
        200 => Ok(()),
        401 => bail!("Sign in to Beatport again."),
        402 | 403 => bail!(
            "Beatport didn’t allow this action for your account. Check your plan and the track’s availability."
        ),
        404 | 410 => {
            bail!("This Beatport item is unavailable. Refresh the list or choose another source.")
        }
        429 => Err(Busy(None).into()),
        _ => bail!("Beatport couldn’t complete that request ({status})."),
    }
}
/// Beatport asked the app to slow down, with Retry-After in seconds if given.
#[derive(Debug)]
pub(super) struct Busy(pub Option<u64>);
impl std::fmt::Display for Busy {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("Beatport is busy. Wait before trying again.")
    }
}
impl std::error::Error for Busy {}
/// No answer at all: the network, not Beatport's reply.
#[derive(Debug)]
pub(super) struct Offline;
impl std::fmt::Display for Offline {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("Can’t reach Beatport. Check your connection.")
    }
}
impl std::error::Error for Offline {}
fn offline(e: anyhow::Error) -> anyhow::Error {
    if e.to_string() == crate::https::CONNECTION_ERROR {
        e.context(Offline)
    } else {
        e
    }
}

impl Desk {
    // Offline fixtures stand in for the service. A page or cursor picks the
    // file suffix; `test_busy` answers 429 once; `test_status` always;
    // `test_offline` never answers.
    fn bp_fixture(&self, target: &Url) -> Result<(u32, Option<Value>, Option<u64>)> {
        let base = self.root.join("Fixtures/Beatport");
        let query: HashMap<String, String> = target.query_pairs().into_owned().collect();
        let suffix = match (
            query.get("cursor"),
            query.get("page").and_then(|p| p.parse::<u32>().ok()),
        ) {
            (Some(c), _) => {
                ensure!(
                    c.bytes().all(|b| b.is_ascii_alphanumeric()),
                    "Unknown offline Beatport check"
                );
                format!("-c{c}")
            }
            (None, Some(p @ 2..)) => format!("-p{p}"),
            _ => String::new(),
        };
        let leaf = match target
            .path()
            .trim_matches('/')
            .split('/')
            .collect::<Vec<_>>()
            .as_slice()
        {
            ["v4", "my", "playlists"] => format!("playlists{suffix}.json"),
            ["v4", "catalog", "search"] => "search.json".into(),
            ["v4", "my", "playlists", p, "tracks"] => format!("playlist-{p}{suffix}.json"),
            ["v4", "catalog", kind, p, "tracks"] => format!("{kind}-{p}{suffix}.json"),
            ["v4", "catalog", "tracks", p] => format!("track-{p}.json"),
            ["v4", "catalog", "tracks", p, "download"] => format!("download-{p}.json"),
            _ => bail!("Unknown offline Beatport check"),
        };
        let path = base.join(&leaf);
        if !path.is_file() {
            return Ok((404, None, None));
        }
        let data: Value = serde_json::from_slice(&fs::read(path)?)?;
        if let Some(after) = data["test_busy"].as_u64()
            && self.beatport.lab_busy.lock().insert(leaf)
        {
            return Ok((429, None, Some(after)));
        }
        if data["test_offline"] == true {
            return Err(Offline.into());
        }
        let status = data["test_status"].as_u64().map_or(200, |s| s as u32);
        Ok((status, Some(data), None))
    }
    /// Status, parsed body (only for 200) and a 429's Retry-After.
    pub(super) fn bp_fetch(
        &self,
        path: &str,
        epoch: u64,
    ) -> Result<(u32, Option<Value>, Option<u64>)> {
        ensure!(
            path.starts_with("/catalog/") || path.starts_with("/my/playlists/"),
            "Unknown Beatport request"
        );
        let target = Url::parse(&format!("https://api.beatport.com/v4{path}"))?;
        for retry in [false, true] {
            let token = self.bp_access(epoch, retry).map_err(offline)?;
            if self.bp_lab() {
                return self.bp_fixture(&target);
            }
            ensure!(self.bp_available(), "This profile is offline.");
            let (status, body, after) =
                crate::https::paced_get(&target, Some(&token), 8 * 1024 * 1024).map_err(offline)?;
            ensure!(
                self.bp_epoch() == epoch,
                "The Beatport account changed. Try again."
            );
            if status == 401 {
                if !retry {
                    continue;
                }
                self.bp_rejected(epoch, &token)?;
            }
            let data = if status == 200 {
                Some(
                    serde_json::from_slice(&body)
                        .context("Beatport returned an unreadable response.")?,
                )
            } else {
                None
            };
            return Ok((status, data, after));
        }
        bail!("Beatport sign-in expired.")
    }
    pub(super) fn bp_get(&self, path: &str, epoch: u64) -> Result<Value> {
        let (status, data, after) = self.bp_fetch(path, epoch)?;
        if status == 429 {
            return Err(Busy(after).into());
        }
        api_status(status)?;
        data.context("Beatport returned an unreadable response.")
    }
    pub(super) fn bp_info(&self, provider: &str, epoch: u64) -> Result<TrackInfo> {
        let id = number_id(provider).context("Choose a Beatport track")?;
        let data = self.bp_get(&format!("/catalog/tracks/{id}/"), epoch)?;
        let t = track(&data)?;
        ensure!(
            t.id == id,
            "Beatport returned another ID. Refresh the library before continuing."
        );
        Ok(t)
    }
    fn bp_base(kind: &str, id: &str) -> Result<String> {
        let base = match kind {
            "playlist" => "my/playlists",
            // A public playlist from a pasted link, not one of the account's.
            "curated" => "catalog/playlists",
            "chart" => "catalog/charts",
            "release" => "catalog/releases",
            _ => bail!("Choose a Beatport playlist, release or chart"),
        };
        ensure!(number_id(id).is_some(), "Invalid Beatport playlist ID");
        Ok(format!("/{base}/{id}/tracks/"))
    }
    pub(super) fn browse_beatport(&self, op: &str, v: &Value) -> Result<Value> {
        let epoch = self.bp_epoch();
        let page = v["page"].as_u64().unwrap_or(1) as usize;
        ensure!((1..=1000).contains(&page), "Choose a valid page");
        let step = Step::Page(page);
        let result = match op {
            "track" => json!(self.bp_info(track_id(v)?, epoch)?),
            "playlists" => read_page(&self.bp_get(&step.path("/my/playlists/"), epoch)?, true)?,
            "search" => {
                let q = v["q"].as_str().unwrap_or("").trim();
                ensure!(
                    (1..=240).contains(&q.len()),
                    "Search for an artist or track title."
                );
                let encoded =
                    url::form_urlencoded::byte_serialize(q.as_bytes()).collect::<String>();
                read_page(
                    &self.bp_get(
                        &format!(
                            "/catalog/search/?q={encoded}&type=tracks&page={page}&per_page={PAGE}"
                        ),
                        epoch,
                    )?,
                    false,
                )?
            }
            "tracks" => {
                let kind = v["kind"].as_str().unwrap_or("playlist");
                let path = step.path(&Self::bp_base(kind, track_id(v)?)?);
                match self.bp_get(&path, epoch) {
                    Ok(data) => read_page(&data, false)?,
                    Err(e) if kind == "curated" && !e.is::<Busy>() => bail!(
                        "Beatport doesn’t share this playlist with apps. If it’s one of yours, find it under Playlists."
                    ),
                    Err(e) => return Err(e),
                }
            }
            _ => bail!("Unknown Beatport view."),
        };
        ensure!(epoch == self.bp_epoch(), "The Beatport account changed.");
        Ok(result)
    }
    /// Read a playlist, release or chart once and keep it as a saved list.
    pub(super) fn bp_list(
        &self,
        get: &mut Get,
        kind: &str,
        id: &str,
        name: String,
        version: Option<String>,
    ) -> Result<(SavedList, usize)> {
        ensure!(
            !name.trim().is_empty()
                && name.chars().count() <= 160
                && !name.chars().any(char::is_control),
            "Choose a playlist name."
        );
        let read = read_tracks(get, &Self::bp_base(kind, id)?)?;
        let listed = read
            .listed
            .unwrap_or((read.items.len() + read.skipped) as u64);
        Ok((
            SavedList {
                key: format!("bp-{kind}-{id}"),
                name,
                items: read.items,
                listed: Some(listed.min(u32::MAX as u64) as u32),
                cached: None,
                version,
            },
            read.skipped,
        ))
    }
}

#[cfg(test)]
mod tests;
