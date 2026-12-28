//! The active desk owns the shared track pool. Carry it to the next desk
//! before switching, without opening its devices, accounts or background jobs.
use super::setup_copy::{open_plain, pin_path};
use super::*;
use selecta_room::playlists;
use std::{
    io::{BufReader, Read, Write},
    path::Path,
};
use tempfile::NamedTempFile;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum LibraryTarget {
    New,
    Duplicate { playlists: bool },
    Existing,
}

fn destination(root: &Path, mode: LibraryTarget) -> Result<Data> {
    let file = open_plain(&root.join("collection.json"), false)?;
    let backup = open_plain(&root.join("collection.good.json"), false)?;
    let Some(file) = file else {
        ensure!(
            backup.is_none(),
            "Restore the missing library before switching profiles."
        );
        return Ok(Data::default());
    };
    ensure!(
        mode == LibraryTarget::Existing,
        "The destination already has a library"
    );
    let mut value: Data = serde_json::from_reader(BufReader::new(file))
        .context("Cannot read the other profile’s library. Its files were left unchanged.")?;
    value.entries = Vec::new();
    value.catalog.unmark_for_older();
    Ok(value)
}

fn stage(root: &Path, bytes: &[u8]) -> Result<NamedTempFile> {
    let mut temp = NamedTempFile::new_in(root)?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    Ok(temp)
}

fn previous_sounds(root: &Path, mode: LibraryTarget) -> Result<Option<NamedTempFile>> {
    let Some(mut file) = open_plain(&root.join("Sounds.json"), false)? else {
        return Ok(None);
    };
    ensure!(
        mode == LibraryTarget::Existing,
        "The destination already has a sound index"
    );
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    catalog::sounds::Sounds::check_profile(&bytes)?;
    Ok(Some(stage(root, &bytes)?))
}

fn restore_sounds(path: &Path, before: Option<NamedTempFile>) -> Result<()> {
    let Some(old) = before else {
        fs::remove_file(path)?;
        return Ok(());
    };
    if let Err(mut failure) = old.persist(path) {
        // A second failure during rollback must not discard the only
        // remaining copy of the previous index.
        failure.file.disable_cleanup(true);
        bail!(
            "The previous sound index is saved at {}. Could not restore it. {}",
            failure.file.path().display(),
            failure.error
        );
    }
    Ok(())
}

// Publish the collection last. Until it is committed the old sound index
// can be restored even when the drive has run out of space.
fn install(
    root: &Path,
    before: Option<NamedTempFile>,
    sounds: &[u8],
    collection: &[u8],
) -> Result<()> {
    let path = root.join("Sounds.json");
    stage(root, sounds)?.persist(&path)?;
    if let Err(error) = playlists::save(root, collection, true) {
        restore_sounds(&path, before)?;
        return Err(error);
    }
    Ok(())
}

// Keep the exact edit where known. A computer-specific provider row can
// still show its label, but must no longer ask the other computer for audio.
fn offline_id(id: &mut String) -> bool {
    let Some(remote) = id.strip_prefix("pc:") else {
        return false;
    };
    let row = remote.split_once(':').map_or("", |(_, row)| row);
    *id = if Id::try_from(row.to_owned()).is_ok() || row.starts_with("ref:") {
        row.to_owned()
    } else {
        format!("waiting:{}", playlists::row_key(id, 0))
    };
    true
}

impl Catalog {
    /// Keep occurrence keys and row notes while changing the audio to
    /// which they refer, including local additions to a linked playlist.
    fn rebind_rows(&mut self, replace: impl Fn(&mut String) -> bool) {
        let mut layers = Vec::new();
        for (key, shelf) in &mut self.shelf {
            let mut changed = false;
            for id in shelf.added.values_mut() {
                changed |= replace(id);
            }
            if changed {
                layers.push(key.clone());
            }
        }
        for key in layers {
            self.apply_layer(&key);
        }
        for list in &mut self.playlists {
            let mut changed = false;
            for id in &mut list.ids {
                changed |= replace(id);
            }
            if changed && let Some(shelf) = self.shelf.get_mut(&list.key) {
                shelf.bind(list);
            }
        }
    }

    fn detach_peers(&mut self) {
        self.rebind_rows(offline_id);
        for shelf in self.shelf.values_mut() {
            shelf.from.clear();
        }
        for (mut id, mut label) in std::mem::take(&mut self.playlist_references) {
            offline_id(&mut id);
            // Missing edits from another DJ stay out of the shared library,
            // even after their original device label is forgotten.
            if let Some(from) = label.get_mut("from").filter(|v| !v.is_empty()) {
                *from = "pc:*".into();
            }
            self.playlist_references.insert(id, label);
        }
    }
}

impl Data {
    /// Retagging a file can give the same recording a new ID while this
    /// profile is closed. Follow only replacements the sound matcher made.
    fn follow_profile_edits(&mut self, active: &Catalog) {
        let replacements = active.replaced();
        if replacements.is_empty() || replacements == self.catalog.replaced() {
            return;
        }
        let changed: HashMap<_, _> = replacements
            .iter()
            .filter(|(old, new)| self.catalog.replaced().get(*old) != Some(*new))
            .map(|(old, new)| {
                let current = catalog::sounds::current(replacements, *new);
                (old.to_string(), current.to_string())
            })
            .collect();
        self.catalog.rebind_rows(|id| {
            let Some(next) = changed.get(id) else {
                return false;
            };
            id.clone_from(next);
            true
        });
        for sample in self.samples.iter_mut().flatten() {
            sample.cut.source = catalog::sounds::current(replacements, sample.cut.source);
        }
    }
}

impl Desk {
    fn setup_snapshot(&self, copy: &mut Data, mode: LibraryTarget) {
        let data = self.data.lock();
        if let LibraryTarget::Duplicate { playlists } = mode {
            copy.catalog = data.catalog.duplicate_setup(playlists);
            copy.samples.clone_from(&data.samples);
            copy.catalog.detach_peers();
        } else if mode == LibraryTarget::Existing {
            copy.follow_profile_edits(&data.catalog);
        }
        copy.catalog.take_tracks(&data.catalog);
    }

    pub(crate) fn sync_profile_library(&self, target: &Path, mode: LibraryTarget) -> Result<()> {
        let _pinned = pin_path(target)?;
        open_plain(&target.join("collection.lock"), false)?;
        let _writer = playlists::writer(target)?;
        for name in ["collection.tmp", "collection.good.tmp"] {
            ensure!(
                open_plain(&target.join(name), false)?.is_none(),
                "An unfinished library save needs attention."
            );
        }
        let mut snapshot = destination(target, mode)?;
        let before = previous_sounds(target, mode)?;
        let (bytes, sounds) = {
            let _files = self.files.lock();
            self.setup_snapshot(&mut snapshot, mode);
            snapshot
                .catalog
                .settle_privacy(&self.lib.entries.read(), &[]);
            (
                self.collection_bytes(&mut snapshot)?,
                self.sounds.profile_bytes()?,
            )
        };
        install(target, before, &sounds, &bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use selecta_desk::catalog::{Cue, Edits};

    const TRACK: Id = Id([9; 32]);

    fn source(base: &Path) -> Result<Arc<Desk>> {
        let root = base.join("original");
        let music = root.join("Music");
        fs::create_dir_all(&music)?;
        let id = TRACK.to_string();
        let entry = Entry {
            id: TRACK,
            path: music.join("track.wav"),
            title: "Track".into(),
            artist: String::new(),
            key: String::new(),
            marks: Marks {
                bpm: 174.1,
                ..Default::default()
            },
            tagged: true,
            has_grid: true,
            meta: Default::default(),
        };
        fixtures::wav(&entry.path, 200);
        let mut list = playlists::List {
            key: "mine-a".into(),
            name: "Set".into(),
            ids: vec![id.clone(), id.clone()],
            ..Default::default()
        };
        list.number_rows();
        let mut data = Data {
            entries: vec![entry],
            catalog: serde_json::from_value(json!({
                "playlists":[list], "private_tracks":[id], "private_lists":["mine-a"],
                "notes":{(id.clone()):{"track":"Test note"}},
                "previews_off":true, "jumps":[1,2,3,4,5,6,7,8],"jumps2":[8,7,6,5,4,3,2,1],
                "linked":crate::exchange::Linked { file: music.join("list.xml"), ..Default::default() },
                "beatport":{"roots":[music],"purchases":music,"folder":music,"original_only":true,
                    "sets":{"bp-playlist-1":{"key":"bp-playlist-1","name":"Online","items":[]},
                        "bp-rekordbox-2":{"key":"bp-rekordbox-2","name":"Local","items":[]}},
                    "synced":42},
                "heard":{"peer":[2,"cursor"]},
                "selecta_owner":"member", "selecta_files":{(id.clone()):"remote"},
                "selecta_vault":[id],
                "selecta_links":{"mine-a":{"source":"online","revision":5,"member":"member"}}
            }))?,
            retired_pairs: vec![json!("retired")],
            ..Data::default()
        };
        data.catalog.local.insert(
            TRACK,
            Edits {
                manual: true,
                cues: vec![Cue {
                    at: 42,
                    ..Default::default()
                }],
                ..Default::default()
            },
        );
        data.samples[0] = Some(cuts::Saved {
            name: "Cut".into(),
            cut: SampleCut {
                source: TRACK,
                start: 9,
                end: 100,
            },
            marker: None,
        });
        data.set_flag("take", 100, true);
        data.favorites.insert("take".into(), 100);
        data.catalog.settle()?;
        data.catalog.shelf.get_mut("mine-a").unwrap().rows[1].note = "Second pass".into();
        fs::write(root.join("collection.json"), serde_json::to_vec(&data)?)?;
        fs::write(root.join("plays.log"), &id)?;
        let sounds = json!({"known":{(id.clone()):"match"}, "arrived":{(id):7}});
        fs::write(root.join("Sounds.json"), serde_json::to_vec(&sounds)?)?;
        Desk::open(root, base.into(), "auto-setup".into(), true)
    }

    #[test]
    fn duplicate_keeps_local_files_and_edits_without_remote_links_or_history() -> Result<()> {
        let base = tempfile::tempdir()?;
        let original = source(base.path())?;
        let target = base.path().join("copy");
        fs::create_dir(&target)?;
        original.sync_profile_library(&target, LibraryTarget::Duplicate { playlists: true })?;
        for absent in ["Music", "plays.log", "Takes", "recordings.json"] {
            assert!(!target.join(absent).exists());
        }
        let sounds: Value = serde_json::from_slice(&fs::read(target.join("Sounds.json"))?)?;
        assert_eq!(sounds["arrived"][TRACK.to_string()], 7);
        assert_eq!(sounds["known"][TRACK.to_string()], "match");
        let copy = Desk::open(target, base.path().into(), "auto-setup".into(), true)?;
        let entry = copy.lib.lookup(TRACK)?;
        assert_eq!(entry.path, original.lib.lookup(TRACK)?.path);
        assert_eq!(entry.marks.bpm, 174.1);
        let data = copy.data.lock();
        let prior = original.data.lock();
        let cat = &data.catalog;
        assert_eq!(cat.playlists, prior.catalog.playlists);
        assert_eq!(cat.local[&TRACK].cues[0].at, 42);
        assert_eq!(cat.notes[&TRACK.to_string()].track, "Test note");
        assert!(cat.protected(TRACK));
        assert!(cat.private_lists.contains("mine-a"));
        assert_eq!(data.samples, prior.samples);
        assert!(cat.linked.is_some());
        assert_eq!(cat.beatport.roots, prior.catalog.beatport.roots);
        assert_eq!(cat.beatport.purchases, prior.catalog.beatport.purchases);
        assert_eq!(cat.beatport.folder, prior.catalog.beatport.folder);
        assert!(cat.beatport.sets.contains_key("bp-rekordbox-2"));
        assert!(!cat.beatport.sets.contains_key("bp-playlist-1"));
        assert!(cat.beatport.synced.is_none());
        assert!(cat.heard.is_empty() && data.retired_pairs.is_empty());
        assert!(data.favorites.is_empty() && data.moments.is_empty());
        let saved = json!(cat);
        let source = json!(prior.catalog);
        assert_eq!(saved["selecta_links"], json!({}));
        for name in ["selecta_owner", "selecta_files", "selecta_vault"] {
            assert!(saved.get(name).is_none());
            assert!(source.get(name).is_some());
        }
        Ok(())
    }

    #[test]
    fn unpaired_rows_keep_their_place_without_targeting_a_computer() -> Result<()> {
        let base = tempfile::tempdir()?;
        let desk = source(base.path())?;
        let target = base.path().join("copy");
        fs::create_dir(&target)?;
        let far = "pc:other:rb:123";
        let exact = format!("pc:other:{TRACK}");
        let rows = {
            let mut data = desk.data.lock();
            let c = &mut data.catalog;
            c.shelf.entry("mine-a".into()).or_default().from = "other".into();
            c.playlist_references.insert(
                far.into(),
                HashMap::from([
                    ("from".into(), "pc:other".into()),
                    ("title".into(), "Waiting".into()),
                ]),
            );
            let list = &mut c.playlists[0];
            list.ids.extend([far.into(), exact]);
            list.number_rows();
            list.rows.clone()
        };
        desk.sync_profile_library(&target, LibraryTarget::Duplicate { playlists: true })?;
        let (saved, _) = playlists::open::<Data>(&target, false)?;
        let cat = saved.unwrap().catalog;
        let list = &cat.playlists[0];
        assert_eq!(list.rows, rows);
        assert_eq!(list.ids[3], TRACK.to_string());
        let missing = &list.ids[2];
        assert!(missing.starts_with("waiting:"));
        assert_eq!(cat.playlist_references[missing]["title"], "Waiting");
        assert_eq!(cat.playlist_references[missing]["from"], "pc:*");
        assert!(cat.shelf["mine-a"].from.is_empty());
        assert_eq!(desk.data.lock().catalog.playlists[0].ids[2], far);
        Ok(())
    }

    #[test]
    fn duplicate_without_playlists_keeps_the_setup_and_tracks() -> Result<()> {
        let base = tempfile::tempdir()?;
        let desk = source(base.path())?;
        let target = base.path().join("copy");
        fs::create_dir(&target)?;
        desk.sync_profile_library(&target, LibraryTarget::Duplicate { playlists: false })?;
        let (data, _) = playlists::open::<Data>(&target, false)?;
        let data = data.unwrap();
        let cat = json!(data.catalog);
        let old = json!(desk.data.lock().catalog);
        for key in ["jumps", "jumps2", "previews_off"] {
            assert_eq!(cat[key], old[key]);
        }
        assert!(data.catalog.beatport.original_only);
        assert_eq!(data.entries[0].id, TRACK);
        assert_eq!(data.samples[0].as_ref().unwrap().cut.source, TRACK);
        assert_eq!(data.catalog.local[&TRACK].cues[0].at, 42);
        assert_eq!(data.catalog.notes[&TRACK.to_string()].track, "Test note");
        assert!(data.catalog.playlists.is_empty() && data.catalog.linked.is_none());
        assert_eq!(data.catalog.beatport.roots.len(), 1);
        assert!(data.catalog.beatport.sets.is_empty());
        assert!(target.join("Sounds.json").is_file());
        assert!(
            desk.sync_profile_library(&target, LibraryTarget::New)
                .is_err()
        );
        Ok(())
    }

    #[test]
    fn new_profile_inherits_the_lock_without_the_private_playlist() -> Result<()> {
        let base = tempfile::tempdir()?;
        let desk = source(base.path())?;
        {
            let mut data = desk.data.lock();
            let mut cat = json!(data.catalog);
            cat["private_tracks"] = json!([]);
            data.catalog = serde_json::from_value(cat)?;
            assert!(data.catalog.protected(TRACK));
        }
        let target = base.path().join("fresh");
        fs::create_dir(&target)?;
        desk.sync_profile_library(&target, LibraryTarget::New)?;
        let fresh = Desk::open(target, base.path().into(), "auto-setup".into(), true)?;
        let data = fresh.data.lock();
        let cat = &data.catalog;
        assert_eq!(fresh.lib.lookup(TRACK)?.marks.bpm, 174.1);
        assert_eq!(cat.notes[&TRACK.to_string()].track, "Test note");
        assert!(cat.protected(TRACK));
        assert!(cat.private_lists.is_empty() && cat.playlists.is_empty() && cat.shelf.is_empty());
        assert!(cat.linked.is_none() && cat.heard.is_empty());
        assert!(cat.beatport.roots.is_empty() && cat.beatport.sets.is_empty());
        assert!(data.samples.iter().all(Option::is_none));
        assert!(!cat.previews_off);
        let saved = json!(cat);
        assert_eq!(saved["jumps"], json!(selecta_desk::JUMPS[0]));
        assert_eq!(saved["selecta_links"], json!({}));
        assert!(saved.get("selecta_owner").is_none());
        Ok(())
    }

    fn edit_other_desk(desk: &Desk) -> Result<()> {
        let mut track = desk.lib.lookup(TRACK)?;
        track.marks.bpm = 173.75;
        track.title = "New title".into();
        track.meta.insert("Genre".into(), "Updated".into());
        desk.lib.entries.write().insert(TRACK, track.clone());
        track.id = Id([8; 32]);
        track.path = desk.root.join("second.wav");
        desk.lib.entries.write().insert(track.id, track);
        desk.change(|data| {
            data.catalog.local.get_mut(&TRACK).unwrap().cues[0].at = 99;
            data.catalog
                .notes
                .get_mut(&TRACK.to_string())
                .unwrap()
                .track = "Revised".into();
            data.catalog.playlists.push(playlists::List {
                key: "mine-b".into(),
                name: "Another set".into(),
                ids: vec![TRACK.to_string()],
                ..Default::default()
            });
            data.favorites.insert("another".into(), 17);
            Ok(())
        })
    }

    #[test]
    fn switching_back_updates_tracks_without_mixing_profile_data() -> Result<()> {
        let base = tempfile::tempdir()?;
        let original = source(base.path())?;
        let home = original.root.clone();
        let second = base.path().join("second");
        fs::create_dir(&second)?;
        original.sync_profile_library(&second, LibraryTarget::New)?;
        drop(original);

        let other = Desk::open(
            second.clone(),
            base.path().into(),
            "auto-setup".into(),
            true,
        )?;
        edit_other_desk(&other)?;
        other.sync_profile_library(&home, LibraryTarget::Existing)?;
        drop(other);

        let first = Desk::open(home, base.path().into(), "auto-setup".into(), true)?;
        let e = first.lib.lookup(TRACK)?;
        assert_eq!(e.marks.bpm, 173.75);
        assert_eq!(e.title, "New title");
        assert_eq!(e.meta["Genre"], "Updated");
        assert!(first.lib.lookup(Id([8; 32])).is_ok());
        check_original_profile(&first)?;
        first.change(|data| {
            data.catalog
                .notes
                .get_mut(&TRACK.to_string())
                .unwrap()
                .track = "Again".into();
            Ok(())
        })?;
        first.sync_profile_library(&second, LibraryTarget::Existing)?;
        let reopened = Desk::open(second, base.path().into(), "auto-setup".into(), true)?;
        let data = reopened.data.lock();
        assert_eq!(data.catalog.notes[&TRACK.to_string()].track, "Again");
        assert_eq!(data.catalog.playlists.len(), 1);
        assert_eq!(data.catalog.playlists[0].key, "mine-b");
        assert!(data.samples[0].is_none() && data.catalog.linked.is_none());
        assert_eq!(data.favorites, HashMap::from([("another".into(), 17)]));
        assert!(json!(data.catalog).get("selecta_owner").is_none());
        Ok(())
    }

    fn check_original_profile(desk: &Desk) -> Result<()> {
        let data = desk.data.lock();
        let cat = &data.catalog;
        assert_eq!(cat.local[&TRACK].cues[0].at, 99);
        assert_eq!(cat.notes[&TRACK.to_string()].track, "Revised");
        assert_eq!(cat.playlists.len(), 1);
        assert_eq!(cat.playlists[0].key, "mine-a");
        assert_eq!(cat.shelf["mine-a"].rows[1].note, "Second pass");
        assert!(cat.private_lists.contains("mine-a") && cat.protected(TRACK));
        assert_eq!(data.samples[0].as_ref().unwrap().name, "Cut");
        assert_eq!(data.favorites, HashMap::from([("take".into(), 100)]));
        assert!(data.moments["take"][0].flagged);
        assert_eq!(
            fs::read_to_string(desk.root.join("plays.log"))?,
            TRACK.to_string()
        );
        assert!(cat.previews_off && cat.linked.is_some());
        assert!(cat.heard.contains_key("peer"));
        assert_eq!(cat.beatport.synced, Some(42));
        let saved = json!(cat);
        assert_eq!(saved["selecta_owner"], "member");
        assert_eq!(saved["selecta_links"]["mine-a"]["revision"], 5);
        Ok(())
    }

    #[test]
    fn damaged_target_does_not_get_replaced_by_a_backup_or_an_empty_library() -> Result<()> {
        let base = tempfile::tempdir()?;
        let desk = source(base.path())?;
        let target = base.path().join("copy");
        fs::create_dir(&target)?;
        desk.sync_profile_library(&target, LibraryTarget::New)?;
        let book = target.join("collection.json");
        let index = target.join("Sounds.json");
        let before = fs::read(&book)?;
        let sounds = fs::read(&index)?;
        fs::write(target.join("collection.good.json"), &before)?;
        fs::write(&book, b"{")?;
        assert!(
            desk.sync_profile_library(&target, LibraryTarget::Existing)
                .is_err()
        );
        assert_eq!(fs::read(&book)?, b"{");
        assert_eq!(fs::read(&index)?, sounds);
        fs::write(&book, &before)?;
        fs::write(&index, b"[")?;
        assert!(
            desk.sync_profile_library(&target, LibraryTarget::Existing)
                .is_err()
        );
        assert_eq!(fs::read(&book)?, before);
        assert_eq!(fs::read(&index)?, b"[");
        Ok(())
    }

    #[test]
    fn failed_collection_commit_restores_previous_sound_book() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let _writer = playlists::writer(root)?;
        let book = root.join("collection.json");
        let index = root.join("Sounds.json");
        let before = serde_json::to_vec(&Data::default())?;
        fs::write(&book, &before)?;
        fs::write(&index, b"{}")?;
        let rollback = previous_sounds(root, LibraryTarget::Existing)?;
        fs::create_dir(root.join("collection.tmp"))?;
        assert!(install(root, rollback, br#"{"arrived":{}}"#, &before).is_err());
        assert_eq!(fs::read(&index)?, b"{}");
        assert_eq!(fs::read(&book)?, before);
        Ok(())
    }

    #[test]
    fn a_failed_rollback_keeps_the_previous_index_for_recovery() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let blocked = dir.path().join("Sounds.json");
        fs::create_dir(&blocked)?;
        let before = stage(dir.path(), b"{}")?;
        let saved = before.path().to_owned();
        let error = restore_sounds(&blocked, Some(before)).unwrap_err();
        assert!(error.to_string().contains(&saved.display().to_string()));
        assert_eq!(fs::read(saved)?, b"{}");
        Ok(())
    }

    #[test]
    fn an_inactive_playlist_and_sampler_follow_a_retag_without_losing_row_notes() -> Result<()> {
        let base = tempfile::tempdir()?;
        let desk = source(base.path())?;
        let target = base.path().join("copy");
        fs::create_dir(&target)?;
        desk.sync_profile_library(&target, LibraryTarget::Duplicate { playlists: true })?;
        let mut edited = desk.lib.lookup(TRACK)?;
        let now = Id([3; 32]);
        edited.id = now;
        desk.lib.entries.write().insert(now, edited);
        let rows = {
            let mut data = desk.data.lock();
            let mut cat = json!(data.catalog);
            cat["replaced"] = json!({(TRACK.to_string()):now});
            data.catalog = serde_json::from_value(cat)?;
            data.catalog.playlists[0].rows.clone()
        };
        desk.sync_profile_library(&target, LibraryTarget::Existing)?;
        let other = Desk::open(target, base.path().into(), "auto-setup".into(), true)?;
        let data = other.data.lock();
        let list = &data.catalog.playlists[0];
        assert_eq!(list.ids, [now.to_string(), now.to_string()]);
        assert_eq!(list.rows, rows);
        assert_eq!(data.catalog.shelf["mine-a"].rows[1].note, "Second pass");
        assert_eq!(data.samples[0].as_ref().unwrap().cut.source, now);
        assert!(data.catalog.protected(now));
        Ok(())
    }
}
