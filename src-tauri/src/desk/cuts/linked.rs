use super::*;
use crate::desk::computers::tests::home;
use selecta_room::stage::{Manage, listen::host::Host};

fn ready(desk: &Desk, expected: SampleCut) -> Result<()> {
    let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
    loop {
        {
            let rack = desk.rack.lock();
            if !rack.loading {
                let pad = rack.pads[0].as_ref().context("Missing pad")?;
                assert_eq!(pad.saved.cut, expected);
                let (cut, audio) = pad.sound()?;
                assert_eq!(cut, expected);
                assert_eq!(audio.id, expected.id());
                return Ok(());
            }
        }
        ensure!(std::time::Instant::now() < until, "Reader did not finish");
        std::thread::yield_now();
    }
}

#[test]
fn replacing_an_imported_loop_commits_its_pad_or_neither_change() -> Result<()> {
    let home = home(3);
    let desk = &home.desk;
    let path = desk.lib.lookup(home.own)?.path;
    let url = url::Url::from_file_path(&path)
        .unwrap()
        .to_string()
        .replace('&', "&amp;");
    let replace = |event: &str| -> Result<()> {
        let xml = format!(
            r#"<DJ_PLAYLISTS Version="1"><COLLECTION Entries="1">
            <TRACK TrackID="5" Name="Test" Location="{url}">{event}</TRACK>
            </COLLECTION></DJ_PLAYLISTS>"#
        );
        fs::write(desk.root.join("Imports/rekordbox.xml"), xml)?;
        desk.library_request("xml", &json!({"method":"choose"}))?;
        Ok(())
    };
    let original = SampleCut {
        source: home.own,
        start: 4800,
        end: 9600,
    };
    replace(r#"<POSITION_MARK Type="4" Num="2" Start="0.1" End="0.2" Name="First"/>"#)?;
    desk.sample_command(
        "sample_edit",
        &json!({"index":0, "cut":original, "marker":"hot-2", "name":"First"}),
    )?;
    assert_eq!(desk.rack.lock().labels()[0]["marker"], "hot-2");
    let moved = r#"<POSITION_MARK Type="4" Num="2" Start="0.25" End="0.5" Name="Second"/>"#;
    let blocked = desk.root.join("collection.tmp");
    fs::create_dir(&blocked)?;
    assert!(replace(moved).is_err());
    fs::remove_dir(blocked)?;
    ready(desk, original)?;
    assert_eq!(
        desk.data.lock().catalog.point(home.own, 2).unwrap().name,
        "First"
    );
    replace(moved)?;
    let next = SampleCut {
        source: home.own,
        start: 12000,
        end: 24000,
    };
    ready(desk, next)?;
    replace("")?;
    ready(desk, next)?;
    let on_disk: Data = serde_json::from_slice(&fs::read(desk.root.join("collection.json"))?)?;
    assert_eq!(
        on_disk.samples[0],
        Some(Saved {
            cut: next,
            name: "Second".into(),
            marker: Some("hot-2".into())
        })
    );
    replace(r#"<POSITION_MARK Type="4" Num="2" Start="0.1" End="0.2" Name=""/>"#)?;
    ready(desk, original)?;
    assert_eq!(desk.rack.lock().labels()[0]["name"], "Second");
    check_unlink(desk, original, replace, moved)
}

fn check_unlink(
    desk: &Desk,
    original: SampleCut,
    replace: impl Fn(&str) -> Result<()>,
    moved: &str,
) -> Result<()> {
    let unlink = json!({"index":0, "cut":original, "unlink":"hot-2"});
    fs::create_dir(desk.root.join("collection.tmp"))?;
    assert!(desk.sample_command("sample_edit", &unlink).is_err());
    fs::remove_dir(desk.root.join("collection.tmp"))?;
    ready(desk, original)?;
    assert_eq!(desk.rack.lock().labels()[0]["marker"], "hot-2");
    desk.sample_command("sample_edit", &unlink)?;
    assert!(desk.sample_command("sample_edit", &unlink).is_err());
    replace(moved)?;
    ready(desk, original)?;
    assert!(desk.rack.lock().labels()[0].get("marker").is_none());
    assert_eq!(desk.rack.lock().labels()[0]["name"], "Second");
    Ok(())
}

#[test]
#[ignore = "two loopback desks with paced output"]
fn two_loopback_desks_keep_the_shared_cut_after_a_local_marker_edit() -> Result<()> {
    let home = home(5);
    let desk = &home.desk;
    let cut = SampleCut {
        source: home.own,
        start: 9000,
        end: 201000,
    };
    let moved = SampleCut { start: 9600, ..cut };
    desk.data
        .lock()
        .catalog
        .local
        .get_mut(&home.own)
        .unwrap()
        .cues[1]
        .end = Some(cut.end.into());
    let mut v = json!({"index":0,"name":"B","cut":cut,"marker":"b"});
    desk.sample_command("sample_edit", &v)?;
    let (owner, guest) = share_cut(desk, cut, &mut v)?;
    let mut hit = guest.session.change(0, Op::Sample, 1.);
    desk.resolve_sample(&guest.session, &mut hit)?;
    assert_eq!(hit.cut, Some(cut));
    guest.session.request(hit)?;
    for dj in [&owner, &guest] {
        dj.wait("pad sounding", 15., |s| {
            s.live.lock().mix.board.sampler.cuts[0] == Some(cut)
        })?;
    }
    {
        let mut data = desk.data.lock();
        let cue = &mut data.catalog.local.get_mut(&home.own).unwrap().cues[1];
        cue.at = moved.start.into();
        cue.name = "New name".into();
        desk.follow_samples(&mut data);
    }
    ready(desk, moved)?;
    for dj in [&owner, &guest] {
        let mut hit = dj.session.change(0, Op::Sample, 1.);
        desk.resolve_sample(&dj.session, &mut hit)?;
        assert_eq!(hit.cut, Some(cut));
        assert_eq!(
            dj.session.status.lock().group.as_ref().unwrap().samples[0].name,
            "B"
        );
        dj.wait("pad finished", 15., |s| {
            s.live.lock().mix.board.sampler.mask == 0
        })?;
    }
    check_mix(&owner, &guest)
}

fn share_cut(desk: &Desk, cut: SampleCut, v: &mut Value) -> Result<(Host, Host)> {
    let owner = Host::start(Library::default(), Default::default(), false)?;
    owner
        .session
        .manage(Manage::OpenControl { enabled: true })?;
    owner.wait("shared controls", 15., |s| {
        s.status
            .lock()
            .group
            .as_ref()
            .is_some_and(|g| g.settings.open_control)
    })?;
    let guest = Host::join(Library::default(), &owner.invite, "Guest", 15.)?;
    v["room"] = json!(true);
    v["previous"] = Value::Null;
    let copy = Edit::prepare(v, |_| false, |id| desk.lib.load(id))?;
    assert!(copy.route(&owner.session, v)?.is_none());
    for dj in [&owner, &guest] {
        dj.wait("shared cut", 15., |s| {
            s.status.lock().group.as_ref().is_some_and(|g| {
                g.samples
                    .iter()
                    .any(|p| p.index == 0 && p.ready && p.cut == cut)
            })
        })?;
    }
    Ok((owner, guest))
}

fn check_mix(owner: &Host, guest: &Host) -> Result<()> {
    let local = owner.witness.lock();
    let remote = guest.witness.lock();
    let mut common = 0;
    for a in local
        .proofs
        .iter()
        .filter(|a| a.envelope.iter().all(|v| *v > 0.))
    {
        if let Some(b) = remote.proofs.iter().find(|b| b.window == a.window) {
            assert_eq!(a.sha256, b.sha256);
            common += 1;
        }
    }
    ensure!(common > 0, "No overlapping full second of audio");
    println!("{common} identical full seconds of the original cut");
    Ok(())
}

fn play_shared_pad(desk: &Desk, first: SampleCut, output: &mut [Output]) -> Result<SampleCut> {
    let id = first.source;
    let sample = selecta_room::stage::RoomPad {
        index: 0,
        key: 1,
        name: "Shared copy".into(),
        cut: first,
        ready: true,
        failed: false,
    };
    let clip = desk.lib.load(id)?;
    let spare = SampleCut {
        start: 18000,
        end: 19000,
        source: id,
    };
    {
        let mode = desk.mode.lock();
        let s = mode.session()?;
        let mut status = s.status.lock();
        status.group = Some(Default::default());
        status.group.as_mut().unwrap().samples.push(sample);
        drop(status);
        let mut live = s.live.lock();
        live.mix.board.decks[2] = Deck {
            id,
            length: 144000,
            rev: 1,
            ..Default::default()
        };
        live.mix.clips[2] = Some(clip.clone());
        live.mix.prepare_sample(first, first.extract(&clip)?)?;
        live.mix.prepare_sample(spare, spare.extract(&clip)?)?;
        drop(live);
        let mut m = s.change(0, Op::Sample, 1.);
        desk.resolve_sample(s, &mut m)?;
        assert_eq!(m.cut, Some(first));
        s.request(m)?;
        s.pump();
        s.live.lock().render(output);
        assert_eq!(s.live.lock().mix.board.sampler.cuts[0], Some(first));
        assert!(output.iter().any(|f| f.sampler[0] != 0.));
    }
    Ok(spare)
}

#[test]
fn edits_in_a_room_update_only_the_saved_rack() -> Result<()> {
    let home = home(3);
    let desk = &home.desk;
    let id = home.own;
    let first = SampleCut {
        source: id,
        start: 9000,
        end: 18000,
    };
    let next = SampleCut {
        source: id,
        start: 9001,
        end: 18001,
    };
    *desk.mode.lock() = Mode::Active(Session::polled(
        Default::default(),
        Default::default(),
        Default::default(),
    ));
    desk.sample_command(
        "sample_edit",
        &json!({"index":0,"cut":first,"name":"B","marker":"b"}),
    )?;
    let mut output = [Output::default(); 64];
    let spare = play_shared_pad(desk, first, &mut output)?;
    let state = |cut: SampleCut, name: &str| {
        json!({"at":cut.start,"end":cut.end,"memory":false,"pad":1,
        "name":name,"art":null,"hidden":false,"note":"","hover":false})
    };
    let put = |was: Value, now: Value| {
        desk.library_request(
            "cues",
            &json!({"action":"put","side":2,"id":id,"rev":1,
        "puts":[{"key":"b","was":was,"now":now}]}),
        )
    };
    let was = state(first, "B");
    let now = state(next, "Moved");
    put(was.clone(), now.clone())?;
    ready(desk, next)?;
    {
        let mode = desk.mode.lock();
        let s = mode.session()?;
        assert_eq!(
            s.status.lock().group.as_ref().unwrap().samples[0].name,
            "Shared copy"
        );
        let mut m = s.change(0, Op::Sample, 1.);
        desk.resolve_sample(s, &mut m)?;
        assert_eq!(m.cut, Some(first));
        let mut live = s.live.lock();
        assert!(!live.mix.sample_ready(&next));
        assert!(live.mix.sample_ready(&spare));
        assert_eq!(live.mix.board.sampler.cuts[0], Some(first));
        live.render(&mut output);
        assert!(output.iter().any(|f| f.sampler[0] != 0.));
    }
    assert!(
        desk.sample_command("sample_edit", &json!({"index":0,"unlink":"b","cut":next}))
            .is_err()
    );
    put(now.clone(), Value::Null)?;
    ready(desk, next)?;
    put(Value::Null, now.clone())?;
    put(now, was)?;
    ready(desk, first)?;
    desk.mode.lock().session()?.status.lock().group = None;
    let mode = desk.mode.lock();
    let s = mode.session()?;
    s.live.lock().mix.board.decks[2] = Deck::default();
    let mut m = s.change(0, Op::Sample, 1.);
    desk.resolve_sample(s, &mut m)?;
    assert_eq!(m.cut, Some(first));
    Ok(())
}
