//! The sandbox is a separate, deliberate read. No login, stored service
//! credentials or production fallback. A lab profile cannot open a browser.
use super::*;
use std::collections::BTreeSet;

const SITE: &str = "https://sandbox.vrdex.net";

fn read(mode: &Mode, path: &str, file: &str) -> Result<Value> {
    match mode {
        Mode::Offline => bail!("This test profile is offline."),
        Mode::Lab(folder) => fixture(folder, file),
        Mode::Online => {
            let url = Url::parse(&format!("{SITE}/api/v0/{path}"))?;
            let (status, bytes) = crate::https::bytes(&url, None, None, 2_000_000)?;
            ensure!(
                status != 429 && status < 500,
                "VRDex is busy. Try again in a minute."
            );
            ensure!(status == 200, "This profile or event is no longer public.");
            serde_json::from_slice(&bytes).context("VRDex returned incomplete data.")
        }
    }
}

fn display(v: &Value) -> Option<String> {
    let s = v.as_str()?.trim();
    (!s.is_empty()).then(|| {
        s.chars()
            .filter(|c| {
                !c.is_control() && !matches!(*c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            })
            .take(250)
            .collect()
    })
}

fn millis(v: &Value) -> Option<u64> {
    v.as_u64().filter(|n| *n < 8_640_000_000_000_000)
}

fn scheduled(v: &Value) -> bool {
    v["status"].is_null() || v["status"] == "scheduled"
}

// A card may have no event ID. It is a discovery aid only. Pin the
// event ID returned by the timed lineup, then verify it before opening.
fn events(data: &Value) -> Result<Vec<Value>> {
    let list = data["events"].as_array().context("No public event list.")?;
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for row in list {
        let (Some(slug), Some(title), Some(start)) = (
            row["slug"].as_str().filter(|s| valid_slug(s)),
            display(&row["title"]),
            millis(&row["startAt"]),
        ) else {
            continue;
        };
        if !scheduled(row) || row["scheduleKind"] == "date_only" || !seen.insert(slug) {
            continue;
        }
        out.push(json!({"id":row["id"].as_str().filter(|x| id(x)), "slug":slug, "title":title, "start":start, "club":display(&row["communityName"])}));
    }
    out.sort_by_key(|r| millis(&r["start"]));
    Ok(out)
}

fn credit(row: &Value, profile: &str) -> Option<Value> {
    let key = row["id"].as_str().filter(|s| id(s))?;
    let start = millis(&row["startAt"])?;
    let end = millis(&row["endAt"]).filter(|t| *t > start);
    let label = display(&row["displayLabel"])?;
    let artists = row["artists"].as_array()?;
    if artists.len() > 8 {
        return None;
    }
    let mut ids = Vec::new();
    let mut names = Vec::new();
    for entry in artists {
        names.push(display(&entry["label"])?);
        ids.push(if entry["profile"].is_null() {
            None
        } else {
            Some(entry["profile"]["id"].as_str().filter(|s| id(s))?)
        });
    }
    if !ids.contains(&Some(profile)) {
        return None;
    }
    Some(json!({"id":key, "label":label, "start":start, "end":end, "names":names, "credits":ids}))
}

fn matches_for(raw: &Value, profile: &str, now: u64) -> Result<Value> {
    let mut rows = Vec::new();
    let mut seen = BTreeSet::new();
    for row in raw["sets"].as_array().context("No public lineup.")? {
        if let Some(key) = row["id"].as_str() {
            ensure!(
                seen.insert(key),
                "The lineup has duplicate slots. Refresh the event."
            );
        }
        if let Some(item) = credit(row, profile) {
            rows.push(item)
        }
    }
    let air = &raw["onAir"];
    let current = match (
        air["setId"].as_str(),
        millis(&air["observedAt"]),
        millis(&air["expiresAt"]),
    ) {
        (Some(key), Some(at), Some(end))
            if at <= now
                && now < end
                && end - at <= 15_000
                && rows.iter().any(|r| r["id"] == key)
                && air["playbackLinks"]
                    .as_array()
                    .is_some_and(|a| !a.is_empty()) =>
        {
            Some(json!({"id":key,"expires":end}))
        }
        _ => None,
    };
    Ok(
        json!({"eventId":raw["eventId"], "title":display(&raw["title"]), "rows":rows, "current":current}),
    )
}

fn review_link(row: &Value, event: &Value, req: &Value) -> Result<Url> {
    let slug = text(req, "event")?;
    let key = text(req, "setId")?;
    let club = text(event, "communitySlug").context("This event has no public community page.")?;
    ensure!(
        valid_slug(slug)
            && valid_slug(club)
            && id(key)
            && scheduled(event)
            && event["slug"] == slug
            && event["id"] == req["eventId"]
            && row["id"] == key
            && row["credits"] == req["credits"],
        "The event or its credits changed. Choose the set again."
    );
    Ok(Url::parse(&format!(
        "{SITE}/{club}/events/{slug}#set-{key}"
    ))?)
}

pub(in crate::services) fn handle(mode: &Mode, req: &Value) -> Result<Value> {
    let op = text(req, "op")?;
    let slug = text(req, "slug")?;
    ensure!(
        valid_slug(slug) && matches!(op, "events" | "sets" | "review"),
        "Check the public DJ handle."
    );
    let person = read(mode, &format!("people/{slug}"), "person.json")?;
    let profile = text(&person, "id")?;
    ensure!(
        id(profile)
            && person["slug"] == slug
            && person["profileType"] == "person"
            && ((op == "events" && req["profileId"].is_null()) || req["profileId"] == profile),
        "This handle now points to a different profile. Check your selection."
    );
    if op == "events" {
        let list = read(mode, &format!("people/{slug}/events"), "gigs.json")?;
        return Ok(
            json!({"id":profile,"name":display(&person["displayName"]).unwrap_or_else(||slug.into()),"events":events(&list)?}),
        );
    }
    let event = text(req, "event")?;
    ensure!(
        valid_slug(event) && event != "upcoming",
        "Check the event link."
    );
    let raw = read(mode, &format!("events/{event}/sets"), "sets.json")?;
    let key = text(&raw, "eventId")?;
    ensure!(
        raw["slug"] == event
            && id(key)
            && ((op == "sets" && req["eventId"].is_null()) || req["eventId"] == key),
        "The event changed. Refresh the list."
    );
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_millis() as u64;
    let choices = matches_for(&raw, profile, now)?;
    if op == "sets" {
        return Ok(choices);
    }
    let chosen = choices["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == req["setId"])
        .context("This set no longer credits this profile. Refresh the event.")?;
    let detail = read(mode, &format!("events/{event}"), "event.json")?;
    let url = review_link(chosen, &detail, req)?;
    if matches!(mode, Mode::Online) {
        crate::https::open_in_browser(&url)?
    }
    Ok(json!(url.as_str()))
}

#[cfg(test)]
mod pair;

#[cfg(test)]
mod tests {
    use super::*;
    fn duet() -> Value {
        json!({"eventId":"night-one","slug":"first-night","title":"First night","sets":[
          {"id":"duet_2","displayLabel":"A + B","startAt":1000,"endAt":6000,"artists":[
              {"label":"A","profile":{"id":"a-1","slug":"first-dj"}},
              {"label":"B","profile":{"id":"b-1","slug":"other-dj"}},
              {"label":"Guest"}]},
          {"id":"other","displayLabel":"A","startAt":2000,"artists":[{"label":"A","profile":{"id":"a-2","slug":"impostor"}}]}
        ]})
    }
    #[test]
    fn shared_credits_require_the_same_profile_even_when_labels_match() {
        let raw = duet();
        let a = matches_for(&raw, "a-1", 1500).unwrap();
        let b = matches_for(&raw, "b-1", 1500).unwrap();
        assert_eq!(a, b);
        assert_eq!(a["rows"].as_array().unwrap().len(), 1);
        assert_eq!(a["rows"][0]["credits"], json!(["a-1", "b-1", null]));
        assert_eq!(a["rows"][0]["names"], json!(["A", "B", "Guest"]));
        assert_eq!(matches_for(&raw, "A", 1500).unwrap()["rows"], json!([]));
        assert!(a["current"].is_null());
        let mut duplicate = raw.clone();
        duplicate["sets"][1]["id"] = json!("duet_2");
        assert!(matches_for(&duplicate, "a-1", 1500).is_err());
    }
    #[test]
    fn observed_source_only_while_fresh_and_credited() {
        let mut raw = duet();
        raw["onAir"] = json!({"setId":"duet_2","observedAt":200,"expiresAt":5100,"playbackLinks":[{"presentation":"copy","type":"stream","label":"PC","url":"rtspt://stream.vrcdn.live/live/demo"}]});
        let live = |v: &Value, now| matches_for(v, "a-1", now).unwrap()["current"].clone();
        assert!(live(&raw, 199).is_null());
        assert_eq!(live(&raw, 200), json!({"id":"duet_2","expires":5100}));
        assert!(live(&raw, 5100).is_null());
        raw["onAir"]["setId"] = json!("other");
        assert!(live(&raw, 2000).is_null());
        raw["onAir"]["setId"] = json!("duet_2");
        raw["onAir"]["expiresAt"] = json!(15300);
        assert!(live(&raw, 2000).is_null());
    }
    #[test]
    fn event_link_is_pinned_across_retimes_and_refuses_replacement() {
        let mut raw = duet();
        let mut detail = json!({"id":"night-one","slug":"first-night","communitySlug":"our-club"});
        let choice = json!({"eventId":"night-one","event":"first-night","setId":"duet_2","credits":["a-1","b-1",null]});
        raw["sets"][0]["startAt"] = json!(4000);
        let row = credit(&raw["sets"][0], "a-1").unwrap();
        assert_eq!(
            review_link(&row, &detail, &choice).unwrap().as_str(),
            "https://sandbox.vrdex.net/our-club/events/first-night#set-duet_2"
        );
        raw["sets"][0]["artists"][1]["profile"]["id"] = json!("replaced");
        assert!(review_link(&credit(&raw["sets"][0], "a-1").unwrap(), &detail, &choice).is_err());
        detail["id"] = json!("night-two");
        assert!(review_link(&row, &detail, &choice).is_err());
        detail["id"] = json!("night-one");
        detail["communitySlug"] = json!("not.a.club/../");
        assert!(review_link(&row, &detail, &choice).is_err());
        assert!(handle(&Mode::Offline, &json!({"slug":"alpha","op":"events"})).is_err());
    }
    #[test]
    fn list_accepts_unpinned_previews_and_skips_cancelled_or_untimed_events() {
        let rows = events(&json!({"events":[
          {"slug":"stop","title":"Gone","status":"cancelled","startAt":1000},
          {"slug":"no-time","title":"Soon","scheduleKind":"date_only"},
          {"slug":"later","title":"Later","startAt":3000},
          {"slug":"sooner","title":"Sooner","startAt":2000},
          {"slug":"later","title":"Repeat","startAt":3000}]}))
        .unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["slug"], "sooner");
        assert!(rows[0]["id"].is_null());
    }
}
