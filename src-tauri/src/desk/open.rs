//! Open the library for the tray or the full desk. Only the full desk
//! starts audio, playback services and background work.
use super::*;
use std::path::Path;

fn read_library(root: &Path, tray: bool) -> Result<(Data, Library, String)> {
    // The tray never repairs a damaged library: the next window does, and
    // tells the DJ.
    let (data, mut error) = selecta_room::playlists::open::<Data>(root, !tray)?;
    let mut data = data.unwrap_or_default();
    let lib = Library::default();
    for e in data.entries.drain(..) {
        lib.entries.write().insert(e.id, e);
    }
    data.catalog.unmark_for_older();
    data.catalog.drop_leftovers();
    data.catalog.start_writer();
    data.follow();
    data.catalog.settle_tempos(&mut lib.entries.write());
    // An earlier version may have let a tag edit lift a mark.
    data.catalog.settle_privacy(&lib.entries.read(), &[]);
    // The tray leaves this to the next window, which can tell the DJ.
    if !tray {
        let told = data.catalog.adopt_older(&lib.entries.read());
        error = format!("{error} {told}").trim().into();
    }
    Ok((data, lib, error))
}

fn discovery(app_dir: &Path, root: &Path, qa: &str) -> crate::exchange::Discovery {
    let mut discovery = crate::exchange::discover(app_dir, root, !qa.is_empty());
    discovery.personal = qa.is_empty()
        || matches!(qa, "meters-one" | "replay-one" | "drops-one")
        || [
            "auto-",
            "beatport-",
            "updates-",
            "pointers-",
            "internet-",
            "libraries-",
        ]
        .iter()
        .any(|prefix| qa.starts_with(prefix));
    if qa.starts_with("auto-") || qa.starts_with("beatport-") {
        discovery.database = root.join("Imports/master.db").is_file();
    }
    discovery
}

fn practice_tracks(
    lib: &Library,
    app_dir: &Path,
    qa: &str,
    error: &mut String,
) -> Result<(Vec<Id>, Vec<Id>)> {
    let crate_dir = app_dir.join("Crate");
    let demo_ids = lib.demos(&crate_dir).unwrap_or_else(|e| {
        *error = format!("Demo crate unavailable. {e}");
        vec![]
    });
    let practice_ids = lib.studies(&crate_dir).unwrap_or_else(|e| {
        *error = format!("Practice playlists unavailable. {e}");
        vec![]
    });
    if qa == "host" {
        let mut entries = lib.entries.write();
        let id = entries
            .values()
            .find(|t| t.title == demo::TITLES[1])
            .context("No challenge edit")?
            .id;
        let name = entries.remove(&id).unwrap().title;
        entries
            .values_mut()
            .find(|t| t.title == demo::TITLES[2])
            .context("No alternate edit")?
            .title = name;
    }
    Ok((demo_ids, practice_ids))
}

fn skip_startup_room(qa: &str) -> bool {
    !cfg!(windows) || !qa.is_empty() || std::env::args_os().len() != 1
}

/// A timing run opens the normal window with a virtual sound card. Only an
/// isolated copy can ask for that.
fn silent(root: &Path) -> bool {
    std::env::var_os("SELECTA_SILENT").is_some() && root.join(".isolated").is_file()
}

impl Desk {
    pub fn new(root: PathBuf, app_dir: PathBuf, qa: String) -> Result<Arc<Self>> {
        Self::open(root, app_dir, qa, false)
    }
    /// `tray` holds the library only: no audio device, analysis, stems,
    /// sampler or usage events.
    pub fn open(root: PathBuf, app_dir: PathBuf, qa: String, tray: bool) -> Result<Arc<Self>> {
        fs::create_dir_all(root.join("Takes"))?;
        fs::create_dir_all(root.join("Exports"))?;
        // A closing window or tray may hold the library a moment longer.
        let writer = crate::tray::patiently(|| selecta_room::playlists::writer(&root))?;
        let (data, lib, mut error) = read_library(&root, tray)?;
        crate::startup::mark("library");
        let left_behind = (!tray && qa.is_empty())
            .then(|| comeback::take(&root))
            .flatten();
        let discovery = discovery(&app_dir, &root, &qa);
        let (demo_ids, practice_ids) = if discovery.personal {
            (vec![], vec![])
        } else {
            practice_tracks(&lib, &app_dir, &qa, &mut error)?
        };
        let preferences = preferences::open(&root)?;
        let session = Session::solo(lib.clone(), preferences.get().offline());
        let plays = Plays::open(&root)?;
        plays.follow(data.catalog.replaced());
        session.live.lock().on_air = Some(plays.tx.clone());
        let route = Arc::new(Mutex::new(Source::Live(session.live.clone())));
        let audio = Audio::new(
            route.clone(),
            if tray {
                audio::TRAY
            } else if silent(&root) {
                "silent"
            } else {
                &qa
            },
            preferences.get().speakers,
            microphone::saved(&root, microphone::FILE),
            microphone::saved(&root, microphone::OUTPUTS),
        );
        let midi = Arc::new(Midi::using(root.join("midi.json"), preferences.clone()));
        let (saver, saves) = crossbeam_channel::bounded(1);
        let desk = Arc::new(Self {
            me: Default::default(),
            computers: Default::default(),
            sharing: Default::default(),
            headset: Default::default(),
            voice_keys: Default::default(),
            rack: Mutex::new(cuts::Rack::new(&data.samples)),
            clip: Mutex::new(None),
            set_clip: Mutex::new(None),
            updates: crate::updates::Updates::new(
                &root,
                if crate::candidate::active() {
                    "candidate"
                } else {
                    &qa
                },
                &app_dir,
            ),
            diagnostic_preview: Mutex::new(None),
            usage: Usage::new(
                &root,
                &app_dir,
                tray || !qa.is_empty() || crate::candidate::active(),
            ),
            services: crate::services::Services::new(&root, &qa),
            stems: stems::Jobs::new(&app_dir),
            recordings: takes::Recordings::open(&root),
            packing: Default::default(),
            preload: Default::default(),
            health: Default::default(),
            obs: Mutex::default(),
            direct: Mutex::default(),
            obs_control: Mutex::default(),
            discord: discord::Presence::open(&root, &qa),
            visuals: visuals::Store::open(&root),
            visuals_status: Mutex::default(),
            camera: camera::Camera::load(&root),
            visuals_output: Mutex::default(),
            stage: Mutex::default(),
            agent: Default::default(),
            on_transport: Default::default(),
            closing: Mutex::default(),
            start_with_windows: std::sync::atomic::AtomicBool::new(
                qa.is_empty()
                    && !crate::candidate::active()
                    && crate::tray::starts_with_windows(&app_dir),
            ),
            sounds: catalog::sounds::Sounds::open(&root, &lib),
            alike: catalog::alike::Alike::open(&root),
            root,
            plays,
            #[cfg(windows)]
            drops: Arc::default(),
            playlist_review: Mutex::default(),
            importing: Mutex::default(),
            grid_jobs: Mutex::default(),
            discovery,
            native: Default::default(),
            beatport: Default::default(),
            vault: Default::default(),
            account_work: Default::default(),
            generation: Default::default(),
            profile_revision: AtomicU64::new(0),
            phrase_lines: Default::default(),
            opened: AtomicU64::new(0),
            startup_claimed: AtomicBool::new(skip_startup_room(&qa)),
            left_behind: Mutex::new(left_behind),
            app_dir,
            qa,
            core: Core::new(lib, session, preferences, demo_ids, practice_ids, error),
            route,
            audio,
            midi,
            data: Mutex::new(data),
            room_attempt: AtomicU64::new(0),
            files: Mutex::new(()),
            review_read: Mutex::new(()),
            unsaved: AtomicBool::new(false),
            saver,
            #[cfg(test)]
            disk: Mutex::new(()),
            _writer: writer,
        });
        if !tray {
            desk.start_workers(saves)?;
        }
        Ok(desk)
    }
    fn start_workers(self: &Arc<Self>, saves: crossbeam_channel::Receiver<()>) -> Result<()> {
        let weak = Arc::downgrade(self);
        let known = weak.clone();
        self.lib.use_own_copies(
            move |id| known.upgrade()?.sound(id),
            move |card| weak.upgrade()?.own_file(card),
        );
        let weak = Arc::downgrade(self);
        let _ = self.me.set(weak.clone());
        std::thread::Builder::new()
            .name("library-saves".into())
            .spawn(move || {
                while saves.recv().is_ok() {
                    let Some(desk) = weak.upgrade() else { break };
                    if let Err(e) = desk.flush_library() {
                        desk.warn(format!("Could not save your library. {e}"));
                    }
                }
            })?;
        if self.qa.is_empty() {
            self.follow_decks()?;
        }
        self.start_presence();
        self.prepare_samples();
        self.stem_workers()?;
        self.watch_health()?;
        // Unit tests take each step themselves.
        if !cfg!(test) {
            self.connect_early()?;
            self.analyze_tracks()?;
        }
        if !crate::candidate::active()
            && (self.qa.is_empty() || self.qa == "computers")
            && let Err(e) = self.start_computers()
        {
            self.warn(format!("{e}"));
        }
        Ok(())
    }
}
