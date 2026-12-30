//! Beatport references stay in the local library. Only files selected by
//! the DJ or completed by a download job can be added to the engine.
mod account;
mod check;
mod comparison;
pub(in crate::desk) mod music;
mod purchases;
mod store;
mod sync;
#[cfg(test)]
mod tests;
mod transfer;
use super::*;
use exchange::beatport::{
    self,
    links::{Link as StoreLink, number_id},
};
use std::sync::Arc;

struct Proposal {
    ticket: u64,
    source: String,
    entry: Entry,
    excerpt: Option<FileExcerpt>,
}
#[derive(Default)]
pub(crate) struct Runtime {
    purchases: purchases::Purchases,
    music: music::Runtime,
    preview: Mutex<Option<Proposal>>,
    task: Mutex<transfer::Status>,
    stop: AtomicU64,
    account: account::Account,
    // File stamps of Rekordbox's Beatport cache at the last read.
    cache: Mutex<Option<Vec<(String, String)>>>,
    sync: Mutex<sync::Sync>,
    // One reader or writer of an account playlist at a time.
    lists: Mutex<()>,
    // How many of the DJ's own requests wait for it. The background read
    // lets them in.
    lists_wanted: AtomicU64,
    // Offline fixtures that already answered 429 once.
    lab_busy: Mutex<std::collections::HashSet<String>>,
    // The last connection check, for Diagnostics.
    check: Mutex<Option<Value>>,
}
fn track_id(v: &Value) -> Result<&str> {
    v["track"]
        .as_str()
        .and_then(number_id)
        .context("Choose a Beatport track")
}
impl Desk {
    pub(in crate::desk) fn beatport_request(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let op = v["op"].as_str().context("Choose a Beatport action")?;
        if op == "purchases_close" {
            self.beatport.purchases.close(field(v, "ticket")?);
            return Ok(Value::Null);
        }
        if matches!(op, "preview_stop" | "preview_close") {
            self.close_comparison(field(v, "ticket")?, op == "preview_close");
            return Ok(Value::Null);
        }
        self.mode.lock().session()?;
        match op {
            "music_status" | "music_add" | "music_remove" | "music_check" | "music_prefer"
            | "music_privacy" | "music_focus" => self.music_request(op, v),
            "status" | "folder" | "scan" | "scan_folder" | "cancel_scan" | "download"
            | "cancel" | "pause" | "resume" | "save_playlist" | "forget_playlist" => {
                self.transfer(op, v)
            }
            _ => self.bp_local(op, v),
        }
    }

    fn bp_local(&self, op: &str, v: &Value) -> Result<Value> {
        match op {
            "preview" => self.propose_file(v),
            "purchases_folder" => self.set_purchases(field(v, "enabled")?),
            "purchases_open" => self.open_purchases(),
            "purchases_check" => {
                self.check_purchases(field(v, "ticket")?, std::time::Duration::from_secs(2))
            }
            "preview_play" => self.compare_recording(v),
            "preview_position" => self.compare_position(field(v, "ticket")?),
            "link" | "unlink" | "auto" => self.choose_copy(op, v),
            _ => self.bp_service(op, v),
        }
    }

    fn bp_service(&self, op: &str, v: &Value) -> Result<Value> {
        match op {
            "signin" | "cancel_signin" | "disconnect" => self.connect_beatport(op, v),
            "sync_now" => {
                ensure!(
                    self.bp_account()["signed"] == true,
                    "Sign in to Beatport first."
                );
                self.wake_bp_sync(true);
                Ok(Value::Null)
            }
            "read_first" => {
                self.bp_read_first(track_id(v)?);
                Ok(Value::Null)
            }
            "check" => self.bp_check(),
            "search" | "playlists" | "tracks" | "track" => self.browse_beatport(op, v),
            "parse" => Ok(json!(
                StoreLink::parse(v["text"].as_str().unwrap_or_default())
                    .context("Paste a Beatport track, release, playlist or chart link")?
            )),
            "open" => self.bp_open_page(v),
            _ => bail!("Unknown Beatport action"),
        }
    }

    fn bp_open_page(&self, v: &Value) -> Result<Value> {
        let target = match v["page"].as_str() {
            Some("store") => StoreLink::track(track_id(v)?).unwrap().url,
            Some("downloads") => "https://www.beatport.com/library/downloads".into(),
            Some("collection") => "https://www.beatport.com/library/collection".into(),
            _ => bail!("Choose a Beatport page"),
        };
        if self.qa.is_empty() {
            account::open(&target)?;
        }
        Ok(json!(target))
    }

    fn propose_file(&self, v: &Value) -> Result<Value> {
        let source = track_id(v)?.to_owned();
        let path = if let Some(key) = v["key"].as_str() {
            if key.starts_with("rb:") {
                let index = self.native.by_epoch(field(v, "epoch")?)?;
                let row = index
                    .index
                    .items
                    .get(key)
                    .filter(|r| r.issue.is_empty())
                    .context("Choose an available local file")?;
                PathBuf::from(
                    row.fields
                        .get("Location")
                        .context("That file has no location")?,
                )
            } else {
                self.lib.lookup(Id::try_from(key.to_owned())?)?.path
            }
        } else if self.qa.is_empty() {
            let Some(path) = rfd::FileDialog::new()
                .set_title("Choose the local recording for this Beatport track")
                .add_filter(
                    "Music",
                    &[
                        "wav", "wave", "flac", "mp3", "m4a", "aif", "aiff", "aifc", "mp4", "alac",
                        "aac", "m4b", "ogg", "opus", "caf", "mka", "webm", "mp2", "mpa", "mp1",
                        "oga", "mkv",
                    ],
                )
                .pick_file()
            else {
                return Ok(Value::Null);
            };
            path
        } else {
            self.root.join("Imports/copy.wav")
        };
        ensure!(
            path.is_absolute() && !path.to_string_lossy().starts_with(r"\\") && music_file(&path),
            "Choose an audio file on this computer"
        );
        let mut entry = scan(&path)?;
        if let Some(id) = beatport::file_id(&entry) {
            beatport::name_from_file(&mut entry, &id)
        }
        let ticket = self.serial.fetch_add(1, Ordering::Relaxed);
        let separate = self.audio.status.lock().separate;
        let result = json!({
            "ticket":ticket,"title":entry.title,"artist":entry.artist,"path":entry.path,
            "duration":entry.meta.get("TotalTime"),"catalog":beatport::file_id(&entry),
            "tag":entry.meta.get("BeatportTag"),"prefix":beatport::links::filename(&entry.path),
            "isrc":entry.meta.get("ISRC"),"kind":entry.meta.get("Kind"),"separate":separate
        });
        let old = self.beatport.preview.lock().replace(Proposal {
            ticket,
            source,
            entry,
            excerpt: None,
        });
        if let Some(old) = old {
            self.close_comparison(old.ticket, false);
        }
        Ok(result)
    }
    fn choose_copy(&self, op: &str, v: &Value) -> Result<Value> {
        let source = track_id(v)?.to_owned();
        let mut entries = Vec::new();
        let selection = match op {
            "link" => {
                let ticket = field::<u64>(v, "ticket")?;
                let proposal = {
                    let mut held = self.beatport.preview.lock();
                    ensure!(
                        held.as_ref()
                            .is_some_and(|p| p.source == source && p.ticket == ticket),
                        "The selection changed. Review this recording again."
                    );
                    held.take().unwrap()
                };
                self.close_comparison(ticket, false);
                let mut e = scan(&proposal.entry.path)?;
                if let Some(id) = beatport::file_id(&e) {
                    beatport::name_from_file(&mut e, &id)
                }
                ensure!(
                    e.id == proposal.entry.id,
                    "This file changed during review. Choose it again."
                );
                let hash = e.id;
                entries.push((e, Some(source.clone())));
                Some(Some(hash))
            }
            "unlink" => Some(None),
            "auto" => None,
            _ => unreachable!(),
        };
        self.commit_copies(entries, Some((&source, selection)))?;
        Ok(Value::Null)
    }

    // Collect the changes on a worker. Never send a deck command from a
    // successful link, a browser return, or a completed download.
    fn commit_copies(
        &self,
        entries: Vec<(Entry, Option<String>)>,
        choice: Option<(&str, Option<Option<Id>>)>,
    ) -> Result<()> {
        self.write_copies(entries, choice, None)
    }
    fn write_copies(
        &self,
        entries: Vec<(Entry, Option<String>)>,
        choice: Option<(&str, Option<Option<Id>>)>,
        watcher: Option<u64>,
    ) -> Result<()> {
        self.mode.lock().session()?;
        // Do all file checks before taking the library write lock. The
        // existing path wins if an identical copy is already in use.
        let mut checked = Vec::with_capacity(entries.len());
        let mut copies = vec![];
        for (mut entry, provider) in entries {
            if choice.is_none()
                && let Ok(old) = self.lib.lookup(entry.id)
                && old.path != entry.path
                && scan(&old.path).is_ok_and(|file| file.id == entry.id)
            {
                copies.push((entry.id, std::mem::replace(&mut entry.path, old.path)));
            }
            let stamp = exchange::stamp(&entry.path)?;
            checked.push((entry, provider, stamp));
        }
        let refresh;
        {
            let _select = self.native.resolving.lock();
            let _writer = self.files.lock();
            if watcher.is_some_and(|id| !self.beatport.purchases.current(id)) {
                bail!("The purchases folder changed.")
            }
            let mut data = self.data.lock();
            let cat = &mut data.catalog;
            let old = cat.beatport.clone();
            let locked = cat.private_tracks.clone();
            let sources = cat.lock_sources.clone();
            let linked = cat.linked_only.clone();
            if let Some((id, value)) = choice {
                if let Some(value) = value {
                    ensure!(
                        value.is_none()
                            || !cat
                                .beatport
                                .pinned
                                .iter()
                                .any(|(other, edit)| other != id && *edit == value),
                        "This recording is already linked to another Beatport track. Unlink it there first."
                    );
                    cat.beatport.pinned.insert(id.into(), value);
                } else {
                    cat.beatport.pinned.remove(id);
                }
                cat.beatport.automatic.remove(id);
                cat.beatport.review.remove(id);
            }
            let mut undo = Vec::new();
            {
                let mut library = self.lib.entries.write();
                for (entry, provider, stamp) in checked {
                    let id = entry.id;
                    cat.beatport.unavailable.remove(&id);
                    if let Some(track) = provider {
                        if choice.is_none() {
                            cat.beatport.files.insert(id, track);
                        }
                        cat.beatport.stamps.insert(id, stamp);
                    }
                    for (_, other) in copies.iter().filter(|(copy, _)| *copy == id) {
                        cat.also_at(id, other, &entry.path);
                    }
                    let previous = library.get(&id).cloned();
                    if previous.is_none() {
                        cat.lock_file(id.to_string(), LockSource::Beatport);
                    }
                    if let Some(e) = library.get_mut(&id) {
                        e.path = entry.path;
                    } else {
                        library.insert(id, entry);
                    }
                    cat.linked_only.remove(&id.to_string());
                    undo.push((id, previous));
                }
            }
            refresh = cat.linked.is_some();
            if let Err(error) = self.store_collection(&mut data) {
                data.catalog.beatport = old;
                data.catalog.private_tracks = locked;
                data.catalog.lock_sources = sources;
                data.catalog.linked_only = linked;
                let mut library = self.lib.entries.write();
                for (id, prev) in undo.into_iter().rev() {
                    if let Some(e) = prev {
                        library.insert(id, e);
                    } else {
                        library.remove(&id);
                    }
                }
                return Err(error);
            }
            drop(data);
            *self.native.pending.lock() = [None; DECKS];
        }
        self.clear_previews();
        if refresh && let Err(error) = self.import_source(&json!({"method":"rebind"})) {
            self.generation.fetch_add(1, Ordering::Relaxed);
            return Err(
                error.context("Files saved. Refresh the source before using its playlists.")
            );
        }
        if !refresh {
            self.generation.fetch_add(1, Ordering::Relaxed);
        }
        Ok(())
    }
}
