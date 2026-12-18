//! The task decides what endpoint to use. Never follow a continuation URL,
//! send a bearer to storage, or expose signed locations to the WebView.
use super::*;
use beatport::{SavedList, TrackInfo};
use url::Url;

const PAGE: usize = 50;
const LIMIT: usize = 5000;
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
fn track(raw: &Value) -> Result<TrackInfo> {
    let r = raw.get("track").unwrap_or(raw);
    let mut name = text(&r["name"], 200);
    let mix = text(&r["mix_name"], 100);
    ensure!(
        !name.is_empty(),
        "This playlist has an unavailable entry. Your previous copy is unchanged."
    );
    if !mix.is_empty() && !name.ends_with(&format!("({mix})")) {
        name.push_str(&format!(" ({mix})"));
    }
    let artists = r["artists"].as_array().map_or_else(String::new, |a| {
        a.iter()
            .take(24)
            .map(|s| text(&s["name"], 100))
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(", ")
    });
    let k = &r["key"];
    let key = match (k["camelot_number"].as_u64(), k["camelot_letter"].as_str()) {
        (Some(n @ 1..=12), Some(letter @ ("A" | "B"))) => format!("{n}{letter}"),
        _ => text(&k["name"], 30),
    };
    let bpm = r["bpm"]
        .as_f64()
        .filter(|v| (30.0..=360.0).contains(v))
        .unwrap_or(0.);
    let seconds = r["length_ms"]
        .as_f64()
        .filter(|v| (1.0..=5_400_000.).contains(v))
        .unwrap_or_default()
        / 1000.;
    Ok(TrackInfo {
        id: id(&r["id"])?,
        title: name,
        artist: artists,
        label: text(&r["release"]["label"]["name"], 120),
        key,
        bpm,
        seconds,
        isrc: text(&r["isrc"], 32),
    })
}
fn list_info(raw: &Value) -> Result<Value> {
    let v = raw.get("playlist").unwrap_or(raw);
    let name = text(&v["name"], 160);
    ensure!(!name.is_empty(), "Beatport did not return a playlist name.");
    Ok(
        json!({"id":id(&v["id"])?,"name":name,"count":v["track_count"].as_u64(),"updated":text(&v["updated_date"],42)}),
    )
}
fn page_data(data: &Value) -> Result<(&Vec<Value>, bool, Option<u64>)> {
    let data = data.get("tracks").unwrap_or(data);
    let rows = data
        .as_array()
        .or_else(|| data["results"].as_array())
        .context("Beatport returned an unknown page format.")?;
    ensure!(
        rows.len() <= 500,
        "Beatport returned too many entries in one page."
    );
    let more = data["next"].as_str().is_some_and(|s| !s.is_empty());
    ensure!(
        !rows.is_empty() || !more,
        "Beatport returned an incomplete playlist."
    );
    Ok((rows, more, data["count"].as_u64()))
}
fn read_page(data: &Value, lists: bool) -> Result<Value> {
    let (rows, more, total) = page_data(data)?;
    let values = if lists {
        rows.iter().map(list_info).collect::<Result<Vec<_>>>()?
    } else {
        rows.iter()
            .map(|t| Ok(json!(track(t)?)))
            .collect::<Result<Vec<_>>>()?
    };
    Ok(json!({"rows":values,"more":more,"total":total}))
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
        429 => bail!("Beatport is busy. Wait before trying again."),
        _ => bail!("Beatport couldn’t complete that request ({status})."),
    }
}
impl Desk {
    pub(super) fn bp_get(&self, path: &str, epoch: u64) -> Result<Value> {
        ensure!(
            path.starts_with("/catalog/") || path.starts_with("/my/playlists/"),
            "Unknown Beatport request"
        );
        let target = Url::parse(&format!("https://api.beatport.com/v4{path}"))?;
        for retry in [false, true] {
            let token = self.bp_access(epoch, retry)?;
            if self.bp_lab() {
                let base = self.root.join("Fixtures/Beatport");
                let leaf = match target
                    .path()
                    .trim_matches('/')
                    .split('/')
                    .collect::<Vec<_>>()
                    .as_slice()
                {
                    ["v4", "my", "playlists"] => "playlists.json".into(),
                    ["v4", "catalog", "search"] => "search.json".into(),
                    ["v4", "my", "playlists", p, "tracks"] => format!("playlist-{p}.json"),
                    ["v4", "catalog", kind, p, "tracks"] => format!("{kind}-{p}.json"),
                    ["v4", "catalog", "tracks", p] => format!("track-{p}.json"),
                    ["v4", "catalog", "tracks", p, "download"] => format!("download-{p}.json"),
                    _ => bail!("Unknown offline Beatport check"),
                };
                let data: Value = serde_json::from_slice(
                    &fs::read(base.join(leaf)).context("Missing Beatport test page")?,
                )?;
                if let Some(status) = data["test_status"].as_u64() {
                    api_status(status as u32)?;
                }
                return Ok(data);
            }
            ensure!(self.bp_available(), "This profile is offline.");
            let (status, body) = crate::https::bytes(&target, None, Some(&token), 8 * 1024 * 1024)?;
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
            api_status(status)?;
            return serde_json::from_slice(&body)
                .context("Beatport returned an unreadable response.");
        }
        bail!("Beatport sign-in expired.")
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
    fn bp_group(&self, kind: &str, id: &str, p: usize, epoch: u64) -> Result<Value> {
        let base = match kind {
            "playlist" => "my/playlists",
            "chart" => "catalog/charts",
            "release" => "catalog/releases",
            _ => bail!("Choose a Beatport playlist, release or chart"),
        };
        ensure!(number_id(id).is_some(), "Invalid Beatport playlist ID");
        let path = format!("/{base}/{id}/tracks/?page={p}&per_page={PAGE}");
        self.bp_get(&path, epoch)
    }
    pub(super) fn browse_beatport(&self, op: &str, v: &Value) -> Result<Value> {
        let epoch = self.bp_epoch();
        let page = v["page"].as_u64().unwrap_or(1) as usize;
        ensure!((1..=1000).contains(&page), "Choose a valid page");
        let result = match op {
            "track" => json!(self.bp_info(track_id(v)?, epoch)?),
            "playlists" => read_page(
                &self.bp_get(
                    &format!("/my/playlists/?page={page}&per_page={PAGE}"),
                    epoch,
                )?,
                true,
            )?,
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
            "tracks" => read_page(
                &self.bp_group(
                    v["kind"].as_str().unwrap_or("playlist"),
                    track_id(v)?,
                    page,
                    epoch,
                )?,
                false,
            )?,
            _ => bail!("Unknown Beatport view."),
        };
        ensure!(epoch == self.bp_epoch(), "The Beatport account changed.");
        Ok(result)
    }
    pub(super) fn bp_list(
        &self,
        kind: &str,
        id: &str,
        name: String,
        epoch: u64,
    ) -> Result<SavedList> {
        ensure!(
            !name.trim().is_empty()
                && name.chars().count() <= 160
                && !name.chars().any(char::is_control),
            "Choose a playlist name."
        );
        let mut result = SavedList {
            key: format!("bp-{kind}-{id}"),
            name,
            items: vec![],
            listed: None,
            cached: None,
        };
        let mut total = None;
        let mut previous = None;
        for p in 1..=LIMIT / PAGE {
            let data = self.bp_group(kind, id, p, epoch)?;
            let (items, more, count) = page_data(&data)?;
            if p == 1 {
                total = count;
            }
            ensure!(
                count == total && count.is_none_or(|n| n <= LIMIT as u64),
                "Playlist changed or exceeds 5,000 tracks. Open it again."
            );
            for row in items {
                if let Some(pos) = row["position"].as_u64() {
                    ensure!(
                        previous.is_none_or(|n: u64| n.checked_add(1) == Some(pos)),
                        "Playlist order changed. Refresh and try again."
                    );
                    previous = Some(pos);
                }
                result.items.push(track(row)?);
            }
            ensure!(
                result.items.len() <= LIMIT,
                "This playlist exceeds 5,000 tracks."
            );
            if !more {
                ensure!(
                    total.is_none_or(|n| result.items.len() as u64 == n),
                    "The playlist changed. The previous copy is unchanged."
                );
                ensure!(
                    !result.items.is_empty(),
                    "There are no tracks in this playlist."
                );
                return Ok(result);
            }
        }
        bail!("Couldn’t read the whole playlist. Try a smaller list.")
    }
}

#[cfg(test)]
mod tests;
