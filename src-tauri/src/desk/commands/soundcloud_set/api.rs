//! Read only the authenticated user's uploads. Never hand the renderer a
//! pagination URL, a private share link or a URL for the audio.
use super::*;
use std::collections::HashSet;
use url::Url;

const ORIGIN: &str = "https://api.soundcloud.com";
const BAD_RESPONSE: &str = "SoundCloud returned incomplete upload details. Refresh your uploads.";
const UNKNOWN_UPLOAD: &str =
    "SoundCloud didn’t confirm the upload. Check your uploads before trying again.";

#[derive(Serialize)]
pub(super) struct Account {
    pub urn: String,
    pub name: String,
}

#[derive(Serialize)]
pub(super) struct Track {
    pub urn: String,
    pub title: String,
    pub sharing: Option<String>,
    pub duration: Option<u64>,
    pub created: Option<String>,
    #[serde(skip)]
    pub page: Option<Url>,
}

/// Keep just the canonical artist/track address. Private sharing tokens
/// must never reach a browser, the link file, or the renderer.
fn page(value: &Value) -> Option<Url> {
    let url = Url::parse(value["permalink_url"].as_str()?).ok()?;
    if url.origin().ascii_serialization() != "https://soundcloud.com"
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let mut parts = url.path_segments()?;
    let slugs = [parts.next()?, parts.next()?];
    if !slugs.iter().all(|s| {
        (1..=256).contains(&s.len())
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    }) {
        return None;
    }
    Url::parse(&format!("https://soundcloud.com/{}", slugs.join("/"))).ok()
}

fn urn(value: &Value, prefix: &str) -> Result<String> {
    let key = value["urn"].as_str().context(BAD_RESPONSE)?;
    let id = key.strip_prefix(prefix).context(BAD_RESPONSE)?;
    ensure!(
        (1..=20).contains(&id.len())
            && !id.starts_with('0')
            && id.bytes().all(|b| b.is_ascii_digit()),
        BAD_RESPONSE
    );
    Ok(key.to_owned())
}

fn label(value: &Value) -> Result<String> {
    let text = value.as_str().context(BAD_RESPONSE)?.trim();
    ensure!(!text.is_empty(), BAD_RESPONSE);
    Ok(text.chars().take(256).collect())
}

impl Account {
    fn parse(data: &Value) -> Result<Self> {
        Ok(Self {
            urn: urn(data, "soundcloud:users:")?,
            name: label(&data["username"])?,
        })
    }

    pub fn read(token: &str) -> Result<Self> {
        let url = Url::parse(&format!("{ORIGIN}/me"))?;
        Self::parse(&get(&url, token)?)
    }

    pub fn check(&self, expected: &Value) -> Result<()> {
        ensure!(
            expected.as_str() == Some(&self.urn),
            "The SoundCloud account changed. Refresh your uploads first."
        );
        Ok(())
    }
}

impl Track {
    fn parse(data: &Value, owner: &Account) -> Result<Self> {
        if !data["user"]["urn"].is_null() {
            ensure!(data["user"]["urn"] == owner.urn, BAD_RESPONSE);
        }
        Ok(Self {
            urn: urn(data, "soundcloud:tracks:")?,
            title: label(&data["title"])?,
            sharing: data["sharing"]
                .as_str()
                .filter(|s| matches!(*s, "public" | "private"))
                .map(str::to_owned),
            duration: data["duration"].as_u64(),
            page: page(data),
            created: data["created_at"]
                .as_str()
                .and_then(|s| s.get(..10))
                .filter(|s| {
                    s.bytes()
                        .all(|b| b.is_ascii_digit() || matches!(b, b'/' | b'-'))
                })
                .map(str::to_owned),
        })
    }
}

fn response(status: u32, body: &[u8], uploading: bool) -> Result<Value> {
    match (status, uploading) {
        (201, true) | (200, false) => serde_json::from_slice(body).map_err(|_| {
            anyhow!(if uploading {
                UNKNOWN_UPLOAD
            } else {
                BAD_RESPONSE
            })
        }),
        (401, _) => bail!("SoundCloud sign-in expired. Connect again."),
        (403, _) => bail!("SoundCloud denied access. Check the permissions for this account."),
        (429, true) => {
            bail!("SoundCloud’s upload limit was reached. Check your allowance and try later.")
        }
        (429, false) => {
            bail!("SoundCloud is limiting requests. Wait a few minutes before refreshing.")
        }
        (413, true) => bail!("SoundCloud rejected the size of this set. Shorten the saved range."),
        (400 | 422, true) => {
            bail!("SoundCloud rejected this set. Check the title, audio and remaining upload time.")
        }
        (_, true) => bail!(UNKNOWN_UPLOAD),
        (_, false) => bail!("SoundCloud couldn’t load your uploads. Try refreshing."),
    }
}

fn get(url: &Url, token: &str) -> Result<Value> {
    let (status, body) = crate::https::bytes(url, None, Some(token), 16 * 1024 * 1024)
        .map_err(|_| anyhow!("Couldn’t reach SoundCloud. Check your connection and try again."))?;
    response(status, &body, false)
}

/// Stop early when confirming one link. Ownership comes from /me/tracks,
/// including private uploads that cannot be looked up by a public link.
fn uploads(
    owner: &Account,
    wanted: Option<&str>,
    mut fetch: impl FnMut(&Url) -> Result<Value>,
) -> Result<Vec<Track>> {
    let mut url = Url::parse(&format!(
        "{ORIGIN}/me/tracks?linked_partitioning=true&limit=200"
    ))?;
    let mut pages = HashSet::new();
    let mut tracks = HashSet::new();
    let mut rows = Vec::new();
    let user = format!("/users/{}/tracks", owner.urn);
    let numeric = format!(
        "/users/{}/tracks",
        owner.urn.trim_start_matches("soundcloud:users:")
    );
    loop {
        let path = url.path().replace("%3A", ":").replace("%3a", ":");
        ensure!(
            url.origin().ascii_serialization() == ORIGIN
                && url.username().is_empty()
                && url.password().is_none()
                && (path == "/me/tracks" || path == user || path == numeric || path == "/tracks")
                && url.fragment().is_none()
                && pages.insert(url.clone()),
            BAD_RESPONSE
        );
        let page = fetch(&url)?;
        let items = page["collection"].as_array().context(BAD_RESPONSE)?;
        for item in items {
            // Some API cursors use the collection path without /me. Such
            // rows must explicitly name the owner before we can use them.
            if path == "/tracks" {
                ensure!(item["user"]["urn"] == owner.urn, BAD_RESPONSE);
            }
            let track = Track::parse(item, owner)?;
            if let Some(wanted) = wanted {
                if track.urn == wanted {
                    return Ok(vec![track]);
                }
            } else if tracks.insert(track.urn.clone()) {
                rows.push(track);
            }
        }
        if page["next_href"].is_null() {
            return Ok(rows);
        }
        // Bad cursors must fail visibly, never truncate the account list.
        ensure!(!items.is_empty() && pages.len() < 1000, BAD_RESPONSE);
        let next = page["next_href"].as_str().context(BAD_RESPONSE)?;
        ensure!(next.len() <= 4096, BAD_RESPONSE);
        url = Url::parse(next).map_err(|_| anyhow!(BAD_RESPONSE))?;
    }
}

pub(super) fn list(owner: &Account, token: &str) -> Result<Vec<Track>> {
    uploads(owner, None, |url| get(url, token))
}

pub(super) fn find(owner: &Account, token: &str, id: &str) -> Result<Track> {
    uploads(owner, Some(id), |url| get(url, token))?
        .pop()
        .context("This upload is no longer in your SoundCloud account. Refresh your uploads.")
}

pub(super) fn receipt(owner: &Account, status: u32, body: &[u8]) -> Result<Track> {
    let data = response(status, body, true)?;
    let track = Track::parse(&data, owner).map_err(|_| anyhow!(UNKNOWN_UPLOAD))?;
    ensure!(
        track.sharing.as_deref() == Some("private"),
        "SoundCloud accepted the upload but didn’t confirm its privacy. Check it on SoundCloud now."
    );
    Ok(track)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account() -> Account {
        Account::parse(&json!({"urn":"soundcloud:users:10","username":"Artist"})).unwrap()
    }

    fn track(i: usize) -> Value {
        json!({"urn":format!("soundcloud:tracks:{i}"),"title":format!("Set {i}"),
            "user":{"urn":"soundcloud:users:10"},"sharing":"private","duration":135000,
            "secret_uri":"drop-this","permalink_url":"drop-this","description":"drop-this"})
    }

    #[test]
    fn opening_a_link_never_exposes_the_private_share_token() {
        let data = json!({"permalink_url":"https://soundcloud.com/artist/example/s-token?secret_token=ignore"});
        assert_eq!(
            page(&data).unwrap().as_str(),
            "https://soundcloud.com/artist/example"
        );
        for url in [
            "https://soundcloud.com.invalid/artist/example",
            "https://user@soundcloud.com/a/b",
            "https://soundcloud.com/artist",
        ] {
            assert!(page(&json!({"permalink_url":url})).is_none());
        }
    }

    #[test]
    fn collection_cursors_without_me_still_require_an_exact_owner() {
        for path in [
            "/users/soundcloud%3Ausers%3A10/tracks",
            "/users/10/tracks",
            "/tracks",
        ] {
            let next = format!("https://api.soundcloud.com{path}?cursor=two");
            let mut pages = [
                json!({"collection":[track(1)],"next_href":next}),
                json!({"collection":[track(2)]}),
            ]
            .into_iter();
            let tracks = uploads(&account(), None, |_| Ok(pages.next().unwrap())).unwrap();
            assert_eq!(tracks.len(), 2);
        }
        let mut pages = [
            json!({"collection":[track(1)],"next_href":"https://api.soundcloud.com/tracks?cursor=two"}),
            json!({"collection":[{"urn":"soundcloud:tracks:3","title":"Other"}]})
        ].into_iter();
        assert!(uploads(&account(), None, |_| Ok(pages.next().unwrap())).is_err());
    }

    #[test]
    fn private_uploads_span_pages_and_keep_only_display_fields() -> Result<()> {
        let first = (1..=200).map(track).collect::<Vec<_>>();
        let pages = [
            json!({"collection":first,"next_href":"https://api.soundcloud.com/me/tracks?cursor=second"}),
            json!({"collection":[track(200),track(201)],"next_href":null}),
        ];
        let mut seen = Vec::new();
        let uploads = uploads(&account(), None, |url| {
            seen.push(url.query().unwrap().to_string());
            Ok(pages[seen.len() - 1].clone())
        })?;
        assert_eq!(
            seen,
            ["linked_partitioning=true&limit=200", "cursor=second"]
        );
        assert_eq!(uploads.len(), 201);
        assert_eq!(uploads[200].title, "Set 201");
        assert!(!serde_json::to_string(&uploads)?.contains("drop-this"));
        Ok(())
    }

    #[test]
    fn verify_private_links_only_in_the_current_accounts_uploads() -> Result<()> {
        let mut pages = [
            json!({"collection":[track(2)], "next_href":"https://api.soundcloud.com/me/tracks?cursor=next"}),
            json!({"collection":[track(3)]}),
        ].into_iter();
        let owner = account();
        let result = uploads(&owner, Some("soundcloud:tracks:3"), |_| {
            Ok(pages.next().unwrap())
        })?;
        assert_eq!(result.len(), 1);
        assert_eq!(result[0].title, "Set 3");
        assert!(owner.check(&json!("soundcloud:users:11")).is_err());
        let mut other = track(5);
        other["user"]["urn"] = json!("soundcloud:users:11");
        assert!(Track::parse(&other, &owner).is_err());
        assert!(
            uploads(&owner, Some("soundcloud:tracks:3"), |_| Ok(
                json!({"collection":[track(2)]})
            ))?
            .is_empty()
        );
        Ok(())
    }

    #[test]
    fn malformed_cursors_cannot_forward_the_grant_or_silently_skip_a_page() {
        for next in [
            "http://api.soundcloud.com/me/tracks?cursor=x",
            "https://elsewhere.invalid/me/tracks",
            "https://api.soundcloud.com/me",
            "https://api.soundcloud.com/users/11/tracks",
            "https://user@api.soundcloud.com/me/tracks",
            "https://api.soundcloud.com/me/tracks?cursor=a#fragment",
            "https://api.soundcloud.com/me/tracks?linked_partitioning=true&limit=200",
        ] {
            let mut calls = 0;
            assert!(
                uploads(&account(), None, |_| {
                    calls += 1;
                    Ok(json!({"collection":[track(2)],"next_href":next}))
                })
                .is_err()
            );
            assert_eq!(calls, 1);
        }
    }

    #[test]
    fn accepted_does_not_mean_published_and_provider_errors_are_redacted() -> Result<()> {
        let private = track(4);
        let owner = account();
        let ok = receipt(&owner, 201, &serde_json::to_vec(&private)?)?;
        assert_eq!(ok.urn, "soundcloud:tracks:4");
        let mut public = private;
        public["sharing"] = json!("public");
        assert!(receipt(&owner, 201, &serde_json::to_vec(&public)?).is_err());
        for status in [400, 401, 403, 413, 422, 429, 503, 201] {
            let error = receipt(&owner, status, b"private-details").err().unwrap();
            assert!(!format!("{error:#}").contains("private-details"));
        }
        Ok(())
    }
}
