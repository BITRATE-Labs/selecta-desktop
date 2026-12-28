//! A page contains consecutive changes from a single local journal. An
//! acknowledgement is saved alongside what arrived, never in a second file.
use super::*;

const MAX_MARKERS: usize = 4096;
// Allow for the tagged message, length, nonce and authentication tag.
const MAX_BYTES: usize = 2 * PAGE_BYTES - 256;

pub(super) fn valid_mark((position, start): &Mark) -> bool {
    if *position == 0 {
        start.is_empty()
    } else {
        valid_time(*position) && valid_key(start)
    }
}

fn row(s: &str) -> bool {
    valid_key(s)
        && s.strip_prefix("rb:")
            .is_some_and(|v| !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit()))
}

impl Item {
    fn valid(&self) -> bool {
        let reference =
            self.track.starts_with("ref:") && self.track.len() > 4 && valid_key(&self.track);
        (whole(&self.track).is_some_and(|id| id != Id::default()) || reference)
            && (self.sound.is_empty() || valid_key(&self.sound))
            && self.rows.len() <= MAX_MARKERS
            && self.rows.iter().all(|s| row(s))
            && !self.items.is_empty()
            && self.items.len() <= MAX_MARKERS + usize::from(self.items.contains_key("track"))
            && self
                .items
                .iter()
                .all(|(key, change)| (!reference || key == "track") && items::valid(key, change))
    }
}

fn remember(c: &mut Catalog, peer: &str, upto: Mark) -> bool {
    let moved = upto.0 > 0 && c.heard.get(peer) != Some(&upto);
    if moved {
        c.heard.insert(peer.into(), upto);
    }
    moved
}

fn advance_cursors(catalog: &mut Catalog, peer: &str, upto: Mark, full: bool) -> bool {
    let updated = full && remember(catalog, &cursor(peer), upto.clone());
    let moved = remember(catalog, peer, upto);
    updated || moved
}

type Batches = HashMap<String, Vec<Item>>;

fn targets(
    desk: &Desk,
    data: &mut MutexGuard<'_, Data>,
    tracks: Vec<Item>,
) -> Result<(Batches, Vec<String>)> {
    let mut targets = HashMap::<String, Vec<Item>>::new();
    let mut pending = Vec::new();
    for (i, item) in tracks.into_iter().enumerate() {
        if i.is_multiple_of(64) {
            MutexGuard::bump(data);
        }
        let id = local(desk, data, &item.track, &item.sound);
        if id.is_none() {
            pending.extend(
                item.rows
                    .iter()
                    .filter(|key| !data.catalog.native_ids.contains_key(*key))
                    .cloned(),
            );
        }
        let source = id.map_or_else(|| item.track.clone(), |id| id.to_string());
        targets.entry(source).or_default().push(item);
    }
    for (i, (id, batch)) in targets.iter().enumerate() {
        if i.is_multiple_of(64) {
            MutexGuard::bump(data);
        }
        let mut keys = HashSet::new();
        if let Some(notes) = data.catalog.notes.get(id) {
            keys.extend(notes.when.keys());
        }
        for item in batch {
            keys.extend(item.items.keys());
        }
        ensure!(
            keys.iter().filter(|k| k.as_str() != "track").count() <= MAX_MARKERS,
            "Too many markers"
        );
    }
    Ok((targets, pending))
}

fn join(data: &mut MutexGuard<'_, Data>, targets: Batches) -> Result<()> {
    for (i, (id, batch)) in targets.into_iter().enumerate() {
        // Each row is complete before yielding. A local hot cue
        // written meanwhile is read back before joining its track.
        if i.is_multiple_of(16) {
            MutexGuard::bump(data);
        }
        let mut track = Track::read(&data.catalog, &id);
        let mut update = false;
        for item in batch {
            if track.notes.sound.is_empty() && !item.sound.is_empty() {
                track.notes.sound = item.sound;
                update = true;
            }
            update |= track.take(&mut data.catalog, item.items)?;
        }
        if update {
            track.commit(&mut data.catalog);
        }
    }
    Ok(())
}

/// A bounded prefix, in journal order, including any playlists that
/// changed before the cut. Unsent changes stay beyond the page position.
struct Pending {
    picks: Vec<(u64, String, String)>,
    rows: HashMap<Id, Vec<String>>,
    cut: u64,
}

impl Pending {
    fn read(data: &mut MutexGuard<'_, Data>, after: u64, top: u64) -> Self {
        // Keep stable track keys while yielding to a pad press. An edit
        // made during this pass is past 'top' and gets its own page.
        let ids: Vec<_> = data.catalog.notes.keys().cloned().collect();
        let mut picks = Vec::new();
        for (i, id) in ids.iter().enumerate() {
            if i.is_multiple_of(128) {
                MutexGuard::bump(data);
            }
            let c = &data.catalog;
            if !c.replaced().is_empty()
                && whole(id).is_some_and(|id| c.replaced().contains_key(&id))
            {
                continue;
            }
            if let Some(n) = c.notes.get(id) {
                picks.extend(
                    n.when
                        .iter()
                        .filter(|(_, w)| w.here > after && w.here <= top)
                        .map(|(k, w)| (w.here, i, k.clone())),
                );
            }
        }
        const LIMIT: usize = 4096;
        let more = picks.len() > LIMIT;
        let mut picks: Vec<_> = MutexGuard::unlocked(data, move || {
            if more {
                picks.select_nth_unstable_by_key(LIMIT, |p| p.0);
                picks.truncate(LIMIT);
            }
            picks.sort_unstable_by_key(|p| p.0);
            picks
                .into_iter()
                .map(|(here, i, k)| (here, ids[i].clone(), k))
                .collect()
        });
        let cut = if more { picks.last().unwrap().0 } else { top };
        // Keep just the keys until their turn. A large playlist may follow
        // many pages of markers. Build and encode it only when it is needed.
        picks.extend(
            data.catalog
                .shelf
                .iter()
                .filter(|(_, s)| s.when.here > after && s.when.here <= cut)
                .map(|(key, s)| (s.when.here, String::new(), key.clone())),
        );
        picks.sort_unstable_by_key(|p| p.0);
        let mut rows = HashMap::<Id, Vec<String>>::new();
        for (key, found) in &data.catalog.native_ids {
            if row(key) {
                rows.entry(found.id).or_default().push(key.clone())
            }
        }
        Self { picks, rows, cut }
    }

    fn pack(
        self,
        desk: &Desk,
        data: &mut MutexGuard<'_, Data>,
        out: &mut Page,
        after: u64,
    ) -> Result<Option<Vec<u8>>> {
        let Self { picks, rows, cut } = self;
        let mut batch = Packing {
            rows,
            size: 1024,
            which: HashMap::new(),
            track: None,
        };
        let mut last = after;
        for (here, id, key) in picks {
            let added = if id.is_empty() {
                match batch.add_list(desk, data, out, &key, here) {
                    ListPage::Included => true,
                    ListPage::Next => false,
                    ListPage::Split(bytes) => {
                        out.upto.0 = here;
                        return Ok(Some(bytes));
                    }
                }
            } else {
                batch.add_change(data, out, id, key)?
            };
            if !added {
                out.upto.0 = last;
                return Ok(None);
            }
            last = here;
        }
        out.upto.0 = cut;
        Ok(None)
    }
}

struct Packing {
    rows: HashMap<Id, Vec<String>>,
    size: usize,
    which: HashMap<String, usize>,
    track: Option<(String, Track)>,
}
enum ListPage {
    Included,
    Next,
    Split(Vec<u8>),
}

impl Packing {
    fn add_list(
        &mut self,
        desk: &Desk,
        data: &mut MutexGuard<'_, Data>,
        out: &mut Page,
        key: &str,
        here: u64,
    ) -> ListPage {
        let full = out.full.is_some();
        let Some(list) =
            lists::sent(desk, &data.catalog, key, full).filter(|l| l.when.here == here)
        else {
            return ListPage::Included;
        };
        let Some(bytes) = MutexGuard::unlocked(data, || list.encode(full)) else {
            return ListPage::Included;
        };
        self.size += bytes.len() + 1;
        if out.empty() && bytes.len() > lists::SINGLE {
            return ListPage::Split(bytes);
        }
        if !out.empty() && self.size > PAGE_BYTES {
            return ListPage::Next;
        }
        out.lists.push(list);
        ListPage::Included
    }

    /// A missing source cue still advances the page. Return false only
    /// for a valid change which must wait for another page.
    fn add_change(
        &mut self,
        data: &mut MutexGuard<'_, Data>,
        out: &mut Page,
        id: String,
        key: String,
    ) -> Result<bool> {
        if self.track.as_ref().is_none_or(|(loaded, _)| *loaded != id) {
            self.track = Some((id.clone(), Track::read(&data.catalog, &id)));
        }
        let t = &self.track.as_ref().unwrap().1;
        let Some(change) = t.change(&key).filter(|item| items::valid(&key, item)) else {
            return Ok(true);
        };
        let fresh = (!self.which.contains_key(&id)).then(|| Item {
            track: id.clone(),
            sound: t.notes.sound.clone(),
            rows: whole(&id)
                .and_then(|id| self.rows.remove(&id))
                .unwrap_or_default(),
            items: BTreeMap::new(),
        });
        let n = MutexGuard::unlocked(data, || -> Result<usize> {
            let header = fresh
                .as_ref()
                .map(serde_json::to_vec)
                .transpose()?
                .map_or(0, |b| b.len() + 1);
            Ok(header + serde_json::to_vec(&key)?.len() + serde_json::to_vec(&change)?.len() + 2)
        })?;
        if self.size + n > PAGE_BYTES {
            ensure!(!out.empty(), "Marker too long");
            return Ok(false);
        }
        if let Some(item) = fresh {
            self.which.insert(id.clone(), out.tracks.len());
            out.tracks.push(item);
        }
        self.size += n;
        out.tracks[self.which[&id]].items.insert(key, change);
        Ok(true)
    }
}

impl Page {
    pub(super) fn empty(&self) -> bool {
        self.tracks.is_empty() && self.lists.is_empty() && self.piece.is_none()
    }

    pub(super) fn bytes(&self) -> Result<usize> {
        let size = serde_json::to_vec(self)?.len();
        ensure!(
            size <= PAGE_BYTES
                || (size <= MAX_BYTES && self.lists.len() == 1 && self.tracks.is_empty()),
            "Changes too large for one page"
        );
        Ok(size)
    }

    fn validate(&self) -> Result<()> {
        // An assembled playlist was already bounded piece by piece.
        if self.full.is_none() || !self.tracks.is_empty() || self.lists.len() != 1 {
            self.bytes()?;
        }
        ensure!(
            self.piece.is_none()
                && self.full.as_ref().is_none_or(valid_mark)
                && valid_mark(&self.heard)
                && valid_mark(&self.upto)
                && (self.empty() || self.upto.0 > 0),
            "Invalid library position"
        );
        let mut tracks = HashSet::new();
        for item in &self.tracks {
            ensure!(
                tracks.insert(&item.track) && item.valid(),
                "Invalid note or marker"
            );
        }
        lists::validate(&self.lists)
    }

    pub(super) fn first(desk: &Desk, peer: &str) -> Self {
        let data = desk.data.lock();
        Self {
            heard: data.catalog.heard.get(peer).cloned().unwrap_or_default(),
            full: Some(
                data.catalog
                    .heard
                    .get(&cursor(peer))
                    .cloned()
                    .unwrap_or_default(),
            ),
            ..Self::default()
        }
    }

    /// Build only the leading part of a large library. Serialize outside
    /// the controller lock, and split a long track between markers.
    #[cfg(test)]
    pub(super) fn next(desk: &Desk, peer: &str, heard: &Mark) -> Result<Self> {
        Ok(Self::build(desk, peer, heard, false)?.0)
    }

    pub(super) fn build(
        desk: &Desk,
        peer: &str,
        heard: &Mark,
        full: bool,
    ) -> Result<(Self, Option<Vec<u8>>)> {
        let _files = desk.files.lock();
        ensure!(desk.paired(peer), REMOVED);
        let mut data = desk.data.lock();
        let c = &data.catalog;
        let after = c.writer.since(heard, &c.eras);
        let top = c.writer.mark(&c.eras);
        let mut out = Self {
            heard: c.heard.get(peer).cloned().unwrap_or_default(),
            full: full.then(|| c.heard.get(&cursor(peer)).cloned().unwrap_or_default()),
            upto: top.clone(),
            ..Self::default()
        };
        if after == top.0 {
            return Ok((out, None));
        }
        let large =
            Pending::read(&mut data, after, top.0).pack(desk, &mut data, &mut out, after)?;
        drop(data);
        out.validate()?;
        Ok((out, large))
    }

    /// All validation precedes the first edit, including that of other
    /// kinds of item. Hold files to exclude a tentative playlist save.
    pub(super) fn take(self, desk: &Desk, peer: &str, name: &str) -> Result<()> {
        self.validate()?;
        let _files = desk.files.lock();
        ensure!(desk.paired(peer), REMOVED);
        let mut data = desk.data.lock();
        let before = data.catalog.writer.position();
        let mut list_edit = false;
        let (targets, pending) = targets(desk, &mut data, self.tracks)?;
        desk.computers.sync.prepare(&mut data.catalog)?;
        if !targets.is_empty() || !self.lists.is_empty() {
            ensure!(desk.paired(peer), REMOVED);
            data.catalog.settle()?;
            // A changed list must be private before the first unlock.
            list_edit = lists::take(desk, &mut data, name, self.lists)?;
            if list_edit {
                desk.settle_privacy(&mut data)
            }
            join(&mut data, targets)?;
            desk.follow_samples(&mut data);
        }
        let advanced = advance_cursors(&mut data.catalog, peer, self.upto, self.full.is_some());
        if advanced || list_edit || data.catalog.writer.position() != before {
            desk.save_soon()
        }
        drop(data);
        drop(_files);
        if list_edit {
            desk.clear_previews();
        }
        desk.computers.sync.pending(pending);
        Ok(())
    }
}
