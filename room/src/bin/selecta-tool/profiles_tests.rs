use super::*;

fn create(app: &Path, token: Option<&str>) -> Result<Value> {
    let mut args = Vec::new();
    if let Some(token) = token {
        args.extend(["--apply".into(), token.into()]);
    }
    args.extend(["create".into(), "List".into()]);
    playlist_command(app.into(), &args, &mut String::new())
}

#[test]
fn a_playlist_confirmation_expires_on_switch_even_after_returning() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let app = dir.path();
    let mut profiles = current_profile(app)?;
    let id = profiles.create("Second", |_| Ok(()))?;
    let preview = create(app, None)?;
    let token = preview["preview"].as_str();
    assert!(token.is_some());
    profiles.select(&id)?;
    assert!(create(app, token).is_err());
    assert!(!profiles.root().join("collection.json").exists());
    profiles.select("default")?;
    assert!(create(app, token).is_err());
    let refreshed = create(app, None)?;
    let applied = create(app, refreshed["preview"].as_str())?;
    assert_eq!(applied["applied"], true);
    assert!(profiles.root().join("collection.json").is_file());
    Ok(())
}

#[test]
fn a_pinned_ingest_cannot_write_after_the_active_profile_changes() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let app = dir.path();
    let mut profiles = current_profile(app)?;
    let id = profiles.create("Second", |_| Ok(()))?;
    profiles.select(&id)?;
    let selected = current_profile(app)?;
    let batch = json!({"name":"List","items":[{"provider":"beatport","id":"42"}]});
    let preview = Book::open(app, &selected)?.ingest(app.into(), batch.clone(), None)?;
    let token = preview["preview"].as_str().unwrap();
    let pinned = Book::open(app, &selected)?;
    profiles.select("default")?;
    assert!(edit_locks(&selected).is_err());
    assert!(pinned.ingest(app.into(), batch, Some(token)).is_err());
    assert!(!selected.root().join("collection.json").exists());
    assert!(!profiles.root().join("collection.json").exists());
    Ok(())
}
