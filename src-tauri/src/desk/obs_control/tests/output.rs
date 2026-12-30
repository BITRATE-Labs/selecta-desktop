//! Spout or the web page, in a made-up OBS with places, order and filters.
use super::super::output::SENT;
use super::*;

const PAGE: &str = MADE[1].1;
const SPOUT: &str = SENT[1];

/// Stage on, OBS open and connected.
fn evening(studio: Studio) -> (Evening, Box<dyn std::any::Any>) {
    let mut e = Evening::new();
    let (fake, link) = stage::for_test(&e.desk.root);
    *e.desk.stage.lock() = Some(link);
    let token = "b".repeat(32);
    fs::write(
        e.desk.root.join("obs-local.json"),
        json!([5556, token]).to_string(),
    )
    .unwrap();
    e.world.lock().studio = Some(studio);
    // Let the OS choose the port while binding. The stage or another test
    // can take a port that was only probed during Evening::new.
    let (port, task) = open_obs(&e.world);
    e.port = port;
    e.obs = Some(task);
    e.settings(true, "demo");
    (e, Box::new(fake))
}
impl Evening {
    fn check_spout_scene(&self) {
        self.studio(|s| {
            assert_eq!(s.on("Mine"), ["Camera", SPOUT, "Frame"]);
            assert_eq!(s.on(MADE[1].0), [SOUND, SPOUT]);
            assert_eq!(s.set(PAGE)["shutdown"], true);
        });
    }
    fn output(&self) -> Value {
        self.desk.obs_control.lock().retry = None;
        self.act(json!({"action":"watch","venue":"orbit"}))["output"].clone()
    }
    fn try_to(&self, v: Value) -> String {
        self.desk.obs_control(&v).unwrap_err().to_string()
    }
    fn add_orbit(&self) -> Value {
        self.act(json!({"action":"setup","venue":"orbit","width":1280,"fps":0}))
    }
    fn choose(&self, way: &str) -> Value {
        self.act(json!({"action":"output","way":way,"venue":"orbit"}))
    }
    fn studio<T>(&self, f: impl FnOnce(&mut Studio) -> T) -> T {
        f(self.world.lock().studio.as_mut().unwrap())
    }
    fn page(&self) -> Value {
        let base = self.desk.stage.lock().as_ref().unwrap().addr().to_owned();
        json!({"url":stage_url(&base, 1, false),"width":1280,"height":720,"fps":30,
            "fps_custom":true,"is_local_file":false,"shutdown":false})
    }
}
/// How 0.8.0 and the DJ left it: a cropped page between a camera and a frame
/// in the DJ's own scene, and one in Selecta's.
fn earlier(e: &Evening) {
    let page = e.page();
    e.studio(|s| {
        let page = s.input(PAGE, "browser_source", page);
        let sound = json!({"input":"old"});
        let sound = s.input(SOUND, "ffmpeg_source", sound);
        let [camera, frame] = ["Camera", "Frame"].map(|n| s.input(n, "image_source", json!({})));
        s.filters.insert(
            page.clone(),
            vec![
                json!({"filterName":"Warm","filterKind":"color_filter_v2","filterSettings":{"hue":5},"filterEnabled":true}),
                json!({"filterName":"Key","filterKind":"luma_key_filter_v2","filterSettings":{},"filterEnabled":false}),
            ],
        );
        let place = json!({"positionX":40.,"scaleX":1.5,"scaleY":1.5,"cropLeft":20,
            "boundsType":"OBS_BOUNDS_NONE","boundsWidth":0.,"boundsHeight":0.,"width":1920.,"sourceWidth":1280.});
        s.put("Mine", &camera, true, Value::Null);
        s.put("Mine", &page, true, place);
        s.put("Mine", &frame, true, Value::Null);
        s.put(MADE[1].0, &sound, true, Value::Null);
        s.put(MADE[1].0, &page, true, Value::Null);
        s.writes = 0;
    });
}

#[test]
fn reconnect_after_a_port_change_keeps_the_layout_and_waits_for_idle_outputs() {
    let (e, _fake) = evening(Studio::new());
    let base = e.desk.stage.lock().as_ref().unwrap().addr().to_owned();
    let token = base.split('/').nth(3).unwrap();
    let old = format!("http://127.0.0.1:1024/{token}/");
    let fixed = "?layout=custom&clear=1";
    e.studio(|s| {
        let page = s.input(
            MADE[0].1,
            "browser_source",
            json!({"url":format!("{old}{fixed}"),"width":960}),
        );
        let orbit = s.input(
            PAGE,
            "browser_source",
            json!({"url":format!("{old}?live=orbit&build=0.8.0")}),
        );
        let sound = s.input(
            SOUND,
            "ffmpeg_source",
            json!({"input":HEARD.replace(":5556/", ":5558/"),"is_local_file":false,"input_format":"wav"}),
        );
        s.put(MADE[0].0, &page, true, Value::Null);
        s.put(MADE[0].0, &sound, true, Value::Null);
        s.put(MADE[1].0, &orbit, true, Value::Null);
        s.live = true;
    });
    e.now();
    assert_eq!(
        e.act(json!({"action":"startup"})),
        json!({"stage":true,"sound":true})
    );
    for action in ["refreshStage", "refreshSound"] {
        assert!(
            e.desk
                .obs_control(&json!({"action":action}))
                .unwrap_err()
                .to_string()
                .contains("Repair")
        );
    }
    e.studio(|s| {
        assert_eq!(s.writes, 0);
        s.live = false;
    });
    for _ in 0..2 {
        e.act(json!({"action":"refreshStage"}));
        e.act(json!({"action":"refreshSound"}));
    }
    e.studio(|s| {
        assert_eq!(s.writes, 3);
        assert_eq!(
            s.set(MADE[0].1),
            &json!({"url":format!("{base}{fixed}"),"width":960})
        );
        assert_eq!(s.set(PAGE)["url"], stage_url(&base, 1, false));
        assert_eq!(
            s.set(SOUND),
            &json!({"input":HEARD,"is_local_file":false,"input_format":"wav"})
        );
    });
}

#[test]
fn a_new_dj_gets_one_picture_through_spout() {
    let (e, _fake) = evening(Studio::new());
    // Nothing is sent before OBS has said what it can take.
    e.world.lock().busy = true;
    assert_eq!((e.output()["way"]).as_str(), Some("page"));
    e.world.lock().busy = false;
    let now = e.output();
    assert_eq!(
        (&now["way"], &now["plugin"]),
        (&json!("spout"), &json!(true))
    );
    assert_eq!(e.add_orbit()["scene"], MADE[1].0);
    e.studio(|s| {
        assert_eq!(
            s.set(SPOUT),
            &json!({"spoutsenders":"Selecta Orbit","compositemode":1})
        );
        assert_eq!(s.on(MADE[1].0), [SOUND, SPOUT]);
        assert_eq!(s.id(PAGE), None);
        s.writes = 0;
    });
    e.add_orbit();
    assert_eq!(e.studio(|s| s.writes), 0);
    // The status follows the sender, not a page in OBS.
    let seen = |e: &Evening| {
        let mut control = e.desk.obs_control.lock();
        let seen = e.desk.watch_visuals(&mut control);
        (
            seen["visuals"]["pages"]["obs"].clone(),
            control.found.clone(),
        )
    };
    let (pages, found) = seen(&e);
    assert_eq!(pages, 0);
    let source = found.unwrap().1.sources[0];
    assert!(source.active && source.spout && !source.parked);
    // A clear background needs OBS to know.
    e.act(json!({"action":"output","transparent":true}));
    assert_eq!(e.studio(|s| s.set(SPOUT)["compositemode"].clone()), 4);
    assert_eq!(e.output()["transparent"], true);
    for wrong in [
        json!({"way":"native"}),
        json!({"rate":45}),
        json!({"transparent":1}),
    ] {
        let mut wrong = wrong;
        wrong["action"] = json!("output");
        e.try_to(wrong);
    }
}
#[test]
fn without_the_plugin_the_web_page_stays() {
    let mut studio = Studio::new();
    studio.plugin = false;
    let (e, _fake) = evening(studio);
    let now = e.output();
    assert_eq!(
        (&now["way"], &now["plugin"], &now["senders"]),
        (&json!("page"), &json!(false), &json!([]))
    );
    e.add_orbit();
    assert_eq!(
        e.studio(|s| s.on(MADE[1].0).concat()),
        SOUND.to_owned() + PAGE
    );
    let said = e.try_to(json!({"action":"output","way":"spout","venue":"orbit"}));
    assert_eq!(said, "OBS has no Spout plugin.");
    assert_eq!(e.output()["way"], "page");
}
#[test]
fn an_earlier_dj_keeps_the_page_and_moves_there_and_back() {
    let (e, _fake) = evening(Studio::new());
    earlier(&e);
    assert_eq!(e.output()["way"], "page");
    assert_eq!(e.studio(|s| s.writes), 0);
    assert_eq!(e.choose("spout")["way"], "spout");
    let place = |e: &Evening, name: &str| {
        e.studio(|s| {
            let id = s.id(name).unwrap();
            let item = s.items("Mine").iter().find(|i| i["sourceUuid"] == id);
            item.unwrap()["sceneItemTransform"].clone()
        })
    };
    e.studio(|s| {
        assert_eq!(s.on("Mine"), ["Camera", SPOUT, "Frame"]);
        assert_eq!(s.on(MADE[1].0), [SOUND, SPOUT]);
        assert_eq!(s.set(PAGE)["shutdown"], true);
        // The sound is not part of this.
        assert_eq!(s.set(SOUND)["input"], "old");
        let id = s.id(SPOUT).unwrap();
        let names: Vec<_> = s.filters[&id]
            .iter()
            .map(|f| {
                (
                    f["filterName"].as_str().unwrap(),
                    f["filterEnabled"] == true,
                )
            })
            .collect();
        assert_eq!(names, [("Warm", true), ("Key", false)]);
    });
    // 1920 wide instead of 1280, and as large on screen as before.
    let to = place(&e, SPOUT);
    assert_eq!(
        (&to["positionX"], &to["scaleX"], &to["cropLeft"]),
        (&json!(40.), &json!(1.), &json!(30))
    );
    // The page left behind is not a hidden source.
    assert_eq!(e.output()["way"], "spout");
    let sources = &e.desk.obs_control.lock().found.clone().unwrap().1.sources;
    assert_eq!(sources.len(), 1);

    e.choose("page");
    e.studio(|s| {
        assert_eq!(s.on("Mine"), ["Camera", PAGE, "Frame"]);
        assert_eq!(s.on(MADE[1].0), [SOUND, PAGE]);
        assert_eq!(s.set(PAGE)["shutdown"], false);
        assert_eq!(s.set(PAGE)["fps"], 30);
    });
    let back = place(&e, PAGE);
    assert_eq!(
        (&back["scaleX"], &back["cropLeft"]),
        (&json!(1.5), &json!(20))
    );
    assert_eq!(e.output()["senders"], json!([]));
}
#[test]
fn a_deliberate_switch_finds_a_page_added_since_the_last_watch() {
    let (e, _fake) = evening(Studio::new());
    e.output();
    // The open collection kept its name. The DJ restored the previous page.
    earlier(&e);
    e.choose("spout");
    e.check_spout_scene();
}
#[test]
fn spout_rechecks_the_existing_obs_after_a_lost_watch() {
    let (e, _fake) = evening(Studio::new());
    earlier(&e);
    e.output();
    e.desk.obs_control.lock().lost();

    let now = e.choose("spout");
    assert_eq!(now["always"], json!([]));
    e.check_spout_scene();
}

#[test]
fn a_dropped_obs_socket_cannot_bypass_the_live_switch_guard() {
    let (e, _fake) = evening(Studio::new());
    earlier(&e);
    e.output();
    e.desk.obs_control.lock().lost();
    e.studio(|s| s.live = true);

    let err = e.try_to(json!({"action":"output","way":"spout","venue":"orbit"}));
    assert!(err.contains("OBS is live"));
    assert_eq!(e.studio(|s| s.writes), 0);
    assert_eq!(e.output()["always"], json!([]));
}

#[test]
fn the_web_page_as_a_choice_is_kept() {
    let (e, _fake) = evening(Studio::new());
    earlier(&e);
    e.output();
    e.choose("page");
    // Other settings are kept beside it.
    let limit = json!({"action":"limit","on":false});
    e.desk.visuals.command(&e.desk.root, &limit).unwrap();
    e.reopen_selecta();
    assert_eq!(e.output()["way"], "page");
    assert_eq!(e.studio(|s| s.writes), 0);
}
#[test]
fn nothing_moves_while_obs_is_live_or_in_a_group() {
    let (e, _fake) = evening(Studio::new());
    earlier(&e);
    e.studio(|s| s.live = true);
    e.output();
    let to = json!({"action":"output","way":"spout","venue":"orbit"});
    assert_eq!(e.try_to(to.clone()), "OBS is live. Switch when it is off.");
    e.studio(|s| {
        s.live = false;
        let page = s.id(PAGE).unwrap();
        s.put("Mine", "group-1", true, Value::Null);
        s.put("group-1", &page, true, Value::Null);
    });
    let said = e.try_to(to);
    assert!(said.contains("group"), "{said}");
    assert_eq!(e.studio(|s| s.writes), 0);
}
#[test]
fn another_graphics_card_goes_back_to_the_web_page() {
    // For a DJ who had the page, and for one who had nothing.
    for had in [true, false] {
        let mut studio = Studio::new();
        studio.same_card = false;
        let (e, _fake) = evening(studio);
        if had {
            earlier(&e);
            e.output();
            e.choose("spout");
        } else {
            e.output();
            e.add_orbit();
        }
        let now = e.output();
        assert_eq!(
            (&now["way"], &now["note"]),
            (&json!("page"), &json!("card"))
        );
        assert_eq!(
            e.studio(|s| s.on(MADE[1].0).concat()),
            SOUND.to_owned() + PAGE
        );
        assert_eq!(e.studio(|s| s.set(PAGE)["shutdown"].clone()), false);
        assert_eq!(now["senders"], json!([]));
    }
}
#[test]
fn the_web_page_takes_over_even_live_when_the_picture_stays_away() {
    let (e, _fake) = evening(Studio::new());
    e.output();
    e.add_orbit();
    e.output();
    e.studio(|s| s.live = true);
    e.desk.stage.lock().as_ref().unwrap().lose();
    assert_eq!(later(&e, 0)["way"], "spout");
    assert_eq!(later(&e, 13)["way"], "spout");
    let now = later(&e, 2);
    assert_eq!(
        (&now["way"], &now["note"]),
        (&json!("page"), &json!("stopped"))
    );
    assert_eq!(
        e.studio(|s| s.on(MADE[1].0).concat()),
        SOUND.to_owned() + PAGE
    );
    // It stays there, and the way back is the DJ's.
    e.studio(|s| s.live = false);
    let now = e.output();
    assert_eq!((&now["way"], &now["senders"]), (&json!("page"), &json!([])));
    assert_eq!(e.choose("spout")["note"], Value::Null);
    assert_eq!(
        e.studio(|s| s.on(MADE[1].0).concat()),
        SOUND.to_owned() + SPOUT
    );
}

/// The next answer, `ago` seconds later.
fn later(e: &Evening, ago: u64) -> Value {
    pass(e, ago);
    e.output()
}
fn pass(e: &Evening, ago: u64) {
    let out = &mut e.desk.obs_control.lock().out;
    let silent = out.silent.iter_mut().flatten();
    let looks = out.looks.iter_mut().flatten().map(|l| &mut l.at);
    silent
        .chain(looks)
        .for_each(|t| *t -= Duration::from_secs(ago));
}
fn lose(e: &Evening) {
    e.desk.stage.lock().as_ref().unwrap().lose();
}
/// Names of what is sent now.
fn sent(now: &Value) -> Vec<&str> {
    let all = now["senders"].as_array().unwrap().iter();
    all.map(|s| s["name"].as_str().unwrap()).collect()
}
#[test]
fn a_clear_background_is_looked_at_too() {
    let (e, _fake) = evening(Studio::new());
    e.act(json!({"action":"output","transparent":true}));
    earlier(&e);
    e.studio(|s| s.same_card = false);
    e.output();
    let now = e.choose("spout");
    assert_eq!(
        (&now["way"], &now["note"]),
        (&json!("page"), &json!("card"))
    );
    assert_eq!(
        e.studio(|s| s.on("Mine").concat()),
        format!("Camera{PAGE}Frame")
    );
    assert_eq!(e.studio(|s| s.set(PAGE)["shutdown"].clone()), false);
}
#[test]
fn obs_that_loses_the_picture_later_gets_the_web_page() {
    for clear in [false, true] {
        let (e, _fake) = evening(Studio::new());
        e.output();
        e.act(json!({"action":"output","transparent":clear}));
        e.add_orbit();
        assert_eq!(e.output()["way"], "spout");
        // The driver came back on the other card, mid-show.
        e.studio(|s| (s.live, s.same_card) = (true, false));
        later(&e, 11);
        let now = later(&e, 16);
        assert_eq!(
            (&now["way"], &now["note"]),
            (&json!("page"), &json!("stopped")),
            "{clear}"
        );
    }
}
#[test]
fn a_dark_scene_behind_a_filter_is_no_fault() {
    let (e, _fake) = evening(Studio::new());
    earlier(&e);
    e.output();
    e.choose("spout");
    e.studio(|s| (s.live, s.dark) = (true, true));
    for _ in 0..4 {
        assert_eq!(later(&e, 16)["way"], "spout");
    }
}
#[test]
fn what_is_sent_does_not_follow_the_open_venue() {
    let (e, _fake) = evening(Studio::new());
    let full = || e.act(json!({"action":"watch","venue":"simple"}))["output"].clone();
    // Nobody takes it, so nothing is drawn.
    let now = e.output();
    assert_eq!((&now["way"], sent(&now).len()), (&json!("spout"), 0));
    // For Resolume: the DJ says so, and it stays.
    let now = e.choose("spout");
    assert_eq!(sent(&now), ["Selecta Orbit"]);
    assert_eq!(sent(&full()), ["Selecta Orbit"]);
    e.reopen_selecta();
    e.studio(|s| s.collection = "Other");
    assert_eq!(sent(&full()), ["Selecta Orbit"]);
    let always =
        |venue: &str, on: bool| e.act(json!({"action":"output","venue":venue,"always":on}));
    let now = always("simple", true);
    assert_eq!(now["always"], json!(["simple", "orbit"]));
    assert_eq!(sent(&now), ["Selecta", "Selecta Orbit"]);
    let now = always("orbit", false);
    assert_eq!(sent(&now), ["Selecta"]);
    // OBS needs no promise.
    e.add_orbit();
    assert_eq!(sent(&full()), ["Selecta", "Selecta Orbit"]);
    assert_eq!(sent(&always("simple", false)), ["Selecta Orbit"]);
    always("simple", true);
    let now = e.choose("page");
    assert_eq!((&now["always"], sent(&now).len()), (&json!([]), 0));
}
#[test]
fn nothing_changes_live_whoever_named_the_source() {
    let (e, _fake) = evening(Studio::new());
    e.output();
    e.add_orbit();
    e.studio(|s| {
        s.rename(SPOUT, "Visuals");
        s.live = true;
    });
    e.reopen_selecta();
    assert_eq!(sent(&e.output()), ["Selecta Orbit"]);
    for change in [json!({"rate":60}), json!({"transparent":true})] {
        let mut ask = change;
        ask["action"] = json!("output");
        ask["venue"] = json!("orbit");
        assert_eq!(e.try_to(ask), "OBS is live. Switch when it is off.");
    }
    let now = e.output();
    assert_eq!(
        (&now["rate"], &now["transparent"]),
        (&json!(30), &json!(false))
    );
}
#[test]
fn the_web_page_takes_over_from_a_source_the_dj_named() {
    let (e, _fake) = evening(Studio::new());
    earlier(&e);
    e.output();
    e.choose("spout");
    e.studio(|s| {
        s.rename(SPOUT, "Visuals");
        s.live = true;
    });
    e.reopen_selecta();
    e.output();
    lose(&e);
    e.output();
    let now = later(&e, 16);
    assert_eq!(
        (&now["way"], &now["note"]),
        (&json!("page"), &json!("stopped"))
    );
    e.studio(|s| {
        assert_eq!(s.on("Mine"), ["Camera", PAGE, "Frame"]);
        assert_eq!(s.set(PAGE)["shutdown"], false);
    });
}
#[test]
fn the_web_page_takes_over_above_a_group() {
    for press in [false, true] {
        let (e, _fake) = evening(Studio::new());
        e.output();
        e.add_orbit();
        e.studio(|s| {
            let spout = s.id(SPOUT).unwrap();
            let camera = s.input("Camera", "image_source", json!({}));
            // The DJ's own scene, first in the list and on program.
            s.scenes.insert(0, ("Mine".into(), vec![]));
            let group = json!({"positionX":100.,"positionY":50.,"scaleX":0.5,"scaleY":0.5,
                "rotation":0.,"boundsType":"OBS_BOUNDS_NONE","boundsWidth":0.});
            s.put("Mine", "group-1", true, group);
            s.put("Mine", &camera, true, Value::Null);
            let inside = json!({"positionX":20.,"positionY":0.,"scaleX":1.,"scaleY":1.,
                "rotation":0.,"boundsType":"OBS_BOUNDS_NONE","boundsWidth":0.});
            s.put("group-1", &spout, true, inside);
            s.live = true;
        });
        e.reopen_selecta();
        e.output();
        lose(&e);
        e.output();
        let now = if press {
            e.choose("page")
        } else {
            later(&e, 16)
        };
        assert_eq!(now["way"], "page", "{now}");
        e.studio(|s| {
            assert_eq!(s.on("Mine"), [PAGE, "Camera"]);
            assert_eq!(s.on("group-1"), [""; 0]);
            let page = s.id(PAGE).unwrap();
            let item = s.items("Mine").iter().find(|i| i["sourceUuid"] == page);
            let place = &item.unwrap()["sceneItemTransform"];
            assert_eq!(
                (&place["positionX"], &place["positionY"], &place["scaleX"]),
                (&json!(110.), &json!(50.), &json!(0.5))
            );
        });
    }
}
#[test]
fn a_takeover_that_reaches_nothing_is_not_called_one() {
    let (e, _fake) = evening(Studio::new());
    e.output();
    e.add_orbit();
    e.output();
    // On program by a way that OBS does not tell.
    e.studio(|s| {
        let spout = s.id(SPOUT).unwrap();
        s.hidden_way = Some(spout.clone());
        s.scenes[0].1.retain(|i| i["sourceUuid"] != spout);
        s.live = true;
        s.writes = 0;
    });
    lose(&e);
    e.output();
    let now = later(&e, 41);
    assert_eq!((&now["way"], &now["note"]), (&json!("spout"), &Value::Null));
    assert_eq!(e.studio(|s| s.writes), 0);
}
#[test]
fn another_scene_collection_is_noticed_at_once() {
    let (e, _fake) = evening(Studio::new());
    e.output();
    e.add_orbit();
    let kept = e.studio(|s| {
        s.collection = "Empty";
        (
            std::mem::take(&mut s.inputs),
            std::mem::take(&mut s.scenes[0].1),
        )
    });
    e.output();
    assert_eq!(sent(&e.output()).len(), 0);
    e.studio(|s| {
        s.collection = "Rehearsal";
        (s.inputs, s.scenes[0].1) = kept;
    });
    e.output();
    assert_eq!(sent(&e.output()), ["Selecta Orbit"]);
}
/// The DJ's own scene is on program with one look, and Selecta's other scene
/// has the other.
fn both(e: &Evening) {
    e.output();
    e.add_orbit();
    e.act(json!({"action":"setup","venue":"simple","width":1280,"fps":0}));
}
#[test]
fn a_full_graphics_card_draws_what_is_on_program() {
    let (e, _fake) = evening(Studio::new());
    both(&e);
    assert_eq!(sent(&e.output()), ["Selecta", "Selecta Orbit"]);
    let sending = |now: &Value| {
        let all = now["senders"].as_array().unwrap().iter();
        all.map(|s| s["sending"] == true).collect::<Vec<_>>()
    };
    // Orbit is on program. Full frame, first in the list, only waits.
    let pretend = |full| {
        let mut stage = e.desk.stage.lock();
        stage.as_mut().unwrap().pretend(full, false);
    };
    let restart = || {
        let mut stage = e.desk.stage.lock();
        let needs = [stage::Need::Nobody; 2];
        stage.as_mut().unwrap().send(&e.desk.root, needs, 30, false);
    };
    restart();
    pretend(true);
    let now = e.output();
    assert_eq!(sending(&now), [false, true], "{now}");
    // OBS goes to the other one, and that is drawn instead.
    e.studio(|s| s.scenes.swap(0, 1));
    assert_eq!(sending(&e.output()), [true, false]);
    assert_eq!(sending(&e.output()), [true, false]);
    // What the DJ always wants stays.
    e.act(json!({"action":"output","venue":"simple","always":true}));
    e.studio(|s| s.scenes.swap(0, 1));
    assert_eq!(sending(&e.output()), [true, false]);
    pretend(false);
    assert_eq!(sending(&e.output()), [true, true]);
}
#[test]
fn a_second_selecta_leaves_the_first_ones_picture_in_obs() {
    let (e, _fake) = evening(Studio::new());
    e.output();
    e.add_orbit();
    e.output();
    e.studio(|s| (s.live, s.writes) = (true, 0));
    e.desk.stage.lock().as_mut().unwrap().pretend(false, true);
    for _ in 0..4 {
        let now = later(&e, 60);
        assert_eq!(now["way"], "spout");
        let sender = &now["senders"][0];
        assert_eq!(
            (&sender["sending"], &sender["fault"]),
            (&json!(false), &json!(stage::TAKEN))
        );
    }
    assert_eq!(e.studio(|s| s.writes), 0);
}
