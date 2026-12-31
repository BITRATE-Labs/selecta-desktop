//! What a pad or an agent asks of the visuals, by the names in
//! src/midi-actions.json. The buttons in Visuals carry the same names.
use super::*;
use visuals_status::Page;

const TAP: Duration = Duration::from_millis(100);

fn names() -> impl Iterator<Item = &'static str> {
    crate::midi::actions("visuals")
        .into_iter()
        .flatten()
        .map(|(name, _)| name.as_str())
}
fn looks() -> impl Iterator<Item = &'static str> {
    names().filter_map(|name| name.strip_prefix("show-"))
}
/// What an agent may ask, as it reads and sends them. Only the DJ holds a
/// blackout. The window keeps a webcam back until the DJ's own Take.
pub(in crate::desk) fn listed() -> Vec<String> {
    names()
        .filter(|name| !name.starts_with("hit-"))
        .map(|name| format!("visuals.{name}"))
        .collect()
}

/// A surface that shows what the Director chooses.
fn directed(zone: &Value) -> bool {
    zone["content"] == "shader"
        && zone["bypassed"] != true
        && zone["scene"].as_str().is_none_or(|scene| scene == "auto")
}

/// The one the Director has in mind, else the next that is switched on.
fn after(direction: &Value, on_air: Option<&Value>) -> Option<String> {
    if let Some(next) = on_air.and_then(|page| page["next"].as_str()) {
        return Some(next.to_owned());
    }
    let now = on_air.map_or(&direction["scene"], |page| &page["scene"]);
    let on: Vec<_> = looks()
        .filter(|look| direction["uses"][*look] != false)
        .collect();
    let at = on.iter().position(|look| now.as_str() == Some(*look));
    on.get(at.map_or(0, |i| (i + 1) % on.len()))
        .map(|look| (*look).to_owned())
}

impl Store {
    /// Asks for a look in memory only: a pad cannot wait for the disk. The next
    /// change in Visuals saves it.
    fn cue(&self, look: &str) {
        let mut held = self.director.lock();
        let mut next = (**held).clone();
        ask(&mut next, look);
        *held = Arc::new(next);
    }
    pub(in crate::desk) fn hold_black(&self, down: bool) {
        let mut black = self.black.lock();
        if down && !black.0 {
            black.1 = Some(Instant::now());
        }
        black.0 = down;
    }
    /// A tap lasts long enough for every page to hear of it.
    pub(in crate::desk) fn black(&self) -> bool {
        let (down, since) = *self.black.lock();
        down || since.is_some_and(|at| at.elapsed() < TAP)
    }
    /// Whether the Director reaches everything on air.
    fn follows(&self) -> bool {
        let shows = self.shows().unwrap_or_default();
        shows.as_object().is_some_and(|shows| {
            !shows.is_empty()
                && shows.values().all(|show| {
                    let zones = show["layout"]["zones"].as_array();
                    zones.is_some_and(|zones| zones.iter().any(directed))
                })
        })
    }
}

impl Desk {
    /// Runs on the MIDI thread, so nothing here waits for the disk. Only the
    /// window can replace a clip or a look that was put on a screen by hand.
    pub(in crate::desk) fn visual_action(&self, name: &str) -> Result<()> {
        ensure!(
            crate::flags::on(crate::flags::Flag::Stage),
            "Stage is unavailable"
        );
        ensure!(names().any(|known| known == name), "Unknown visuals action");
        // The window has the list of scenes.
        if name.starts_with("scene-") {
            self.midi.navigate(&format!("visuals.{name}"), 0, 0);
            return Ok(());
        }
        let follows = self.visuals.follows();
        let look = match name.strip_prefix("show-") {
            Some(look) => look.to_owned(),
            None if !follows => {
                self.midi.navigate("visuals.next", 0, 0);
                return Ok(());
            }
            None => {
                let on_air = self.stage.try_lock().and_then(|link| {
                    let (pages, _) = link.as_ref()?.pages();
                    pages.iter().find_map(Page::leads)
                });
                after(&self.visuals.director(), on_air.as_ref()).context("No visual is on")?
            }
        };
        self.visuals.cue(&look);
        if !follows {
            self.midi.navigate("visuals.follow", 0, 0);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pad_cues_a_look_without_the_disk_and_a_later_change_keeps_it() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let store = Store::open(dir.path());
        store.cue("tunnel");
        store.cue("tunnel");
        assert_eq!(store.director()["scene"], "tunnel");
        assert_eq!(store.director()["asked"], 2);
        assert!(!dir.path().join(OUTPUT).exists());
        store.command(dir.path(), &json!({"action":"director","every":16}))?;
        assert_eq!(
            Store::open(dir.path()).director()["scene"],
            store.director()["scene"]
        );
        Ok(())
    }

    #[test]
    fn the_director_reaches_only_a_picture_that_follows_it() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let store = Store::open(dir.path());
        assert!(!store.follows(), "nothing is on air");
        let take = |zone: Value| {
            store.command(
                dir.path(),
                &json!({"action":"take","venue":"simple","fadeMs":0,
                "layout":{"size":[1280,720],"zones":[zone]}}),
            )
        };
        for (zone, follows) in [
            (json!({"content":"shader","scene":"auto"}), true),
            (json!({"content":"shader"}), true),
            (json!({"content":"shader","scene":"ink"}), false),
            (json!({"content":"shader","bypassed":true}), false),
            (json!({"content":"show"}), false),
        ] {
            take(zone.clone())?;
            assert_eq!(store.follows(), follows, "{zone}");
        }
        Ok(())
    }

    #[test]
    fn a_mapped_pad_changes_the_look_once_and_leaves_the_decks_alone() -> Result<()> {
        let (_root, desk) = crate::desk::agent::tests::desk("visual-pad");
        let before = desk.mode.lock().session()?.planned();
        let press = |target: &str, down: bool| {
            desk.midi_gesture(
                "pads",
                crate::midi::Gesture {
                    other: None,
                    target: target.into(),
                    value: f64::from(u8::from(down)),
                    down,
                    bank: None,
                    fine: false,
                },
            )
        };
        let ops = || -> Vec<String> { desk.midi.drain(true).into_iter().map(|n| n.op).collect() };
        press("visuals.show-tunnel", true)?;
        press("visuals.show-tunnel", false)?;
        assert_eq!(desk.visuals.director()["scene"], "tunnel");
        assert_eq!(desk.visuals.director()["asked"], 1);
        assert_eq!(ops(), ["visuals.follow"], "nothing on air follows yet");
        press("visuals.next", true)?;
        assert_eq!(ops(), ["visuals.next"]);
        press("visuals.scene-3", true)?;
        press("visuals.scene-3", false)?;
        assert_eq!(ops(), ["visuals.scene-3"]);
        assert_eq!(desk.visuals.director()["asked"], 1);
        desk.dispatch(
            json!({"cmd":"visuals","action":"take","venue":"simple","fadeMs":0,
            "layout":{"size":[1280,720],"zones":[{"content":"shader","scene":"auto"}]}}),
        )?;
        press("visuals.show-ink", true)?;
        assert_eq!(desk.visuals.director()["scene"], "ink");
        press("visuals.next", true)?;
        assert_eq!(desk.visuals.director()["scene"], "lens");
        assert!(ops().is_empty());
        assert!(press("visuals.show-nothing", true).is_err());
        press("visuals.hit-black", true)?;
        std::thread::sleep(TAP);
        assert!(desk.visuals.black(), "black for as long as it is held");
        press("visuals.hit-black", false)?;
        assert!(!desk.visuals.black());
        press("visuals.hit-black", true)?;
        press("visuals.hit-black", false)?;
        assert!(desk.visuals.black(), "a tap reaches every page");
        press("visuals.hit-black", true)?;
        desk.release_hardware();
        std::thread::sleep(TAP);
        assert!(!desk.visuals.black(), "a lost controller lets go");
        let now = desk.mode.lock().session()?.planned();
        assert_eq!(json!(now.decks), json!(before.decks));
        Ok(())
    }

    #[test]
    fn next_takes_the_directors_choice_or_the_next_one_switched_on() {
        let first: Vec<_> = looks().take(3).collect();
        let [a, b, c] = first[..] else {
            panic!("three looks")
        };
        let next = |direction: Value, page: Option<Value>| after(&direction, page.as_ref());
        assert_eq!(next(json!({"scene":a}), None).as_deref(), Some(b));
        assert_eq!(
            next(json!({"scene":a,"uses":{b:false}}), None).as_deref(),
            Some(c)
        );
        let last = looks().last().unwrap();
        assert_eq!(next(json!({"scene":last}), None).as_deref(), Some(a));
        assert_eq!(next(json!({}), None).as_deref(), Some(a));
        // What is on the audience's screen counts, not what was asked for last.
        let page = json!({"scene":b,"next":null});
        assert_eq!(next(json!({"scene":a}), Some(page)).as_deref(), Some(c));
        let page = json!({"scene":a,"next":"star"});
        assert_eq!(next(json!({}), Some(page)).as_deref(), Some("star"));
    }
}
