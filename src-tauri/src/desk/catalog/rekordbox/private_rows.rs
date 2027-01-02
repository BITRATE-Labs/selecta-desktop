//! Which files the private rows of linked libraries are. A friend asks for a
//! track by its exact file, so a private row that was never loaded has to say
//! which one it is. Reading it here adds nothing to the library.
use super::*;
use std::time::{Duration, Instant};

const PERIOD: Duration = Duration::from_secs(10);

/// What is known of a row beside its track in the library.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub(in crate::desk::catalog) struct RowFile {
    /// Every file it was.
    pub ids: BTreeSet<String>,
    /// The path and stamp of the one that was read last.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read: Option<(PathBuf, String)>,
}

/// Whether the row names its track at a streaming service.
pub(super) fn has_service(fields: &exchange::Fields) -> bool {
    let ids = ["BeatportID", "SpotifyID", "TIDALID"];
    ids.iter().any(|id| fields.contains_key(*id))
}

impl Catalog {
    /// Whether the file of this row is known, or it has none.
    fn accounts_for(&self, row: &str, item: Option<&exchange::Exported>) -> bool {
        if self.bindings().any(|(_, ids)| ids.contains_key(row))
            || (row.len() == 64 && Id::try_from(row.to_owned()).is_ok())
        {
            return true;
        }
        let Some(fields) = item.map(|i| &i.fields) else {
            return row.starts_with("ref:");
        };
        let path = fields.get("Location");
        let service =
            || has_service(fields) || fields.get("Kind").is_some_and(|k| k == "Streaming");
        if path.map_or_else(service, |p| exchange::streaming(p)) {
            return true;
        }
        // While its drive is away, the file it was last has to do.
        let read = self.row_files.get(row).and_then(|f| f.read.as_ref());
        read.is_some_and(|(known, _)| path.is_some_and(|p| known == Path::new(p)))
    }
    fn knows(&self, list: &List, items: &HashMap<String, exchange::Exported>) -> bool {
        let mut rows = list.ids.iter();
        rows.all(|row| self.accounts_for(row, items.get(row)))
    }
    fn knows_linked(&self, list: &List, index: &Index) -> bool {
        !index.unread.covers(&list.key) && self.knows(list, &index.items)
    }
    /// Private playlists that can't name the file of every row. A library that
    /// isn't open says what it knew, and nothing if it never was.
    pub(in crate::desk::catalog) fn find_unread(
        &self,
        editions: &[Arc<Edition>],
    ) -> BTreeSet<String> {
        let none = HashMap::new();
        let private = |l: &&List| self.private_lists.contains(&l.key);
        let own = self.playlists.iter().filter(private);
        let mut unread: Vec<_> = own.filter(|l| !self.knows(l, &none)).collect();
        for link in self.sources() {
            let open = editions
                .iter()
                .find(|e| e.file == link.file && e.stamp == link.stamp);
            let known = |list: &List| match open {
                _ if !link.native => self.knows(list, &link.items),
                Some(e) => {
                    let mut lists = e.index.lists.iter();
                    let now = lists.find(|l| l.key == list.key);
                    now.is_some_and(|l| self.knows_linked(l, &e.index))
                }
                None => link.known.contains_key(&list.key),
            };
            unread.extend(link.lists.iter().filter(private).filter(|l| !known(l)));
        }
        unread.into_iter().map(|l| l.key.clone()).collect()
    }
    /// For the time when this library isn't open, also about playlists that
    /// are made private then.
    pub(super) fn keep_known(&mut self, edition: &Edition) {
        let index = &edition.index;
        let lists = index.lists.iter().filter(|l| self.knows_linked(l, index));
        let bound = |row: &String| self.bindings().any(|(_, ids)| ids.contains_key(row));
        let read = |row: &&String| self.row_files.contains_key(*row) && !bound(row);
        let known = lists.map(|l| (l.key.clone(), l.ids.iter().filter(read).cloned().collect()));
        let known = known.collect();
        let link = match edition.reader.kind() {
            Some(kind) => self.collections.get_mut(&kind).map(|c| &mut c.link),
            None => self.linked.as_mut(),
        };
        if let Some(link) = link
            && link.native
            && (&link.file, &link.stamp) == (&edition.file, &edition.stamp)
        {
            link.known = known;
        }
    }
    /// Keep which files the rows were that lost their track.
    pub(super) fn remember_files(&mut self, before: &Collection, edition: &Edition) {
        let now = edition.bindings(self);
        if before.link.file != edition.file {
            return;
        }
        for (row, b) in &before.ids {
            if now.get(row).is_none_or(|new| new.id != b.id) {
                // Serato's row has another name while its file is missing.
                let missing = row.replacen("serato:", "serato:missing:", 1);
                let gone = edition.index.items.contains_key(&missing);
                for row in [Some(row.clone()), gone.then_some(missing)] {
                    let Some(row) = row else { continue };
                    let file = self.row_files.entry(row).or_default();
                    file.ids.insert(b.id.to_string());
                    if let Some(was) = before.link.items.get(&b.id.to_string())
                        && let Some(path) = was.fields.get("Location")
                    {
                        file.read = Some((path.into(), b.stamp.clone()));
                    }
                }
            }
        }
    }
    /// A file that changed at its place has to be read again.
    pub(super) fn forget_changed(&mut self, stamps: &HashMap<&str, String>) {
        for (row, file) in &mut self.row_files {
            let here = row.replacen("serato:missing:", "serato:", 1);
            if let Some(stamp) = stamps.get(row.as_str()).or(stamps.get(here.as_str())) {
                file.read.take_if(|(_, known)| known != stamp);
            }
        }
    }
}

/// Reads them while nothing plays, one file at a time.
#[derive(Default)]
pub(in crate::desk::catalog) struct PrivateRows {
    generation: Option<u64>,
    queue: VecDeque<(u64, String)>,
    /// Not again until the library is opened again.
    failed: HashSet<(u64, String)>,
    found: Vec<(String, String, (PathBuf, String))>,
    since: Option<Instant>,
}
impl PrivateRows {
    fn plan(&mut self, desk: &Desk) {
        if !desk.begin_sound_plan(&mut self.generation) {
            return;
        }
        let editions = desk.native.editions();
        let data = desk.data.lock();
        let c = &data.catalog;
        let rows = editions.iter().flat_map(|e| {
            let lists = e.index.lists.iter();
            let unread = lists.filter(|l| c.unread_lists.contains(&l.key));
            let readable = move |row: &&String| {
                let item = e.index.items.get(*row);
                item.is_some_and(|i| i.fields.contains_key("Location"))
                    && !c.accounts_for(row, item)
            };
            unread
                .flat_map(|l| &l.ids)
                .filter(readable)
                .map(|row| (e.epoch, row.clone()))
        });
        let rows: BTreeSet<_> = rows.collect();
        let known = |(_, row): &(u64, String)| self.found.iter().any(|(found, ..)| found == row);
        self.queue = rows
            .into_iter()
            .filter(|row| !self.failed.contains(row) && !known(row))
            .collect();
    }
    /// True when there may be more to do right away.
    pub fn turn(&mut self, desk: &Desk) -> bool {
        self.plan(desk);
        let Some((epoch, row)) = self.queue.pop_front() else {
            return self.save(desk);
        };
        let current = beatport::music::polled(|| desk.music_idle());
        match desk.identify_row(epoch, &row, &current) {
            Ok((id, read)) => {
                self.since.get_or_insert_with(Instant::now);
                self.found.push((row, id.to_string(), read));
            }
            Err(_) if !current() => {
                self.queue.push_front((epoch, row));
                return false;
            }
            Err(_) => drop(self.failed.insert((epoch, row))),
        }
        if self.since.is_some_and(|t| t.elapsed() >= PERIOD) {
            self.save(desk);
        }
        true
    }
    /// One save for everything found so far.
    fn save(&mut self, desk: &Desk) -> bool {
        self.since = None;
        if self.found.is_empty() {
            return false;
        }
        let found = std::mem::take(&mut self.found);
        let editions = desk.native.editions();
        let saved = desk.change(|data| {
            let files = &mut data.catalog.row_files;
            // A VirtualDJ playlist with an older size has a row of its own
            // for a file. What the file was before is known to the other row.
            let paths = found
                .iter()
                .map(|(.., (path, _))| folders::lookup_key(path));
            let mut same: HashMap<_, _> = paths.map(|p| (p, BTreeSet::new())).collect();
            for (row, file) in files.iter() {
                let mut items = editions.iter().filter_map(|e| e.index.items.get(row));
                let path = items.find_map(|i| i.fields.get("Location"));
                let ids = path.and_then(|p| same.get_mut(&folders::lookup_key(Path::new(p))));
                if let Some(ids) = ids {
                    ids.extend(file.ids.iter().cloned());
                }
            }
            for (row, id, read) in found {
                let file = files.entry(row).or_default();
                file.ids
                    .extend(same[&folders::lookup_key(&read.0)].iter().cloned());
                file.ids.insert(id);
                file.read = Some(read);
            }
            for edition in editions {
                data.catalog.keep_known(&edition);
            }
            Ok(())
        });
        if let Err(e) = saved {
            desk.warn(format!("Could not save your library. {e}"));
        }
        desk.generation.fetch_add(1, Ordering::Relaxed);
        true
    }
}

impl Desk {
    fn identify_row(
        &self,
        epoch: u64,
        row: &str,
        current: &dyn Fn() -> bool,
    ) -> Result<(Id, (PathBuf, String))> {
        let edition = self.native.by_epoch(epoch)?;
        let item = edition.index.items.get(row).context("No row")?;
        let path = Path::new(item.fields.get("Location").context("No file")?);
        ensure!(preload::local_file(path), "Not on a local disk");
        let stamp = exchange::stamp(path)?;
        let id = scan_while(path, current)?.id;
        ensure!(
            exchange::stamp(path)? == stamp,
            "The file changed while opening"
        );
        Ok((id, (path.to_owned(), stamp)))
    }
}
