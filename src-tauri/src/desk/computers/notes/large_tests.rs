use super::tests::{exchange, isolated};
use super::*;
use selecta_room::playlists::List;

const KEY: &str = "mine-0000000000000007";

fn seed(a: &Desk, rows: usize, note: &str) -> Result<Vec<String>> {
    let ids: Vec<_> = (0..rows)
        .map(|i| format!("ref:beatport:{}", 1 + i % 113))
        .collect();
    let mut data = a.data.lock();
    let c = &mut data.catalog;
    c.playlists.push(List {
        key: KEY.into(),
        name: "Crate".into(),
        ids: ids.clone(),
        ..Default::default()
    });
    c.settle()?;
    for row in &mut c.shelf.get_mut(KEY).unwrap().rows {
        row.note = note.into();
    }
    Ok(ids)
}

fn on_wire(page: Page) -> Result<Page> {
    let bytes = serde_json::to_vec(&Request::Notes(page))?;
    ensure!(bytes.len() <= 2 * PAGE_BYTES);
    let Request::Notes(page) = serde_json::from_slice(&bytes)? else {
        unreachable!()
    };
    Ok(page)
}

fn synchronize(a: &Desk, b: &Desk) -> Result<usize> {
    let (mut host, mut client) = (Exchange::default(), Exchange::default());
    let mut page = Page::first(b, "a");
    let mut pieces = 0;
    for _ in 0..64 {
        let (answer, _) = host.turn(a, "b", "B", on_wire(page)?)?;
        pieces += usize::from(answer.piece.is_some());
        let (next, done) = client.turn(b, "a", "A", on_wire(answer)?)?;
        if done {
            return Ok(pieces);
        }
        page = next;
    }
    bail!("Sync never settled")
}

#[test]
fn upgraded_peers_recover_a_previously_skipped_list_with_duplicates() -> Result<()> {
    let root = tempfile::tempdir()?;
    let a = isolated(root.path(), "first")?;
    let b = isolated(root.path(), "second")?;
    let ids = seed(&a, 6_003, "")?;
    exchange(&a, &b)?;
    assert!(b.data.lock().catalog.playlists.is_empty());
    assert!(b.data.lock().catalog.heard.contains_key("a"));
    assert!(!b.data.lock().catalog.heard.contains_key(&cursor("a")));
    synchronize(&a, &b)?;
    assert_eq!(b.data.lock().catalog.playlists[0].ids, ids);
    assert!(b.data.lock().catalog.heard.contains_key(&cursor("a")));
    assert_eq!(synchronize(&a, &b)?, 0);
    assert_eq!(b.data.lock().catalog.playlists.len(), 1);
    Ok(())
}

#[test]
#[ignore = "needs a local relay"]
fn linked_computers_exchange_a_playlist_beyond_both_old_limits() -> Result<()> {
    let relay: std::net::SocketAddrV4 = std::env::var("SELECTA_ROOMS_LOCAL")?.parse()?;
    assert!(relay.ip().is_loopback());
    let root = tempfile::tempdir()?;
    let a = isolated(root.path(), "first")?;
    let b = isolated(root.path(), "second")?;
    let note = "detail ".repeat(44);
    let ids = seed(&a, 6_121, &note)?;
    a.store_collection(&mut a.data.lock())?;
    let secret: Secret = rand::random();
    let ab = a.keep_computer("B", &secret, true)?.id;
    let ba = b.keep_computer("A", &secret, false)?.id;
    a.start_computers()?;
    b.start_computers()?;
    let result = super::tests::eventually("large playlist over local relay", || {
        b.data
            .lock()
            .catalog
            .playlists
            .iter()
            .any(|l| l.key == KEY && l.ids == ids)
    });
    let legacy = a.computers.sync.legacy(&ab);
    a.leave_computers();
    b.leave_computers();
    println!("Large playlist took {:?}", result?);
    let data = b.data.lock();
    assert_eq!(data.catalog.shelf[KEY].rows[6_120].note, note);
    assert!(data.catalog.heard.contains_key(&cursor(&ba)));
    assert!(!legacy);
    Ok(())
}

fn interrupt_transfer(a: &Desk, b: &Desk) -> Result<()> {
    let mut host = Exchange::default();
    let mut client = Exchange::default();
    let mut page = Page::first(b, "a");
    for _ in 0..5 {
        let (answer, _) = host.turn(a, "b", "B", on_wire(page)?)?;
        let fragment = answer.piece.is_some();
        let before = Page::first(b, "a");
        let (next, done) = client.turn(b, "a", "A", on_wire(answer)?)?;
        assert!(!done);
        page = next;
        if fragment {
            assert_eq!(before.full, page.full);
            assert_eq!(before.heard, page.heard);
            let (later, _) = host.turn(a, "b", "B", on_wire(page)?)?;
            let mut json = serde_json::to_value(&later)?;
            json["piece"]["offset"] = json!(1);
            assert!(
                client
                    .turn(b, "a", "A", serde_json::from_value(json)?)
                    .is_err()
            );
            assert!(Exchange::default().turn(b, "a", "A", later).is_err());
            return Ok(());
        }
    }
    anyhow::bail!("Expected a playlist fragment")
}

#[test]
fn a_cut_large_list_is_never_applied_or_acknowledged_partway() -> Result<()> {
    let root = tempfile::tempdir()?;
    let a = isolated(root.path(), "first")?;
    let b = isolated(root.path(), "second")?;
    let note = "ø".repeat(24_000);
    let ids = seed(&a, 50, &note)?;
    interrupt_transfer(&a, &b)?;
    assert!(b.data.lock().catalog.playlists.is_empty());
    assert!(synchronize(&a, &b)? >= 3);
    assert_eq!(b.data.lock().catalog.playlists[0].ids, ids);
    assert_eq!(b.data.lock().catalog.shelf[KEY].rows[49].note, note);
    assert_eq!(synchronize(&a, &b)?, 0);
    Ok(())
}
