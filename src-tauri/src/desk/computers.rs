//! The owner's other computers. One shows a code and the other types it. Then
//! each answers list, track and file requests from the other. A deck plays the
//! other one's decoded audio while the original file is copied and checked.
use super::*;
use catalog::offer::{Listed, Offered, Original, SharedList};
use catalog::playlist_package::{Analysis, Row};
use crossbeam_channel::{RecvTimeoutError, Sender};
use selecta_desk::catalog::Edits;
use selecta_room::stage::{
    Arriving,
    computers::{
        Answer, BEAT, BLOCK, Cut, GONE, Link, Offer, Secret, Serving, WINDOW, pair, serve,
    },
    keeping_time_for_others,
};
use std::{
    cell::Cell,
    collections::HashSet,
    io::{Read, Seek, SeekFrom, Write},
    path::Path,
    time::{Duration, Instant},
};
mod browse;
mod browser;
mod fetch;
pub(super) mod lists;
mod load;
pub(super) mod notes;
mod replies;
mod requests;
mod stream;
#[cfg(test)]
pub(super) mod tests;

impl Catalog {
    /// Both parts of a page share one cursor. A new start must follow every
    /// item that survived the last save, including removed ones.
    pub(super) fn start_writer(&mut self) {
        let latest = notes::newest(self)
            .max(lists::newest(self))
            .max(self.eras.last().map_or(0, |era| era.1));
        self.writer = selecta_desk::written::Writer::new(latest);
    }
}

const FILE: &str = "computers.dpapi";
const CONTEXT: &str = "selecta-desktop/my-computers/v1";
const FOLDER: &str = "Computer audio";
const LISTS: &str = "Computer lists";
const MAX_FILE: u64 = 4 * 1024 * 1024 * 1024;
const PAGE: usize = 500;
/// The relay passes on 2 MB at a time.
const PAGE_BYTES: usize = 1024 * 1024;
/// What this computer keeps of another one's list, in rows and bytes of text.
const MAX_ROWS: usize = 500_000;
const MAX_LISTS: usize = 20_000;
const MAX_LIST: usize = 128 * 1024 * 1024;
/// A transfer id dies this long after its last use, or with its connection.
const TRANSFER: Duration = Duration::from_secs(120);
/// Reading a long file from a slow drive comes before the first reply.
const REPLY: Duration = Duration::from_secs(90);
/// Bytes a second while either computer plays, records or is in a room.
/// ponytail: one fixed cap. Measure the upload if a slow line still suffers.
const CAREFUL: f64 = 1024. * 1024.;
const REMOVED: &str = "That computer was removed";
/// How often a copy looks at the free space again.
const SPACE: Duration = Duration::from_secs(2);

// Unknown fields are ignored and unknown messages get an answer, so either
// computer may update first. `computers::WIRE` counts anything stricter.
#[derive(Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Request {
    Notes(notes::Page),
    /// Opens every connection: whether the asking computer removed the link.
    Link {
        removed: bool,
    },
    /// Offset 0 takes a fresh list. Later pages continue it.
    List {
        offset: usize,
    },
    /// The playlists of that list, after its last page.
    Lists {
        offset: usize,
    },
    Track {
        key: String,
        /// Only a peer that understands the private flag may fetch a
        /// recording outside the public browse list.
        #[serde(default)]
        playlist: bool,
    },
    Block {
        transfer: String,
        offset: u64,
    },
    /// Decode it. The waveform comes back.
    Open {
        transfer: String,
    },
    /// A quarter second of the decoded audio.
    Page {
        transfer: String,
        page: usize,
    },
    #[serde(other)]
    Unknown,
}
#[derive(Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Reply {
    Notes(notes::Page),
    Link {
        removed: bool,
    },
    List {
        rows: Vec<Listed>,
        total: usize,
        #[serde(default)]
        withheld: usize,
    },
    Lists {
        lists: Vec<SharedList>,
        total: usize,
    },
    Track(Box<Details>),
    /// The bytes follow the message.
    Block {
        offset: u64,
    },
    /// Four bytes of waveform for each bin follow, then two of its shape.
    Open {
        frames: usize,
        bins: usize,
    },
    /// The audio follows.
    Page,
    Error {
        message: String,
    },
    #[serde(other)]
    Unknown,
}
#[derive(Serialize, Deserialize)]
struct Details {
    id: Id,
    /// A playlist can still name the previous bytes of a retagged file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    replaced: Option<Id>,
    #[serde(default)]
    private: bool,
    transfer: String,
    size: u64,
    extension: String,
    title: String,
    artist: String,
    musical_key: String,
    marks: Marks,
    has_grid: bool,
    tagged: bool,
    notes: Edits,
}

#[derive(Clone, Serialize, Deserialize)]
struct Computer {
    id: String,
    name: String,
    secret: Secret,
    /// This computer showed the code. Each end has an address of its own.
    showed: bool,
    /// Removed here. Kept out of sight until the other computer knows.
    removed: bool,
}
/// The other computer's library as it answered.
#[derive(Default, Serialize, Deserialize)]
pub(super) struct Listing {
    pub rows: Vec<Listed>,
    pub lists: Vec<SharedList>,
    /// Tracks marked private there. They have no row.
    pub withheld: usize,
    /// When it answered, in milliseconds since 1970.
    pub saved: u64,
}
#[derive(Default)]
pub(super) struct Computers {
    sync: notes::Links,
    waiting: Mutex<Option<(u64, notes::Waiting)>>,
    book: Mutex<()>,
    serving: Mutex<HashMap<String, Serving>>,
    sending: replies::Sending,
    offer: Mutex<Option<Offer>>,
    browser: Mutex<Option<Offer>>,
    /// When the next block of any file is due during a set.
    due: Mutex<Option<Instant>>,
    /// Work a screen started, by the name it chose, and whether it stopped it.
    jobs: Mutex<HashMap<String, bool>>,
    coming: Mutex<[Option<load::Coming>; DECKS]>,
    /// Computers removed since Selecta opened. Ids are never used again.
    removed: Mutex<HashSet<String>>,
    /// The linked computers by id and name, for the window.
    names: Mutex<Vec<(String, String)>>,
    /// How many links this computer has open to each.
    here: Mutex<HashMap<String, usize>>,
    /// An idle link to each, ready for the next request.
    ready: Mutex<HashMap<String, Open>>,
    /// Computers whose list is on screen.
    shown: Mutex<HashSet<String>>,
    /// Who else needs to know at once that a computer is gone. See `watch`.
    watching: Mutex<HashMap<String, Arc<()>>>,
    /// Asks for that link now.
    wake: Mutex<HashMap<String, Sender<()>>>,
    #[cfg(test)]
    free: Mutex<Option<u64>>,
    /// How often the others asked whether this computer is there.
    #[cfg(test)]
    asked: std::sync::atomic::AtomicUsize,
    #[cfg(test)]
    notes_asked: std::sync::atomic::AtomicUsize,
}
/// One link to a computer. It is online while there is one.
struct Here(std::sync::Weak<Desk>, String);
impl Here {
    fn new(desk: std::sync::Weak<Desk>, id: &str) -> Self {
        if let Some(desk) = desk.upgrade() {
            let mut here = desk.computers.here.lock();
            let links = here.entry(id.into()).or_default();
            *links += 1;
            if *links == 1 {
                desk.computers.sync.wake();
            }
        }
        Self(desk, id.into())
    }
}
impl Drop for Here {
    fn drop(&mut self) {
        if let Some(desk) = self.0.upgrade()
            && let Some(n) = desk.computers.here.lock().get_mut(&self.1)
        {
            *n -= 1;
        }
    }
}
/// A link this computer dialed.
struct Open {
    link: Link,
    /// When the other computer last answered here.
    asked: Instant,
    here: Here,
}
/// The drive has no room for the copy and a recording. The part that arrived
/// is deleted, so its space comes back at once.
#[derive(Debug)]
struct NoSpace;
impl std::fmt::Display for NoSpace {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Not enough free space")
    }
}
impl std::error::Error for NoSpace {}
fn unsaved(e: std::io::Error) -> anyhow::Error {
    match e.kind() {
        std::io::ErrorKind::StorageFull => NoSpace.into(),
        _ => anyhow!(e).context("Couldn’t save the copy on this computer"),
    }
}

fn my_name() -> String {
    std::env::var("COMPUTERNAME").unwrap_or_default()
}
fn read_book(root: &Path) -> Result<Vec<Computer>> {
    let path = root.join(FILE);
    if !path.try_exists()? {
        return Ok(vec![]);
    }
    open_book(&fs::read(path)?)
}
fn open_book(sealed: &[u8]) -> Result<Vec<Computer>> {
    let bytes = crate::protected::dpapi(sealed, CONTEXT, false)
        .context("Your computers were paired in another Windows account. Add them again")?;
    Ok(serde_json::from_slice(&bytes)?)
}
fn write_book(root: &Path, list: &[Computer]) -> Result<()> {
    let plain = zeroize::Zeroizing::new(serde_json::to_vec(list)?);
    let sealed = crate::protected::dpapi(&plain, CONTEXT, true)?;
    store(root, FILE, &sealed)
}
fn store(folder: &Path, name: &str, bytes: &[u8]) -> Result<()> {
    let mut temp = tempfile::NamedTempFile::new_in(folder)?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    temp.persist(folder.join(name))?;
    Ok(())
}

/// About the most bytes it takes in a message.
fn list_size(list: &SharedList) -> usize {
    1000 + 480 * list.folder.len() + 8 * list.tracks.len()
}

fn listing_file(id: &str) -> String {
    format!("{id}.json")
}
fn copies_file(id: &str) -> String {
    format!("{id}.copies.json")
}

/// Spreads blocks out while a set is running on this computer.
struct Pace(Instant);
impl Pace {
    fn wait(&mut self, careful: bool, bytes: u64) {
        let now = Instant::now();
        if careful {
            std::thread::sleep(self.0.saturating_duration_since(now));
            self.0 = self.0.max(now) + Duration::from_secs_f64(bytes as f64 / CAREFUL);
        }
    }
}

struct Transfer {
    key: String,
    playlist: bool,
    private: bool,
    entry: Entry,
    stamp: String,
    size: u64,
    used: Instant,
    clip: Option<Arc<Clip>>,
}
impl Transfer {
    fn check(&self, desk: &Desk) -> Result<()> {
        ensure!(
            (!self.playlist || desk.may_send_playlist(&self.key, &self.entry.path, self.entry.id))
                && (self.private || desk.may_send(&self.key, &self.entry.path, self.entry.id)),
            "That track is private"
        );
        if crate::exchange::stamp(&self.entry.path).ok().as_ref() != Some(&self.stamp) {
            desk.forget_hash(&self.entry.path);
            bail!("The file changed on that computer. Load the track again");
        }
        Ok(())
    }
    fn read_block(&self, desk: &Desk, offset: u64) -> Result<Vec<u8>> {
        ensure!(
            offset < self.size && offset.is_multiple_of(BLOCK as u64),
            "Invalid position"
        );
        let mut bytes = vec![0; (self.size - offset).min(BLOCK as u64) as usize];
        let mut file = fs::File::open(&self.entry.path)?;
        file.seek(SeekFrom::Start(offset))?;
        file.read_exact(&mut bytes)?;
        if offset + bytes.len() as u64 == self.size {
            // A reader finding different bytes must get a fresh hash next time.
            desk.forget_hash(&self.entry.path);
        }
        Ok(bytes)
    }
    fn clip(&mut self, desk: &Desk) -> Result<&Arc<Clip>> {
        if self.clip.is_none() {
            let loaded = desk.lib.cached(self.entry.id);
            let clip = match loaded.filter(|c| !c.data.is_empty()) {
                Some(clip) => clip,
                None => decode_while(&self.entry, &|| true)?,
            };
            self.clip = Some(clip);
        }
        self.clip.as_ref().context("No audio")
    }
}
/// One connection from a paired computer. Nothing here outlives it.
struct Reader {
    notes: notes::Exchange,
    computer: String,
    desk: std::sync::Weak<Desk>,
    offered: Offered,
    transfers: HashMap<String, Transfer>,
    pace: Pace,
}
/// The exact file a row names, unless it is a linked one.
fn whole(key: &str) -> Option<Id> {
    Id::try_from(key.to_owned()).ok()
}
enum Asked {
    Here(Id),
    Away(Box<Away>),
}
/// A track that isn't here.
struct Away {
    id: Id,
    transfer: String,
    size: u64,
    row: Row,
    /// The part of the file that is here, and its name once it is whole.
    partial: PathBuf,
    target: PathBuf,
}
/// Receive a reply, or the reason the other computer gave.
fn within(
    limit: Duration,
    link: &mut Link,
    current: &dyn Fn() -> bool,
) -> Result<(Reply, Vec<u8>)> {
    match link.receive(Some(limit), current)? {
        (Reply::Error { message }, _) => bail!("{}", sharing::catalogue::label(&message, 200)),
        found => Ok(found),
    }
}

impl Desk {
    /// Playing, recording or in a room: copies slow down.
    fn in_a_set(&self) -> bool {
        if keeping_time_for_others() {
            return true;
        }
        let Mode::Active(s) = &*self.mode.lock() else {
            return false;
        };
        if s.status.lock().role != Actor::Solo {
            return true;
        }
        let live = s.live.lock();
        live.recorder.is_some() || live.mix.board.decks.iter().any(|d| d.playing)
    }
    fn computer(&self, id: &str) -> Result<Computer> {
        read_book(&self.root)?
            .into_iter()
            .find(|c| c.id == id && !c.removed)
            .context(REMOVED)
    }
    /// A new link takes the place of an older one with that name.
    /// ponytail: known by name. Exchange an id if two ever share one.
    fn keep_computer(&self, name: &str, secret: &Secret, showed: bool) -> Result<Computer> {
        let _ = self.drop_computer(|c| c.name == name, true);
        let _book = self.computers.book.lock();
        let path = self.root.join(FILE);
        let mut list = if path.try_exists()? {
            let sealed =
                fs::read(&path).context("Couldn’t read your paired computers. Try again")?;
            match open_book(&sealed) {
                Ok(list) => list,
                // Nothing in it can be used here. Set it aside, never delete
                // it, and close links that no list shows any more.
                Err(_) => {
                    let old = format!("computers.unreadable-{:016x}.dpapi", rand::random::<u64>());
                    fs::rename(&path, self.root.join(old))?;
                    self.computers.serving.lock().clear();
                    vec![]
                }
            }
        } else {
            vec![]
        };
        let computer = Computer {
            id: format!("{:016x}", rand::random::<u64>()),
            name: name.to_owned(),
            secret: *secret,
            showed,
            removed: false,
        };
        list.retain(|c| c.name != name);
        list.push(computer.clone());
        self.save_book(&list)?;
        Ok(computer)
    }
    fn save_book(&self, list: &[Computer]) -> Result<()> {
        write_book(&self.root, list)?;
        self.name_computers(list);
        Ok(())
    }
    fn name_computers(&self, list: &[Computer]) {
        let shown = list.iter().filter(|c| !c.removed);
        let names = shown.map(|c| (c.id.clone(), c.name.clone()));
        *self.computers.names.lock() = names.collect();
    }
    /// The linked computers and whether each is online.
    pub(super) fn linked_computers(&self) -> Vec<Value> {
        let names = self.computers.names.lock();
        names
            .iter()
            .map(|(id, name)| json!({"id":id,"name":name,"online":self.online(id),"synced":self.computers.sync.time(id),"legacyLists":self.computers.sync.legacy(id)}))
            .collect()
    }
    fn online(&self, id: &str) -> bool {
        self.links(id) > 0
    }
    /// Whether a computer whose link just broke is offline. The kept link knows
    /// soon.
    fn gone(&self, id: &str) -> bool {
        let lost = Instant::now();
        while self.online(id) && lost.elapsed() < BEAT {
            std::thread::sleep(Duration::from_millis(50));
        }
        !self.online(id)
    }
    fn links(&self, id: &str) -> usize {
        self.computers.here.lock().get(id).copied().unwrap_or(0)
    }
    /// An answer that takes long, such as a decode. It is worth the wait while
    /// another link still hears that computer.
    fn reply(&self, open: &mut Open, current: &dyn Fn() -> bool) -> Result<(Reply, Vec<u8>)> {
        const LOOK: Duration = Duration::from_millis(500);
        let asked = Instant::now();
        loop {
            let since = Instant::now();
            let found = within(LOOK, &mut open.link, current);
            let waits = since.elapsed() >= LOOK && found.as_ref().is_err_and(|e| e.is::<Cut>());
            let heard = asked.elapsed() < GONE || self.links(&open.here.1) > 1;
            if !waits || !heard || asked.elapsed() >= REPLY {
                return found;
            }
        }
    }
    fn link_computer(self: &Arc<Self>, name: &str, secret: &Secret, showed: bool) -> Result<()> {
        self.serve_computer(&self.keep_computer(name, secret, showed)?)
    }
    fn serve_computer(self: &Arc<Self>, computer: &Computer) -> Result<()> {
        let wake = self.keep_link(computer)?;
        let (weak, id) = (Arc::downgrade(self), computer.id.clone());
        let (back, there) = (weak.clone(), id.clone());
        let serving = serve(
            &computer.secret,
            computer.showed,
            &my_name(),
            move || -> Answer {
                let mut reader = Reader::new(weak.clone(), &id);
                Box::new(move |request| {
                    let (reply, bytes) = reader.reply(request);
                    (json!(reply), bytes)
                })
            },
            // Whoever comes online second dials, and the other dials back.
            move || {
                if let Some(desk) = back.upgrade() {
                    desk.computers.ready.lock().remove(&there);
                }
                let _ = wake.try_send(());
            },
        )?;
        self.computers
            .serving
            .lock()
            .insert(computer.id.clone(), serving);
        if !computer.removed {
            self.computer_links()?;
        }
        Ok(())
    }

    /// The idle link, or a new one.
    fn dial(self: &Arc<Self>, computer: &Computer, current: &dyn Fn() -> bool) -> Result<Open> {
        let ready = self.computers.ready.lock().remove(&computer.id);
        if let Some(mut open) = ready
            && (open.asked.elapsed() < GONE
                || self.greet(&mut open.link, computer, current).is_ok())
        {
            self.wake_link(&computer.id);
            return Ok(open);
        }
        let mut link = Link::dial(
            &computer.secret,
            computer.showed,
            &my_name(),
            &computer.name,
        )?;
        self.greet(&mut link, computer, current)?;
        self.wake_link(&computer.id);
        Ok(Open {
            link,
            asked: Instant::now(),
            here: Here::new(Arc::downgrade(self), &computer.id),
        })
    }
    /// Either side's removal ends the link on both, also when the other was
    /// off at the time.
    fn greet(
        &self,
        link: &mut Link,
        computer: &Computer,
        current: &dyn Fn() -> bool,
    ) -> Result<()> {
        loop {
            let removed = !self.paired(&computer.id);
            link.send(&Request::Link { removed }, &[])?;
            let (Reply::Link { removed: there }, _) = within(GONE, link, current)? else {
                bail!("Update Selecta on both computers")
            };
            if removed {
                self.drop_computer(|c| c.id == computer.id, true)?;
                bail!(REMOVED);
            }
            if !there {
                return Ok(());
            }
            self.drop_computer(|c| c.id == computer.id, false)?;
        }
    }
    fn wake_link(&self, id: &str) {
        if let Some(wake) = self.computers.wake.lock().get(id) {
            let _ = wake.try_send(());
        }
    }
    /// While this lasts, the other computer is asked every `BEAT`. Each
    /// question keeps the relay awake, so nobody asks for longer than needed.
    fn watch(&self, id: &str) -> Arc<()> {
        let idle = !self.watched(id);
        let watch = self
            .computers
            .watching
            .lock()
            .entry(id.into())
            .or_default()
            .clone();
        if idle {
            self.wake_link(id);
        }
        watch
    }
    fn watched(&self, id: &str) -> bool {
        let watching = self.computers.watching.lock();
        self.computers.shown.lock().contains(id)
            || watching.get(id).is_some_and(|w| Arc::strong_count(w) > 1)
    }
    /// Keep an idle link to a computer while both are open. It ends when the
    /// other one closes. While someone watches, it also tells within seconds
    /// of a lost network.
    fn keep_link(self: &Arc<Self>, computer: &Computer) -> Result<Sender<()>> {
        let (wake, woken) = crossbeam_channel::bounded(1);
        let (weak, computer) = (Arc::downgrade(self), computer.clone());
        self.computers
            .wake
            .lock()
            .insert(computer.id.clone(), wake.clone());
        std::thread::Builder::new()
            .name("computer-link".into())
            .spawn(move || {
                let id = &computer.id;
                // A computer that isn't there dials when it is back.
                let mut wait = Duration::MAX;
                loop {
                    let woken = woken.recv_timeout(wait);
                    if woken == Err(RecvTimeoutError::Disconnected) {
                        return;
                    }
                    let Some(desk) = weak.upgrade() else { return };
                    let ask = woken.is_ok() || desk.watched(id);
                    let ready = desk.computers.ready.lock().remove(id);
                    // None yet, or it is in use, or the line broke.
                    let same = ready.and_then(|mut open| {
                        if ask {
                            desk.greet(&mut open.link, &computer, &|| true).ok()?;
                            open.asked = Instant::now();
                        } else {
                            open.link.idle().ok()?;
                        }
                        Some(open)
                    });
                    let open = same.map_or_else(|| desk.dial(&computer, &|| true), Ok);
                    wait = match open {
                        Ok(open) => {
                            desk.keep_ready(id, open);
                            BEAT
                        }
                        Err(e) if e.downcast_ref::<Cut>().is_some_and(|cut| !cut.1) => GONE,
                        Err(_) => Duration::MAX,
                    };
                }
            })?;
        Ok(wake)
    }
    /// Unless the link ended meanwhile.
    fn keep_ready(&self, id: &str, open: Open) {
        let wake = self.computers.wake.lock();
        if wake.contains_key(id) {
            self.computers.ready.lock().insert(id.into(), open);
        }
    }
    // An idle paired link reconnects by itself. Browser visits, active
    // copies and pairing decisions would be lost on a restart.
    pub(super) fn check_computer_work(&self) -> Result<()> {
        use selecta_room::stage::computers::Pairing;
        let pending = |slot: &Mutex<Option<Offer>>| {
            matches!(
                slot.lock().as_ref().map(Offer::state),
                Some(Pairing::Asking { .. } | Pairing::Sharing { .. })
            )
        };
        ensure!(
            !pending(&self.computers.browser),
            "End the browser visit before switching profiles."
        );
        ensure!(
            !self.computers.sending.busy(Instant::now()),
            "Wait for the other computer to finish copying music before switching profiles."
        );
        ensure!(
            !pending(&self.computers.offer)
                && self.computers.jobs.lock().is_empty()
                && self.computers.coming.lock().iter().all(Option::is_none),
            "Finish linking or copying music from another computer before switching profiles."
        );
        Ok(())
    }
    /// Say goodbye, so the other computers know at once.
    pub(crate) fn leave_computers(&self) {
        self.computers.browser.lock().take();
        self.computers.sync.stop();
        self.computers.wake.lock().clear();
        self.computers.serving.lock().clear();
        let ready = std::mem::take(&mut *self.computers.ready.lock());
        drop(ready);
    }
    /// Answer paired computers. Call once at startup; works offline.
    pub(super) fn start_computers(self: &Arc<Self>) -> Result<()> {
        let list = match read_book(&self.root) {
            // Links that went one way.
            Err(e) if e.is::<serde_json::Error>() => {
                self.save_book(&[])?;
                let _ = fs::remove_dir_all(self.root.join(LISTS));
                bail!("Link your computers again in Settings → Library");
            }
            list => list?,
        };
        self.name_computers(&list);
        // What was still arriving when Selecta closed.
        let folder = self.root.join(FOLDER);
        self.lib.entries.write().retain(|_, e| {
            let name = e.path.file_name().unwrap_or_default().to_string_lossy();
            !e.path.starts_with(&folder)
                || e.path.is_file()
                || !folder.join(format!("partial-{name}")).is_file()
        });
        for computer in &list {
            if computer.removed {
                self.computers.removed.lock().insert(computer.id.clone());
            }
            self.serve_computer(computer)?;
        }
        Ok(())
    }
    /// Copied tracks stay. The secret goes once the other computer is `told`.
    fn drop_computer(&self, gone: impl Fn(&Computer) -> bool, told: bool) -> Result<()> {
        let _book = self.computers.book.lock();
        let mut list = read_book(&self.root)?;
        let ids: Vec<_> = list
            .iter()
            .filter(|c| gone(c))
            .map(|c| c.id.clone())
            .collect();
        // Refuse first. A failed save must not leave the door open today.
        self.computers.removed.lock().extend(ids.iter().cloned());
        self.forget_progress(&ids);
        list.retain_mut(|c| {
            let gone = ids.contains(&c.id);
            c.removed |= gone;
            !(gone && told)
        });
        self.save_book(&list)?;
        if list.iter().all(|c| c.removed) {
            self.computers.sync.stop();
        }
        for id in &ids {
            if told {
                self.computers.serving.lock().remove(id);
                self.computers.wake.lock().remove(id);
                self.computers.ready.lock().remove(id);
            }
            for name in [listing_file(id), copies_file(id)] {
                match fs::remove_file(self.root.join(LISTS).join(name)) {
                    Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
                    _ => {}
                }
            }
        }
        Ok(())
    }

    fn forget_progress(&self, ids: &[String]) {
        if !ids.is_empty() {
            let _files = self.files.lock();
            let mut data = self.data.lock();
            for id in ids {
                self.computers.sync.remove(id);
                let full = data.catalog.heard.remove(&notes::cursor(id));
                if data.catalog.heard.remove(id).is_some() || full.is_some() {
                    self.save_soon();
                }
            }
        }
    }
    /// False once the computer was removed, also for work already running.
    fn paired(&self, id: &str) -> bool {
        !self.computers.removed.lock().contains(id)
    }
    /// End the link on both computers.
    pub(super) fn remove_computer(self: &Arc<Self>, id: &str) -> Result<()> {
        self.computer(id)?;
        self.drop_computer(|c| c.id == id, false)?;
        self.wake_link(id);
        Ok(())
    }
}
