pub(super) mod sets;
use super::*;
use crate::art::data_url;
use selecta_room::stage::Profile;
use std::collections::BTreeMap;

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
pub(super) fn picture(mode: &Mode, slug: &str, key: &str) -> Result<String> {
    let who = Profile {
        slug: slug.to_string(),
        id: key.to_string(),
    };
    ensure!(who.valid(), "Invalid VRDex selection");
    let person = get(mode, "person", slug)?;
    if person["id"] != who.id {
        return Ok(String::new());
    }
    let Some(url) = person["avatarImageUrl"]
        .as_str()
        .and_then(|source| picture_url(source, &who))
    else {
        return Ok(String::new());
    };
    let data = match mode {
        Mode::Online => {
            let (code, data) = crate::https::bytes(&url, None, None, 2_000_000)?;
            ensure!(code == 200, "Picture unavailable");
            data
        }
        Mode::Lab(folder) => fs::read(folder.join("icon.png"))?,
        Mode::Offline => return Ok(String::new()),
    };
    Ok(data_url(&data).unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;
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
        assert!(get(&Mode::Offline, "event", "practice-lagoon").is_err());
    }
}
