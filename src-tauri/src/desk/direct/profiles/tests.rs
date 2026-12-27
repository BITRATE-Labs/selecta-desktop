use super::*;
use tempfile::tempdir;

#[test]
fn named_profiles_reopen_without_returning_keys() -> Result<()> {
    let folder = tempdir()?;
    let root = folder.path();
    let mut book = Book::open(root)?;
    assert_eq!(book.list(), json!([]));
    let first = book.save(
        root,
        json!({"name":"  Club  ","key":"first-test-value","venue":"orbit","kbps":5000}),
    )?;
    let second = book.save(
        root,
        json!({"name":"Practice","key":"second-test-value","venue":"simple","kbps":2500}),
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
            {"id":first,"name":"Club","venue":"orbit","kbps":5000},
            {"id":second,"name":"Practice","venue":"simple","kbps":2500}
        ])
    );
    read.save(
        root,
        json!({"id":first,"name":"Evening","venue":"simple","kbps":3500}),
    )?;
    assert_eq!(read.profile(first)?.key, "first-test-value");
    read.save(root, json!({"id":second,"name":"Weekend","venue":"orbit","key":"changed-test-value","kbps":3500}))?;
    read.forget(root, first)?;
    let mut last = Book::open(root)?;
    assert_eq!(last.profile(second)?.key, "changed-test-value");
    assert!(last.profile(first).is_err());
    let third = last.save(
        root,
        json!({"name":"Club","key":"third-test-value","venue":"orbit","kbps":3500}),
    )?;
    assert_ne!(first, third);
    assert_ne!(second, third);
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
            json!({"name":name,"key":"test-value","venue":venue,"kbps":rate}),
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
        json!({"name":"Club","key":"test-value","venue":"simple","kbps":3500}),
    )?;
    let saved = fs::read(root.join(FILE))?;
    for invalid in [
        json!({"name":"cLUB ", "key":"test-value","venue":"orbit","kbps":3500}),
        json!({"id":999,"name":"Other", "key":"test-value","venue":"orbit","kbps":3500}),
        json!({"name":"New","venue":"orbit","kbps":3500}),
        json!({"name":"New","key":"test-value","venue":"other","kbps":3500}),
        json!({"name":"New","key":"test-value","venue":"simple","kbps":6000}),
        json!({"name":"New","key":"test-value","venue":"simple","kbps":5000}),
        json!({"name":"New","key":"test-value","venue":"simple","kbps":3500,"server":"other"}),
        json!({"name":"New","key":"test-value\nextra","venue":"simple","kbps":3500}),
        json!({"name":"New","key":"rtmp://example.invalid/test-value","venue":"simple","kbps":3500}),
        json!({"name":" ","key":"test-value","venue":"simple","kbps":3500}),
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
