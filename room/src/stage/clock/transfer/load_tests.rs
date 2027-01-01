//! Simulated room time from publication, excluding decode, UI and rendering.
//! FRIEND's requests or receipts take 80 ms. OWNER is local to the clock.
use super::*;
use selecta_engine::mix::{Alignment, InputSource, OverviewSnap};

const CUE: usize = 8 * PAGE;
const ENTRY: usize = 36 * PAGE;
const TO_DROP: usize = 6 * PAGE;
const DELAY_MS: u64 = 80;
const MS: u64 = RATE as u64 / 1000;

fn rolling() -> Result<(Clock, Key)> {
    let mut c = room();
    let live = select(&mut c, OWNER, 0, 90)?;
    publish(&mut c, live, 0..48)?;
    act(&mut c, OWNER, 0, Op::Play, 0.)?;
    // The playing guard still needs one page.
    let peer = c.participants.get_mut(&FRIEND).unwrap();
    peer.has.get_mut(&live).unwrap()[3] = false;
    Ok((c, live))
}

fn playing_room(source: Actor) -> Result<(Clock, Key)> {
    let (mut c, live) = rolling()?;
    let key = select_at(&mut c, source, 1, 91, CUE)?;
    publish(&mut c, key, 0..0)?;

    // An audience member never acknowledges a single page.
    let listener = Actor::Dj(3);
    let mut ear = Peer::default();
    ear.person.role = listener;
    ear.person.access = Access::Listener;
    ear.person.connected = true;
    ear.person.live = true;
    c.participants.insert(listener, ear);
    c.ack(listener, key, usize::MAX - 1, c.board.decks[1].id)?;

    let needs = c.priority();
    assert_eq!(needs[0].key, live);
    let incoming: Vec<_> = needs.iter().filter(|n| n.key == key).collect();
    assert_eq!(incoming[0].page, CUE / PAGE);
    let rank = c.cache[&key]
        .range(CUE)
        .map(|page| {
            incoming
                .iter()
                .position(|n| n.page == page && n.urgent && !n.spare)
                .unwrap()
                + 1
        })
        .max()
        .unwrap();
    eprintln!("cue window complete at request {rank}");
    assert_eq!(rank, c.cache[&key].range(CUE).len());
    Ok((c, key))
}

fn hint(c: &mut Clock, source: Actor, at: usize) -> Result<()> {
    let d = c.board.decks[1];
    let mut positions = [None; 8];
    positions[0] = Some(at);
    c.command(
        source,
        Msg::BufferHints {
            side: 1,
            id: d.id,
            rev: d.rev,
            positions,
            regions: BufferRegions::default(),
        },
    )
}

fn advance_link(c: &mut Clock, mail: &mut Mail) -> Result<()> {
    deliver(c, mail, DELAY_MS, false)?;
    c.advance(c.now + 2 * MS)?;
    assert!(c.board.decks[0].playing);
    assert_eq!(c.board.decks[0].pos, c.now as f64);
    Ok(())
}

#[test]
fn a_hovered_landing_arrives_sooner_without_seeking_or_interrupting_the_live_deck() -> Result<()> {
    fn elapsed(source: Actor, hover: bool) -> Result<u64> {
        let (mut c, key) = playing_room(source)?;
        // The ordinary sweep needs a bulk output even in the simulated room.
        let receiver = if source == OWNER { FRIEND } else { OWNER };
        let (bulk, _pages) = Port::queued(true, Build::default(), 0)?;
        c.participants.get_mut(&receiver).unwrap().ports.bulk = Some(bulk);
        let mut mail = Mail::new();
        while !c.board.decks[1].ready() {
            ensure!(c.now < u64::from(RATE), "Cue did not arrive");
            advance_link(&mut c, &mut mail)?;
        }
        let start = c.now;
        let at = PAGE * 42;
        let d = c.board.decks[1];
        c.command(
            source,
            Msg::BufferHints {
                side: 1,
                id: d.id,
                rev: d.rev,
                positions: [None; 8],
                regions: BufferRegions {
                    hover: hover.then_some(at),
                    first_drop: None,
                },
            },
        )?;
        while !c.ready_at(key, at) {
            ensure!(
                c.now < start + 3 * u64::from(RATE),
                "Landing did not arrive for {source:?} (hover {hover}), received {:?}",
                c.loading(1).unwrap().available_ranges
            );
            advance_link(&mut c, &mut mail)?;
            assert_eq!(c.board.decks[1].pos, CUE as f64);
            assert!(!c.board.decks[1].playing && c.waiting(1).is_none());
        }
        Ok((c.now - start) / MS)
    }
    for source in [OWNER, FRIEND] {
        let ordinary = elapsed(source, false)?;
        let hovered = elapsed(source, true)?;
        eprintln!("{source:?} simulated ms after Ready: ordinary {ordinary}, hover {hovered}");
        assert!(hovered < ordinary);
    }
    Ok(())
}

#[test]
fn a_warm_cue_page_saves_a_transfer_round() -> Result<()> {
    for source in [OWNER, FRIEND] {
        let mut c = room();
        let key = select_at(&mut c, source, 1, 91, CUE)?;
        let page = CUE / PAGE;
        publish(&mut c, key, page..page + 1)?;
        assert_eq!(c.cache[&key].range(CUE).len() - 1, media::DEPTH);
        let mut mail = Mail::new();
        while !c.board.decks[1].ready() {
            ensure!(c.now < 3 * DELAY_MS * MS, "Cue did not arrive");
            deliver(&mut c, &mut mail, DELAY_MS, false)?;
            c.advance(c.now + 2 * MS)?;
        }
        eprintln!("{source:?} one cue page cached, ready {} ms", c.now / MS);
        assert!(c.now / MS <= DELAY_MS + 6);
        assert!(c.ready_at(key, CUE));
    }
    Ok(())
}

fn request_landing(c: &mut Clock, source: Actor, key: Key) -> Result<()> {
    assert_eq!(c.board.decks[1].pos, CUE as f64);
    assert!(c.ready_at(key, CUE));
    hint(c, source, ENTRY)?;
    let needs = c.priority();
    for page in c.cache[&key].range(ENTRY) {
        assert!(
            needs
                .iter()
                .any(|n| n.key == key && n.page == page && n.spare && !n.urgent)
        );
    }
    Ok(())
}

#[test]
fn cue_then_separate_landing_while_another_deck_plays() -> Result<()> {
    for source in [OWNER, FRIEND] {
        let (mut c, key) = playing_room(source)?;
        let mut mail = Mail::new();
        let mut first = None;
        let mut ready = None;
        while !c.ready_at(key, ENTRY) {
            ensure!(c.now < 2 * u64::from(RATE), "Landing did not arrive");
            advance_link(&mut c, &mut mail)?;
            let d = c.board.decks[1];
            assert!(!d.playing && c.waiting(1).is_none());
            if c.all_have(key, CUE / PAGE, false) {
                first.get_or_insert(c.now / MS);
            }
            if d.ready() && ready.is_none() {
                ready = Some(c.now / MS);
                request_landing(&mut c, source, key)?;
            }
        }

        let first = first.unwrap();
        let ready = ready.unwrap();
        let landing = c.now / MS;
        let view = c.loading(1).unwrap();
        eprintln!(
            "{source:?} simulated ms: first cue page {first}, cue ready {ready}, entry ready {landing}, {} pages",
            view.prepared
        );
        assert!(first < ready && ready < landing);
        assert!(ready <= 2 * DELAY_MS + 8);
        assert!(landing <= ready + 4 * DELAY_MS + 8);
        assert!(view.waiting_on.is_empty());
        assert!(view.available_ranges.len() >= 2);
        for at in [CUE, ENTRY] {
            let range = c.cache[&key].range(at);
            assert!(
                view.available_ranges
                    .iter()
                    .any(|&[a, b]| a <= range.start * PAGE && b >= range.end * PAGE)
            );
        }
        assert!(!c.ready_at(key, 30 * PAGE));
    }
    Ok(())
}

fn align(c: &mut Clock) -> Result<()> {
    let reference = c.board.decks[0];
    let mut m = Change::new(1, Op::AlignPoint, (ENTRY + TO_DROP) as f64).on(&c.board.decks[1]);
    m.align = Some(Alignment {
        leader: 0,
        id: reference.id,
        rev: reference.rev,
        at: TO_DROP as f64,
    });
    c.command(
        OWNER,
        Msg::Action {
            ticket: c.participants[&OWNER].ticket + 1,
            m: Box::new(m),
            card: None,
        },
    )
}

#[test]
fn a_click_on_a_place_works_when_the_load_starts_the_deck_first() -> Result<()> {
    let (mut c, _) = rolling()?;
    let key = select(&mut c, OWNER, 1, 91)?;
    publish(&mut c, key, 0..48)?;
    act(&mut c, OWNER, 1, Op::Sync, 2.)?;
    let stopped = c.board.decks[1];
    let playing = c.board.decks[0];
    let go = |c: &mut Clock, at: usize, click: bool, input: InputSource| {
        let mut m = Change::new(1, Op::AlignPoint, at as f64).on(&stopped);
        m.align = Some(Alignment {
            leader: 0,
            id: playing.id,
            rev: playing.rev,
            at: TO_DROP as f64,
        });
        m.input = input;
        m.mute_on_load = !click;
        m.overview_snap = click.then_some(OverviewSnap::Paused);
        c.command(
            OWNER,
            Msg::Action {
                ticket: c.participants[&OWNER].ticket + 1,
                m: Box::new(m),
                card: None,
            },
        )
    };
    go(&mut c, TO_DROP + 4 * PAGE, false, InputSource::Unknown)?;
    assert!(c.board.decks[1].playing && c.board.decks[1].fader == 0.);
    let before = c.board;
    // The assistant may only start a deck that is still stopped.
    assert!(go(&mut c, TO_DROP + 20 * PAGE, true, InputSource::Unknown).is_err());
    go(&mut c, TO_DROP + 20 * PAGE, true, InputSource::Mouse)?;
    let d = c.board.decks[1];
    assert!(d.playing && d.fader == 0. && d.starts == 1);
    assert_eq!(d.pos, before.decks[1].pos + (16 * PAGE) as f64);
    // Every version that is in the room can repeat the move.
    let event = &c.journal.back().unwrap().event;
    let recorded = event.change.overview_snap;
    assert_eq!(recorded, Some(OverviewSnap::Playing));
    Ok(())
}

#[test]
fn a_confirmed_load_goes_on_when_the_old_track_ends_first() -> Result<()> {
    let (mut c, _) = rolling()?;
    let old = c.board.decks[0];
    c.advance(old.length as u64)?;
    assert!(!c.board.decks[0].playing);
    let id = Id([91; 32]);
    let mut m = Change::select(0, id, Marks::default(), old.rev + 1);
    m.replace_before = Some(old.rev);
    let card = Card {
        id,
        frames: 48 * PAGE,
        ..Card::default()
    };
    c.command(
        OWNER,
        Msg::Action {
            ticket: c.participants[&OWNER].ticket + 1,
            m: Box::new(m),
            card: Some(Box::new(card)),
        },
    )?;
    assert_eq!(c.board.decks[0].id, id);
    Ok(())
}

#[derive(Debug)]
struct Times {
    ready_ms: u64,
    playing_ms: u64,
    after_align_ms: u64,
}

fn start(c: &mut Clock, mail: &mut Mail, key: Key) -> Result<Times> {
    let clicked = c.now;
    while !c.board.decks[1].ready() {
        ensure!(c.now < clicked + RATE as u64, "Cue did not arrive");
        advance_link(c, mail)?;
    }
    let ready = c.now;
    // The two tracks have the same tempo. While the request travels,
    // their matching position advances by the same number of frames.
    let predicted = ENTRY + ready as usize;
    hint(c, OWNER, predicted)?;
    act(c, OWNER, 1, Op::Sync, 2.)?;
    while c.now < ready + DELAY_MS * MS {
        advance_link(c, mail)?;
    }
    let pressed = c.now;
    align(c)?;
    if let Some(wait) = c.waiting(1) {
        let at = wait.on(1).unwrap().pos as usize;
        assert_eq!(at, ENTRY + pressed as usize);
        let needs = c.priority();
        for page in c.cache[&key].range(at) {
            assert!(
                needs
                    .iter()
                    .any(|n| n.key == key && n.page == page && n.urgent)
            );
        }
    }
    while !c.board.decks[1].playing {
        ensure!(c.now < 2 * u64::from(RATE), "Alignment did not start");
        advance_link(c, mail)?;
    }
    let d = c.board.decks[1];
    assert_eq!(d.starts, 1);
    assert_eq!(d.pos, ENTRY as f64 + c.board.decks[0].pos);
    assert!(c.waiting(1).is_none());
    Ok(Times {
        ready_ms: (ready - clicked) / MS,
        playing_ms: (c.now - clicked) / MS,
        after_align_ms: (c.now - pressed) / MS,
    })
}

#[test]
fn alignment_overtakes_predictions_and_starts_at_the_moving_entry() -> Result<()> {
    let (mut c, key) = playing_room(OWNER)?;
    let times = start(&mut c, &mut Mail::new(), key)?;
    eprintln!("No preview: {times:?}");
    Ok(())
}

fn paired_drops(c: &mut Clock) {
    c.board.decks[0].marks.drop = TO_DROP as f64;
    c.board.decks[1].marks.drop = (ENTRY + TO_DROP) as f64;
}

#[test]
fn pending_load_predicts_a_moving_drop_without_changing_either_deck() -> Result<()> {
    let (mut c, key) = playing_room(OWNER)?;
    paired_drops(&mut c);
    let before = c.board;
    let needs = c.priority();
    assert_eq!(c.board, before);
    let pages: Vec<_> = needs.iter().filter(|n| n.key == key).collect();
    eprintln!(
        "predicted pages: {:?}",
        pages.iter().map(|p| p.page).take(18).collect::<Vec<_>>()
    );
    let first = c.cache[&key].range(CUE).len();
    assert_eq!(pages[first].page, ENTRY / PAGE);
    let window = &pages[first..first + c.cache[&key].range(ENTRY).len()];
    assert!(window.iter().all(|n| !n.urgent && n.spare));
    assert!(
        c.cache[&key]
            .range(ENTRY)
            .all(|i| window.iter().any(|n| n.page == i))
    );
    let times = start(&mut c, &mut Mail::new(), key)?;
    eprintln!("Predicted entry: {times:?}");
    assert!(times.ready_ms <= 2 * DELAY_MS + 8);
    assert!(times.after_align_ms <= DELAY_MS + 8);
    Ok(())
}

#[test]
fn paired_drops_arrive_before_a_hint_is_needed() -> Result<()> {
    for source in [OWNER, FRIEND] {
        let (mut c, key) = playing_room(source)?;
        paired_drops(&mut c);
        let mut mail = Mail::new();
        let mut cue = None;
        while !c.ready_at(key, ENTRY + c.now as usize) {
            ensure!(c.now < u64::from(RATE), "Missed the incoming drop");
            advance_link(&mut c, &mut mail)?;
            if c.board.decks[1].ready() {
                cue.get_or_insert(c.now / MS);
            }
        }
        let view = c.loading(1).unwrap();
        eprintln!(
            "{source:?} no hint, cue {cue:?}, moving entry {} ms, {} pages",
            c.now / MS,
            view.prepared
        );
        assert!(cue.is_some_and(|t| t <= 2 * DELAY_MS + 8));
        assert!(c.now / MS <= 5 * DELAY_MS + 16);
        assert_eq!(c.board.decks[1].starts, 0);
        assert!(c.waiting(1).is_none());
        assert!(view.available_ranges.len() >= 2);
        assert!(!c.ready_at(key, 30 * PAGE));
    }
    Ok(())
}

#[test]
fn a_real_seek_overtakes_a_wrong_drop_and_never_starts_playback() -> Result<()> {
    let (mut c, key) = playing_room(OWNER)?;
    paired_drops(&mut c);
    let mut mail = Mail::new();
    while !c.board.decks[1].ready() {
        ensure!(c.now < u64::from(RATE), "Cue did not arrive");
        advance_link(&mut c, &mut mail)?;
    }
    let at = 23 * PAGE;
    act(&mut c, OWNER, 1, Op::Seek, at as f64)?;
    assert!(c.waiting(1).is_some());
    let needs = c.priority();
    let incoming: Vec<_> = needs.iter().filter(|n| n.key == key).collect();
    assert_eq!(incoming[0].page, at / PAGE);
    let required = c.cache[&key].range(at);
    assert!(
        incoming[..required.len()]
            .iter()
            .all(|n| n.urgent && !n.spare && required.contains(&n.page))
    );
    while c.waiting(1).is_some() {
        ensure!(c.now < u64::from(RATE), "Seek did not land");
        advance_link(&mut c, &mut mail)?;
    }
    let d = c.board.decks[1];
    assert_eq!(d.pos, at as f64);
    assert!(!d.playing && d.starts == 0);
    assert!(!c.ready_at(key, ENTRY));
    Ok(())
}

#[test]
fn a_shared_next_drop_works_at_half_or_double_tempo() -> Result<()> {
    use selecta_engine::phrases::{Kind, Origin, PhraseMarker};
    for (reference, incoming) in [(60., 120.), (120., 60.)] {
        let (mut c, key) = playing_room(OWNER)?;
        let gap = 8 * PAGE;
        c.board.decks[0].marks.bpm = reference;
        c.board.decks[1].marks.bpm = incoming;
        c.board.decks[1].marks.drop = (ENTRY + gap) as f64;
        let mark = |at, origin| PhraseMarker {
            at: at as u64,
            kind: Kind::Drop,
            origin,
            bass_at: None,
        };
        c.cue_maps[0].1 = Some(DeckCues {
            phrases: Some(vec![
                mark(0, Origin::Manual),
                mark(gap / 2, Origin::Estimated),
                mark(gap, Origin::Detected),
            ]),
            ..Default::default()
        });
        let needs = c.priority();
        let predicted = needs.iter().find(|n| n.key == key && n.spare).unwrap();
        assert_eq!(predicted.page, ENTRY / PAGE);
        c.board.decks[0].has_grid = Some(false);
        let fallback = c.priority();
        assert_ne!(
            fallback
                .iter()
                .find(|n| n.key == key && n.spare)
                .unwrap()
                .page,
            ENTRY / PAGE
        );
    }
    Ok(())
}

// A controlled experiment with the existing room preview. The cue window
// never changes. For the second window only, aim the synthetic card at a
// different position. The actual alignment points and music stay fixed.
fn prime(c: &mut Clock, stamp: u8, second: usize) -> Result<Key> {
    c.command(
        OWNER,
        Msg::Prime {
            ticket: c.participants[&OWNER].ticket + 1,
            reason: Reason::Hover,
            card: Some(Card {
                id: Id([stamp; 32]),
                frames: 48 * PAGE,
                cue: CUE,
                drop: second,
                ..Default::default()
            }),
        },
    )?;
    let key = c.participants[&OWNER].hints[1].unwrap();
    publish(c, key, 0..0)?;
    Ok(key)
}

fn preview_run(lead_ms: u64, second: usize) -> Result<(Times, usize)> {
    let (mut c, _) = rolling()?;
    let key = prime(&mut c, 91, second)?;
    let mut mail = Mail::new();
    while c.now < lead_ms * MS {
        advance_link(&mut c, &mut mail)?;
    }
    assert_eq!(select_at(&mut c, OWNER, 1, 91, CUE)?, key);
    let prepared = c.loading(1).unwrap().prepared;
    Ok((start(&mut c, &mut mail, key)?, prepared))
}

#[test]
fn equal_preview_budgets_at_the_drop_and_at_the_moving_entry() -> Result<()> {
    // Lead starts when the preview is available to transfer, not at
    // pointer entry. The last case grants perfect knowledge of click time.
    for lead in [160, 600, 1000] {
        let (drop, pages) = preview_run(lead, ENTRY + TO_DROP)?;
        let (now, n) = preview_run(lead, ENTRY)?;
        let (forecast, f) = preview_run(lead, ENTRY + ((lead + DELAY_MS) * MS) as usize)?;
        eprintln!(
            "preview {lead} ms, {pages} pages: drop {drop:?}, current {now:?}, forecast {forecast:?}"
        );
        assert_eq!((n, f), (pages, pages));
        assert_eq!(
            (now.ready_ms, forecast.ready_ms),
            (drop.ready_ms, drop.ready_ms)
        );
        if lead == 600 {
            assert_eq!(forecast.after_align_ms, 0);
            assert!(forecast.playing_ms < drop.playing_ms);
        }
    }
    Ok(())
}

#[test]
fn a_superseded_preview_cannot_prepare_the_next_track() -> Result<()> {
    let (mut c, _) = rolling()?;
    let mut mail = Mail::new();
    let old = prime(&mut c, 91, ENTRY)?;
    while c.now < 40 * MS {
        advance_link(&mut c, &mut mail)?;
    }
    let page = CUE / PAGE;
    assert!(c.participants[&FRIEND].receiving.contains(&(old, page)));
    let new = prime(&mut c, 92, ENTRY)?;
    assert_ne!(old, new);
    assert!(!c.cache.contains_key(&old));
    assert_eq!(select_at(&mut c, OWNER, 1, 92, CUE)?, new);

    // A delayed packet and its acknowledgement cross the replacement.
    let bytes = media::pack(old, page, &vec![[0.125, -0.5]; PAGE]);
    let digest = media::digest(&bytes);
    c.upload(OWNER, bytes, digest)?;
    c.ack(FRIEND, old, page, digest)?;
    assert_eq!(c.loading(1).unwrap().prepared, 0);
    assert!(!c.board.decks[1].ready());
    let times = start(&mut c, &mut mail, new)?;
    eprintln!("Switched preview after 40 ms: {times:?}");
    assert_eq!(c.board.decks[1].id, Id([92; 32]));
    Ok(())
}

#[test]
fn a_closed_fader_rises_only_in_a_silent_room_and_every_engine_agrees() -> Result<()> {
    let mut c = room();
    for (who, side, stamp) in [(OWNER, 0, 41), (FRIEND, 1, 42)] {
        let key = select(&mut c, who, side, stamp)?;
        publish(&mut c, key, 0..12)?;
    }
    act(&mut c, FRIEND, 1, Op::Fader, 0.)?;
    let key = select(&mut c, FRIEND, 1, 43)?;
    publish(&mut c, key, 0..12)?;
    let start = |c: &mut Clock| {
        let mut m = Change::new(1, Op::Play, 0.).on(&c.board.decks[1]);
        m.solo_fader = true;
        let ticket = c.participants[&FRIEND].ticket + 1;
        c.command(
            FRIEND,
            Msg::Action {
                m: Box::new(m),
                card: None,
                ticket,
            },
        )
    };
    act(&mut c, OWNER, 0, Op::Play, 0.)?;
    start(&mut c)?;
    assert!(c.board.decks[1].playing && c.board.decks[1].fader == 0.);
    act(&mut c, FRIEND, 1, Op::Pause, 0.)?;
    act(&mut c, OWNER, 0, Op::Pause, 0.)?;
    let mut peer = c.board;
    start(&mut c)?;
    assert_eq!(c.board.decks[1].fader, 1.);
    // The move travels as sent. A peer that replays it gets the same mix.
    let last = c.journal.back().unwrap().event;
    peer.apply(
        last.who,
        serde_json::from_value(serde_json::to_value(last.change)?)?,
    )?;
    assert_eq!(peer, last.board);
    Ok(())
}
