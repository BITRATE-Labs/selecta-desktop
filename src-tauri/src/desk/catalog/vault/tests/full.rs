//! A Vault with a limit.
use super::*;

fn starts(fake: &Fake) -> usize {
    let held = fake.held.lock();
    let start = |r: &&(String, String, Value)| r.2["operation"] == "start";
    held.log.iter().filter(start).count()
}

#[test]
fn sync_leaves_out_what_does_not_fit_and_goes_on_when_there_is_room() {
    let fake = Fake::start();
    let (home, one) = desk(&fake);
    let song = |n: u32, seconds| add(&one, &home.path().join(format!("{n}.wav")), seconds, 50 + n);
    let ids = [song(0, 4), song(1, 4), song(2, 4), song(3, 1)];
    let size = |id: Id| one.lib.lookup(id).unwrap().path.metadata().unwrap().len();
    let limit = 2 * size(ids[0]) + size(ids[3]);
    fake.held.lock().limit = Some(limit);
    let keep = || {
        let shelf = ask(&one, json!({"op":"list"}));
        let state = ask(&one, json!({"op":"keep","sync":true,"ids":ids}));
        (shelf["usage"].clone(), state)
    };
    // The third one is too large. The small one behind it still goes.
    let (usage, state) = keep();
    assert_eq!(usage, json!({"usedBytes":0,"limitBytes":limit}));
    assert_eq!(steps(&state), ["done"; 3]);
    assert_eq!(left_out(&state), [("full", "")]);
    // A second batch without a new listing knows what the first one took.
    let state = ask(&one, json!({"op":"keep","sync":true,"ids":[ids[2]]}));
    assert_eq!(left_out(&state), [("full", "")]);
    // Every later look costs no request for it.
    let (usage, state) = keep();
    assert_eq!(usage, json!({"usedBytes":limit,"limitBytes":limit}));
    assert_eq!(left_out(&state).len(), 1);
    assert_eq!(starts(&fake), 3);
    // Somebody removed one on the website.
    fake.held.lock().entries.remove(0);
    let (_, state) = keep();
    assert_eq!(steps(&state)[0], "done");
    assert_eq!(starts(&fake), 4);
}

#[test]
fn a_refusal_stops_the_uploads_and_nothing_else() {
    let fake = Fake::start();
    let (home, one) = desk(&fake);
    let song = |n: u32| add(&one, &home.path().join(format!("{n}.wav")), 1, 50 + n);
    let first = song(0);
    ask(&one, json!({"op":"keep","ids":[first]}));
    // Another computer filled the Vault after this one looked.
    fake.held.lock().limit = Some(1);
    let ids: Vec<_> = (1..9).map(song).collect();
    let state = ask(&one, json!({"op":"keep","sync":true,"ids":ids}));
    assert_eq!(steps(&state), ["failed"; 8]);
    let mut rows = state["transfers"].as_array().unwrap().iter();
    assert!(rows.all(|t| t["note"] == "Vault full"));
    assert!(starts(&fake) <= 1 + WORKERS);
    // What is in it still comes down.
    let (_away, two) = desk(&fake);
    let shelf = ask(&two, json!({"op":"list"}));
    let entry = &shelf["folders"][0]["entries"][0]["entry"];
    assert_eq!(
        steps(&ask(&two, json!({"op":"get","entries":[entry]}))),
        ["done"]
    );
}
