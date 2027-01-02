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

/// A row with a file, whether or not it is there now. Streaming has none.
fn names_file(path: &Path) -> bool {
    path.extension().is_some()
}

impl Catalog {
    /// Private rows whose file nobody knows. A library that isn't open says
    /// nothing new about its rows.
    pub(in crate::desk::catalog) fn find_unread(
        &self,
        rows: &BTreeMap<String, String>,
        editions: &[Arc<Edition>],
    ) -> BTreeSet<String> {
        let unread = |row: &&String| {
            if self.bindings().any(|(_, ids)| ids.contains_key(*row)) {
                return false;
            }
            let file = self.row_files.get(*row);
            let Some(item) = editions.iter().find_map(|e| e.index.items.get(*row)) else {
                let before = self.unread_rows.as_ref();
                return before.is_none_or(|rows| rows.contains(*row));
            };
            let Some(path) = item.fields.get("Location").map(Path::new) else {
                return false;
            };
            if item.issue.is_empty() {
                let read = file.and_then(|f| f.read.as_ref());
                read.is_none_or(|(known, _)| known != path)
            } else {
                // It can't be read now, so the file it was last has to do.
                names_file(path) && file.is_none_or(|f| f.ids.is_empty())
            }
        };
        rows.keys().filter(unread).cloned().collect()
    }
    /// Keep which files the rows were that lost their track.
    pub(super) fn remember_files(&mut self, before: &Collection, edition: &Edition) {
        let now = edition.bindings(self);
        if before.link.file != edition.file {
            return;
        }
        for (row, b) in &before.ids {
            if now.get(row).is_none_or(|new| new.id != b.id) {
                let file = self.row_files.entry(row.clone()).or_default();
                file.ids.insert(b.id.to_string());
            }
        }
    }
    /// A file that changed at its place has to be read again.
    pub(super) fn forget_changed(&mut self, stamps: &HashMap<&str, String>) {
        for (row, file) in &mut self.row_files {
            if let Some(stamp) = stamps.get(row.as_str()) {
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
        let place = |row: &String| {
            let holds = |e: &&Arc<Edition>| {
                let item = e.index.items.get(row);
                item.is_some_and(|i| i.issue.is_empty())
            };
            let epoch = editions.iter().find(holds)?.epoch;
            Some((epoch, row.clone()))
        };
        let rows = data.catalog.unread_rows.iter().flatten().filter_map(place);
        let known = |(_, row): &(u64, String)| self.found.iter().any(|(found, ..)| found == row);
        self.queue = rows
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
        let saved = desk.change(|data| {
            for (row, id, read) in found {
                let file = data.catalog.row_files.entry(row).or_default();
                file.ids.insert(id);
                file.read = Some(read);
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
