//! The window keeps the library it read once and adds each named change to it.
//! If a change named too little, a row there would stay wrong until something
//! else makes it read everything.
use super::*;

/// What the window takes from an answer. `src/library-answer.ts` does this to
/// the rows it already shows.
fn add(library: &mut Value, answer: &Value) {
    library["generation"] = answer["generation"].clone();
    for track in answer["tracks"].as_array().unwrap() {
        let id = track["id"].as_str().unwrap();
        let songs = library["songs"].as_array_mut().unwrap();
        if let Some(song) = songs.iter_mut().find(|s| s["id"] == id) {
            *song = track["file"].clone();
        }
        for (part, now) in [("local", &track["mine"]), ("notes", &track["notes"])] {
            let all = library["catalog"].as_object_mut().unwrap();
            let all = all.entry(part).or_insert_with(|| json!({}));
            if now.is_null() {
                all.as_object_mut().unwrap().remove(id);
            } else {
                all[id] = now.clone();
            }
        }
    }
    let lists = library["catalog"]["playlists"].as_array_mut().unwrap();
    for list in answer["lists"].as_array().unwrap() {
        let mut now = json!({"folder":[],"key":list["key"]});
        if list["created"] == true {
            lists.insert(0, now.clone());
        }
        let at = lists.iter().position(|l| l["key"] == list["key"]).unwrap();
        now["folder"] = lists[at]["folder"].clone();
        for part in ["name", "ids", "rows"] {
            now[part] = list[part].clone();
        }
        lists[at] = now;
    }
}

/// Only the parts of the shelf that the window reads, and nothing whose order
/// can change by itself.
fn seen(mut library: Value) -> Value {
    // Empty rows aren't written.
    for list in library["catalog"]["playlists"].as_array_mut().unwrap() {
        let list = list.as_object_mut().unwrap();
        list.entry("rows").or_insert_with(|| json!([]));
    }
    let mut notes = json!({});
    for list in library["catalog"]["playlists"].as_array().unwrap() {
        let key = list["key"].as_str().unwrap();
        for row in library["catalog"]["shelf"][key]["rows"]
            .as_array()
            .into_iter()
            .flatten()
        {
            let here = |rows: &Value| rows.as_array().is_some_and(|r| r.contains(&row["key"]));
            if row["note"].as_str().is_some_and(|n| !n.is_empty()) && here(&list["rows"]) {
                notes[row["key"].as_str().unwrap()] = row["note"].clone();
            }
        }
    }
    let catalog = library["catalog"].as_object_mut().unwrap();
    catalog.remove("shelf");
    // An empty map isn't written at all.
    if catalog.get("notes").is_some_and(|n| n == &json!({})) {
        catalog.remove("notes");
    }
    catalog.insert("row notes".into(), notes);
    if let Some(pairs) = library["recording_matches"].as_array_mut() {
        pairs.sort_by_key(Value::to_string);
    }
    library
}

fn revision(desk: &Desk) -> u64 {
    desk.generation.load(Ordering::Acquire) - desk.opened.load(Ordering::Acquire)
}

struct Lab {
    _root: tempfile::TempDir,
    desk: Arc<Desk>,
    id: Id,
    other: Id,
    problems: std::cell::RefCell<Vec<String>>,
}
impl Lab {
    /// Two generated tracks, the first on every deck of a controller.
    fn new() -> Result<Self> {
        let root = tempfile::tempdir()?;
        let first = drums(&root.path().join("One.wav"));
        let second = drums_with_seed(&root.path().join("Two.wav"), 7);
        let clip = selecta_engine::decode(&first)?;
        let desk = flx_decks(clip.frames())?;
        let (id, other) = (first.id, second.id);
        {
            let mode = desk.mode.lock();
            let mut live = mode.session()?.live.lock();
            for side in 0..4 {
                live.mix.clips[side] = Some(clip.clone());
                live.mix.board.decks[side].id = id;
            }
        }
        let mut entries = desk.lib.entries.write();
        entries.insert(id, first);
        entries.insert(other, second);
        drop(entries);
        desk.library_request("playlist", &json!({"action":"create","name":"Set","id":id}))?;
        Ok(Self {
            _root: root,
            desk,
            id,
            other,
            problems: Default::default(),
        })
    }
    /// Runs a change and checks that a window that read the library before it
    /// ends up with what a new one would read. Returns the size of the answer.
    fn check(&self, what: &str, change: impl FnOnce(&Arc<Desk>) -> Result<()>) -> usize {
        let mut library = self.desk.collection();
        let since = library["generation"].as_u64().unwrap();
        change(&self.desk).unwrap_or_else(|e| self.wrong(what, &e.to_string()));
        let answer = self.read(since);
        if answer.get("tracks").is_none() {
            self.wrong(what, "read the whole library");
            return 0;
        }
        add(&mut library, &answer);
        let (now, fresh) = (seen(library), seen(self.desk.collection()));
        let parts = |v: &Value| {
            v.as_object()
                .unwrap()
                .keys()
                .cloned()
                .collect::<BTreeSet<_>>()
        };
        for part in &parts(&now) | &parts(&fresh) {
            if now[&part] != fresh[&part] {
                self.wrong(
                    what,
                    &format!("{part}: {} not {}", now[&part], fresh[&part]),
                );
            }
        }
        answer.to_string().len()
    }
    /// A change that has to bring everything.
    fn full(&self, what: &str, change: impl FnOnce(&Arc<Desk>) -> Result<()>) {
        let since = self.desk.generation.load(Ordering::Acquire);
        change(&self.desk).unwrap_or_else(|e| self.wrong(what, &e.to_string()));
        if self.desk.generation.load(Ordering::Acquire) == since {
            self.wrong(what, "changed nothing");
        } else if self.read(since).get("songs").is_none() {
            self.wrong(what, "sent only a part");
        }
    }
    fn read(&self, since: u64) -> Value {
        let ask = json!({"cmd":"library","since":since});
        self.desk.dispatch(ask).unwrap()
    }
    /// All of them are named at the end, not only the first.
    fn wrong(&self, what: &str, why: &str) {
        self.problems.borrow_mut().push(format!("{what}: {why}"));
    }
}

#[test]
fn a_named_change_brings_the_window_to_what_a_full_read_would_show() -> Result<()> {
    let lab = Lab::new()?;
    let (id, other) = (lab.id, lab.other);
    let deck = lab.desk.prepared(0)?;
    let cue = |v: Value| {
        move |desk: &Arc<Desk>| {
            let mut v = v.clone();
            for (k, x) in [
                ("side", json!(0)),
                ("id", json!(id)),
                ("rev", json!(deck.rev)),
            ] {
                v[k] = x;
            }
            desk.library_request("cues", &v).map(drop)
        }
    };
    let state = |at: u64, name: &str| {
        json!({"at":at,"end":null,"memory":true,"pad":null,"name":name,
            "art":null,"hidden":false,"note":"","hover":false})
    };
    let put = |was: Value, now: Value| {
        cue(json!({"action":"put","puts":[{"key":"mine-0000000000000001","was":was,"now":now}]}))
    };

    // Other DJs see marks and grids, but no cues or notes.
    let shared = revision(&lab.desk);
    let size = lab.check("hot cue pad", |d| {
        d.midi
            .test_message(d, "lab-flx", vec![[0x97, 0, 127], [0x97, 0, 0]])
    });
    assert!(size < 8192, "{size} bytes for one cue");
    lab.check("memory cue", |d| d.remember_beat(0, id, deck.rev));
    lab.check("cue", put(json!(null), state(257_123, "Entry")));
    let renamed = put(state(257_123, "Entry"), state(300_000, "Later"));
    lab.check("cue edit", renamed);
    lab.check("cue removal", put(state(300_000, "Later"), json!(null)));
    let note = |id: String, was: &'static str, text: &'static str| {
        move |d: &Arc<Desk>| {
            let v = json!({"action":"note","id":id,"was":was,"text":text});
            d.library_request("cues", &v).map(drop)
        }
    };
    lab.check("track note", note(other.to_string(), "", "Opener"));
    lab.check("cleared note", note(other.to_string(), "Opener", ""));
    let reference = "ref:soundcloud:5".to_owned();
    lab.check("note without a file", note(reference, "", "Buy"));
    assert_eq!(revision(&lab.desk), shared, "nothing another DJ sees");

    lab.check("analysis of a loaded deck", |d| {
        let v = json!({"cmd":"analysis","side":0,"id":id,"rev":deck.rev});
        d.dispatch(v).map(drop)
    });
    assert!(lab.desk.lib.lookup(id)?.has_grid);
    assert!(revision(&lab.desk) > shared);
    lab.check("controller mark", |d| {
        d.midi
            .test_message(d, "lab-flx", vec![[0x90, 73, 127], [0x90, 73, 0]])
    });
    lab.check("analysis in the background", |d| {
        d.grid_jobs.lock().add(vec![other]);
        d.grid_jobs.lock().up_next();
        assert_eq!(d.analyze(other, |_| true), Some(true));
        d.announce(&mut vec![other]);
        Ok(())
    });
    let edit = |more: Value| {
        move |d: &Arc<Desk>| {
            let from = d.lib.lookup(other)?.marks;
            let marks = Marks {
                grid: from.grid + 960.,
                ..from
            };
            let mut v = json!({"cmd":"edit","library":true,"id":other,
                "from":from,"marks":marks,"gridSet":true});
            for (k, x) in more.as_object().unwrap() {
                v[k] = x.clone();
            }
            d.dispatch(v).map(drop)
        }
    };
    let shared = revision(&lab.desk);
    lab.check("grid", edit(json!({})));
    assert!(revision(&lab.desk) > shared);
    lab.check(
        "phrases",
        cue(
            json!({"cmd":"cues","action":"phrases","primary_drop":96_000,"phrase_anchor":96_000,
            "phrases":[{"original":{"at":48_000,"kind":"drop"},
                "replacement":{"at":96_000,"kind":"drop","origin":"manual"}}]}),
        ),
    );

    let list = |v: Value| move |d: &Arc<Desk>| d.library_request("playlist", &v).map(drop);
    lab.check("playlist", list(json!({"action":"create","name":"New"})));
    let key = lab.desk.data.lock().catalog.playlists[0].key.clone();
    lab.check(
        "tracks",
        list(json!({"action":"insert","key":key,"ids":[id,other],"labels":{}})),
    );
    lab.check(
        "playlist name",
        list(json!({"action":"rename","key":key,"name":"Final"})),
    );

    // The window can be several steps behind.
    lab.check("several at once", |d| {
        note(id.to_string(), "", "Both")(d)?;
        edit(json!({}))(d)?;
        let made = json!({"action":"create","name":"Third","id":id});
        d.library_request("playlist", &made)?;
        list(json!({"action":"include","key":key,"ids":[id],"before":[]}))(d).ok();
        d.remember_beat(0, id, deck.rev)
    });

    // Everything else is read again, also with a named step on either side.
    lab.full("title", edit(json!({"title":"Another name"})));
    lab.full("linked cues", edit(json!({"alignLinked":true})));
    lab.full("lock", |d| {
        let lock = json!({"id":other,"private":true});
        d.library_request("privacy", &lock).map(drop)
    });
    lab.full("private playlist", |d| {
        d.library_request("privacy", &json!({"key":key,"private":true}))?;
        list(json!({"action":"rename","key":key,"name":"Hidden"}))(d)
    });
    lab.full("between two notes", |d| {
        note(id.to_string(), "Both", "One")(d)?;
        d.library_request("previews", &json!({"enabled":false}))?;
        note(id.to_string(), "One", "Two")(d)
    });
    assert_eq!(*lab.problems.borrow(), Vec::<String>::new());
    Ok(())
}
