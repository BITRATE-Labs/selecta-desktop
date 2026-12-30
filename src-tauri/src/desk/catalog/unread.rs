//! Rows of linked libraries that Selecta has not read, for the DJs in a room.
//! Such a row has no identity yet. It shows what the other library says, and
//! the file is read when a DJ asks for it.
use super::*;
use crate::desk::sharing::catalogue::{label, local};
use folders::lookup_key;
use rekordbox::Edition;
use selecta_desk::sharing::Track;

const PRIVATE: &str = "That track is private";

fn find<'a>(editions: &'a [Arc<Edition>], key: &str) -> Option<(&'a Edition, &'a Path)> {
    editions.iter().find_map(|e| {
        let item = e.index.items.get(key).filter(|i| i.issue.is_empty())?;
        Some((&**e, Path::new(item.fields.get("Location")?)))
    })
}

impl Desk {
    /// What a DJ in the room may see of a list, or of everything as `all`:
    /// track ids, and the keys of linked rows nobody has loaded. Whether each
    /// file is still there is checked as its row is sent.
    pub(in crate::desk) fn shared_tracks(&self, list: &str) -> Vec<String> {
        let editions = self.native.editions();
        let data = self.data.lock();
        let c = &data.catalog;
        let entries = self.lib.entries.read();
        let excluded = c.excluded_edits();
        let cover = c.cover(&entries, &editions);
        let known =
            |e: &Entry, id: &String| !excluded.contains(id) && e.marks.validate(MAX_FRAMES).is_ok();
        if list != "all" {
            let mut rows = c.shared_rows(list, &self.native);
            rows.retain(|row| match Id::try_from(row.clone()) {
                Ok(id) => entries.get(&id).is_some_and(|e| known(e, row)),
                Err(_) => {
                    find(&editions, row).is_some_and(|(_, path)| !cover.hides(row, path, None))
                }
            });
            return rows;
        }
        let name = |title: &str, artist: &str| format!("{title}\0{artist}").to_lowercase();
        let inactive = c.inactive_edits();
        let mut seen = HashSet::new();
        let mut rows = vec![];
        for e in entries.values() {
            let id = e.id.to_string();
            if !inactive.contains(&id) {
                seen.insert(lookup_key(&e.path));
            }
            if known(e, &id) {
                rows.push((name(&e.title, &e.artist), id));
            }
        }
        for edition in &editions {
            let bound = edition.previous(c).map(|(_, ids)| ids);
            for (key, item) in &edition.index.items {
                let text = |k: &str| item.fields.get(k).map_or("", String::as_str);
                let path = Path::new(text("Location"));
                if item.issue.is_empty()
                    && !path.as_os_str().is_empty()
                    && !bound.is_some_and(|ids| ids.contains_key(key))
                    && !cover.hides(key, path, None)
                    && seen.insert(lookup_key(path))
                {
                    rows.push((name(text("Name"), text("Artist")), key.clone()));
                }
            }
        }
        rows.sort_unstable();
        rows.into_iter().map(|(_, row)| row).collect()
    }
    /// Every row of the linked libraries that has a file.
    pub(in crate::desk) fn linked_rows(&self) -> Vec<String> {
        let editions = self.native.editions();
        let rows = editions.iter().flat_map(|e| &e.index.items);
        rows.filter(|(_, item)| item.issue.is_empty())
            .map(|(key, _)| key.clone())
            .collect()
    }
    /// Borrow the tags only for a file that can be opened on this computer.
    pub(in crate::desk) fn with_unread_fields<T>(
        &self,
        key: &str,
        read: impl FnOnce(&crate::exchange::Fields) -> T,
    ) -> Option<T> {
        let editions = self.native.editions();
        let (edition, path) = find(&editions, key)?;
        local(self, path).then(|| read(&edition.index.items[key].fields))
    }
    /// How a linked row looks to another DJ. Nothing if its file is missing.
    pub(in crate::desk) fn unread_track(&self, key: &str, id: Id) -> Option<Track> {
        self.with_unread_fields(key, |fields| {
            let text = |k: &str, n| label(fields.get(k).map_or("", String::as_str), n);
            let number = |k: &str| fields.get(k)?.parse::<f64>().ok().filter(|n| *n > 0.);
            let bpm = number("AverageBpm").filter(|n| (30.0..=360.).contains(n));
            Track {
                id,
                room_row: None,
                supplier: None,
                title: text("Name", 160),
                artist: text("Artist", 160),
                key: text("Tonality", 24),
                marks: Marks {
                    bpm: bpm.unwrap_or(Marks::default().bpm),
                    ..Marks::default()
                },
                tagged: bpm.is_some(),
                has_grid: false,
                seconds: number("TotalTime"),
            }
        })
    }
    /// Whether a DJ may ask for a linked row, by the lists that hold it.
    pub(in crate::desk) fn may_ask(&self, key: &str, allow: impl Fn(&str) -> bool) -> bool {
        let editions = self.native.editions();
        let Some((_, path)) = find(&editions, key) else {
            return false;
        };
        if !local(self, path) || !self.may_send(key, path, None) {
            return false;
        }
        let row = key.to_owned();
        allow("all")
            || editions.iter().flat_map(|e| &e.index.lists).any(|l| {
                allow(&l.key)
                    && l.ids.contains(&row)
                    && !self.data.lock().catalog.is_private(&l.key)
            })
    }
    /// Read the file behind a linked row, as if the DJ had loaded it here.
    pub(in crate::desk) fn read_for_room(&self, key: &str) -> Result<Id> {
        let editions = self.native.editions();
        let (edition, path) = find(&editions, key).context("That track is gone")?;
        ensure!(self.may_send(key, path, None), PRIVATE);
        let id = self.read_linked(edition.epoch, key, true)?.id;
        ensure!(self.data.lock().catalog.visible_edit(id), PRIVATE);
        Ok(id)
    }
}
