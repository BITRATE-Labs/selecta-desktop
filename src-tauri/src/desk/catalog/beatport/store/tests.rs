use super::*;
#[test]
fn track_metadata_uses_release_dates_and_genres_without_playlist_dates() -> Result<()> {
    let rows = read_page(
        &json!({"results":[
            {"track":{"id":42,"name":"A","publish_date":"2026-12-12","genre":{"name":"Drum & Bass"}}},
            {"track":{"id":43,"name":"B","release":{"release_date":"2026-03-04"}}},
            {"track":{"id":44,"name":"C"},"release_date":"2026-10-10"}
        ]}),
        false,
    )?;
    assert_eq!(rows["rows"][0]["release_date"], "2026-12-12");
    assert_eq!(rows["rows"][0]["genre"], "Drum & Bass");
    assert_eq!(rows["rows"][1]["release_date"], "2026-03-04");
    assert!(rows["rows"][2].get("release_date").is_none());
    Ok(())
}

#[test]
fn formats_normalize_and_hide_links() -> Result<()> {
    let item = json!({"id":874321,"artists":[{"name":"Paper"},{"name":"Leaf"}],"name":"Sun","mix_name":"VIP","length_ms":240500,"bpm":174,"key":{"camelot_letter":"A","camelot_number":6},"url":"do-not-export"});
    let data = json!({"count":2,"results":[{"track":item,"position":0},{"track":item,"position":1}],"next":null});
    let rows = read_page(&data, false)?;
    assert_eq!(rows["rows"][0]["id"], "874321");
    assert_eq!(rows["rows"][1]["artist"], "Paper, Leaf");
    assert_eq!(rows["rows"][0]["title"], "Sun (VIP)");
    assert_eq!(rows["rows"][0]["seconds"], 240.5);
    assert_eq!(rows["rows"][0]["key"], "6A");
    assert!(!rows.to_string().contains("do-not-export"));
    let flat = read_page(&json!({"tracks":[item]}), false)?;
    assert_eq!(flat["rows"][0], rows["rows"][1]);
    // A malformed entry is left out, not a failure.
    assert_eq!(
        read_page(&json!({"results":[{"track":null}]}), false)?["rows"],
        json!([])
    );
    assert!(read_page(&json!({"results":[],"next":"not-empty"}), false).is_err());
    assert!(read_page(&json!({"unknown":[]}), false).is_err());
    let lists = read_page(
        &json!({"results":[{"id":577,"name":"Eight bars","track_count":2}],"next":"https://example.invalid/not-consumed"}),
        true,
    )?;
    assert_eq!(lists["more"], true);
    assert!(!lists.to_string().contains("example.invalid"));
    Ok(())
}

fn tone(n: u64) -> Value {
    json!({"id":7000000+n,"name":format!("Tone {n}"),"artists":[{"name":"Lab"}],"length_ms":180000,"bpm":140})
}
// Serves pages from a map of request path -> response and records requests.
struct Fake {
    pages: HashMap<String, Value>,
    asked: Vec<String>,
}
impl Fake {
    fn get(&mut self, path: &str) -> Result<Value> {
        self.asked.push(path.to_owned());
        self.pages
            .get(path)
            .cloned()
            .with_context(|| format!("no page {path}"))
    }
}
fn fake(pages: Vec<(&str, Value)>) -> Fake {
    Fake {
        pages: pages.into_iter().map(|(k, v)| (k.to_owned(), v)).collect(),
        asked: vec![],
    }
}
const BASE: &str = "/my/playlists/9/tracks/";
fn at(page: usize) -> String {
    Step::Page(page).path(BASE)
}

#[test]
fn reads_alternative_shapes_and_paging() -> Result<()> {
    // `results` with page numbers, entries wrapping the track.
    let entries = |from: u64, to: u64| -> Vec<Value> {
        (from..to)
            .map(|n| json!({"position":n+1,"track":tone(n)}))
            .collect()
    };
    let mut f = fake(vec![
        (
            &at(1),
            json!({"count":75,"next":"https://api.beatport.com/v4/my/playlists/9/tracks/?page=2","results":entries(0,50)}),
        ),
        (
            &at(2),
            json!({"count":75,"next":null,"results":entries(50,75)}),
        ),
    ]);
    let read = read_tracks(&mut |p| f.get(p), BASE)?;
    assert_eq!(
        (read.items.len(), read.skipped, read.listed),
        (75, 0, Some(75))
    );
    assert_eq!(f.asked.len(), 2, "one read when count and positions agree");
    // `items` and a cursor, flat tracks, a total under another name and
    // missing optional fields everywhere.
    let bare = |n: u64| json!({"track_id":7000000+n,"title":format!("Bare {n}")});
    let mut f = fake(vec![
        (
            &at(1),
            json!({"items":[bare(1),bare(2)],"total":3,"next_cursor":"abc=="}),
        ),
        (
            &Step::Cursor("abc==".into()).path(BASE),
            json!({"items":[bare(3)],"total":3}),
        ),
    ]);
    let read = read_tracks(&mut |p| f.get(p), BASE)?;
    assert_eq!(read.items.len(), 3);
    assert_eq!(read.items[2].title, "Bare 3");
    assert_eq!((read.items[0].artist.as_str(), read.items[0].bpm), ("", 0.));
    assert!(f.asked[1].contains("cursor=abc%3D%3D"));
    // A cursor inside a `next` URL is taken as a value, never followed.
    let mut f = fake(vec![
        (
            &at(1),
            json!({"data":{"tracks":[tone(1)]},"next":"https://elsewhere.invalid/x?cursor=k2"}),
        ),
        (
            &Step::Cursor("k2".into()).path(BASE),
            json!({"data":{"tracks":[tone(2)]}}),
        ),
    ]);
    assert_eq!(read_tracks(&mut |p| f.get(p), BASE)?.items.len(), 2);
    assert!(f.asked.iter().all(|p| p.starts_with(BASE)));
    // A bare array with no paging at all.
    let mut f = fake(vec![(&at(1), json!([tone(1), tone(2)]))]);
    assert_eq!(read_tracks(&mut |p| f.get(p), BASE)?.items.len(), 2);
    Ok(())
}

#[test]
fn malformed_entries_are_skipped_and_counted() -> Result<()> {
    let mut f = fake(vec![(
        &at(1),
        json!({"count":5,"results":[
            {"position":1,"track":tone(1)},
            {"position":2,"track":{"id":7000002,"name":""}},
            {"position":3,"track":{"id":"0042","name":"Bad id"}},
            {"position":4,"track":tone(4),"extra":{"deep":[1,2]}},
            {"position":5,"track":"not an object"}
        ]}),
    )]);
    let read = read_tracks(&mut |p| f.get(p), BASE)?;
    assert_eq!((read.items.len(), read.skipped), (2, 3));
    assert_eq!(read.listed, Some(5));
    Ok(())
}

#[test]
fn a_changing_list_is_read_once_more_and_then_refused() -> Result<()> {
    // The count changes between pages: read again; the second read agrees.
    let mut pages = [
        (
            at(1),
            json!({"count":51,"next":"x","results":(0..50).map(tone).collect::<Vec<_>>()}),
        ),
        (at(2), json!({"count":52,"results":[tone(50)]})),
    ];
    let mut f = fake(pages.iter().map(|(k, v)| (k.as_str(), v.clone())).collect());
    let mut calls = 0;
    let read = read_tracks(
        &mut |p| {
            calls += 1;
            if calls > 2 && p == at(2) {
                return Ok(json!({"count":51,"results":[tone(50)]}));
            }
            f.get(p)
        },
        BASE,
    )?;
    assert_eq!((read.items.len(), calls), (51, 4));
    // A gap in positions that does not go away is an error for this list.
    pages[1].1 = json!({"count":51,"results":[{"position":60,"track":tone(50)}]});
    pages[0].1 = json!({"count":51,"next":"x","results":(0..50).map(|n| json!({"position":n+1,"track":tone(n)})).collect::<Vec<_>>()});
    let mut f = fake(pages.iter().map(|(k, v)| (k.as_str(), v.clone())).collect());
    assert!(read_tracks(&mut |p| f.get(p), BASE).is_err());
    assert_eq!(f.asked.len(), 4);
    Ok(())
}

#[test]
fn oversized_playlists_keep_the_first_5000_rows() -> Result<()> {
    let total = LIMIT as u64 + 250;
    let mut read = 0;
    let result = read_tracks(
        &mut |p| {
            let page: u64 = p
                .split("page=")
                .nth(1)
                .unwrap()
                .split('&')
                .next()
                .unwrap()
                .parse()?;
            read += 1;
            let rows: Vec<_> = ((page - 1) * 50..(page * 50).min(total))
                .map(tone)
                .collect();
            Ok(json!({"count":total,"next":(page*50<total).then_some("more"),"results":rows}))
        },
        BASE,
    )?;
    assert_eq!(result.items.len(), LIMIT);
    assert_eq!(result.listed, Some(total));
    assert_eq!(read, LIMIT / 50 + 1);
    Ok(())
}

#[test]
fn playlists_listing_pages_and_versions() -> Result<()> {
    let base = "/my/playlists/";
    let list = |n: u64| json!({"id":100+n,"name":format!("Set {n}"),"track_count":n,"updated_date":"2026-12-01T10:00:00Z"});
    let mut f = fake(vec![
        (
            &Step::Page(1).path(base),
            json!({"count":4,"next":"y","results":[list(1),list(2),{"id":"bad","name":"x"}]}),
        ),
        (
            &Step::Page(2).path(base),
            json!({"count":4,"results":[{"playlist":{"playlist_id":104,"title":"Wrapped"}}]}),
        ),
    ]);
    let (lists, skipped) = read_playlists(&mut |p| f.get(p))?;
    assert_eq!(skipped, 1);
    assert_eq!(
        lists.iter().map(|l| l.id.as_str()).collect::<Vec<_>>(),
        ["101", "102", "104"]
    );
    assert_eq!(lists[0].version.as_deref(), Some("2026-12-01T10:00:00Z|1"));
    // Neither a date nor a count: read on every sync.
    assert_eq!(lists[2].version, None);
    Ok(())
}

#[test]
fn a_sign_in_that_cannot_be_renewed_offline_is_a_lost_connection() {
    let lost = offline(anyhow::anyhow!(crate::https::CONNECTION_ERROR));
    assert!(lost.is::<Offline>());
    assert!(!offline(anyhow::anyhow!("Sign in to Beatport to continue.")).is::<Offline>());
}
