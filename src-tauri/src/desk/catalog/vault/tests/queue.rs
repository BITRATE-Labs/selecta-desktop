//! Several transfers at the same time.
use super::*;

fn songs(desk: &Desk, home: &Path, count: u32, seconds: u32) -> Vec<Id> {
    let one = |n| {
        add(
            desk,
            &home.join(format!("{seconds}-{n}.wav")),
            seconds,
            50 + n,
        )
    };
    (0..count).map(one).collect()
}
fn play(desk: &Desk, on: bool) {
    let mode = desk.mode.lock();
    let mut live = mode.session().unwrap().live.lock();
    let deck = &mut live.mix.board.decks[0];
    deck.length = if on { usize::MAX >> 16 } else { 0 };
    deck.playing = on;
}
#[test]
fn the_line_holds_a_few_uploads_and_every_one_gets_its_turn() {
    let mb = |n: u64| n << 20;
    let mut line = Line::default();
    // Anything may go by itself.
    assert!(line.enter(1, mb(900), false) && !line.enter(2, 1, false));
    line.leave(1);
    assert!((2..=5).all(|n| line.enter(n, mb(10), false)));
    assert!(!line.enter(6, 1, false));
    line.leave(6);
    line.leave(2);
    // A large one waits first, so a small one can't slip past it.
    assert!(!line.enter(7, mb(60), false) && !line.enter(6, 1, false));
    (3..=6).for_each(|n| line.leave(n));
    assert!(!line.enter(8, 1, false) && line.enter(7, mb(60), false));
    assert!(line.enter(8, mb(4), false) && !line.enter(9, 1, false));
    // A stopped one makes room behind it.
    line.leave(9);
    line.leave(8);
    assert!(line.enter(10, mb(4), false));
    // One at a time while a deck plays, or after the time limit.
    line.leave(10);
    assert!(!line.enter(11, 1, true));
    line.narrow = true;
    assert!(!line.enter(11, 1, false));
    line.leave(7);
    assert!(line.enter(11, 1, true));
}
#[test]
fn several_songs_move_at_once_and_one_by_one_while_a_deck_plays() {
    let fake = Fake::start();
    let (home, one) = desk(&fake);
    fake.held.lock().slow = 80;
    let before = one.generation.load(Ordering::Relaxed);
    let ids = songs(&one, home.path(), 9, 2);
    assert_eq!(
        steps(&ask(&one, json!({"op":"keep","ids":ids}))),
        ["done"; 9]
    );
    assert!((2..=WORKERS).contains(&fake.held.lock().most[0]));
    // The window hears of them together.
    assert_eq!(one.generation.load(Ordering::Relaxed), before + 1);
    play(&one, true);
    fake.held.lock().most = [0; 2];
    fake.held.lock().slow = 5;
    let ids = songs(&one, home.path(), 3, 1);
    assert_eq!(
        steps(&ask(&one, json!({"op":"keep","ids":ids}))),
        ["done"; 3]
    );
    assert_eq!(fake.held.lock().most[0], 1);
    // They started one by one too.
    let held = fake.held.lock();
    let (_, last) = held.log.split_at(held.log.len() - 15);
    let order: Vec<_> = (last.iter().filter_map(|r| r.2["operation"].as_str())).collect();
    assert_eq!(
        order,
        ["ensureFolder", "start", "attach", "commit"].repeat(3)
    );
}
#[test]
fn stop_pause_and_sign_out_end_every_transfer() {
    let fake = Fake::start();
    let (home, one) = desk(&fake);
    let ids = songs(&one, home.path(), 6, 8);
    fake.held.lock().slow = 120;
    let started = |request: Value| {
        let working = one.clone();
        let job = thread::spawn(move || ask(&working, request));
        until(|| {
            let state = ask(&one, json!({"op":"status"}));
            steps(&state).iter().filter(|s| **s == "working").count() == WORKERS
        });
        job
    };
    let job = started(json!({"op":"keep","sync":true,"ids":ids}));
    // Stopped and started again before the workers have noticed. Nobody else
    // may take a file that its worker still holds.
    {
        let mut q = one.vault.lock();
        q.stop();
        q.retry();
        assert_eq!(q.next(), Some(5));
        assert!(q.start(1).is_none());
        q.stop();
    }
    assert_eq!(steps(&job.join().unwrap()), ["stopped"; 6]);
    let job = started(json!({"op":"retry"}));
    hold(&one, true);
    let state = job.join().unwrap();
    assert_eq!(steps(&state), ["waiting"; 6]);
    assert_eq!(
        (&state["running"], &state["held"]),
        (&json!(false), &json!(true))
    );
    assert!(one.account_work.try_write().is_some());
    hold(&one, false);
    let owner = one.services.selecta_member().unwrap();
    let job = started(json!({"op":"continue_sync","member":owner}));
    one.dispatch(json!({"cmd":"selecta","op":"disconnect"}))
        .unwrap();
    assert_eq!(steps(&job.join().unwrap()), [] as [&str; 0]);
    assert!(one.account_work.try_write().is_some());
    assert!(fake.held.lock().entries.is_empty());
}
#[test]
fn a_song_for_a_deck_does_not_wait_for_the_sync() {
    let fake = Fake::start();
    let (home, one) = desk(&fake);
    let song = songs(&one, home.path(), 1, 1)[0];
    ask(&one, json!({"op":"keep","ids":[song]}));
    let (away, two) = desk(&fake);
    let shelf = ask(&two, json!({"op":"list"}));
    let entry = &shelf["folders"][0]["entries"][0]["entry"];
    let long = songs(&two, away.path(), 2, 40);
    // Twenty seconds for each of these.
    play(&two, true);
    let working = two.clone();
    let job = thread::spawn(move || ask(&working, json!({"op":"keep","sync":true,"ids":long})));
    let status = || ask(&two, json!({"op":"status"}));
    until(|| status()["transfers"][0]["step"] == "working");
    let owner = two.services.selecta_member().unwrap();
    ask(
        &two,
        json!({"op":"fetch","member":owner,"id":song,"entry":entry}),
    );
    assert!(two.has(song));
    assert_eq!(steps(&status()), ["done", "working", "waiting"]);
    ask(&two, json!({"op":"stop"}));
    job.join().unwrap();
}
#[test]
fn an_upload_that_took_too_long_beside_others_goes_again_by_itself() {
    use std::sync::atomic::AtomicUsize;
    static CALLS: AtomicUsize = AtomicUsize::new(0);
    // The two on their way together run out of time.
    fn once(url: &url::Url, body: &mut dyn std::io::Read, size: u32) -> Result<(u32, Vec<u8>)> {
        if CALLS.fetch_add(1, Ordering::Relaxed) < 2 {
            thread::sleep(Duration::from_millis(400));
            bail!(crate::https::TOO_SLOW);
        }
        crate::https::upload(url, body, size)
    }
    fn never(_: &url::Url, _: &mut dyn std::io::Read, _: u32) -> Result<(u32, Vec<u8>)> {
        CALLS.fetch_add(1, Ordering::Relaxed);
        bail!(crate::https::TOO_SLOW)
    }
    let fake = Fake::start();
    let open = |upload| {
        let root = tempfile::tempdir().unwrap();
        NEXT.set(Some(fake.uploading(upload)));
        let desk = Desk::new(
            root.path().join("Data"),
            root.path().into(),
            "vault-test".into(),
        );
        (root, desk.unwrap())
    };
    let (home, one) = open(once);
    let ids = songs(&one, home.path(), 2, 1);
    assert_eq!(
        steps(&ask(&one, json!({"op":"keep","ids":ids}))),
        ["done"; 2]
    );
    assert_eq!(CALLS.swap(0, Ordering::Relaxed), 4);
    assert!(one.vault.lock().line.narrow);
    let (home, two) = open(never);
    let ids = songs(&two, home.path(), 1, 2);
    let state = ask(&two, json!({"op":"keep","ids":ids}));
    assert_eq!(state["transfers"][0]["note"], crate::https::TOO_SLOW);
    assert_eq!(CALLS.load(Ordering::Relaxed), 2);
}
#[test]
fn a_file_that_breaks_its_worker_leaves_the_others_alone() {
    fn fragile(url: &url::Url, body: &mut dyn std::io::Read, size: u32) -> Result<(u32, Vec<u8>)> {
        assert!(size < 2 * 48000 * 4, "a broken file");
        crate::https::upload(url, body, size)
    }
    let fake = Fake::start();
    let home = tempfile::tempdir().unwrap();
    NEXT.set(Some(fake.uploading(fragile)));
    let one = Desk::new(
        home.path().join("Data"),
        home.path().into(),
        "vault-test".into(),
    )
    .unwrap();
    let mut ids = songs(&one, home.path(), 5, 2);
    ids.extend(songs(&one, home.path(), 3, 1));
    let state = ask(&one, json!({"op":"keep","ids":ids}));
    assert_eq!(state["running"], false);
    assert_eq!(steps(&state), [&["failed"; 5][..], &["done"; 3]].concat());
    assert_eq!(state["transfers"][0]["note"], "This file couldn’t be read");
    assert!(one.vault.lock().preparing.is_none());
}
#[test]
fn files_wait_for_each_other_when_the_disk_is_nearly_full() {
    let fake = Fake::start();
    let (home, one) = desk(&fake);
    fake.held.lock().slow = 5;
    let ids = songs(&one, home.path(), 3, 12);
    // Room for one temporary copy of 2.3 MB beside the recording.
    one.recordings.place(&one.root.join("Selecta"), 1092 << 20);
    assert_eq!(
        steps(&ask(&one, json!({"op":"keep","ids":ids}))),
        ["done"; 3]
    );
}

/// A measurement, not a check. Forty songs join a Vault of a thousand over a
/// 100 Mbit/s line with 200 ms for each new HTTPS request and its answer.
#[test]
#[ignore = "takes a minute"]
fn how_long_a_sync_takes() {
    let fake = Fake::start();
    let (home, one) = desk(&fake);
    let ids: Vec<_> = (0..40)
        .map(|n| add(&one, &home.path().join(format!("{n}.wav")), 30, n))
        .collect();
    {
        let mut held = fake.held.lock();
        held.entries = (0..1000)
            .map(|n| {
                json!({"entryId":format!("old{n}"),"filename":"Old.wav","sizeBytes":9,
                    "fileSha":format!("{:064x}", n + 1),"fileId":format!("kept{n}")})
            })
            .collect();
        (held.delay, held.rate, held.more) = (200, Some(12_500_000), 49);
    }
    let start = Instant::now();
    ask(&one, json!({"op":"list"}));
    println!("one listing: {:.1} s", start.elapsed().as_secs_f32());
    let start = Instant::now();
    let state = ask(&one, json!({"op":"keep","sync":true,"ids":ids}));
    println!("forty songs: {:.1} s", start.elapsed().as_secs_f32());
    assert_eq!(steps(&state), ["done"; 40]);
}
