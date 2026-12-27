use super::*;
use crate::desk::computers::tests::home;

fn browse(source: &mut Source, desk: &Desk, text: &str) -> Value {
    let (rows, bytes) = source.reply(desk, json!({"op":"list","query":text,"offset":0}));
    assert!(bytes.is_empty());
    assert_eq!(rows["op"], "list");
    rows
}
fn choose(source: &mut Source, desk: &Desk, rows: &Value, n: usize) -> Value {
    let pick = json!({"op":"track","revision":rows["revision"],"index":rows["rows"][n]["index"]});
    source.reply(desk, pick).0
}
fn part(track: &Value, offset: usize) -> Value {
    json!({"op":"block","transfer":track["transfer"],"offset":offset})
}

#[test]
fn a_visit_reads_only_the_offered_file_and_never_saves_a_pair() -> Result<()> {
    let home = home(8);
    let desk = &home.desk;
    let saved = fs::read(desk.root.join("collection.json"))?;
    let mut source = Source::new();
    let rows = browse(&mut source, desk, "");
    assert_eq!(rows["total"], 2);
    assert_eq!(rows["rows"][0]["title"], "linked");
    assert_eq!(rows["rows"][1]["title"], "Tide");
    assert_eq!(browse(&mut source, desk, "tIDE")["total"], 1);
    assert_eq!(browse(&mut source, desk, "secret")["total"], 0);
    let pick = choose(&mut source, desk, &rows, 0);
    assert_eq!(pick["id"], json!(home.linked));
    for v in [&rows, &pick] {
        let text = v.to_string();
        assert!(!text.contains(home.root.path().file_name().unwrap().to_str().unwrap()));
        for field in [
            "rb:", "secret", "notes", "marks", "cues", "Location", "path", "private",
        ] {
            assert!(!text.contains(field), "{field}");
        }
    }
    let mut received = Vec::new();
    while received.len() < pick["size"].as_u64().unwrap() as usize {
        let (reply, bytes) = source.reply(desk, part(&pick, received.len()));
        assert_eq!(reply["op"], "block");
        assert!(!bytes.is_empty() && bytes.len() <= BLOCK);
        received.extend(bytes);
    }
    assert_eq!(received, fs::read(home.root.path().join("linked.wav"))?);
    assert!(source.file.is_none());
    assert_eq!(source.reply(desk, part(&pick, 0)).0["op"], "error");
    assert!(!desk.root.join(FILE).exists());
    assert_eq!(fs::read(desk.root.join("collection.json"))?, saved);
    assert_eq!(desk.lib.list().len(), 1);
    Ok(())
}

#[test]
fn no_sync_playlist_notes_or_direct_keys_on_a_browser_visit() {
    let home = home(2);
    let mut source = Source::new();
    let rows = browse(&mut source, &home.desk, "");
    for request in [
        json!({"op":"notes"}),
        json!({"op":"link","removed":true}),
        json!({"op":"lists","offset":0}),
        json!({"op":"track","key":"rb:2","playlist":true}),
        json!({"op":"track","revision":rows["revision"],"index":0,"playlist":true}),
        json!({"op":"track","revision":rows["revision"],"index":2}),
        json!({"op":"open","transfer":1}),
        json!({"op":"page","transfer":1,"page":0}),
        json!({"op":"list","offset":1,"query":"z".repeat(600)}),
        json!({"op":"list","offset":9999,"query":""}),
    ] {
        let (reply, bytes) = source.reply(&home.desk, request);
        assert_eq!(reply["op"], "error");
        assert!(bytes.is_empty() && source.file.is_none());
    }
}

#[test]
fn browser_stops_on_private_changed_stale_and_out_of_order_reads() -> Result<()> {
    let home = home(10);
    let desk = &home.desk;
    let mut source = Source::new();
    let rows = browse(&mut source, desk, "");
    for bad in [1, BLOCK, 8 * BLOCK] {
        let pick = choose(&mut source, desk, &rows, 0);
        assert!(source.reply(desk, part(&pick, bad)).1.is_empty());
        assert!(source.file.is_none());
    }
    let pick = choose(&mut source, desk, &rows, 0);
    source.file.as_mut().unwrap().2.used -= TRANSFER;
    assert!(source.reply(desk, part(&pick, 0)).1.is_empty());
    let pick = choose(&mut source, desk, &rows, 0);
    assert_eq!(source.reply(desk, part(&pick, 0)).1.len(), BLOCK);
    fs::write(home.root.path().join("linked.wav"), b"changed")?;
    assert!(source.reply(desk, part(&pick, BLOCK)).1.is_empty());
    let pick = choose(&mut source, desk, &rows, 1);
    assert_eq!(source.reply(desk, part(&pick, 0)).1.len(), BLOCK);
    desk.library_request("privacy", &json!({"id":home.own,"private":true}))?;
    assert!(source.reply(desk, part(&pick, BLOCK)).1.is_empty());
    assert_eq!(choose(&mut source, desk, &rows, 1)["op"], "error");
    assert_eq!(browse(&mut source, desk, "Tide")["total"], 0);
    assert_eq!(choose(&mut source, desk, &rows, 0)["op"], "error");
    Ok(())
}

#[test]
#[ignore = "needs the built web desk and a local relay, see Tests/own-devices.mjs"]
fn one_owner_browser_visit_through_a_local_relay() -> Result<()> {
    use std::io::{BufRead, BufReader};
    use std::process::{Command, Stdio};
    let relay: std::net::SocketAddrV4 = std::env::var("SELECTA_ROOMS_LOCAL")?.parse()?;
    ensure!(relay.ip().is_loopback(), "Use the local relay");
    let home = home(15);
    let desk = &home.desk;
    let ask = |action: &str| desk.computers_request(&json!({"action":action}));
    let offer = ask("browser_offer")?;
    assert!(ask("view")?["offer"].is_null());
    assert!(
        desk.computers_request(&json!({"action":"decide","accept":true}))
            .is_err()
    );
    let mut cmd = Command::new("node");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut worker = cmd
        .arg("../web/check-computer.mjs")
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let (send, events) = crossbeam_channel::bounded(4);
    let output = worker.stdout.take().unwrap();
    let reader = std::thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            if send.send(line).is_err() {
                break;
            }
        }
    });
    let mut check = || -> Result<()> {
        let input = json!({"code":offer["code"],"id":home.own});
        worker
            .stdin
            .take()
            .unwrap()
            .write_all(input.to_string().as_bytes())?;
        let event = || {
            events
                .recv_timeout(Duration::from_secs(35))
                .context("No response from Worker")
        };
        let label = event()?;
        ensure!(label.starts_with("Browser "), "No browser request");
        let until = Instant::now() + Duration::from_secs(3);
        while ask("browser_view")?["pairing"]["state"] == "waiting" {
            ensure!(Instant::now() < until, "No approval prompt");
            std::thread::sleep(Duration::from_millis(10));
        }
        let allow = |name: &str| {
            desk.computers_request(&json!({"action":"browser_decide","name":name,"accept":true}))
        };
        assert!(allow("Another visit").is_err());
        allow(&label)?;
        ensure!(
            event()? == "played",
            "The Worker did not load the selected audio"
        );
        assert_eq!(ask("browser_view")?["pairing"]["state"], "sharing");
        ask("browser_stop")?;
        ensure!(event()? == "ended", "Desktop revocation was not observed");
        ensure!(!desk.root.join(FILE).exists() && desk.linked_computers().is_empty());
        Ok(())
    };
    let result = check();
    if result.is_err() {
        let _ = worker.kill();
    }
    let status = worker.wait()?;
    reader.join().unwrap();
    result?;
    ensure!(status.success(), "Browser visit failed");
    Ok(())
}
