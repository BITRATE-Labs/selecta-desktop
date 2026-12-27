//! Only playlist metadata crosses this boundary. Links, OAuth tokens and
//! pagination URLs are never saved in the catalog.
use super::*;
use url::Url;

const API: &str = "https://api.soundcloud.com";
const SET: &str = "soundcloud:playlists:";
const TRACK: &str = "soundcloud:tracks:";
const INVALID: &str = "SoundCloud returned incomplete playlist details. Try again.";

fn number(id: &str) -> Result<&str> {
    ensure!(
        !id.is_empty()
            && !id.starts_with('0')
            && id.len() <= 19
            && id.bytes().all(|b| b.is_ascii_digit()),
        INVALID
    );
    Ok(id)
}
fn identity<'a>(item: &'a Value, prefix: &str) -> Result<&'a str> {
    number(
        item["urn"]
            .as_str()
            .and_then(|s| s.strip_prefix(prefix))
            .context(INVALID)?,
    )
}

fn set_link(input: &str) -> Result<String> {
    let hint = "Paste a public playlist link like https://soundcloud.com/artist/sets/name";
    let url = Url::parse(input.trim()).context(hint)?;
    let path = url.path().trim_end_matches('/');
    let parts: Vec<_> = path.split('/').collect();
    ensure!(
        url.scheme() == "https"
            && matches!(
                url.host_str(),
                Some("soundcloud.com" | "www.soundcloud.com" | "m.soundcloud.com")
            )
            && url.username().is_empty()
            && url.password().is_none()
            && url.port().is_none()
            && parts.len() == 4
            && parts[2] == "sets"
            && [parts[1], parts[3]].iter().all(|s| !s.is_empty()
                && s.len() <= 256
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))),
        hint
    );
    Ok(format!("https://soundcloud.com{path}"))
}

fn fetch(url: &Url, token: &str) -> Result<Value> {
    ensure!(
        url.origin().ascii_serialization() == API
            && url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none(),
        INVALID
    );
    let (status, data) = crate::https::bytes(url, None, Some(token), 8 * 1024 * 1024)?;
    match status {
        200 => Ok(serde_json::from_slice(&data).context(INVALID)?),
        301 | 302 | 303 | 307 | 308 if url.path() == "/resolve" => {
            let location = url.join(std::str::from_utf8(&data)?)?;
            ensure!(location.origin().ascii_serialization() == API, INVALID);
            let path = location.path().replace("%3A", ":").replace("%3a", ":");
            let key = path
                .strip_prefix("/playlists/")
                .context("Choose a SoundCloud playlist")?;
            let id = number(key.strip_prefix(SET).unwrap_or(key))?;
            Ok(json!({"urn":format!("{SET}{id}")}))
        }
        401 => bail!("Sign in to SoundCloud again to browse playlists."),
        403 | 404 => bail!("This SoundCloud playlist is unavailable to your account."),
        429 => bail!("SoundCloud is busy. Try again in a few minutes."),
        _ => bail!("SoundCloud couldn’t load playlists. Try again."),
    }
}

fn pages(
    mut url: Url,
    mut get: impl FnMut(&Url) -> Result<Value>,
    mut visit: impl FnMut(&Value) -> Result<()>,
) -> Result<()> {
    let path = url.path().to_owned();
    let mut seen = BTreeSet::new();
    for _ in 0..40 {
        ensure!(seen.insert(url.clone()), INVALID);
        let page = get(&url)?;
        for item in page["collection"].as_array().context(INVALID)? {
            visit(item)?;
        }
        if page["next_href"].is_null() {
            return Ok(());
        }
        let next = page["next_href"].as_str().context(INVALID)?;
        ensure!(next.len() <= 4096, INVALID);
        url = Url::parse(next).context(INVALID)?;
        ensure!(
            url.origin().ascii_serialization() == API
                && url.path().replace("%3A", ":").replace("%3a", ":") == path,
            INVALID
        );
    }
    bail!("Too many SoundCloud pages. Try a smaller playlist.")
}

fn read_set(
    id: &str,
    name: &str,
    count: u64,
    get: impl FnMut(&Url) -> Result<Value>,
) -> Result<(Review, Vec<Value>)> {
    let url = Url::parse(&format!(
        "{API}/playlists/{SET}{}/tracks?linked_partitioning=true&access=playable,preview,blocked",
        number(id)?
    ))?;
    let mut labels = Labels::new();
    let mut ids = Vec::new();
    let mut tracks = Vec::new();
    pages(url, get, |row| {
        let key = format!("ref:soundcloud:{}", identity(row, TRACK)?);
        let title = row["title"].as_str().unwrap_or_default();
        let artist = row["publisher_metadata"]["artist"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| row["user"]["username"].as_str())
            .unwrap_or_default();
        let label = labels.entry(key.clone()).or_insert_with(|| {
            HashMap::from([
                ("title".into(), title.chars().take(256).collect()),
                ("artist".into(), artist.chars().take(256).collect()),
            ])
        });
        let access = row["access"]
            .as_str()
            .filter(|v| matches!(*v, "playable" | "preview" | "blocked"));
        tracks.push(json!({"title":label["title"], "artist":label["artist"], "access":access}));
        ids.push(key);
        Ok(())
    })?;
    ensure!(
        ids.len() as u64 == count,
        "SoundCloud returned {} of {count} tracks. Refresh before importing.",
        ids.len()
    );
    Ok((
        Review {
            package: None,
            ticket: format!("{:032x}", rand::random::<u128>()),
            lists: vec![List {
                key: String::new(),
                name: name.into(),
                folder: vec![],
                ids,
                ..Default::default()
            }],
            labels,
        },
        tracks,
    ))
}

impl Desk {
    pub(in crate::desk) fn soundcloud_lists(&self, v: &Value) -> Result<Value> {
        ensure!(
            self.qa.is_empty(),
            "Connect to SoundCloud outside the test session"
        );
        self.mode.lock().session()?;
        let token = crate::soundcloud::token()?;
        let get = |url: &Url| fetch(url, &token);
        let id = if let Some(link) = v["link"].as_str() {
            let mut url = Url::parse(&format!("{API}/resolve"))?;
            url.query_pairs_mut().append_pair("url", &set_link(link)?);
            identity(&get(&url)?, SET)?.to_owned()
        } else if let Some(id) = v["id"].as_str() {
            number(id)?.to_owned()
        } else {
            let mut lists = vec![];
            let url = Url::parse(&format!(
                "{API}/me/playlists?linked_partitioning=true&show_tracks=false&limit=200"
            ))?;
            pages(url, get, |row| {
                lists.push(json!({"id":identity(row,SET)?,"name":row["title"].as_str().context(INVALID)?,"count":row["track_count"].as_u64()}));
                Ok(())
            })?;
            return Ok(Value::Array(lists));
        };
        let info = get(&Url::parse(&format!(
            "{API}/playlists/{SET}{id}?show_tracks=false&access=playable,preview,blocked"
        ))?)?;
        ensure!(identity(&info, SET)? == id, INVALID);
        let (review, tracks) = read_set(
            &id,
            info["title"].as_str().context(INVALID)?,
            info["track_count"].as_u64().context(INVALID)?,
            get,
        )?;
        self.mode.lock().session()?;
        let mut result = self.stage_review(review);
        result["tracks"] = Value::Array(tracks);
        Ok(result)
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn soundcloud_preserves_order_and_duplicates_across_pages() -> Result<()> {
        let mut pages = [
            json!({"collection":[{"urn":"soundcloud:tracks:3","title":"Third","user":{"username":"Deck"}},{"urn":"soundcloud:tracks:2","title":"Second","access":"blocked"}],"next_href":"https://api.soundcloud.com/playlists/soundcloud%3Aplaylists%3A8/tracks?cursor=two"}),
            json!({"collection":[{"urn":"soundcloud:tracks:3","title":"Third"}]})
        ].into_iter();
        let (review, tracks) = read_set("8", "Set", 3, |url| {
            assert_eq!(url.host_str(), Some("api.soundcloud.com"));
            Ok(pages.next().unwrap())
        })?;
        assert_eq!(
            review.lists[0].ids,
            ["ref:soundcloud:3", "ref:soundcloud:2", "ref:soundcloud:3"]
        );
        assert_eq!(review.labels["ref:soundcloud:3"]["artist"], "Deck");
        assert_eq!(tracks[1]["access"], "blocked");
        assert_eq!(tracks[2]["title"], "Third");
        assert!(!review.labels["ref:soundcloud:2"].contains_key("access"));
        Ok(())
    }

    #[test]
    fn soundcloud_rejects_incomplete_and_untrusted_metadata() {
        for page in [
            json!({"collection":[]}),
            json!({"collection":[{"urn":"soundcloud:users:5"}]}),
            json!({"collection":[{"urn":"soundcloud:tracks:2"}],"next_href":"https://elsewhere.invalid/me/playlists"}),
            json!({"collection":[{"urn":"soundcloud:tracks:2"}],"next_href":"https://api.soundcloud.com/me"}),
        ] {
            let mut once = Some(page);
            assert!(read_set("8", "Set", 1, |_| Ok(once.take().unwrap())).is_err());
        }
        assert!(set_link("https://soundcloud.com.evil.test/a/sets/b").is_err());
        assert!(set_link("https://soundcloud.com/a/song").is_err());
        assert_eq!(
            set_link("https://soundcloud.com/a/sets/b?utm_campaign=abc").unwrap(),
            "https://soundcloud.com/a/sets/b"
        );
    }
}
