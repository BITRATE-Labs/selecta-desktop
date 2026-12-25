//! The owner's other computers. Home shows a code once, then answers list,
//! track and file requests from the computer it paired. The other computer
//! copies the original file, checks it and plays only its own verified copy.
use super::*;
use catalog::offer::{Listed, Original};
use catalog::playlist_package::{Analysis, Row};
use selecta_desk::catalog::Notes;
use selecta_room::stage::{
    computers::{Answer, BLOCK, Cut, Link, Offer, Secret, Serving, WINDOW, pair, serve},
    keeping_time_for_others,
};
use std::{
    cell::Cell,
    collections::HashSet,
    io::{Read, Seek, SeekFrom, Write},
    path::Path,
    time::{Duration, Instant},
};
mod load;
#[cfg(test)]
pub(super) mod tests;

const FILE: &str = "computers.dpapi";
const CONTEXT: &str = "selecta-desktop/my-computers/v1";
const MAX_COMPUTERS: usize = 8;
const FOLDER: &str = "Computer audio";
const LISTS: &str = "Computer lists";
const MAX_FILE: u64 = 4 * 1024 * 1024 * 1024;
const PAGE: usize = 500;
/// What this computer keeps of another one's list, in rows and bytes of text.
const MAX_ROWS: usize = 500_000;
const MAX_LIST: usize = 128 * 1024 * 1024;
/// A transfer id dies this long after its last use, or with its connection.
const TRANSFER: Duration = Duration::from_secs(120);
/// Reading a long file from a slow drive comes before the first reply.
const REPLY: Duration = Duration::from_secs(90);
/// Bytes a second while either computer plays, records or is in a room.
/// ponytail: one fixed cap. Measure the upload if a slow line still suffers.
const CAREFUL: f64 = 1024. * 1024.;
const TRIES: u32 = 5;
/// How often a copy looks at the free space again.
const SPACE: Duration = Duration::from_secs(2);

// Unknown fields are ignored and unknown messages get an answer, so either
// computer may update first. `computers::WIRE` counts anything stricter.
#[derive(Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Request {
    /// Offset 0 takes a fresh list. Later pages continue it.
    List {
        offset: usize,
    },
    Track {
        key: String,
    },
    Block {
        transfer: String,
        offset: u64,
    },
    #[serde(other)]
    Unknown,
}
#[derive(Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Reply {
    List {
        rows: Vec<Listed>,
        total: usize,
        #[serde(default)]
        withheld: usize,
    },
    Track(Box<Details>),
    /// The bytes follow the message.
    Block {
        offset: u64,
    },
    Error {
        message: String,
    },
    #[serde(other)]
    Unknown,
}
#[derive(Serialize, Deserialize)]
struct Details {
    id: Id,
    transfer: String,
    size: u64,
    extension: String,
    title: String,
    artist: String,
    musical_key: String,
    marks: Marks,
    has_grid: bool,
    tagged: bool,
    notes: Notes,
}

#[derive(Clone, Serialize, Deserialize)]
struct Computer {
    id: String,
    name: String,
    secret: Secret,
    /// This computer has the music and answers the other one.
    serves: bool,
}
/// The other computer's library as it answered.
#[derive(Default, Serialize, Deserialize)]
pub(super) struct Listing {
    pub rows: Vec<Listed>,
    /// Tracks marked private there. They have no row.
    pub withheld: usize,
    /// When it answered, in milliseconds since 1970.
    pub saved: u64,
}
#[derive(Default)]
pub(super) struct Computers {
    book: Mutex<()>,
    serving: Mutex<HashMap<String, Serving>>,
    offer: Mutex<Option<Offer>>,
    /// One file at a time. A second load waits its turn.
    copying: Mutex<()>,
    /// Work a screen started, by the name it chose, to watch and stop.
    jobs: Mutex<HashMap<String, Job>>,
    coming: Mutex<[Option<load::Coming>; DECKS]>,
    /// Computers removed since Selecta opened. Ids are never used again.
    removed: Mutex<HashSet<String>>,
    #[cfg(test)]
    free: Mutex<Option<u64>>,
}
/// The drive has no room for the copy and a recording. The part that arrived
/// is deleted, so its space comes back at once.
#[derive(Debug)]
struct NoSpace;
impl std::fmt::Display for NoSpace {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(
            "Not enough free space on this computer for that track. Free some space and load it again",
        )
    }
}
impl std::error::Error for NoSpace {}
fn unsaved(e: std::io::Error) -> anyhow::Error {
    match e.kind() {
        std::io::ErrorKind::StorageFull => NoSpace.into(),
        _ => anyhow!(e).context("Couldn’t save the copy on this computer"),
    }
}
#[derive(Clone, Copy, Default, Serialize)]
struct Job {
    done: u64,
    total: u64,
    #[serde(skip)]
    stop: bool,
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

/// Another computer's text is limited like the text this one sends.
fn clean(row: Listed) -> Listed {
    use sharing::catalogue::label;
    let positive = |n: &f64| n.is_finite() && *n > 0.;
    Listed {
        key: label(&row.key, 200),
        id: row.id,
        title: label(&row.title, 160),
        artist: label(&row.artist, 160),
        musical_key: label(&row.musical_key, 24),
        bpm: row.bpm.filter(positive),
        seconds: row.seconds.filter(positive),
        unavailable: label(&row.unavailable, 200),
    }
}
/// Add one page, or refuse a list no real library would send.
fn add_page(
    rows: &mut Vec<Listed>,
    size: &mut usize,
    page: Vec<Listed>,
    total: usize,
) -> Result<()> {
    ensure!(
        total <= MAX_ROWS && page.len() <= PAGE && rows.len() + page.len() <= total,
        "The other computer sent an invalid list"
    );
    for row in page.into_iter().map(clean) {
        *size += [
            &row.key,
            &row.title,
            &row.artist,
            &row.musical_key,
            &row.unavailable,
        ]
        .iter()
        .map(|s| s.len())
        .sum::<usize>();
        rows.push(row);
    }
    ensure!(*size <= MAX_LIST, "The other computer’s list is too long");
    Ok(())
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
    path: PathBuf,
    id: Id,
    stamp: String,
    size: u64,
    used: Instant,
}
/// One connection from a paired computer. Nothing here outlives it.
struct Reader {
    desk: std::sync::Weak<Desk>,
    list: Vec<Listed>,
    withheld: usize,
    transfers: HashMap<String, Transfer>,
    pace: Pace,
}
impl Reader {
    fn new(desk: std::sync::Weak<Desk>) -> Self {
        Self {
            desk,
            list: vec![],
            withheld: 0,
            transfers: HashMap::new(),
            pace: Pace(Instant::now()),
        }
    }
    fn reply(&mut self, request: Value) -> (Reply, Vec<u8>) {
        self.handle(request).unwrap_or_else(|e| {
            // A system error can name a file. Only plain sentences leave.
            let text = sharing::catalogue::label(&e.to_string(), 200);
            let message = if text.is_empty() {
                "That computer couldn’t read the track".into()
            } else {
                text
            };
            (Reply::Error { message }, vec![])
        })
    }
    fn handle(&mut self, request: Value) -> Result<(Reply, Vec<u8>)> {
        let desk = self.desk.upgrade().context("Selecta is closing")?;
        let request = serde_json::from_value(request).context("Unknown request")?;
        self.transfers.retain(|_, t| t.used.elapsed() < TRANSFER);
        match request {
            Request::List { offset } => {
                if offset == 0 {
                    (self.list, self.withheld) = desk.offered();
                }
                ensure!(offset <= self.list.len(), "Refresh the list");
                let end = (offset + PAGE).min(self.list.len());
                Ok((
                    Reply::List {
                        rows: self.list[offset..end].to_vec(),
                        total: self.list.len(),
                        withheld: self.withheld,
                    },
                    vec![],
                ))
            }
            Request::Track { key } => {
                ensure!(key.len() <= 200, "Unknown track");
                let Original {
                    entry,
                    analysis,
                    stamp,
                } = desk.original(&key)?;
                let size = entry.path.metadata()?.len();
                ensure!(
                    (1..=MAX_FILE).contains(&size),
                    "Files over 4 GB can’t be copied"
                );
                let extension = entry
                    .path
                    .extension()
                    .and_then(|s| s.to_str())
                    .context("Unsupported audio type")?
                    .to_ascii_lowercase();
                while self.transfers.len() >= WINDOW {
                    let oldest = self.transfers.iter().min_by_key(|(_, t)| t.used);
                    let oldest = oldest.map(|(k, _)| k.clone()).unwrap_or_default();
                    self.transfers.remove(&oldest);
                }
                let transfer = format!("{:032x}", rand::random::<u128>());
                self.transfers.insert(
                    transfer.clone(),
                    Transfer {
                        key,
                        path: entry.path,
                        id: entry.id,
                        stamp,
                        size,
                        used: Instant::now(),
                    },
                );
                let details = Details {
                    id: entry.id,
                    transfer,
                    size,
                    extension,
                    title: entry.title,
                    artist: entry.artist,
                    musical_key: entry.key,
                    marks: analysis.marks,
                    has_grid: analysis.has_grid,
                    tagged: analysis.tagged,
                    notes: analysis.notes,
                };
                Ok((Reply::Track(Box::new(details)), vec![]))
            }
            Request::Block { transfer, offset } => {
                let t = self
                    .transfers
                    .get_mut(&transfer)
                    .context("The copy waited too long. Load the track again")?;
                ensure!(
                    offset < t.size && offset.is_multiple_of(BLOCK as u64),
                    "Invalid position"
                );
                ensure!(
                    desk.may_send(&t.key, &t.path, t.id),
                    "That track is private"
                );
                if crate::exchange::stamp(&t.path).ok().as_ref() != Some(&t.stamp) {
                    desk.forget_hash(&t.path);
                    bail!("The file changed on that computer. Load the track again");
                }
                t.used = Instant::now();
                let mut bytes = vec![0; (t.size - offset).min(BLOCK as u64) as usize];
                let mut file = fs::File::open(&t.path)?;
                file.seek(SeekFrom::Start(offset))?;
                file.read_exact(&mut bytes)?;
                if offset + bytes.len() as u64 == t.size {
                    // If the other computer finds these bytes differ, its
                    // next try must read the file again.
                    desk.forget_hash(&t.path);
                }
                self.pace.wait(desk.in_a_set(), bytes.len() as u64);
                Ok((Reply::Block { offset }, bytes))
            }
            Request::Unknown => bail!("Update Selecta on that computer to use this"),
        }
    }
}

/// Receive a reply, or the reason the other computer gave.
fn reply(link: &mut Link, current: &dyn Fn() -> bool) -> Result<(Reply, Vec<u8>)> {
    match link.receive(REPLY, current)? {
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
            .find(|c| c.id == id && !c.serves)
            .context("That computer was removed. Add it again")
    }
    fn keep_computer(&self, name: &str, secret: &Secret, serves: bool) -> Result<Computer> {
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
        ensure!(list.len() < MAX_COMPUTERS, "Remove a computer first");
        let computer = Computer {
            id: format!("{:016x}", rand::random::<u64>()),
            name: name.to_owned(),
            secret: *secret,
            serves,
        };
        list.push(computer.clone());
        write_book(&self.root, &list)?;
        Ok(computer)
    }
    fn serve_computer(self: &Arc<Self>, computer: &Computer) -> Result<()> {
        let weak = Arc::downgrade(self);
        let serving = serve(&computer.secret, &my_name(), move || -> Answer {
            let mut reader = Reader::new(weak.clone());
            Box::new(move |request| {
                let (reply, bytes) = reader.reply(request);
                (json!(reply), bytes)
            })
        })?;
        self.computers
            .serving
            .lock()
            .insert(computer.id.clone(), serving);
        Ok(())
    }

    /// `{"cmd":"computers","action":...}`. `join`, `browse` and `copy` block
    /// and take a `job` name of the caller's choice for `view` and `stop`.
    pub(super) fn computers_request(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let text = |name: &str| field::<String>(v, name);
        match v["action"].as_str() {
            Some("view") => return self.computers_view(),
            Some("offer") => self.offer_library()?,
            Some("cancel_offer") => {
                self.computers.offer.lock().take();
            }
            Some("decide") => self
                .computers
                .offer
                .lock()
                .as_ref()
                .context("Make a new code")?
                .decide(field(v, "accept")?)?,
            Some("remove") => self.remove_computer(&text("id")?)?,
            Some("stop") => {
                if let Some(job) = self.computers.jobs.lock().get_mut(&text("job")?) {
                    job.stop = true;
                }
            }
            Some("saved") => {
                let id = text("id")?;
                self.computer(&id)?;
                return Ok(json!({"list":self.saved_listing(&id),"busy":self.in_a_set()}));
            }
            Some(action @ ("join" | "browse" | "copy")) => {
                return self.job(&text("job")?, |step| {
                    Ok(match action {
                        "join" => json!(self.join_library(&text("code")?, &|| step(0, 0))?),
                        "browse" => json!(self.browse_computer(&text("id")?, &|| step(0, 0))?),
                        _ => json!(self.copy_from_computer(&text("id")?, &text("key")?, step)?),
                    })
                });
            }
            _ => bail!("Unknown computers action"),
        }
        Ok(Value::Null)
    }

    /// Run blocking work that `view` reports and `stop` ends.
    fn job<T>(
        &self,
        name: &str,
        work: impl FnOnce(&dyn Fn(u64, u64) -> bool) -> Result<T>,
    ) -> Result<T> {
        {
            let mut jobs = self.computers.jobs.lock();
            ensure!(!jobs.contains_key(name), "Already started");
            jobs.insert(name.into(), Job::default());
        }
        let result = work(&|done, total| {
            let mut jobs = self.computers.jobs.lock();
            jobs.get_mut(name).is_some_and(|job| {
                (job.done, job.total) = (done, total);
                !job.stop
            })
        });
        self.computers.jobs.lock().remove(name);
        result
    }

    /// Answer paired computers. Call once at startup; works offline.
    pub(super) fn start_computers(self: &Arc<Self>) -> Result<()> {
        for computer in read_book(&self.root)?.iter().filter(|c| c.serves) {
            self.serve_computer(computer)?;
        }
        Ok(())
    }
    pub(super) fn computers_view(&self) -> Result<Value> {
        let list: Vec<_> = read_book(&self.root)?
            .iter()
            .map(|c| json!({"id":c.id,"name":c.name,"serves":c.serves}))
            .collect();
        let offer = self
            .computers
            .offer
            .lock()
            .as_ref()
            .map(|o| json!({"code":o.code,"seconds":o.seconds_left(),"pairing":o.state()}));
        let jobs = self.computers.jobs.lock().clone();
        Ok(json!({"computers":list,"offer":offer,"jobs":jobs}))
    }
    /// Home: show a new one-time code. An earlier one stops working.
    pub(super) fn offer_library(self: &Arc<Self>) -> Result<()> {
        ensure!(
            read_book(&self.root).map_or(0, |l| l.len()) < MAX_COMPUTERS,
            "Remove a computer first"
        );
        let weak = Arc::downgrade(self);
        let offer = Offer::open(&my_name(), move |name, secret| {
            let desk = weak.upgrade().context("Selecta is closing")?;
            let computer = desk.keep_computer(name, secret, true)?;
            desk.serve_computer(&computer)
        })?;
        *self.computers.offer.lock() = Some(offer);
        Ok(())
    }
    /// Travel: type the code. Blocks until home answers. Returns the name.
    pub(super) fn join_library(&self, code: &str, current: &dyn Fn() -> bool) -> Result<String> {
        ensure!(
            read_book(&self.root).map_or(0, |l| l.len()) < MAX_COMPUTERS,
            "Remove a computer first"
        );
        pair(
            code,
            &my_name(),
            &|name, secret| self.keep_computer(name, secret, false).map(drop),
            &|secret| {
                let _ = self.drop_computer(|c| c.secret == *secret);
            },
            current,
        )
    }
    fn drop_computer(&self, gone: impl Fn(&Computer) -> bool) -> Result<()> {
        let _book = self.computers.book.lock();
        let mut list = read_book(&self.root)?;
        let ids: Vec<_> = list
            .iter()
            .filter(|c| gone(c))
            .map(|c| c.id.clone())
            .collect();
        // Close first. A failed save must not leave the door open today.
        self.computers.removed.lock().extend(ids.iter().cloned());
        let mut serving = self.computers.serving.lock();
        for id in &ids {
            serving.remove(id);
        }
        drop(serving);
        list.retain(|c| !ids.contains(&c.id));
        write_book(&self.root, &list)?;
        for id in &ids {
            for name in [listing_file(id), copies_file(id)] {
                match fs::remove_file(self.root.join(LISTS).join(name)) {
                    Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
                    _ => {}
                }
            }
        }
        Ok(())
    }

    /// The last answer of a paired computer, for when it is offline. The
    /// caller has checked the id.
    fn saved_listing(&self, id: &str) -> Option<Listing> {
        let bytes = fs::read(self.root.join(LISTS).join(listing_file(id))).ok()?;
        let mut listing: Listing = serde_json::from_slice(&bytes).ok()?;
        self.know_copies(id, &mut listing);
        Some(listing)
    }
    fn copies(&self, id: &str) -> HashMap<String, Id> {
        fs::read(self.root.join(LISTS).join(copies_file(id)))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }
    /// A linked row has no identity there until it is read. Fill in the ones
    /// this computer learned by copying.
    fn know_copies(&self, id: &str, listing: &mut Listing) {
        let copies = self.copies(id);
        for row in &mut listing.rows {
            row.id = row.id.or_else(|| copies.get(&row.key).copied());
        }
    }
    /// Save under the book's lock, so a removal can't leave a list behind.
    fn keep_listing(&self, id: &str, listing: &mut Listing) -> Result<()> {
        let _book = self.computers.book.lock();
        self.computer(id)?;
        let folder = self.root.join(LISTS);
        fs::create_dir_all(&folder)?;
        store(&folder, &listing_file(id), &serde_json::to_vec(listing)?)?;
        self.know_copies(id, listing);
        Ok(())
    }
    fn note_copy(&self, id: &str, key: &str, track: Id) -> Result<()> {
        if Id::try_from(key.to_owned()).is_ok() {
            return Ok(());
        }
        let _book = self.computers.book.lock();
        self.computer(id)?;
        let mut copies = self.copies(id);
        if copies.insert(key.into(), track) == Some(track) {
            return Ok(());
        }
        let folder = self.root.join(LISTS);
        fs::create_dir_all(&folder)?;
        store(&folder, &copies_file(id), &serde_json::to_vec(&copies)?)
    }
    /// False once the computer was removed, also for work already running.
    fn paired(&self, id: &str) -> bool {
        !self.computers.removed.lock().contains(id)
    }
    /// Delete the secret and close the link. Copied tracks stay.
    pub(super) fn remove_computer(&self, id: &str) -> Result<()> {
        self.drop_computer(|c| c.id == id)
    }

    /// Travel: the whole list of the other computer.
    pub(super) fn browse_computer(&self, id: &str, current: &dyn Fn() -> bool) -> Result<Listing> {
        let mut link = Link::dial(&self.computer(id)?.secret, &my_name())?;
        let mut listing = Listing::default();
        let mut size = 0;
        let current = &|| self.paired(id) && current();
        loop {
            let offset = listing.rows.len();
            link.send(&Request::List { offset }, &[])?;
            let (
                Reply::List {
                    rows,
                    total,
                    withheld,
                },
                _,
            ) = reply(&mut link, current)?
            else {
                bail!("Update Selecta on both computers")
            };
            let end = rows.is_empty();
            add_page(&mut listing.rows, &mut size, rows, total)?;
            listing.withheld = withheld;
            if end || listing.rows.len() >= total {
                let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
                listing.saved = now.unwrap_or_default().as_millis() as u64;
                self.keep_listing(id, &mut listing)?;
                return Ok(listing);
            }
        }
    }

    /// Travel: copy one track, verify it and add it to this library. Returns
    /// the id to load. `step` gets the bytes so far and the total (0 while
    /// home prepares the file), several times a second; false stops the copy
    /// and keeps what arrived for the next try.
    pub(super) fn copy_from_computer(
        self: &Arc<Self>,
        id: &str,
        key: &str,
        step: &dyn Fn(u64, u64) -> bool,
    ) -> Result<Id> {
        let computer = self.computer(id)?;
        let step = &|done, total| self.paired(id) && step(done, total);
        let exact = Id::try_from(key.to_owned()).ok();
        if let Some(id) = exact.filter(|id| self.complete_track(*id)) {
            return Ok(id);
        }
        let _turn = loop {
            if let Some(turn) = self
                .computers
                .copying
                .try_lock_for(Duration::from_millis(200))
            {
                break turn;
            }
            ensure!(step(0, 0), "Stopped");
        };
        let done = Cell::new((0, 0));
        let mut moved = false;
        let mut tries = 0;
        loop {
            let before = done.get().0;
            let error = match self.fetch(&computer, key, &done, step) {
                Ok(track) => {
                    if let Err(e) = self.note_copy(id, key, track) {
                        crate::logs::line(&format!("copied track not noted. {e:#}"));
                    }
                    return Ok(track);
                }
                Err(e) => e,
            };
            if done.get().0 > before {
                (moved, tries) = (true, 0);
            }
            ensure!(
                self.paired(id),
                "That computer was removed, so the copy stopped"
            );
            // Without the other computer, an earlier copy is the one to play.
            // The same file here plays whatever the other computer answered.
            if !moved
                && (exact.is_some() || error.is::<Cut>())
                && step(0, 0)
                && let Some(track) = exact.or_else(|| self.copies(id).get(key).copied())
                && let Ok(own) = self.lib.lookup(track)
                && available_file(&own.path)
            {
                return Ok(track);
            }
            // Only a link that worked is worth waiting for.
            if !moved || !error.is::<Cut>() || tries == TRIES {
                return Err(error);
            }
            tries += 1;
            let until = Instant::now() + Duration::from_millis(500 << tries);
            while Instant::now() < until {
                ensure!(step(done.get().0, done.get().1), "Stopped");
                std::thread::sleep(Duration::from_millis(100));
            }
        }
    }
    fn fetch(
        self: &Arc<Self>,
        computer: &Computer,
        key: &str,
        done: &Cell<(u64, u64)>,
        step: &dyn Fn(u64, u64) -> bool,
    ) -> Result<Id> {
        let current = || step(done.get().0, done.get().1);
        let mut link = Link::dial(&computer.secret, &my_name())?;
        link.send(&Request::Track { key: key.into() }, &[])?;
        let (Reply::Track(track), _) = reply(&mut link, &current)? else {
            bail!("Update Selecta on both computers")
        };
        let extension = track.extension.as_str();
        ensure!(
            track.id != Id::default()
                && Id::try_from(key.to_owned()).map_or(true, |id| id == track.id)
                && (1..=MAX_FILE).contains(&track.size)
                && extension.len() <= 5
                && extension.bytes().all(|c| c.is_ascii_alphanumeric())
                && music_file(Path::new(&format!("track.{extension}"))),
            "The other computer sent an unsupported track"
        );
        let mut row = Row {
            id: track.id.to_string(),
            title: sharing::catalogue::label(&track.title, 1000),
            artist: sharing::catalogue::label(&track.artist, 1000),
            key: sharing::catalogue::label(&track.musical_key, 100),
            bpm: None,
            audio: None,
            analysis: None,
        };
        let analysis = Analysis {
            marks: track.marks,
            has_grid: track.has_grid,
            tagged: track.tagged,
            notes: track.notes,
        };
        // The file may be here already, without a grid or cues.
        let own = self.lib.lookup(track.id).ok();
        let own = own.filter(|own| available_file(&own.path));
        if own
            .as_ref()
            .is_some_and(|own| !self.completes(own, &analysis))
        {
            return Ok(track.id);
        }
        row.analysis = Some(analysis);
        let import = |entry| {
            ensure!(current(), "Stopped");
            self.import_track(&row, entry)
        };
        if let Some(own) = own {
            return import(own);
        }
        let folder = self.root.join(FOLDER);
        fs::create_dir_all(&folder)?;
        ensure!(
            available_folder(&folder),
            "Invalid folder for copied tracks"
        );
        let target = folder.join(format!("{}.{extension}", track.id));
        if let Ok(found) = scan(&target)
            && found.id == track.id
        {
            return import(found);
        }
        let partial = folder.join(format!("partial-{}.{extension}", track.id));
        // Copies someone stopped and never came back to.
        for old in fs::read_dir(&folder)?.flatten() {
            let stale = old.metadata().and_then(|m| m.modified()).is_ok_and(|t| {
                t.elapsed()
                    .is_ok_and(|age| age > Duration::from_secs(7 * 24 * 3600))
            });
            if stale
                && old.path() != partial
                && old.file_name().to_string_lossy().starts_with("partial-")
            {
                let _ = fs::remove_file(old.path());
            }
        }
        let received = self.receive(
            &mut link,
            &track.transfer,
            track.size,
            &partial,
            done,
            &current,
        );
        if received.as_ref().is_err_and(|e| e.is::<NoSpace>()) {
            let _ = fs::remove_file(&partial);
        }
        received?;
        drop(link);
        let found = scan_while(&partial, &current);
        ensure!(current(), "Stopped");
        if !found.as_ref().is_ok_and(|e| e.id == track.id) {
            fs::remove_file(&partial)?;
            bail!("The copy doesn’t match the original, so it was discarded. Load it again");
        }
        fs::rename(&partial, &target)?;
        let mut entry = found?;
        entry.path = target;
        import(entry)
    }
    /// A copy must leave a recording its space, on any drive they share.
    fn check_space(&self, folder: &Path, bytes: u64) -> Result<()> {
        let free = takes::free_bytes(folder);
        #[cfg(test)]
        let free = self.computers.free.lock().or(free);
        ensure!(takes::leaves_room(free, bytes), NoSpace);
        Ok(())
    }
    /// Fill `partial` from where an earlier try stopped. The caller checks
    /// the whole file, so a damaged start can't survive.
    fn receive(
        &self,
        link: &mut Link,
        transfer: &str,
        size: u64,
        partial: &Path,
        done: &Cell<(u64, u64)>,
        current: &dyn Fn() -> bool,
    ) -> Result<()> {
        const STEP: u64 = BLOCK as u64;
        let folder = partial.parent().context("Invalid folder")?;
        let mut file = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(partial)?;
        let had = file.metadata()?.len();
        let mut have = if had > size { 0 } else { had - had % STEP };
        if had == size {
            have = size;
        }
        file.set_len(have)?;
        file.seek(SeekFrom::Start(have))?;
        done.set((have, size));
        if have < size {
            self.check_space(folder, size - have)?;
        }
        let mut checked = Instant::now();
        let mut asked = have;
        let mut pace = Pace(Instant::now());
        while have < size {
            let careful = self.in_a_set();
            let window = if careful { 1 } else { WINDOW as u64 };
            while asked < size && asked - have < window * STEP {
                pace.wait(careful, STEP);
                let request = Request::Block {
                    transfer: transfer.into(),
                    offset: asked,
                };
                link.send(&request, &[])?;
                asked += STEP.min(size - asked);
            }
            let (Reply::Block { offset }, bytes) = reply(link, current)? else {
                bail!("Update Selecta on both computers")
            };
            ensure!(
                offset == have && bytes.len() as u64 == STEP.min(size - have),
                "The other computer sent the wrong part of the file"
            );
            if checked.elapsed() >= SPACE {
                self.check_space(folder, size - have)?;
                checked = Instant::now();
            }
            file.write_all(&bytes).map_err(unsaved)?;
            have += bytes.len() as u64;
            done.set((have, size));
            ensure!(current(), "Stopped");
        }
        file.sync_all().map_err(unsaved)
    }
}
