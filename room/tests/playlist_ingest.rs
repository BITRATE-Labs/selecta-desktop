use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::Path,
    process::{Command, Stdio},
};

fn run(app: &Path, body: &Value, token: Option<&str>, ok: bool) -> Value {
    let mut cmd = Command::new(app.join("SelectaTool.exe"));
    if app.join("Selecta.install").exists() {
        cmd.env("LOCALAPPDATA", app.parent().unwrap().parent().unwrap());
    }
    cmd.arg("playlist");
    if let Some(token) = token {
        cmd.args(["--apply", token]);
    }
    let mut child = cmd
        .arg("ingest")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(body.to_string().as_bytes())
        .unwrap();
    let result = child.wait_with_output().unwrap();
    assert_eq!(
        result.status.success(),
        ok,
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    serde_json::from_slice(if ok { &result.stdout } else { &result.stderr }).unwrap()
}
fn apply(app: &Path, body: &Value) -> Value {
    let preview = run(app, body, None, true);
    let saved = run(app, body, Some(preview["preview"].as_str().unwrap()), true);
    assert_eq!(saved["verified"], true);
    assert_eq!(saved["after"], preview["after"]);
    saved
}

fn tool_layout(
    dir: &Path,
    installed: bool,
) -> anyhow::Result<(std::path::PathBuf, std::path::PathBuf)> {
    let (app, base) = if installed {
        (dir.join("Programs/Selecta"), dir.join("Selecta/Data"))
    } else {
        let launcher = dir.join("Portable");
        fs::create_dir(&launcher)?;
        fs::write(launcher.join("Selecta.exe"), b"")?;
        (
            launcher.join("Versions").join("a".repeat(64)),
            launcher.join("Data"),
        )
    };
    fs::create_dir_all(&app)?;
    if installed {
        fs::write(app.join("Selecta.install"), b"")?;
    }
    fs::copy(
        env!("CARGO_BIN_EXE_selecta-tool"),
        app.join("SelectaTool.exe"),
    )?;
    Ok((app, base))
}

#[test]
fn profiles_use_the_selected_library_and_its_writer_in_both_layouts() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    for installed in [true, false] {
        let (app, base) = tool_layout(dir.path(), installed)?;
        let mut profiles = selecta_room::profiles::Book::open(&base)?;
        let id = profiles.create("Second", |_| Ok(()))?;
        let input = json!({"name":"Test","items":[{"provider":"beatport","id":"456"}]});
        let original = run(&app, &input, None, true);
        profiles.select(&id)?;
        run(&app, &input, original["preview"].as_str(), false);
        let preview = run(&app, &input, None, true);
        let switch = profiles.writer()?;
        run(&app, &input, preview["preview"].as_str(), false);
        drop(switch);
        let lock = selecta_room::playlists::writer(&profiles.root())?;
        run(&app, &input, preview["preview"].as_str(), false);
        drop(lock);
        profiles.select("default")?;
        profiles.select(&id)?;
        run(&app, &input, preview["preview"].as_str(), false);
        assert!(!profiles.root().join("collection.json").exists());
        let _other = selecta_room::playlists::writer(&base)?;
        let saved = apply(&app, &input);
        assert_eq!(
            saved["profile"],
            if installed { "installed" } else { "portable" }
        );
        assert!(profiles.root().join("collection.json").is_file());
        assert!(!base.join("collection.json").exists());
        assert!(!app.join("Data").exists());
    }
    Ok(())
}
#[test]
fn ordered_private_ingest_retries_and_refuses_stale_or_unresolved_batches() {
    let dir = tempfile::tempdir().unwrap();
    let app = dir.path();
    fs::copy(
        env!("CARGO_BIN_EXE_selecta-tool"),
        app.join("SelectaTool.exe"),
    )
    .unwrap();
    let file = app.join("test fixture.wav");
    let mut wav = hound::WavWriter::create(
        &file,
        hound::WavSpec {
            channels: 2,
            sample_rate: 48000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        },
    )
    .unwrap();
    for _ in 0..96000 {
        wav.write_sample(0i16).unwrap();
    }
    wav.finalize().unwrap();
    let local = json!({"path":file});
    let sc = json!({"provider":"soundcloud","id":"123","title":"One"});
    let bp = json!({"provider":"beatport","id":"456"});
    let input = json!({"name":"Test","items":[sc,local,bp,local]});
    let before = run(app, &input, None, true);
    let book = app.join("Data/collection.json");
    assert!(!book.exists());
    let result = apply(app, &input);
    let ids = &result["after"]["ids"];
    assert_eq!(ids[0], "ref:soundcloud:123");
    assert_eq!(ids[1].as_str().unwrap().len(), 64);
    assert_eq!(ids[2], "ref:beatport:456");
    assert_eq!(ids.as_array().unwrap().len(), 3);
    let data = fs::read(&book).unwrap();
    let value: Value = serde_json::from_slice(&data).unwrap();
    assert_eq!(value["entries"].as_array().unwrap().len(), 1);
    assert_eq!(value["catalog"]["private_lists"][0], result["after"]["key"]);
    assert_eq!(apply(app, &input)["added"], 0);
    assert_eq!(fs::read(&book).unwrap(), data);
    let bad = json!({"name":"Test","items":[{"path":app.join("missing.wav")},{"provider":"beatport","id":"bad"}]});
    assert_eq!(
        run(app, &bad, None, true)["issues"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    run(app, &bad, Some("invalid"), false);
    let more = json!({"name":"test","items":[bp,{"provider":"soundcloud","id":"789"}]});
    run(app, &more, Some(before["preview"].as_str().unwrap()), false);
    assert_eq!(fs::read(&book).unwrap(), data);
    assert_eq!(apply(app, &more)["after"]["ids"][3], "ref:soundcloud:789");
}

#[test]
fn mixed_ten_track_playlist_roundtrips_through_the_installed_profile_selector() {
    let dir = tempfile::tempdir().unwrap();
    let app = dir.path().join("Programs/Selecta");
    fs::create_dir_all(&app).unwrap();
    fs::copy(
        env!("CARGO_BIN_EXE_selecta-tool"),
        app.join("SelectaTool.exe"),
    )
    .unwrap();
    fs::write(app.join("Selecta.install"), "").unwrap();
    let mut items = vec![];
    for i in 0..10 {
        if [1, 2, 3, 5].contains(&i) {
            items.push(json!({"provider":"soundcloud","id":format!("234567890{i}"),"title":format!("Reference {i}")}));
        } else if i == 4 {
            items.push(json!({"provider":"beatport","id":"17994844"}));
        } else {
            let path = dir.path().join(format!("Silent fixture {i}.wav"));
            let mut wav = hound::WavWriter::create(
                &path,
                hound::WavSpec {
                    channels: 2,
                    sample_rate: 48000,
                    bits_per_sample: 16,
                    sample_format: hound::SampleFormat::Int,
                },
            )
            .unwrap();
            for _ in 0..(96000 + i * 2) {
                wav.write_sample(0i16).unwrap();
            }
            wav.finalize().unwrap();
            items.push(json!({"path":path}));
        }
    }
    let body = json!({"name":"Colour fixture","items":items});
    let saved = apply(&app, &body);
    let root = dir.path().join("Selecta/Data");
    assert!(!app.join("Data").exists());
    let lock = selecta_room::playlists::writer(&root).unwrap();
    let preview = run(&app, &body, None, true);
    assert_eq!(preview["added"], 0);
    assert!(
        run(
            &app,
            &body,
            Some(preview["preview"].as_str().unwrap()),
            false
        )["error"]
            .as_str()
            .unwrap()
            .contains("in use")
    );
    drop(lock);
    let read = Command::new(app.join("SelectaTool.exe"))
        .env("LOCALAPPDATA", dir.path())
        .arg("playlists")
        .output()
        .unwrap();
    let data: Value = serde_json::from_slice(&read.stdout).unwrap();
    assert_eq!(data["native"][0], saved["after"]);
    let ids = data["native"][0]["ids"].as_array().unwrap();
    assert_eq!(ids.len(), 10);
    for (i, id) in ids.iter().enumerate() {
        if let Some(provider) = items[i]["provider"].as_str() {
            assert_eq!(
                id,
                &format!("ref:{provider}:{}", items[i]["id"].as_str().unwrap())
            );
        } else {
            assert_eq!(
                id,
                &selecta_engine::scan(Path::new(items[i]["path"].as_str().unwrap()))
                    .unwrap()
                    .id
                    .to_string()
            );
        }
    }
    let mut ambiguous = body.clone();
    ambiguous["items"][0]["provider"] = json!("soundcloud");
    ambiguous["items"][0]["id"] = json!("123");
    assert_eq!(run(&app, &ambiguous, None, true)["ready"], false);
}
#[test]
fn ingest_cannot_append_to_a_non_private_list() {
    let dir = tempfile::tempdir().unwrap();
    let app = dir.path();
    let tool = app.join("SelectaTool.exe");
    fs::copy(env!("CARGO_BIN_EXE_selecta-tool"), &tool).unwrap();
    let preview = Command::new(&tool)
        .args(["playlist", "create", "Public"])
        .output()
        .unwrap();
    let plan: Value = serde_json::from_slice(&preview.stdout).unwrap();
    let output = Command::new(&tool)
        .args([
            "playlist",
            "--apply",
            plan["preview"].as_str().unwrap(),
            "create",
            "Public",
        ])
        .output()
        .unwrap();
    assert!(output.status.success());
    let body = json!({"name":"public","items":[{"provider":"soundcloud","id":"123"}]});
    let book = app.join("Data/collection.json");
    let before = fs::read(&book).unwrap();
    assert!(
        run(app, &body, None, false)["error"]
            .as_str()
            .unwrap()
            .contains("private")
    );
    assert_eq!(fs::read(book).unwrap(), before);
}

#[test]
fn a_damaged_library_is_read_from_the_good_copy_but_never_edited() {
    let dir = tempfile::tempdir().unwrap();
    let app = dir.path();
    fs::copy(
        env!("CARGO_BIN_EXE_selecta-tool"),
        app.join("SelectaTool.exe"),
    )
    .unwrap();
    let item = |id: &str| json!({"name":"Test","items":[{"provider":"soundcloud","id":id}]});
    apply(app, &item("123"));
    let main = app.join("Data/collection.json");
    let first = fs::read(&main).unwrap();
    apply(app, &item("456"));
    let early = run(app, &item("789"), None, true);
    let good = app.join("Data/collection.good.json");
    assert_eq!(fs::read(&good).unwrap(), first);
    fs::write(&main, "").unwrap();
    let preview = run(app, &item("789"), None, true);
    assert!(
        preview["warning"]
            .as_str()
            .unwrap()
            .contains("last good copy")
    );
    // Only the app repairs, because only the app is sure to tell the DJ. A
    // token from before the damage and a current one must both be refused.
    for token in [&early, &preview] {
        let refused = run(app, &item("789"), token["preview"].as_str(), false);
        let error = refused["error"].as_str().unwrap();
        assert!(error.contains("Open Selecta"), "{error}");
        assert_eq!(fs::read(&main).unwrap(), b"");
        assert_eq!(fs::read(&good).unwrap(), first);
        assert!(!app.join("Data/collection.damaged-1.json").exists());
    }
}
