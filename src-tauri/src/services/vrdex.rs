pub(super) mod sets;
use super::*;
use crate::art::data_url;
use base64::{Engine, engine::general_purpose::STANDARD};
use parking_lot::Mutex;
use std::{
    collections::{BTreeMap, HashMap},
    sync::Arc,
    time::{Duration, Instant},
};

fn valid_slug(s: &str) -> bool {
    (3..=64).contains(&s.len())
        && s.split('-').all(|p| {
            !p.is_empty()
                && p.bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        })
}
fn picture_url(source: &str, who: &Profile) -> Option<Url> {
    if source.len() > 1024 || source.chars().any(|c| c.is_control() || c == '\\') || !who.valid() {
        return None;
    }
    let suffix = source.strip_prefix("https://vrdex.net").unwrap_or(source);
    if !suffix.starts_with('/') || suffix.starts_with("//") {
        return None;
    }
    let url = Url::parse(&format!("https://vrdex.net{suffix}")).ok()?;
    if url.fragment().is_some() || url.host_str() != Some("vrdex.net") {
        return None;
    }
    if let Some(asset) = url
        .path()
        .strip_prefix(&format!("/api/v0/profiles/{}/assets/", who.slug))
        .and_then(|s| s.strip_suffix("/file"))
    {
        return (id(asset) && url.query().is_none()).then_some(url);
    }
    let user = url
        .path()
        .strip_prefix("/api/profile-link-artwork/vrchat_user%3Ausr_")?;
    if user.len() != 36
        || !user.bytes().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
    {
        return None;
    }
    let fields = url.query_pairs().collect::<BTreeMap<_, _>>();
    if fields.len() != 4
        || url.query_pairs().count() != 4
        || fields.get("v")?.parse::<u64>().is_err()
        || fields.get("profile")?.as_ref() != who.id
        || fields.get("size")? != "512"
        || !matches!(
            fields.get("surface")?.as_ref(),
            "profile_page" | "discovery"
        )
    {
        return None;
    }
    Some(url)
}

pub(super) fn get(mode: &Mode, kind: &str, slug: &str) -> Result<Value> {
    ensure!(valid_slug(slug), "Use a VRDex name or link");
    let path = match kind {
        "person" => "people",
        "event" => "events",
        _ => bail!("Choose a profile or event"),
    };
    let result = match mode {
        Mode::Offline => bail!("Test profiles stay offline"),
        Mode::Lab(folder) => {
            let file = match kind {
                "person" => "person.json",
                "event" => "event.json",
                _ => unreachable!(),
            };
            fixture(folder, file)?
        }
        Mode::Online => {
            let url = Url::parse(&format!("https://vrdex.net/api/v0/{path}/{slug}"))?;
            let (status, data) = crate::https::bytes(&url, None, None, 2_000_000)?;
            ensure!(
                status != 429 && status < 500,
                "VRDex is busy. Try again shortly."
            );
            ensure!(
                status == 200,
                "No public {kind} is available at that address"
            );
            serde_json::from_slice(&data).context("VRDex returned incomplete data")?
        }
    };
    ensure!(
        result["slug"] == slug && result["id"].as_str().is_some_and(id),
        "The public {kind} has changed. Choose it again."
    );
    if kind == "person" {
        ensure!(
            result["profileType"] == "person",
            "Choose a public DJ profile"
        )
    }
    Ok(result)
}
pub(super) fn picture(mode: &Mode, who: &Profile) -> Result<String> {
    let data = public_image(mode, who, &["/avatarImageUrl"])?;
    Ok(data_url(&data).unwrap_or_default())
}
/// The first picture this public profile has at `places`. Empty without one.
fn public_image(mode: &Mode, who: &Profile, places: &[&str]) -> Result<Vec<u8>> {
    let person = get(mode, "person", &who.slug)?;
    if person["id"] != who.id {
        return Ok(vec![]);
    }
    let Some(url) = places
        .iter()
        .find_map(|at| picture_url(person.pointer(at)?.as_str()?, who))
    else {
        return Ok(vec![]);
    };
    Ok(match mode {
        Mode::Online => {
            let (code, data) = crate::https::bytes(&url, None, None, 2_000_000)?;
            ensure!(code == 200, "Picture unavailable");
            data
        }
        Mode::Lab(folder) => fs::read(folder.join("icon.png"))?,
        Mode::Offline => vec![],
    })
}

#[derive(Clone)]
pub(crate) struct Picture {
    pub mime: &'static str,
    pub bytes: Arc<Vec<u8>>,
}
impl Picture {
    /// VRDex keeps a vector logo as it was uploaded. Pages only ever show it
    /// as an image, where it can't run or load anything.
    fn read(bytes: Vec<u8>) -> Option<Self> {
        let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            "image/png"
        } else if bytes.starts_with(b"\xff\xd8\xff") {
            "image/jpeg"
        } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
            "image/webp"
        } else if std::str::from_utf8(&bytes).is_ok_and(|s| {
            let s = s.trim_start_matches('\u{feff}').trim_start();
            s.starts_with('<') && s.contains("<svg")
        }) {
            "image/svg+xml"
        } else {
            return None;
        };
        let bytes = Arc::new(bytes);
        Some(Self { mime, bytes })
    }
    pub fn data_url(&self) -> String {
        format!(
            "data:{};base64,{}",
            self.mime,
            STANDARD.encode(&*self.bytes)
        )
    }
}

/// When it was asked, and what came.
type Kept = Arc<Mutex<Option<(Instant, Option<Picture>)>>>;
#[derive(Default)]
pub(super) struct Logos(Mutex<HashMap<String, Kept>>);
impl Logos {
    pub fn get(&self, mode: &Mode, who: &Profile) -> Option<Picture> {
        let kept = {
            let mut all = self.0.lock();
            if all.len() >= 64 {
                all.clear();
            }
            let key = format!("{}/{}", who.slug, who.id);
            all.entry(key).or_default().clone()
        };
        // Several pages can want the same one. The others wait for the first.
        let mut kept = kept.lock();
        if let Some((at, picture)) = &*kept
            && (picture.is_some() || at.elapsed() < Duration::from_secs(60))
        {
            return picture.clone();
        }
        let places = [
            "/mediaKit/primaryLogo/imageUrl",
            "/mediaKit/profileImage/imageUrl",
            "/avatarImageUrl",
        ];
        let picture = public_image(mode, who, &places)
            .ok()
            .and_then(Picture::read);
        *kept = Some((Instant::now(), picture.clone()));
        picture
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_logo_is_read_once_and_a_missing_one_is_not_asked_for_again() {
        let dir = tempfile::tempdir().unwrap();
        let person = json!({"id":"p-1","slug":"oxide-cloud","profileType":"person",
            "avatarImageUrl":"/api/v0/profiles/oxide-cloud/assets/face/file",
            "mediaKit":{"primaryLogo":{"imageUrl":"/api/v0/profiles/oxide-cloud/assets/logo/file"}}});
        let write = |name: &str, body: &[u8]| fs::write(dir.path().join(name), body).unwrap();
        write("person.json", person.to_string().as_bytes());
        write("icon.png", b"\x89PNG\r\n\x1a\nlogo");
        let mode = Mode::Lab(dir.path().into());
        let dj = |id: &str| Profile {
            slug: "oxide-cloud".into(),
            id: id.into(),
        };
        let logos = Logos::default();
        assert_eq!(logos.get(&mode, &dj("p-1")).unwrap().mime, "image/png");
        // The address now belongs to someone else.
        assert!(logos.get(&mode, &dj("p-2")).is_none());
        fs::remove_file(dir.path().join("icon.png")).unwrap();
        assert!(logos.get(&mode, &dj("p-1")).is_some());
        assert!(Logos::default().get(&mode, &dj("p-1")).is_none());
        assert!(Logos::default().get(&Mode::Offline, &dj("p-1")).is_none());
    }
    #[test]
    fn pictures_are_fixed_to_the_public_owner_and_supported_origins() {
        let dj = Profile {
            slug: "oxide-cloud".into(),
            id: "p-1".into(),
        };
        let asset = "/api/v0/profiles/oxide-cloud/assets/demo-22/file";
        let link = "/api/profile-link-artwork/vrchat_user%3Ausr_00000000-0000-0000-0000-000000000001?v=1&profile=p-1&size=512&surface=profile_page";
        for raw in [asset, link] {
            assert!(picture_url(raw, &dj).is_some());
            assert!(picture_url(&format!("https://vrdex.net{raw}"), &dj).is_some());
            assert!(picture_url(&format!("https://example.invalid{raw}"), &dj).is_none());
        }
        assert!(picture_url(&asset.replace("oxide-cloud", "other"), &dj).is_none());
        assert!(picture_url(&link.replace("p-1", "p-2"), &dj).is_none());
        assert!(picture_url(&format!("{link}&profile=p-1"), &dj).is_none());
        assert!(picture_url("file:///photo.png", &dj).is_none());
        assert!(data_url(b"<svg/>").is_none());
        for (bytes, mime) in [
            (&b"\x89PNG\r\n\x1a\n1"[..], Some("image/png")),
            (b"RIFF0000WEBP", Some("image/webp")),
            (b"<?xml version=\"1.0\"?><svg/>", Some("image/svg+xml")),
            (b"<!doctype html><p>", None),
            (b"", None),
        ] {
            assert_eq!(Picture::read(bytes.to_vec()).map(|p| p.mime), mime);
        }
        assert!(get(&Mode::Offline, "event", "practice-lagoon").is_err());
    }
}
