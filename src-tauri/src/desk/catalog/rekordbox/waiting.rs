//! A synced playlist may name an exact file before any linked library
//! row has been opened. Tags only choose which local files to read.
use super::*;

const PER_TITLE: usize = 8;

#[derive(Default)]
pub(in crate::desk::catalog) struct Waiting {
    generation: Option<u64>,
    editions: Vec<u64>,
    wanted: HashMap<Id, String>,
    queue: VecDeque<(Id, u64, String)>,
}

fn title(text: &str) -> String {
    let text = text.trim();
    // Some readers use the whole filename for the title.
    text.rsplit_once(" - ")
        .map_or(text, |(_, name)| name.trim())
        .to_lowercase()
}

fn missing(desk: &Desk, c: &Catalog) -> HashMap<String, (Id, String)> {
    let entries = desk.lib.entries.read();
    let mut missing = HashMap::new();
    for (raw, label) in &c.playlist_references {
        if label.get("from").is_some_and(|s| s.starts_with("pc:"))
            && let Ok(id) = Id::try_from(raw.clone())
            && !entries.contains_key(&id)
            && let Some(name) = label.get("title")
        {
            missing.insert(raw.clone(), (id, title(name)));
        }
    }
    for id in &c.beatport.unavailable {
        if let Some(row) = entries.get(id) {
            missing.insert(id.to_string(), (*id, title(&row.title)));
        }
    }
    missing
}

fn wanted(desk: &Desk) -> HashMap<Id, String> {
    let data = desk.data.lock();
    let c = &data.catalog;
    if c.playlist_references.is_empty() && c.beatport.unavailable.is_empty() {
        return HashMap::new();
    }
    let mut missing = missing(desk, c);
    let mut wanted = HashMap::new();
    for list in &c.playlists {
        if missing.is_empty() {
            break;
        }
        if list.key == "mine-queue" {
            continue;
        }
        for raw in &list.ids {
            if let Some((id, title)) = missing.remove(raw)
                && !title.is_empty()
                && id != Id::default()
                && !c.replaced().contains_key(&id)
            {
                wanted.insert(id, title);
            }
        }
    }
    wanted
}

type Paths<'a> = BTreeMap<&'a Path, (u64, &'a str)>;

// Keep a stable short list of distinct paths. Multiple source rows can
// point to the very same file. No file access or library lock here.
fn candidates<'a>(edition: &'a Edition, names: &mut HashMap<&str, Paths<'a>>) {
    for (key, item) in &edition.index.items {
        if !item.issue.is_empty() {
            continue;
        }
        let Some(path) = item.fields.get("Location").map(Path::new) else {
            continue;
        };
        let name = item
            .fields
            .get("Name")
            .map(String::as_str)
            .filter(|s| !s.trim().is_empty())
            .or_else(|| path.file_stem()?.to_str());
        let Some(paths) = name.and_then(|s| names.get_mut(title(s).as_str())) else {
            continue;
        };
        let row = (edition.epoch, key.as_str());
        let earlier = paths.entry(path).or_insert(row);
        *earlier = row.min(*earlier);
        if paths.len() > PER_TITLE {
            paths.pop_last();
        }
    }
}

impl Waiting {
    // Playlist edits and completed bindings advance the generation. Only
    // new requests or a new source edition need a pass over the linked rows.
    fn plan(&mut self, desk: &Desk) {
        if !desk.begin_sound_plan(&mut self.generation) {
            return;
        }
        let sources = desk.native.editions();
        let editions: Vec<_> = sources.iter().map(|e| e.epoch).collect();
        if self.editions != editions {
            self.editions = editions;
            self.wanted.clear();
            self.queue.clear();
        }
        if sources.is_empty() {
            return;
        }
        let next = wanted(desk);
        let added = || {
            next.iter()
                .filter(|(id, name)| self.wanted.get(id) != Some(*name))
                .map(|(id, name)| (*id, name.as_str()))
        };
        let mut names: HashMap<_, _> = added().map(|(_, name)| (name, Paths::new())).collect();
        if !names.is_empty() {
            for edition in &sources {
                candidates(edition, &mut names);
            }
            for (id, name) in added() {
                self.queue.extend(
                    names[name]
                        .values()
                        .map(|&(epoch, key)| (id, epoch, key.to_owned())),
                );
            }
        }
        self.wanted = next;
    }

    // One probe per idle worker turn. A transport or library change pauses
    // it; a wrong edit or missing file gives the next candidate a turn.
    pub(in crate::desk::catalog) fn turn(&mut self, desk: &Desk) -> bool {
        self.plan(desk);
        while let Some((id, epoch, key)) = self.queue.pop_front() {
            if !self.wanted.contains_key(&id) {
                continue;
            }
            let generation = self.generation.unwrap();
            if desk.recover_linked(epoch, &key, id, generation).is_err()
                && (generation != desk.generation.load(Ordering::Acquire) || !desk.music_idle())
            {
                self.queue.push_front((id, epoch, key));
                return false;
            }
            return true;
        }
        false
    }
}
