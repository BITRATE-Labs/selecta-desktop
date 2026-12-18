//! Explicit synthetic public sandbox check. Only GETs. This module never
//! calls the browser action, even with a live test fixture.
use super::*;

fn check_pair(modes: [&Mode; 2], spec: &Value) -> Result<Value> {
    let event = text(spec, "event")?;
    let event_id = text(spec, "eventId")?;
    let set = text(spec, "setId")?;
    let phase = text(spec, "phase")?;
    let artists = spec["artists"]
        .as_array()
        .context("Missing synthetic pair")?;
    ensure!(
        matches!(phase, "upcoming" | "history")
            && valid_slug(event)
            && id(event_id)
            && id(set)
            && artists.len() == 2
            && artists[0]["id"] != artists[1]["id"]
            && artists[0]["slug"] != artists[1]["slug"]
            && artists
                .iter()
                .all(|a| a["id"].as_str().is_some_and(id)
                    && a["slug"].as_str().is_some_and(valid_slug)),
        "Supply one disposable sandbox event, set and two different synthetic performers"
    );
    let mut cards = [false; 2];
    let mut matched = None;
    let mut starts = None;
    let mut link = None;
    for (i, (mode, artist)) in modes.into_iter().zip(artists).enumerate() {
        let slug = text(artist, "slug")?;
        let who = text(artist, "id")?;
        let public = handle(mode, &json!({"op":"events","slug":slug,"profileId":who}))
            .context("Profile events")?;
        ensure!(public["id"] == who, "Wrong profile in lookup");
        cards[i] = public["events"]
            .as_array()
            .context("Missing cards")?
            .iter()
            .any(|r| r["slug"] == event && (r["id"].is_null() || r["id"] == event_id));
        let catalog = handle(
            mode,
            &json!({"op":"sets","slug":slug,"profileId":who,"event":event,"eventId":event_id}),
        )
        .context("Set lookup")?;
        let rows = catalog["rows"].as_array().context("No slots")?;
        let row = rows
            .iter()
            .find(|r| r["id"] == set)
            .context("No matching slot")?;
        let credits = row["credits"].as_array().context("Missing B2B")?;
        ensure!(
            credits.len() == 2 && artists.iter().all(|a| credits.contains(&a["id"])),
            "Wrong B2B performers"
        );
        if let Some(ref a) = matched {
            ensure!(a == credits, "Credit order changed")
        }
        matched = Some(credits.clone());
        let at = millis(&row["start"]).context("No timed slot")?;
        if let Some(previous) = starts {
            ensure!(previous == at, "Different start on the same row")
        }
        starts = Some(at);
        if i == 0 {
            let detail = read(mode, &format!("events/{event}"), "event.json")?;
            let url = review_link(
                row,
                &detail,
                &json!({"event":event,"eventId":event_id,"setId":set,"credits":credits}),
            )?;
            link = Some(url.to_string());
        }
    }
    let check = json!({"phase":phase,"upcomingCards":cards,"eventId":event_id,"setId":set,"start":starts,"credits":matched,"link":link,"browserOpened":false});
    if matches!(modes[0], Mode::Online) {
        println!("VRDEX_PAIR {check}")
    }
    ensure!(
        cards == [phase == "upcoming"; 2],
        "Unexpected event visibility for this phase"
    );
    Ok(check)
}

#[test]
#[ignore = "Only with a designated disposable pair of public synthetic profiles in the VRDex sandbox"]
fn public_sandbox_pair() -> Result<()> {
    ensure!(SITE == "https://sandbox.vrdex.net", "Test site only");
    let spec: Value = serde_json::from_str(&std::env::var("SELECTA_DESKTOP_VRDEX_TEST_PAIR")?)?;
    check_pair([&Mode::Online; 2], &spec)?;
    Ok(())
}

#[test]
fn pair_finds_the_same_timed_row_after_the_event_leaves_upcoming() -> Result<()> {
    let dir = tempfile::tempdir_in(Path::new(env!("CARGO_MANIFEST_DIR")).join("../work"))?;
    let a =
        json!({"id":"artist-one","slug":"alpha-one","profileType":"person","displayName":"Alpha"});
    let b =
        json!({"id":"artist-two","slug":"beta-two","profileType":"person","displayName":"Beta"});
    let mut spec = json!({"event":"club-night","eventId":"night-one","setId":"shared","phase":"upcoming","artists":[a,b]});
    let first = dir.path().join("a");
    let second = dir.path().join("b");
    let modes = [Mode::Lab(first.clone()), Mode::Lab(second.clone())];
    for (p, artist) in [(&first, &a), (&second, &b)] {
        fs::create_dir(p)?;
        fs::write(p.join("person.json"), serde_json::to_vec(artist)?)?;
        fs::write(
            p.join("gigs.json"),
            br#"{"events":[{"title":"Club Night","slug":"club-night","startAt":1000}]}"#,
        )?;
        fs::write(
            p.join("event.json"),
            br#"{"id":"night-one","slug":"club-night","communitySlug":"glow"}"#,
        )?;
    }
    for (phase, at) in [("upcoming", 2000), ("history", 1000)] {
        spec["phase"] = json!(phase);
        for p in [&first, &second] {
            if phase == "history" {
                fs::write(p.join("gigs.json"), br#"{"events":[]}"#)?;
            }
            let lineup = json!({"eventId":"night-one","slug":"club-night","title":"Club Night","sets":[{"id":"shared","startAt":at,"displayLabel":"Alpha & Beta","artists":[{"label":"Alpha","profile":a},{"label":"Beta","profile":b}]}]});
            fs::write(p.join("sets.json"), serde_json::to_vec(&lineup)?)?;
        }
        let proof = check_pair([&modes[0], &modes[1]], &spec)?;
        assert_eq!(
            proof["link"],
            "https://sandbox.vrdex.net/glow/events/club-night#set-shared"
        );
        assert_eq!(proof["start"], at);
    }
    Ok(())
}
