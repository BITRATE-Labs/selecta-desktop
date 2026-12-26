use super::*;

fn loaded(desk: &Desk) -> Arc<Clip> {
    desk.room.live.lock().mix.clips[0].clone().unwrap()
}

// Two independently mixed desks and a late joiner. Use deterministic fixture
// output to test transport and gating without shipping the inference model in CI.
#[test]
fn studio_loopback_waits_for_each_desk_and_recovers_after_join() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("room.wav");
    let samples = RATE * 2;
    let bytes = samples * 4;
    let mut wave = b"RIFF".to_vec();
    wave.extend((bytes + 36).to_le_bytes());
    wave.extend(b"WAVEfmt \x10\0\0\0\x01\0\x02\0");
    wave.extend(RATE.to_le_bytes());
    wave.extend((RATE * 4).to_le_bytes());
    wave.extend(b"\x04\0\x10\0data");
    wave.extend(bytes.to_le_bytes());
    demo::synth(0, samples as usize, |s| {
        for v in s {
            wave.extend(v.to_le_bytes())
        }
        Ok(())
    })?;
    std::fs::write(&path, wave)?;
    let edit = scan(&path)?;
    let relay = Relay::bind(std::net::Ipv4Addr::LOCALHOST, 0)?;
    let invite = relay.invite();
    thread::spawn(move || relay.run(Duration::from_secs(1)));
    let epoch = Instant::now();
    let a = Desk::open(&invite, 0, Some(&edit), epoch)?;
    a.load(0, &edit)?;
    a.ready(0)?;
    let local = loaded(&a);
    let data = vec![19; detail::BYTES];
    local.detail_publish(0, &data)?;
    // The room drops a report while a lock is busy and the app repeats it, so
    // every wait below repeats it too.
    let report = |desk: &Desk, enabled| {
        let d = desk.board().decks[0];
        desk.room.studio_enabled(0, &d, &loaded(desk), enabled);
    };
    let studio = |s: &Desk| s.board().decks[0].detail.is_some();
    a.wait("single DJ Studio", |s| {
        report(&a, true);
        studio(s)
    })?;
    let b = Desk::open(&invite, 1, None, epoch)?;
    b.ready(0)?;
    a.wait("fallback on join", |s| !studio(s))?;
    let remote = loaded(&b);
    ensure!(remote.remote() && !studio(&b));
    b.wait("source samples", |_| remote.detail_input_ready(0))?;
    ensure!(local.detail_input(0)? == remote.detail_input(0)?);
    ensure!(!remote.detail_ready(0), "Received a prepared split");
    b.room.studio_enabled(0, &b.board().decks[0], &local, true);
    ensure!(
        b.room.status.lock().studio[0].is_none(),
        "Accepted a replaced clip"
    );
    remote.detail_publish(0, &data)?;
    a.wait("Studio on owner", |s| {
        report(&b, true);
        studio(s)
    })?;
    b.wait("Studio on peer", studio)?;
    ensure!(a.board().decks[0].owner == Some(a.who()));
    a.act(0, Op::Parts, 1.)?;
    a.act(0, Op::Play, 0.)?;
    b.wait("Studio playback", |s| {
        let d = s.board().decks[0];
        d.playing && d.detail.is_some() && d.pos > 2400.
    })?;
    a.act(0, Op::Pause, 0.)?;
    a.wait("paused", |s| !s.board().decks[0].playing)?;
    a.wait("peer opted out", |s| {
        report(&b, false);
        !studio(s)
    })?;
    b.wait("Instant on peer", |s| !studio(s))?;
    a.wait("peer resumed", |s| {
        report(&b, true);
        studio(s)
    })?;
    let c = Desk::open(&invite, 3, None, epoch)?;
    c.ready(0)?;
    a.wait("late join", |s| !studio(s))?;
    b.wait("late join on peer", |s| !studio(s))?;
    ensure!(!studio(&c));
    a.act(0, Op::Play, 0.)?;
    c.wait("late join plays", |s| s.board().decks[0].playing)?;
    for desk in [&a, &b, &c] {
        let status = desk.room.status.lock();
        ensure!(status.online && status.reconnects == 0);
    }
    Ok(())
}

#[test]
fn room_starts_with_the_creators_saved_master_and_keeps_it_on_join() -> Result<()> {
    let mut output = selecta_engine::MasterBus::performance();
    output.lift_threshold = -18.;
    output.lift_max = 4.;
    output.ceiling = -0.5;
    let relay = Relay::bind(std::net::Ipv4Addr::LOCALHOST, 0)?.with_output(output);
    let invite = relay.invite();
    thread::spawn(move || relay.run(Duration::from_secs(1)));
    let epoch = Instant::now();
    let host = Desk::open(&invite, 0, None, epoch)?;
    host.wait("creator's master", |s| s.board().output == output)?;
    let peer = Desk::open(&invite, 1, None, epoch)?;
    peer.wait("shared master", |s| s.board().output == output)?;
    assert_eq!(host.board().output, output);
    Ok(())
}
