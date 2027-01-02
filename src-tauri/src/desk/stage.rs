//! Optional local stage page for an OBS Browser Source. Read-only: the built
//! page, layouts from <profile>/Stage, deck state as Server-Sent Events,
//! waveforms and covers. No control, no paths, no library listing.
use super::{
    visuals_status::{Page, VENUES, field_of, page_id},
    *,
};
mod http;
mod monitor;
mod spout;
pub(super) mod spout_input;
use http::{image_type, missing, reply, serve};
mod window;
use std::{
    io::{Read, Write},
    net::TcpStream,
    path::Path,
    sync::{
        Weak,
        atomic::{AtomicBool, AtomicUsize},
    },
    thread,
    time::{Duration, Instant},
};

/// Built page files by path, as the Tauri asset resolver returns them.
pub(crate) type Assets = Arc<dyn Fn(&str) -> Option<(Vec<u8>, String)> + Send + Sync>;
const CLIENTS: usize = 4;
const CONNECTIONS: usize = 24;
const TICK: Duration = Duration::from_millis(33);
/// How often a page hears that there is still no camera picture.
const TOLD: Duration = Duration::from_secs(1);
const POLL: Duration = Duration::from_millis(25);
const LAYOUTS: [(&str, &str); 2] = [
    ("simple", include_str!("../../../src/stage-simple.json")),
    ("orbit", include_str!("../../../src/stage-orbit.json")),
];
pub(super) fn shipped(venue: &str) -> Result<Value> {
    let (_, body) = LAYOUTS
        .iter()
        .find(|(name, _)| *name == venue)
        .context("Unknown layout")?;
    Ok(serde_json::from_str(body)?)
}
/// FNV-1a of earlier shipped defaults (carriage returns removed). A file
/// still byte-identical to one of these was never edited, so it is replaced.
const OLD_DEFAULTS: [u64; 2] = [0x6be1153db0e05985, 0x2bd5bb805862f796];
fn fnv(bytes: &[u8]) -> u64 {
    bytes
        .iter()
        .filter(|&&b| b != b'\r')
        .fold(0xcbf29ce484222325, |h, &b| {
            (h ^ u64::from(b)).wrapping_mul(0x100000001b3)
        })
}
const CSP: &str = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'";

/// What the page reads: the desk in the app, a fixture in tests.
pub(super) trait Source: Send + Sync + 'static {
    fn shows(&self) -> Option<Arc<Value>> {
        None
    }
    /// Refresh in place. Leave `prev` as it is when the engine is busy.
    fn state(&self, prev: &mut Value);
    fn wave(&self, id: Id) -> Option<Vec<u8>>;
    fn cover(&self, id: Id) -> Option<Vec<u8>>;
    /// The public logo or picture of a DJ on stage.
    fn dj(&self, _logo: &str) -> Option<crate::services::Picture> {
        None
    }
    /// Master spectrum, 30 third-octave bands in dB. Only read when a page
    /// asks for it: the engine tap has one reader at a time. `heard` is where
    /// this reader stopped, so the short sound rows follow on from it.
    fn spectrum(&self, _heard: &mut usize) -> Option<(Vec<f32>, spectrum::Sound)> {
        None
    }
    /// Pictures of the DJ's webcam, when this source has one.
    fn camera(&self) -> Option<Arc<camera::Camera>> {
        None
    }
    /// The one switch on the finished picture. Off unless turned on.
    fn limit_flashing(&self) -> bool {
        false
    }
    /// The DJ holds the picture black.
    fn black(&self) -> bool {
        false
    }
    /// The logo over shader scenes.
    fn logo(&self) -> Arc<Value> {
        Arc::default()
    }
    /// How often the scenes change, and to which.
    fn director(&self) -> Arc<Value> {
        Arc::default()
    }
    fn dmx(&self) -> Option<Arc<Value>> {
        None
    }
}

struct Shared {
    stop: AtomicBool,
    /// Every open page, except the app's own previews.
    pages: Mutex<Vec<Page>>,
    opened: AtomicU64,
    /// When OBS last asked for one page too many.
    refused: Mutex<Option<Instant>>,
    /// Clips being sent now, except to the app's own previews.
    clips: AtomicUsize,
    cameras: AtomicUsize,
    connections: AtomicUsize,
    token: String,
    folder: PathBuf,
    assets: Assets,
    window: window::Feed,
    spout_input: spout_input::Input,
}
pub(super) struct Link {
    addr: String,
    shared: Arc<Shared>,
    task: Option<thread::JoinHandle<()>>,
    outputs: Vec<spout::Output>,
    direct: Option<Arc<direct::Picture>>,
    requested: ([Need; 2], u32, bool),
    preview: Option<monitor::Warm>,
    temporary: bool,
    /// Why Selecta could not start one of them.
    short: [Option<String>; 2],
    /// Stands in for a graphics card without memory for a second one.
    #[cfg(test)]
    full: bool,
}
/// How much a picture is wanted.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Need {
    Nobody,
    /// OBS has a source for it in a scene that is not on program.
    Waits,
    /// On program, or the DJ always wants it.
    Used,
}
/// Two copies of Selecta can't send under one name.
pub(super) const TAKEN: &str = "Another Selecta is sending";
/// What Selecta's own pictures are called in Spout, and how large they are,
/// for each of `VENUES`.
pub(super) const SENDERS: [&str; 2] = ["Selecta", "Selecta Orbit"];
pub(super) const SIZES: [(i32, i32); 2] = [(1280, 720), (1920, 1080)];
impl Drop for Link {
    fn drop(&mut self) {
        // Their pages go black without the server, and that would be sent.
        self.outputs.clear();
        stop_worker(&self.shared.stop, &mut self.task);
    }
}

pub(super) fn layout_name(s: &str) -> bool {
    (1..=40).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}
pub(super) fn image_name(s: &str) -> bool {
    s.rsplit_once('.').is_some_and(|(stem, ext)| {
        layout_name(stem) && matches!(ext, "png" | "jpg" | "jpeg" | "webp")
    })
}
/// Your logo may also be an SVG.
pub(super) fn logo_name(s: &str) -> bool {
    image_name(s) || s.strip_suffix(".svg").is_some_and(layout_name)
}
pub(super) fn asset_name(s: &str) -> bool {
    !s.is_empty()
        && !s.starts_with('.')
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

impl Link {
    #[cfg(test)]
    pub(super) fn addr(&self) -> &str {
        &self.addr
    }
    pub(super) fn clients(&self) -> usize {
        let pages = self.shared.pages.lock();
        pages.iter().filter(|p| !p.spout).count()
    }
    /// The open pages, and whether OBS was refused one in the last seconds.
    /// A refused page asks again about every two.
    pub(super) fn pages(&self) -> (Vec<Page>, bool) {
        let refused = self.shared.refused.lock();
        let mut pages = self.shared.pages.lock().clone();
        // Browsers open six connections to one address. Each page holds one
        // and so does each large clip, so then no report can get through.
        let clips = self.shared.clips.load(Ordering::Acquire);
        let mute = clips + pages.iter().filter(|p| p.obs).count() >= 6;
        pages.iter_mut().for_each(|p| p.mute = mute);
        (
            pages,
            refused.is_some_and(|t| t.elapsed() < Duration::from_secs(5)),
        )
    }
    fn start<S: Source>(
        root: &Path,
        source: Weak<S>,
        assets: Assets,
        window: window::Feed,
    ) -> Result<Self> {
        let folder = root.join("Stage");
        fs::create_dir_all(folder.join("media"))?;
        for (name, body) in LAYOUTS {
            let file = folder.join(format!("{name}.json"));
            let stale = match fs::read(&file) {
                Ok(old) => OLD_DEFAULTS.contains(&fnv(&old)),
                Err(e) => e.kind() == std::io::ErrorKind::NotFound,
            };
            if stale {
                fs::write(file, body)?;
            }
        }
        let (socket, addr, token) = loopback::bind(root, loopback::Service::Stage)?;
        let url = format!("http://{addr}/{token}/");
        let shared = Arc::new(Shared {
            stop: AtomicBool::new(false),
            pages: Mutex::default(),
            opened: AtomicU64::new(0),
            refused: Mutex::default(),
            clips: AtomicUsize::new(0),
            cameras: AtomicUsize::new(0),
            connections: AtomicUsize::new(0),
            token,
            folder,
            assets,
            window,
            spout_input: Default::default(),
        });
        let worker = shared.clone();
        let task = thread::Builder::new()
            .name("stage-listen".into())
            .spawn(move || {
                while !worker.stop.load(Ordering::Acquire) && source.strong_count() > 0 {
                    worker.window.expire();
                    let Ok((mut stream, peer)) = socket.accept() else {
                        thread::sleep(POLL);
                        continue;
                    };
                    if !peer.ip().is_loopback() || stream.set_nonblocking(false).is_err() {
                        continue;
                    }
                    if worker.connections.fetch_add(1, Ordering::AcqRel) >= CONNECTIONS {
                        worker.connections.fetch_sub(1, Ordering::AcqRel);
                        let _ = reply(&mut stream, "503 Service Unavailable", "text/plain", b"");
                        continue;
                    }
                    let (shared, source) = (worker.clone(), source.clone());
                    let spawned =
                        thread::Builder::new()
                            .name("stage-client".into())
                            .spawn(move || {
                                let _ = serve(stream, &shared, &source);
                                shared.connections.fetch_sub(1, Ordering::AcqRel);
                            });
                    if spawned.is_err() {
                        worker.connections.fetch_sub(1, Ordering::AcqRel);
                    }
                }
            })?;
        Ok(Self {
            addr: url,
            shared,
            task: Some(task),
            outputs: vec![],
            direct: None,
            requested: ([Need::Nobody; 2], 30, false),
            preview: None,
            temporary: false,
            short: [None, None],
            #[cfg(test)]
            full: false,
        })
    }
    /// Draws and sends each of `VENUES` that somebody needs, and no others. If
    /// the graphics card has no memory for both, the one in use goes first.
    pub(super) fn send(&mut self, root: &Path, needs: [Need; 2], rate: u32, clear: bool) {
        // Opening the confirmation must not activate saved Spout preferences.
        let needs = if self.temporary {
            [Need::Nobody; 2]
        } else {
            needs
        };
        self.requested = (needs, rate, clear);
        let preview = self.preview.as_ref().map(|p| p.venue);
        let direct = self.direct.as_ref().map(|p| p.venue);
        let mut order = [0, 1];
        order.sort_by_key(|i| std::cmp::Reverse((Some(*i) == direct, needs[*i])));
        let wanted = |i: usize| needs[i] != Need::Nobody || Some(i) == direct || Some(i) == preview;
        self.outputs.retain(|o| wanted(o.plan.index()));
        for i in order {
            let plan = json!({"venue":VENUES[i],"on":wanted(i),"rate":rate,"clear":clear,
                "spout":needs[i]!=Need::Nobody});
            let mut done = self.output(root, &plan);
            let private = needs[i] == Need::Nobody && Some(i) != direct;
            let other = 1 - i;
            if done.is_err()
                && !private
                && !self.outputs.is_empty()
                && ((direct.is_none() && needs[i] > needs[other])
                    || (preview == Some(other)
                        && needs[other] == Need::Nobody
                        && direct != Some(other)))
            {
                self.outputs.clear();
                done = self.output(root, &plan);
            }
            // Preview problems belong to the dialog, never the OBS status.
            self.short[i] = if private {
                None
            } else {
                done.err().map(|e| e.to_string())
            };
        }
    }
    /// Changing destinations leaves the page drawing. An extra destination
    /// must never evict a picture that is already on air.
    pub(super) fn broadcast(
        &mut self,
        root: &Path,
        direct: Option<Arc<direct::Picture>>,
    ) -> Result<()> {
        let venue = direct.as_ref().map(|p| p.venue);
        self.direct = direct;
        let (needs, rate, clear) = self.requested;
        self.send(root, needs, rate, clear);
        if let Some(why) = venue.and_then(|v| self.short[v].clone()) {
            self.direct = None;
            self.send(root, needs, rate, clear);
            bail!("{why}");
        }
        Ok(())
    }
    /// What Selecta sends, or would if it could.
    pub(super) fn sent(&self) -> [Option<Value>; 2] {
        [0, 1].map(|i| {
            let short = self.short[i].as_ref().map(
                |why| json!({"venue":VENUES[i],"name":SENDERS[i],"sending":false,"fault":why}),
            );
            let mut all = self.outputs.iter();
            short.or_else(|| {
                Some(
                    all.find(|o| o.plan.venue == VENUES[i] && o.shares())?
                        .report(),
                )
            })
        })
    }
    #[cfg(test)]
    pub(super) fn lose(&self) {
        self.outputs.iter().for_each(spout::Output::lose);
    }
    /// The faults that the graphics card and other copies would give.
    #[cfg(test)]
    pub(super) fn pretend(&mut self, full: bool, taken: bool) {
        self.full = full;
        self.outputs.iter().for_each(|o| o.pretend(taken));
    }
    /// Selecta's own drawing of a venue, sent through Spout: `{venue, on,
    /// rate, clear}`.
    fn output(&mut self, root: &Path, v: &Value) -> Result<()> {
        let plan = spout::Plan::read(v)?;
        if v["on"] == false {
            self.outputs.retain(|o| o.plan.venue != plan.venue);
            return Ok(());
        }
        let share = v["spout"] != false;
        let cast = self
            .direct
            .as_ref()
            .filter(|p| p.venue == plan.index())
            .cloned();
        if let Some(o) = self.outputs.iter_mut().find(|o| o.plan.venue == plan.venue) {
            o.route(share, cast);
            if o.plan != plan {
                o.change(plan, &self.addr);
            }
            return Ok(());
        }
        if !self.outputs.is_empty() {
            #[cfg(test)]
            ensure!(!self.full, "No memory");
            spout::room_for_another()?;
        }
        let data = root.join("WebView-output");
        self.outputs
            .push(spout::Output::start(plan, &self.addr, data, share, cast)?);
        Ok(())
    }
}

/// A running Stage with a made-up desk. Keep the desk for as long.
#[cfg(test)]
pub(super) fn for_test(root: &Path) -> (Arc<dyn std::any::Any>, Link) {
    let (desk, link) = tests::start_stage(root);
    (desk, link)
}
type RoomTitles = Vec<Option<Song>>;

#[derive(Default)]
struct Audience {
    multiple_djs: bool,
}
/// Track metadata, original room selection and current DJ for one deck.
#[derive(Clone, Default)]
struct Song {
    id: Id,
    title: String,
    artist: String,
    key: String,
    loaded_by: String,
    dj: String,
    private: bool,
}

fn deck_dj(group: &selecta_room::stage::View, owner: Option<Actor>) -> String {
    group
        .people
        .iter()
        .find(|p| {
            Some(p.role) == owner && p.live && p.access != selecta_room::stage::Access::Listener
        })
        .map(|p| p.name.clone())
        .unwrap_or_default()
}

/// The page's view of every deck. Arrays follow the deck count.
fn state_json(motion: &Value, board: &Board, levels: &[f32], master: f32, songs: &[Song]) -> Value {
    let decks: Vec<Value> = board
        .decks
        .iter()
        .enumerate()
        .map(|(i, d)| {
            let mut v = motion["decks"][i].clone();
            let song = songs
                .get(i)
                .filter(|s| s.id == d.id)
                .cloned()
                .unwrap_or_default();
            let ready = d.ready();
            let tempo = board.tempo(i);
            v["length"] = json!(d.length);
            v["bpm"] = json!(tempo.unwrap_or(0.));
            v["beat"] = json!(if tempo.is_some() {
                f64::from(RATE) * 60. / d.marks.bpm
            } else {
                0.
            });
            v["grid"] = json!(d.marks.grid);
            v["cue"] = json!(d.marks.cue);
            v["playing"] = json!(d.playing);
            v["level"] = json!(levels.get(i).copied().unwrap_or(0.));
            v["title"] = json!(song.title);
            v["artist"] = json!(song.artist);
            v["key"] = json!(song.key);
            v["shift"] = json!(d.semitones());
            v["private"] = json!(song.private);
            v["loaded_by"] = json!(if song.private { "" } else { &song.loaded_by });
            if d.playing && !song.private && !song.dj.is_empty() {
                v["dj"] = json!(song.dj);
            }
            // Show inputs: drop mark (frames), the channel's
            // fader, EQ (1 = flat, 0 = kill), stems mask and crossfader side.
            v["drop"] = json!(if ready { d.marks.drop } else { 0. });
            v["fader"] = json!(d.fader);
            v["eq"] = json!([d.low, d.mid, d.high]);
            v["parts"] = json!(d.parts);
            v["assign"] = json!(d.assign);
            // A tempo from a tag says nothing about where the beats are.
            v["has_grid"] = json!(d.has_grid != Some(false));
            v
        })
        .collect();
    let mut state = json!({
        "at": motion["at"],
        "count": decks.len(),
        "decks": decks,
        "cross": board.cross,
        "master": master,
        "fx": board.beat_fx.on,
    });
    for key in ["review", "seeks"] {
        if !motion[key].is_null() {
            state[key] = motion[key].clone();
        }
    }
    state
}

impl Desk {
    /// Board, post-fader levels and room titles, or None while the engine
    /// is busy. Same rule as the headset: audio never waits for drawing.
    fn stage_board(&self, audience: &mut Audience) -> Option<(Board, Levels, RoomTitles, bool)> {
        let mode = self.mode.try_lock()?;
        match &*mode {
            Mode::Active(s) => {
                let (board, levels) = {
                    let live = s.live.try_lock()?;
                    (live.mix.board, live.stage_levels)
                };
                let mut room = vec![None; board.decks.len()];
                let status = s.status.try_lock()?;
                if let Some(g) = &status.group {
                    audience.multiple_djs = status.online
                        && g.ended.is_none()
                        && g.people
                            .iter()
                            .filter(|p| p.live && p.access != selecta_room::stage::Access::Listener)
                            .nth(1)
                            .is_some();
                    for (i, d) in g.decks.iter().enumerate() {
                        if let Some(row) = d
                            && row.card.id == board.decks[i].id
                        {
                            let c = &row.card;
                            room[i] = Some(Song {
                                id: c.id,
                                title: c.title.clone(),
                                artist: c.artist.clone(),
                                key: c.key.clone(),
                                loaded_by: row.loaded_by.clone(),
                                dj: deck_dj(g, board.decks[i].owner),
                                private: c.masked,
                            });
                        }
                    }
                }
                let solo = status.group.is_none() && status.role == Actor::Solo;
                Some((board, levels, room, solo))
            }
            Mode::Review(_, p) => {
                let (history, cursor) = {
                    let p = p.try_lock()?;
                    (p.history.clone(), p.cursor)
                };
                let heard = history.inspect(cursor);
                let titles = heard
                    .sound
                    .decks
                    .iter()
                    .map(|d| {
                        let label = history
                            .notes
                            .as_ref()?
                            .tracks
                            .iter()
                            .find(|t| t.id == d.id && t.masked)?;
                        Some(Song {
                            id: d.id,
                            title: label.title.clone(),
                            key: label.key.clone(),
                            private: true,
                            ..Song::default()
                        })
                    })
                    .collect();
                Some((heard.sound, heard.row.levels, titles, false))
            }
        }
    }
    pub(crate) fn stage(
        self: &Arc<Self>,
        v: &Value,
        assets: Assets,
        app: tauri::AppHandle,
    ) -> Result<Value> {
        ensure!(
            crate::flags::on(crate::flags::Flag::Stage),
            "The stage output is not available in this build"
        );
        self.agent.check_action(v)?;
        let mut slot = self.stage.lock();
        if v.get("spoutInput").is_some() {
            return slot
                .as_ref()
                .context("Open Visuals first")?
                .shared
                .spout_input
                .command(v);
        }
        if v.get("preview").is_some() || v.get("dismiss").is_some() {
            return self.preview_request(&mut slot, v, assets, app);
        }
        if let Some(enable) = v.get("enable").and_then(Value::as_bool) {
            if !enable {
                ensure!(
                    !slot.as_ref().is_some_and(|s| s.direct.is_some()),
                    "Stop the stream first."
                );
                slot.take();
            } else if let Some(link) = slot.as_mut() {
                link.temporary = false;
            } else {
                *slot = Some(Link::start(
                    &self.root,
                    Arc::downgrade(self),
                    assets,
                    window::Feed::new(app),
                )?);
            }
        }
        Ok(match slot.as_ref().filter(|s| !s.temporary) {
            None => json!({"enabled": false}),
            Some(link) => json!({"enabled": true, "url": link.addr, "clients": link.clients()}),
        })
    }
    /// Keeps what `venue` sends coming to the window, `rate` pictures a second
    /// at most, and says what the page draws. `first` also gives the window the
    /// memory they are in.
    pub(crate) fn stage_shown(
        &self,
        window: &tauri::WebviewWindow,
        venue: &str,
        rate: u32,
        first: bool,
        lease: Option<u64>,
    ) -> Result<String> {
        let index = VENUES.iter().position(|v| *v == venue);
        let index = index.context("Unknown venue")?;
        if first {
            spout::share(window, index)?;
        }
        let mut slot = self.stage.lock();
        if let Some(id) = lease {
            slot.as_mut()
                .context("Preview closed.")?
                .watching(id, index)?;
        }
        let mut outputs = slot.iter().flat_map(|link| &link.outputs);
        let output = outputs.find(|o| o.plan.index() == index);
        ensure!(lease.is_none() || output.is_some(), "Preview unavailable.");
        Ok(output.map(|o| o.look(rate)).unwrap_or_default())
    }
    pub(crate) fn stop_stage(&self) {
        self.direct.lock().take();
        self.stage.lock().take();
    }
}
impl Desk {
    fn stage_listing(&self) -> Option<Option<String>> {
        // A busy audio callback must never blank the room link. The directory
        // has its own status lock and needs neither the mixer nor the library.
        let mode = self.mode.try_lock_for(Duration::from_millis(2))?;
        let Mode::Active(session) = &*mode else {
            return Some(None);
        };
        let status = session.status.try_lock_for(Duration::from_millis(2))?;
        Some(listed_room(&status).and_then(|_| selecta_room::stage::public_id(&status.invite)))
    }

    fn update_stage_mix(&self, prev: &mut Value) {
        let Some(motion) = self.motion().and_then(|m| serde_json::to_value(m).ok()) else {
            return;
        };
        let mut audience = Audience::default();
        let Some((board, levels, mut room, solo)) = self.stage_board(&mut audience) else {
            return;
        };
        let solo_dj = if solo {
            self.visuals.solo_dj()
        } else {
            String::new()
        };
        // Keep the last titles for an unchanged deck when a lock is busy.
        let old = |i: usize, d: &Deck| {
            let p = &prev["decks"][i];
            (p["id"] == json!(d.id)).then(|| Song {
                id: d.id,
                title: p["title"].as_str().unwrap_or_default().into(),
                artist: p["artist"].as_str().unwrap_or_default().into(),
                key: p["key"].as_str().unwrap_or_default().into(),
                loaded_by: String::new(),
                dj: String::new(),
                private: p["private"] != false,
            })
        };
        let entries = self.lib.entries.try_read();
        let data = self.data.try_lock();
        let songs: Vec<Song> = board
            .decks
            .iter()
            .enumerate()
            .map(|(i, d)| {
                if d.id == Id::default() {
                    return Song::default();
                }
                let mine = entries.as_ref().and_then(|e| e.get(&d.id));
                let private = match &data {
                    Some(data) => data.catalog.protected(d.id),
                    None => old(i, d).is_none_or(|s| s.private),
                };
                let shared = room.get_mut(i).and_then(Option::take);
                if let Some(masked) = shared.as_ref().filter(|s| s.private) {
                    return masked.clone();
                }
                if let Some(e) = mine {
                    Song {
                        id: d.id,
                        title: e.title.clone(),
                        artist: e.artist.clone(),
                        key: e.key.clone(),
                        dj: shared.as_ref().map_or(&solo_dj, |s| &s.dj).clone(),
                        loaded_by: shared.map(|s| s.loaded_by).unwrap_or_default(),
                        private,
                    }
                } else if let Some(song) = shared {
                    Song { private, ..song }
                } else {
                    old(i, d).unwrap_or(Song {
                        id: d.id,
                        private: true,
                        ..Song::default()
                    })
                }
            })
            .collect();
        drop((entries, data));
        let camelot = self
            .pads
            .try_lock()
            .map_or(prev["camelot"] != false, |p| !p.classic);
        *prev = state_json(&motion, &board, &levels.channels(), levels.master, &songs);
        if audience.multiple_djs {
            prev["multipleDjs"] = json!(true);
        }
        prev["camelot"] = json!(camelot);
        for (i, p) in self.phrase_lines.lock().iter().enumerate() {
            if p.id == board.decks[i].id {
                prev["decks"][i]["lines"] = json!(p.lines);
            }
        }
    }
}

impl Source for Desk {
    fn shows(&self) -> Option<Arc<Value>> {
        self.visuals.shows()
    }
    fn state(&self, prev: &mut Value) {
        self.update_stage_mix(prev);
        self.visuals.write_lanes(prev);
        self.visuals.write_links(prev, || self.stage_listing());
        self.visuals.write_djs(prev);
    }
    fn wave(&self, id: Id) -> Option<Vec<u8>> {
        self.waveform(id).ok()
    }
    fn cover(&self, id: Id) -> Option<Vec<u8>> {
        let row = self.lib.lookup(id).ok()?;
        crate::art::cover(&row.path, crate::art::Size::Stage)
    }
    fn dj(&self, logo: &str) -> Option<crate::services::Picture> {
        self.services.dj_logo(&visuals::profile_of(logo)?)
    }
    /// The headphone analyser takes priority. The renderer can use deck
    /// waveform data until the master tap is available again.
    fn spectrum(&self, heard: &mut usize) -> Option<(Vec<f32>, spectrum::Sound)> {
        let mut block = spectrum::buffer();
        let mut read =
            |tap: &mut spectrum::Tap| tap.read_master_if_available(&mut block).then(|| tap.head());
        let route = self.route.try_lock()?.clone();
        let head = match route {
            crate::audio::Source::Live(l) => read(&mut l.try_lock()?.spectrum),
            crate::audio::Source::Review(r) => read(&mut r.try_lock()?.spectrum),
        }?;
        let sound = spectrum::listen(&block, head, std::mem::replace(heard, head));
        Some((spectrum::measure(&block).bands.to_vec(), sound))
    }
    fn camera(&self) -> Option<Arc<camera::Camera>> {
        Some(self.camera.clone())
    }
    fn limit_flashing(&self) -> bool {
        self.visuals.limit_flashing()
    }
    fn black(&self) -> bool {
        self.visuals.black()
    }
    fn logo(&self) -> Arc<Value> {
        self.visuals.logo()
    }
    fn director(&self) -> Arc<Value> {
        self.visuals.director()
    }
    fn dmx(&self) -> Option<Arc<Value>> {
        self.visuals.dmx()
    }
}

#[cfg(test)]
mod tests;
