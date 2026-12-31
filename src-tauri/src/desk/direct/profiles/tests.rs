use super::*;
use tempfile::tempdir;

#[test]
fn performance_can_only_remember_one_unchanged_destination() -> Result<()> {
    let folder = tempdir()?;
    let root = folder.path();
    let mut book = Book::open(root)?;
    assert_eq!(
        book.performance(),
        json!({"profile":null, "mode":"ask", "revision":0})
    );
    let profile = |name: &str| json!({"name":name,"venue":"orbit","outputs":[{"service":"vrcdn","key":"first-test-value"}],"kbps":3000});
    let a = book.save(root, profile("One"))?;
    let b = book.save(root, profile("Two"))?;
    let mut on = json!({"id":a,"mode":"always","confirm":true,"revision":book.revision});
    assert!(book.choose(root, &json!({"id":a,"mode":"always"})).is_err());
    assert!(book.choose(root, &json!({"id":a+99,"mode":"ask"})).is_err());
    assert!(book.choose(root, &json!({"id":b,"mode":"bad"})).is_err());
    assert!(!book.automatic(b));
    book.choose(root, &on)?;
    let mut book = Book::open(root)?;
    assert!(book.automatic(a) && !book.automatic(b));
    assert_eq!(book.performance()["profile"]["id"], a);
    assert!(!book.performance().to_string().contains("test-value"));
    on["revision"] = json!(book.revision);
    assert!(book.reviewed(&on).is_ok());
    let mut edit = profile("One");
    edit["id"] = json!(a);
    edit["outputs"][0]["key"] = json!("other-test-value");
    book.save(root, edit)?;
    assert!(!book.automatic(a));
    assert!(book.choose(root, &on).is_err());
    assert!(book.reviewed(&on).is_err());
    on["revision"] = json!(book.revision);
    book.choose(root, &on)?;
    book.forget(root, a)?;
    let mut book = Book::open(root)?;
    assert_eq!(book.performance()["mode"], "ask");
    assert_eq!(book.performance()["profile"]["id"], b);
    assert!(!book.automatic(b));
    book.choose(root, &json!({"id":b,"mode":"off"}))?;
    book.save(root, profile("Three"))?;
    assert_eq!(Book::open(root)?.performance()["mode"], "off");
    Ok(())
}

#[test]
fn named_profiles_reopen_without_returning_keys() -> Result<()> {
    let folder = tempdir()?;
    let root = folder.path();
    let mut book = Book::open(root)?;
    assert_eq!(book.list(), json!([]));
    let first = book.save(
        root,
        json!({"name":"  Club  ","outputs":[{"service":"vrcdn","key":"first-test-value"}],"venue":"orbit","kbps":5000}),
    )?;
    let second = book.save(
        root,
        json!({"name":"Practice","outputs":[{"service":"vrcdn","key":"second-test-value"}],"venue":"simple","kbps":2500}),
    )?;
    assert_ne!(first, second);
    let bytes = fs::read(root.join(FILE))?;
    for private in ["Club", "Practice", "first-test-value", "second-test-value"] {
        assert!(
            !bytes
                .windows(private.len())
                .any(|s| s == private.as_bytes())
        );
    }
    let mut read = Book::open(root)?;
    assert_eq!(
        read.list(),
        json!([
            {"id":first,"name":"Club","venue":"orbit","kbps":5000,"fps":30,"outputs":[{"service":"vrcdn"}]},
            {"id":second,"name":"Practice","venue":"simple","kbps":2500,"fps":30,"outputs":[{"service":"vrcdn"}]}
        ])
    );
    read.save(
        root,
        json!({"id":first,"name":"Evening","venue":"simple","kbps":3500,"outputs":[{"service":"vrcdn"}]}),
    )?;
    assert_eq!(read.profile(first)?.keys, ["first-test-value"]);
    read.save(root, json!({"id":second,"name":"Weekend","venue":"orbit","outputs":[{"service":"vrcdn","key":"changed-test-value"}],"kbps":3500}))?;
    read.forget(root, first)?;
    let mut last = Book::open(root)?;
    assert_eq!(last.profile(second)?.keys, ["changed-test-value"]);
    assert!(last.profile(first).is_err());
    let third = last.save(
        root,
        json!({"name":"Club","outputs":[{"service":"vrcdn","key":"third-test-value"}],"venue":"orbit","kbps":3500}),
    )?;
    assert_ne!(first, third);
    assert_ne!(second, third);
    Ok(())
}

#[test]
fn an_older_profile_stays_at_30_and_only_the_edited_destination_changes_rate() -> Result<()> {
    let folder = tempdir()?;
    let root = folder.path();
    let mut book: Book = serde_json::from_value(json!({
        "last":1, "profiles":[{
            "profile":{"id":1,"name":"Original","venue":"orbit","kbps":5000},
            "key":"test-value"
        }]
    }))?;
    assert_eq!(book.list()[0]["fps"], 30);
    let id = book.save(
        root,
        json!({"name":"Second","outputs":[{"service":"vrcdn","key":"other-value"}],"venue":"simple","kbps":3000,"fps":24}),
    )?;
    for fps in [15, 20, 24, 25, 30] {
        book.save(
            root,
            json!({"id":id,"name":"Second","venue":"simple","kbps":3000,"fps":fps,"outputs":[{"service":"vrcdn"}]}),
        )?;
        let saved = Book::open(root)?;
        assert_eq!(saved.list()[0]["fps"], 30);
        assert_eq!(saved.performance()["profile"]["fps"], fps);
        let (profile, targets) = saved.take(id)?;
        assert_eq!(*targets[0].key, "other-value");
        let (picture, _tap) = Picture::new(profile, targets);
        assert_eq!(
            picture.command(),
            format!("cast {} 3000 {fps} 1000", picture.id)
        );
        assert_eq!(picture.report()["profile"]["fps"], fps);
    }
    Ok(())
}

#[test]
fn the_default_720p_rate_and_earlier_profiles_round_trip_together() -> Result<()> {
    let folder = tempdir()?;
    let root = folder.path();
    let mut book = Book::open(root)?;
    for (name, rate, venue) in [
        ("Older", 3500, "simple"),
        ("New", 3000, "simple"),
        ("Show", 3000, "orbit"),
    ] {
        book.save(
            root,
            json!({"name":name,"outputs":[{"service":"vrcdn","key":"test-value"}],"venue":venue,"kbps":rate}),
        )?;
    }
    let saved = Book::open(root)?;
    assert_eq!(
        saved
            .profiles
            .iter()
            .map(|p| p.profile.kbps)
            .collect::<Vec<_>>(),
        [3500, 3000, 3000]
    );
    assert!(
        saved
            .profiles
            .iter()
            .all(|p| crate::broadcast::video_size(p.profile.kbps) == Some((1280, 720)))
    );
    Ok(())
}

#[test]
fn invalid_input_cannot_disclose_keys_or_replace_another_profile() -> Result<()> {
    let folder = tempdir()?;
    let root = folder.path();
    let mut book = Book::open(root)?;
    book.save(
        root,
        json!({"name":"Club","outputs":[{"service":"vrcdn","key":"test-value"}],"venue":"simple","kbps":3500}),
    )?;
    let saved = fs::read(root.join(FILE))?;
    for invalid in [
        json!({"name":"cLUB ", "outputs":[{"service":"vrcdn","key":"test-value"}],"venue":"orbit","kbps":3500}),
        json!({"id":999,"name":"Other", "outputs":[{"service":"vrcdn","key":"test-value"}],"venue":"orbit","kbps":3500}),
        json!({"name":"New","venue":"orbit","kbps":3500}),
        json!({"name":"New","venue":"orbit","kbps":3500,"outputs":[]}),
        json!({"name":"New","venue":"orbit","kbps":3500,"outputs":[{"service":"vrcdn"}]}),
        json!({"name":"New","outputs":[{"service":"vrcdn","key":"test-value"}],"venue":"other","kbps":3500}),
        json!({"name":"New","outputs":[{"service":"vrcdn","key":"test-value"}],"venue":"simple","kbps":6000}),
        json!({"name":"New","outputs":[{"service":"vrcdn","key":"test-value"}],"venue":"simple","kbps":5000}),
        json!({"name":"New","outputs":[{"service":"vrcdn","key":"test-value"}],"venue":"simple","kbps":3000,"fps":0}),
        json!({"name":"New","outputs":[{"service":"vrcdn","key":"test-value"}],"venue":"orbit","kbps":5000,"fps":60}),
        json!({"name":"New","outputs":[{"service":"vrcdn","key":"test-value"}],"venue":"simple","kbps":3500,"server":"other"}),
        json!({"name":"New","outputs":[{"service":"vrcdn","key":"test-value\nextra"}],"venue":"simple","kbps":3500}),
        json!({"name":"New","outputs":[{"service":"vrcdn","key":"rtmp://example.invalid/test-value"}],"venue":"simple","kbps":3500}),
        json!({"name":" ","outputs":[{"service":"vrcdn","key":"test-value"}],"venue":"simple","kbps":3500}),
    ] {
        let err = book.save(root, invalid).unwrap_err().to_string();
        assert!(!err.contains("test-value"));
        assert_eq!(fs::read(root.join(FILE))?, saved);
    }
    fs::write(root.join(FILE), b"unreadable")?;
    assert!(Book::open(root).is_err());
    assert_eq!(fs::read(root.join(FILE))?, b"unreadable");
    Ok(())
}

#[test]
fn a_vrcdn_profile_from_before_the_choice_keeps_its_key_and_settings() -> Result<()> {
    let folder = tempdir()?;
    let root = folder.path();
    // Byte for byte what 0.8.7 seals.
    let old = br#"{"last":4,"revision":9,"profiles":[{"profile":{"id":4,"name":"Club","venue":"orbit","kbps":5000,"fps":25},"key":"old-test-value"}],"performance":{"selected":4,"mode":"always"}}"#;
    fs::write(root.join(FILE), &*dpapi(old, CONTEXT, true)?)?;
    let book = Book::open(root)?;
    assert!(book.automatic(4));
    assert_eq!(
        book.performance(),
        json!({"profile":{"id":4,"name":"Club","venue":"orbit","kbps":5000,"fps":25,
            "outputs":[{"service":"vrcdn"}]}, "mode":"always", "revision":9})
    );
    let (profile, targets) = book.take(4)?;
    assert_eq!(profile.keyframe_ms(), 1000);
    assert_eq!(targets.len(), 1);
    assert_eq!(targets[0].service, Service::Vrcdn);
    assert_eq!(targets[0].address.url, "rtmp://ingest.vrcdn.live/live");
    assert_eq!(*targets[0].key, "old-test-value");
    Ok(())
}

#[test]
fn a_saved_key_never_follows_an_edit_to_another_address() -> Result<()> {
    let folder = tempdir()?;
    let root = folder.path();
    let mut book = Book::open(root)?;
    let edit =
        |outputs: Value| json!({"name":"Both","venue":"simple","kbps":3500,"outputs":outputs});
    let id = book.save(
        root,
        edit(json!([{"service":"twitch","key":"twitch-test"},
            {"service":"custom","server":"rtmps://example.org/live/","key":"own-test"}])),
    )?;
    let again = |outputs: Value| {
        let mut edit = edit(outputs);
        edit["id"] = json!(id);
        edit
    };
    let saved = fs::read(root.join(FILE))?;
    for moved in [
        json!([{"service":"vrcdn"}]),
        json!([{"service":"custom","server":"rtmps://example.com/live"}]),
        json!([{"service":"custom","server":"rtmp://example.org/live"}]),
        json!([{"service":"twitch","server":"rtmp://example.org/live"}]),
        json!([{"service":"twitch"},{"service":"twitch"}]),
        json!([{"service":"custom","key":"own-test"}]),
    ] {
        let error = book.save(root, again(moved)).unwrap_err().to_string();
        assert!(!error.contains("-test") && !error.contains("example"));
    }
    assert_eq!(fs::read(root.join(FILE))?, saved);
    // Swapped and extended, each key stays with its own service.
    book.save(
        root,
        again(
            json!([{"service":"custom","server":"rtmps://example.org/live"},
            {"service":"vrcdn","key":"club-test"}, {"service":"twitch"}]),
        ),
    )?;
    let book = Book::open(root)?;
    let shown = book.list().to_string();
    assert!(!shown.contains("-test") && shown.contains("rtmps://example.org/live"));
    let (profile, targets) = book.take(id)?;
    assert_eq!(profile.keyframe_ms(), 1000);
    let pairs: Vec<_> = targets
        .iter()
        .map(|t| (t.service, t.key.as_str()))
        .collect();
    assert_eq!(
        pairs,
        [
            (Service::Custom, "own-test"),
            (Service::Vrcdn, "club-test"),
            (Service::Twitch, "twitch-test")
        ]
    );
    Ok(())
}
