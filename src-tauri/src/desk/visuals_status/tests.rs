use super::*;

/// The same words the pictures and the window's checks use.
const EXPECTED: &str = include_str!("../../../../Tests/visuals-status.json");

struct World {
    n: Numbers,
    judge: Judge,
    now: Instant,
    at: u64,
    /// Pages that stopped painting.
    frozen: bool,
}
impl World {
    /// Stage is on with one good Orbit page, and OBS is connected with its
    /// source on program. Past the quiet start.
    fn new() -> Self {
        let mut w = Self {
            n: Numbers {
                server: true,
                pages: vec![page("orbit", Some(true))],
                obs: Some(Obs {
                    sources: vec![source(Some(1), true)],
                    ..Obs::default()
                }),
                stream: "idle".into(),
                shows: [None, Some(3)],
                ..Numbers::default()
            },
            judge: Judge::default(),
            now: Instant::now(),
            at: 0,
            frozen: false,
        };
        w.run(30);
        w
    }
    fn run(&mut self, steps: u64) -> Status {
        let mut last = None;
        for _ in 0..steps {
            self.now += seconds(1);
            self.at += 1000;
            if !self.frozen {
                self.n.pages.iter_mut().for_each(|p| p.painted = self.now);
            }
            last = Some(self.judge.judge(&self.n, self.now, self.at));
        }
        last.unwrap()
    }
    fn source(&mut self) -> &mut Source {
        &mut self.n.obs.as_mut().unwrap().sources[0]
    }
    fn live(&mut self) {
        self.n.stream = "live".into();
    }
}
fn page(venue: &str, active: Option<bool>) -> Page {
    let mut p = Page::open(1, &format!("page=0123456789abcdef&host=obs&live={venue}"));
    p.picture = Picture::Scene;
    p.take = 3;
    p.active = active;
    p.visible = active;
    p
}
fn source(venue: Venue, active: bool) -> Source {
    Source {
        venue,
        current: true,
        active,
        showing: active,
        ..Source::default()
    }
}
#[track_caller]
fn check(name: &str, s: &Status) {
    let expected: Value = serde_json::from_str(EXPECTED).unwrap();
    let mut seen = json!(s);
    for key in ["since", "checked", "pages", "streaming"] {
        seen.as_object_mut().unwrap().remove(key);
    }
    assert_eq!(seen, expected[name], "{name}");
}
/// Reaches the named fault after five seconds, not four, and clears after two.
#[track_caller]
fn faults(name: &str, w: &mut World, make: impl Fn(&mut World)) {
    // Past the quiet start, if the last one restarted Stage.
    let good = w.run(30);
    let (n, frozen) = (w.n.clone(), w.frozen);
    make(w);
    let held = w.run(5);
    assert_ne!(held.state, NotShowing, "{name} came too early");
    check(name, &w.run(1));
    (w.n, w.frozen) = (n, frozen);
    assert_eq!(w.run(2).state, NotShowing, "{name} went too early");
    assert_eq!(w.run(1).state, good.state, "{name}");
}

#[test]
fn off_ready_in_obs_and_on_air() {
    let mut w = World::new();
    check("in-obs", &w.run(1));
    // The stream starts and stops at the next answer.
    w.live();
    check("on-air", &w.run(1));
    w.n.stream = "dropping".into();
    assert_eq!(w.run(1).state, OnAir);
    for state in ["stalled", "reconnecting", "stopped", "idle"] {
        w.n.stream = state.into();
        assert_eq!(w.run(1).state, InObs, "{state}");
    }
    w.n.server = false;
    w.n.pages.clear();
    w.source().active = false;
    check("off", &w.run(1));
}
#[test]
fn every_fault_has_its_words_and_waits_its_turn() {
    let w = &mut World::new();
    let bare = |w: &mut World| w.n.pages.clear();
    faults("no-page", w, bare);
    w.live();
    faults("no-page-live", w, bare);
    faults("off-live", w, |w| {
        w.n.pages.clear();
        w.n.server = false;
    });
    // A full house of other pages while OBS is refused one.
    faults("limit", w, |w| {
        w.n.pages = vec![page("simple", None); 4];
        w.n.pages.iter_mut().for_each(|p| p.obs = false);
        w.n.refused = true;
    });
    faults("address", w, |w| {
        w.n.pages.clear();
        w.source().current = false;
    });
    faults("old-look", w, |w| w.source().fixed = true);
    faults("layout", w, |w| w.n.pages[0].picture = Picture::Error);
    faults("no-data", w, |w| w.n.pages[0].picture = Picture::NoData);
    faults("nothing-taken", w, |w| {
        w.n.pages[0].picture = Picture::Nothing;
        w.n.shows[1] = None;
    });
    faults("test", w, |w| w.n.pages[0].picture = Picture::Test);
    // Hidden may be on purpose, so it is never red.
    faults("hidden", w, |w| {
        w.source().active = false;
        w.source().hidden = true;
        w.n.pages[0].active = Some(false);
    });
}
/// The same as `World::new`, with Selecta's own picture instead of a page.
fn sent() -> World {
    let mut w = World::new();
    w.n.pages[0].obs = false;
    w.n.pages[0].spout = true;
    w.n.pages[0].active = None;
    w.source().spout = true;
    w.n.sending = [None, Some(true)];
    w.run(30);
    w
}
#[test]
fn a_picture_through_spout_is_judged_by_its_sender() {
    let w = &mut sent();
    check("in-obs", &w.run(1));
    w.live();
    check("on-air", &w.run(1));
    faults("sender-live", w, |w| w.n.sending[1] = Some(false));
    faults("sender-live", w, |w| w.n.sending[1] = None);
    faults("card-live", w, |w| w.n.blank[1] = true);
    faults("nothing-taken", w, |w| {
        w.n.pages[0].picture = Picture::Nothing;
        w.n.shows[1] = None;
    });
    w.source().showing = false;
    w.source().active = false;
    check("other-scene", &w.run(3));
    w.n.obs.as_mut().unwrap().sources.clear();
    check("not-added", &w.run(3));
    w.n.obs = None;
    w.n.stream.clear();
    check("sending", &w.run(3));
    assert_eq!(json!(w.run(1))["pages"]["browser"], 0);
}
#[test]
fn a_frozen_page_is_told_from_a_working_one() {
    let mut w = World::new();
    w.live();
    w.run(1);
    w.frozen = true;
    // Three seconds without a paint, then the usual five.
    assert_eq!(w.run(8).state, OnAir);
    check("frozen", &w.run(1));
    w.frozen = false;
    w.run(1);
    assert_eq!(w.run(2).state, OnAir);
    // Large clips can use up every connection, so no report gets through.
    w.frozen = true;
    w.n.pages[0].mute = true;
    w.n.shows[1] = Some(4);
    assert_eq!(w.run(60).state, OnAir);
    w.n.pages[0].mute = false;
    assert_eq!(w.run(6).kind, Some(Kind::Frozen));
    w.n.shows[1] = Some(3);
    w.frozen = false;
    assert_eq!(w.run(3).state, OnAir);
    // While OBS hides it a page stops drawing. That is no fault.
    w.frozen = true;
    w.source().active = false;
    w.source().showing = false;
    w.n.pages[0].active = Some(false);
    check("other-scene", &w.run(40));
}
#[test]
fn a_take_that_never_arrives_shows_after_twenty_seconds() {
    let mut w = World::new();
    w.live();
    w.n.shows[1] = Some(4);
    assert_eq!(w.run(20).state, OnAir);
    check("old-scene", &w.run(3));
    w.n.pages[0].take = 4;
    assert_eq!(w.run(3).state, OnAir);
}
#[test]
fn new_takes_do_not_hide_that_none_arrives() {
    let mut w = World::new();
    w.live();
    // Each one fails to load, and the next comes before it is called late.
    for take in 4..8 {
        w.n.shows[1] = Some(take);
        w.run(8);
    }
    assert_eq!(w.run(1).kind, Some(Kind::OldScene));
    // A page that keeps up, a little behind, is well.
    let mut w = World::new();
    for take in 4..60 {
        w.n.shows[1] = Some(take);
        w.n.pages[0].take = take - 1;
        assert_eq!(w.run(1).state, InObs);
    }
}
#[test]
fn a_hidden_copy_of_the_source_is_not_frozen() {
    let mut w = World::new();
    w.live();
    // OBS just opened, so neither page knows where it is.
    w.n.pages[0].active = None;
    let mut copy = page("orbit", None);
    copy.serial = 2;
    w.n.pages.push(copy);
    let sources = &mut w.n.obs.as_mut().unwrap().sources;
    sources.push(source(Some(1), false));
    let paint = |w: &mut World, which: &[usize]| {
        w.frozen = true;
        let mut last = None;
        for _ in 0..12 {
            let next = w.now + seconds(1);
            which.iter().for_each(|i| w.n.pages[*i].painted = next);
            last = Some(w.run(1));
        }
        last.unwrap()
    };
    assert_eq!(paint(&mut w, &[0]).state, OnAir);
    assert_eq!(paint(&mut w, &[]).kind, Some(Kind::Frozen));
    assert_eq!(paint(&mut w, &[0]).state, OnAir);
    // The copy draws in OBS's preview while the one on program hangs.
    w.n.obs.as_mut().unwrap().sources[1].showing = true;
    assert_eq!(paint(&mut w, &[1]).kind, Some(Kind::Frozen));
}
#[test]
fn switching_scenes_goes_to_ready_and_back_without_a_warning() {
    let mut w = World::new();
    w.live();
    assert_eq!(w.run(1).state, OnAir);
    // For a moment OBS and the page disagree.
    w.n.pages[0].active = Some(false);
    assert_eq!(w.run(1).state, OnAir);
    w.source().active = false;
    w.source().showing = false;
    assert_eq!(w.run(2).state, OnAir);
    check("other-scene", &w.run(1));
    // With "Shutdown source when not visible" the page closes too.
    let page = w.n.pages.pop().unwrap();
    check("other-scene", &w.run(60));
    // Back again: OBS says so before the new page has loaded.
    w.source().active = true;
    assert_eq!(w.run(3).state, Ready);
    w.n.pages.push(page);
    w.n.pages[0].active = None;
    w.n.pages[0].picture = Picture::Loading;
    assert_eq!(w.run(1).state, Ready);
    w.n.pages[0].picture = Picture::Scene;
    assert_eq!(w.run(1).state, OnAir);
    // In studio mode only Program counts.
    w.source().active = false;
    w.source().showing = true;
    w.n.pages[0].active = Some(false);
    check("preview", &w.run(3));
}
#[test]
fn a_deleted_source_is_ready_not_a_fault() {
    let mut w = World::new();
    w.n.pages.clear();
    w.n.obs.as_mut().unwrap().sources.clear();
    check("not-added", &w.run(3));
}
#[test]
fn closing_obs_is_a_fault_only_while_streaming() {
    let mut w = World::new();
    let close = |w: &mut World, stream: &str| {
        w.n.pages.clear();
        w.n.obs = None;
        w.n.stream = stream.into();
    };
    let open = w.n.clone();
    close(&mut w, "");
    check("closed", &w.run(60));
    w.n = open.clone();
    w.live();
    assert_eq!(w.run(1).state, OnAir);
    close(&mut w, "lost");
    assert_eq!(w.run(5).state, InObs);
    check("lost", &w.run(1));
    w.n = open.clone();
    assert_eq!(w.run(3).state, InObs);
    // A crash takes the page first, and OBS a moment later.
    w.live();
    w.run(1);
    w.n.pages.clear();
    w.run(2);
    close(&mut w, "lost");
    assert_eq!(w.run(4).kind, Some(Kind::Lost));
    w.n = open.clone();
    w.run(3);
    // OBS hangs, and its page still draws but gets no answer from it.
    w.live();
    w.run(1);
    w.n.obs = None;
    w.n.stream = "lost".into();
    assert_eq!(w.run(6).kind, Some(Kind::Lost));
    // Only the connection broke: the page says the stream goes on.
    w.n.pages[0].streaming = Some(true);
    assert_eq!(w.run(3).state, OnAir);
    w.n = open.clone();
    w.run(3);
    // Stopped first, then closed.
    w.live();
    w.run(1);
    w.n.stream = "stopped".into();
    w.run(1);
    close(&mut w, "stopped");
    assert_eq!(w.run(60).state, Ready);
}
#[test]
fn without_a_connection_to_obs_the_page_speaks_for_itself() {
    let mut w = World::new();
    w.n.obs = None;
    w.n.stream.clear();
    // OBS does not tell a page where it is until that changes.
    w.n.pages[0].active = None;
    w.n.pages[0].streaming = Some(true);
    check("unknown", &w.run(3));
    w.n.pages[0].active = Some(true);
    assert_eq!(w.run(1).state, OnAir);
    w.n.pages[0].streaming = Some(false);
    assert_eq!(w.run(1).state, InObs);
    w.n.pages[0].active = Some(false);
    w.n.pages[0].visible = Some(false);
    check("off-screen", &w.run(3));
    w.n.pages[0].active = Some(true);
    w.frozen = true;
    w.n.pages[0].recording = Some(true);
    // Red while OBS records too.
    check("frozen", &w.run(10));
    w.frozen = false;
    w.n.pages[0].obs = false;
    w.n.pages[0].active = None;
    check("browser", &w.run(3));
    assert_eq!(w.run(3600).state, Ready);
    // OBS was turned away, so what the browser shows is not the news.
    w.n.refused = true;
    let full = w.run(1);
    assert_eq!(full.text, "Too many visuals pages are open. Close one.");
}
#[test]
fn a_page_from_an_earlier_version_is_never_called_working() {
    let mut w = World::new();
    w.n.pages[0].id.clear();
    let s = w.run(3);
    check("older", &s);
    assert_eq!(json!(s.pages), json!({"obs":0,"browser":0,"older":1}));
}
#[test]
fn two_sources_are_on_screen_if_one_is_and_broken_if_one_is() {
    let mut w = World::new();
    w.n.pages.push(page("simple", Some(false)));
    w.n.shows[0] = Some(3);
    let sources = &mut w.n.obs.as_mut().unwrap().sources;
    sources.push(Source {
        hidden: true,
        ..source(Some(0), false)
    });
    assert_eq!(w.run(30).state, InObs);
    // The second is on program too, and has a fault of its own.
    w.n.obs.as_mut().unwrap().sources[1].active = true;
    w.n.pages[1].active = Some(true);
    w.n.pages[1].picture = Picture::NoData;
    assert_eq!(w.run(6).kind, Some(Kind::NoData));
}
#[test]
fn the_start_and_waking_up_are_quiet() {
    let mut w = World::new();
    w.n.server = false;
    w.n.pages.clear();
    w.run(1);
    w.n.server = true;
    // OBS has not opened its page again yet.
    assert_eq!(w.run(20).state, Ready);
    assert_eq!(w.run(1).state, NotShowing);
    let mut w = World::new();
    w.n.pages.clear();
    w.now += seconds(3600);
    // Nobody knows yet, so the good word from before must not stay.
    let woke = w.run(20);
    assert_eq!((woke.state, woke.text.as_str()), (Ready, "Checking OBS."));
    assert_eq!(w.run(1).state, NotShowing);
    // All well: the good word is back with the first answer.
    let mut w = World::new();
    w.now += seconds(3600);
    assert_eq!(w.run(1).state, InObs);
}
#[test]
fn a_fault_that_goes_and_comes_never_flickers() {
    let mut w = World::new();
    let started = w.run(1).since;
    for _ in 0..10 {
        w.n.pages[0].picture = Picture::NoData;
        assert_eq!(w.run(4).state, InObs);
        w.n.pages[0].picture = Picture::Scene;
        assert_eq!(w.run(1).since, started);
    }
    // A second fault takes over at once.
    w.n.pages[0].picture = Picture::NoData;
    let first = w.run(6);
    w.n.pages.clear();
    let second = w.run(1);
    assert_eq!(
        (first.kind, second.kind),
        (Some(Kind::NoData), Some(Kind::NoPage))
    );
    assert!(second.since > first.since);
}
#[test]
fn reports_take_only_known_words() {
    let mut p = Page::open(1, "page=0123456789abcdef&host=obs&live=orbit&spectrum=1");
    assert!(p.obs);
    assert_eq!(p.venue, Some(1));
    // The same line Tests/stage-report.mjs gets from the real page.
    let good = "page=0123456789abcdef&picture=scene&take=3&paints=60&visible=1&active=1&streaming=0&recording=0";
    assert!(p.report(good).is_some());
    assert_eq!(p.leads(), None);
    assert!(p.report(&format!("{good}&scene=lens&next=ink")).is_some());
    assert_eq!(p.leads(), Some(json!({"scene":"lens","next":"ink"})));
    p.painted = Instant::now() - seconds(STILL);
    assert_eq!(p.leads(), None, "it stands still");
    assert!(p.report(&format!("{good}&scene=../x")).is_none());
    assert_eq!((p.picture, p.take), (Picture::Scene, 3));
    assert_eq!((p.active, p.streaming), (Some(true), Some(false)));
    let before = format!("{p:?}");
    for bad in [
        good.replace("scene", "<b>"),
        good.replace("take=3", "take=-1"),
        good.replace("paints=60", "paints=x"),
        good.replace("active=1", "active=yes"),
        String::new(),
    ] {
        assert!(p.report(&bad).is_none(), "{bad}");
        assert_eq!(format!("{p:?}"), before);
    }
    assert_eq!(page_id("page=../../x"), None);
    assert_eq!(venue("live=other"), None);
}
