use super::*;
use tempfile::tempdir;

#[test]
fn transfer_holds_the_installation_lock_and_failure_preserves_the_selection() -> Result<()> {
    let dir = tempdir()?;
    let mut book = Book::open(dir.path())?;
    let id = book.create("Second", |_| Ok(()))?;
    let pinned = book.clone();
    let expected = fs::read(dir.path().join(INDEX))?;
    let failure = book.select_with(&id, |target| {
        assert_eq!(target, dir.path().join(FOLDER).join(&id));
        assert!(pinned.writer().is_err());
        pinned.check_current()?;
        anyhow::bail!("transfer interrupted")
    });
    assert_eq!(failure.unwrap_err().to_string(), "transfer interrupted");
    assert_eq!(book.current(), DEFAULT);
    assert_eq!(fs::read(dir.path().join(INDEX))?, expected);
    assert!(
        book.select_with("../wrong", |_| panic!("unverified target"))
            .is_err()
    );
    let edit = pinned.writer()?;
    assert!(
        book.select_with(&id, |_| panic!("concurrent edit"))
            .is_err()
    );
    drop(edit);
    book.select_with(&id, |path| Ok(fs::write(path.join("transfer"), b"")?))?;
    assert!(book.root().join("transfer").is_file());
    book.select(DEFAULT)?;
    assert!(pinned.check_current().is_err());
    assert!(pinned.writer().is_err());
    Ok(())
}

#[test]
fn default_reuses_the_original_data_without_moving_or_opening_it() -> Result<()> {
    let dir = tempdir()?;
    let base = dir.path().join("Data");
    let mut book = Book::open(&base)?;
    book.prepare()?;
    assert!(!base.exists());
    assert_eq!(book.root(), base);
    assert_eq!(
        book.list(),
        json!({"current":"default","items":[{"id":"default","name":"Default"}]})
    );
    fs::create_dir_all(base.join("WebView"))?;
    fs::write(base.join("WebView/state"), "original")?;
    let id = book.create("  Second  ", |target| {
        assert!(fs::read_dir(target)?.next().is_none());
        assert_eq!(
            Book::open(&base)?.list(),
            json!({"current":"default","items":[{"id":"default","name":"Default"}]})
        );
        fs::write(target.join("decks.json"), "{}")?;
        Ok(())
    })?;
    assert_eq!(id.len(), 32);
    assert_eq!(book.current(), DEFAULT);
    assert_eq!(book.list()["items"][1], json!({"id":id,"name":"Second"}));
    book.select(&id)?;
    let mut reopened = Book::open(&base)?;
    assert_eq!(reopened.root(), base.join(FOLDER).join(&id));
    assert_eq!(
        fs::read_to_string(reopened.root().join("decks.json"))?,
        "{}"
    );
    assert!(!reopened.root().join("WebView").exists());
    reopened.select(DEFAULT)?;
    assert_eq!(Book::open(&base)?.root(), base);
    assert_eq!(fs::read_to_string(base.join("WebView/state"))?, "original");
    Ok(())
}

#[test]
fn failed_setup_is_never_listed_and_stale_writers_cannot_undo_a_switch() -> Result<()> {
    let dir = tempdir()?;
    let base = dir.path();
    let mut book = Book::open(base)?;
    let id = book.create("One", |_| Ok(()))?;
    let mut stale = Book::open(base)?;
    book.select(&id)?;
    let files = fs::read(base.join(INDEX))?;
    assert!(
        book.create("Two", |target| {
            fs::write(target.join("partial"), b"")?;
            anyhow::bail!("setup interrupted")
        })
        .is_err()
    );
    assert!(book.select("unknown").is_err());
    assert!(stale.select(DEFAULT).is_err());
    assert!(stale.create("Three", |_| Ok(())).is_err());
    assert_eq!(fs::read_dir(base.join(FOLDER))?.count(), 1);
    assert_eq!(fs::read(base.join(INDEX))?, files);
    assert_eq!(Book::open(base)?.list(), book.list());
    Ok(())
}

#[test]
fn isolation_propagates_at_creation_and_again_after_a_portable_copy() -> Result<()> {
    let dir = tempdir()?;
    let base = dir.path();
    let mut book = Book::open(base)?;
    let first = book.create("One", |_| Ok(()))?;
    fs::write(base.join(".isolated"), b"")?;
    let second = book.create("Two", |_| Ok(()))?;
    assert!(base.join(FOLDER).join(second).join(".isolated").is_file());
    book.select(&first)?;
    book.prepare()?;
    assert!(book.root().join(".isolated").is_file());
    fs::remove_file(base.join(".isolated"))?;
    book.prepare()?;
    assert!(book.root().join(".isolated").is_file());
    Ok(())
}

#[test]
fn invalid_or_duplicate_names_are_rejected_before_setup() -> Result<()> {
    let dir = tempdir()?;
    let mut book = Book::open(dir.path())?;
    book.create("Set", |_| Ok(()))?;
    for name in [
        "",
        "  ",
        ".",
        "..",
        "dEfAuLt",
        " set ",
        "a/b",
        "a\\b",
        "a:b",
        "a\nb",
        &"a".repeat(49),
    ] {
        assert!(
            book.create(name, |_| panic!("invalid name reached setup"))
                .is_err(),
            "{name:?}"
        );
    }
    Ok(())
}

#[test]
fn a_damaged_index_or_missing_folder_never_falls_back_to_default() -> Result<()> {
    let dir = tempdir()?;
    let base = dir.path();
    let mut book = Book::open(base)?;
    let id = book.create("One", |_| Ok(()))?;
    book.select(&id)?;
    let index = base.join(INDEX);
    let valid = serde_json::to_value(&book.index)?;
    for (field, value) in [
        ("/version", json!(2)),
        ("/current", json!("unknown")),
        ("/items/0/id", json!("wrong")),
        ("/items/1/id", json!("../outside")),
        ("/items/1/name", json!("default")),
    ] {
        let mut invalid = valid.clone();
        *invalid.pointer_mut(field).unwrap() = value;
        fs::write(&index, serde_json::to_vec(&invalid)?)?;
        assert!(Book::open(base).is_err(), "{field}");
    }
    fs::write(&index, "{")?;
    assert!(Book::open(base).is_err());
    fs::remove_file(&index)?;
    assert!(Book::open(base).is_err());
    fs::write(&index, serde_json::to_vec(&valid)?)?;
    fs::remove_dir(book.root())?;
    assert!(Book::open(base).is_err());
    Ok(())
}

#[cfg(unix)]
#[test]
fn profile_folder_links_cannot_redirect_storage() -> Result<()> {
    use std::os::unix::fs::symlink;
    let dir = tempdir()?;
    let base = dir.path().join("Data");
    let mut book = Book::open(&base)?;
    let id = book.create("One", |_| Ok(()))?;
    book.select(&id)?;
    fs::remove_dir(book.root())?;
    symlink(dir.path(), book.root())?;
    assert!(Book::open(&base).is_err());
    assert!(book.prepare().is_err());
    assert!(Book::explicit(&book.root()).is_err());
    fs::remove_file(book.root())?;
    fs::remove_dir(base.join(FOLDER))?;
    fs::create_dir(dir.path().join(id))?;
    symlink(dir.path(), base.join(FOLDER))?;
    assert!(Book::explicit(&book.root()).is_err());
    Ok(())
}
