//! Keep chosen tracks in the member's own vault and get them back. Only a
//! request from the window queues anything. The queue gives way to a playing
//! deck and a room, and it ends with the app: starting it again
//! skips whatever already arrived.
use super::*;
use crate::services::{Listing, Partial, Refusal, Stored};
use shared::Edits;
use std::{
    cell::Cell,
    time::{Duration, Instant},
};

/// How often to look for a lost connection.
const RETRY: Duration = Duration::from_millis(if cfg!(test) { 100 } else { 15_000 });

#[derive(Default)]
pub(in crate::desk) struct Vault {
    list: Vec<Transfer>,
    running: bool,
    paused: bool,
    count: u64,
    /// What the window last saw, so it can only ask for an entry by name.
    shelf: Vec<Stored>,
}
#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Step {
    Waiting,
    Working,
    Done,
    Failed,
    Stopped,
}
#[derive(Serialize)]
struct Transfer {
    number: u64,
    name: String,
    size: u64,
    done: u64,
    step: Step,
    note: String,
    up: bool,
    #[serde(skip)]
    what: What,
    #[serde(skip)]
    partial: Partial,
}
#[derive(Clone)]
enum What {
    /// `alone`: a person chose this one private track by itself.
    Keep {
        id: Id,
        alone: bool,
    },
    Get(Stored),
}
impl What {
    /// Which of the two vault folders it goes to.
    fn folder(&self) -> Option<bool> {
        match self {
            Self::Keep { alone, .. } => Some(*alone),
            Self::Get(_) => None,
        }
    }
}
impl Vault {
    fn add(&mut self, name: String, size: u64, what: What) {
        self.count += 1;
        self.list.push(Transfer {
            number: self.count,
            name,
            size,
            done: 0,
            step: Step::Waiting,
            note: String::new(),
            up: matches!(what, What::Keep { .. }),
            what,
            partial: Partial::default(),
        });
    }
    fn working(&mut self, number: u64) -> Option<&mut Transfer> {
        self.list
            .iter_mut()
            .find(|t| t.number == number && t.step == Step::Working)
    }
    fn stop(&mut self) {
        for t in &mut self.list {
            if matches!(t.step, Step::Waiting | Step::Working) {
                t.step = Step::Stopped;
            }
        }
    }
    fn retry(&mut self) {
        for t in &mut self.list {
            if matches!(t.step, Step::Failed | Step::Stopped) {
                t.step = Step::Waiting;
                t.note.clear();
            }
        }
    }
    fn status(&self) -> Value {
        json!({"running":self.running,"paused":self.paused,"transfers":self.list})
    }
}
/// One transfer's way to report progress and to learn that it has to end.
struct Gate<'a> {
    desk: &'a Desk,
    number: u64,
    done: Cell<u64>,
    quiet: Cell<bool>,
    asked: Cell<Instant>,
}
impl Gate<'_> {
    fn step(&self, bytes: usize) -> bool {
        self.done.set(self.done.get() + bytes as u64);
        match self.desk.vault.lock().working(self.number) {
            Some(t) => t.done = self.done.get().min(t.size),
            None => return false,
        }
        if self.asked.get().elapsed() > Duration::from_millis(200) {
            self.asked.set(Instant::now());
            self.quiet.set(self.desk.quiet());
        }
        self.quiet.get()
    }
}
/// A decoder can panic on a damaged file. The queue must not stay stuck.
struct Ending<'a>(&'a Desk);
impl Drop for Ending<'_> {
    fn drop(&mut self) {
        if thread::panicking() {
            let mut q = self.0.vault.lock();
            q.running = false;
            for t in q.list.iter_mut().filter(|t| t.step == Step::Working) {
                t.step = Step::Failed;
                t.note = "This file couldn’t be read".into();
            }
        }
    }
}

/// Its owner's vault shows this name, and an untagged copy is named by it.
fn vault_name(entry: &Entry) -> String {
    let ext = entry.path.extension().unwrap_or_default().to_string_lossy();
    let name = match (entry.artist.trim(), entry.title.trim()) {
        ("", title) => title.to_owned(),
        (artist, title) => format!("{artist} - {title}"),
    };
    let name: String = name
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| if r#"<>:"/\|?*"#.contains(c) { '_' } else { c })
        .take(200)
        .collect();
    let name = if name.is_empty() { "Track" } else { &name };
    format!("{name}.{}", ext.to_lowercase())
}
/// Use the website's grid and cues on a track that is new here.
fn adopt(row: &mut Entry, marks: &Value) -> Edits {
    let mut item = exchange::Exported::default();
    let seconds = |v: &Value| {
        v.as_f64()
            .map_or(String::new(), |ms| (ms / 1000.).to_string())
    };
    let field = |k: &str, v: String| (k.to_owned(), v);
    if let Some(grid) = marks["grid"].as_array() {
        // Without a downbeat only the tempo is known.
        if let Some(m) = grid.iter().find(|m| m["isDownbeat"] == true) {
            item.tempos.push(
                [
                    field("Bpm", m["bpm"].to_string()),
                    field("Inizio", seconds(&m["positionMs"])),
                ]
                .into(),
            );
        } else if let Some(m) = grid.first() {
            item.tempos
                .push([field("Bpm", m["bpm"].to_string())].into());
        }
    }
    for c in marks["cues"].as_array().into_iter().flatten().take(256) {
        let kind = if c["kind"] == "loop" { "4" } else { "0" };
        let slot = c["slot"].as_u64().map_or("-1".into(), |n| n.to_string());
        let name = c["label"].as_str().unwrap_or_default();
        let mark = [
            field("Type", kind.into()),
            field("Start", seconds(&c["positionMs"])),
            field("End", seconds(&c["endMs"])),
            field("Num", slot),
            field("Name", name.chars().take(128).collect()),
        ];
        if let Some(mut cue) = exchange::point(&mark.into())
            && !item
                .cues
                .iter()
                .any(|old| cue.slot.is_some() && old.slot == cue.slot)
        {
            cue.key = format!("mine-{:016x}", rand::random::<u64>());
            item.cues.push(cue);
        }
    }
    let before = row.clone();
    item.apply(row);
    let mut notes = Edits {
        cues: item.cues,
        ..Default::default()
    };
    // A later scan of the file must not undo the grid.
    notes.remember(&before, row);
    notes
}

impl Desk {
    /// Nothing is playing and nobody is in a room.
    pub(in crate::desk) fn quiet(&self) -> bool {
        let mode = self.mode.lock();
        let Ok(s) = mode.session() else { return false };
        if s.status.lock().role != Actor::Solo || selecta_room::stage::keeping_time_for_others() {
            return false;
        }
        let l = s.live.lock();
        l.mix.board.decks.iter().all(|d| !d.playing)
    }
    pub(in crate::desk) fn vault_request(&self, v: &Value) -> Result<Value> {
        match field::<String>(v, "op")?.as_str() {
            "status" => {}
            "stop" => self.vault.lock().stop(),
            "list" => return self.vault_listing(),
            "review" => return self.vault_review(&field::<Vec<Id>>(v, "ids")?),
            "keep" => self.queue_selected(v)?,
            "get" => self.queue_downloads(v)?,
            "retry" => {
                self.vault_ready()?;
                self.vault.lock().retry();
                self.vault_run();
            }
            _ => bail!("Unknown vault request"),
        }
        Ok(self.vault.lock().status())
    }
    fn vault_listing(&self) -> Result<Value> {
        let listing = self.vault_refresh()?;
        let mut out = json!(listing);
        for (folder, view) in listing
            .folders
            .iter()
            .zip(out["folders"].as_array_mut().into_iter().flatten())
        {
            for (entry, view) in folder
                .entries
                .iter()
                .zip(view["entries"].as_array_mut().into_iter().flatten())
            {
                view["here"] = json!(self.has(entry.id));
            }
        }
        Ok(out)
    }
    fn queue_selected(&self, v: &Value) -> Result<()> {
        self.vault_ready()?;
        let ids: Vec<Id> = field(v, "ids")?;
        ensure!(ids.len() <= 100_000, "Choose fewer tracks.");
        let mut seen = std::collections::HashSet::new();
        let alone = v["alone"] == true;
        ensure!(!alone || ids.len() == 1, "Choose one private track");
        let mut rows = vec![];
        for id in ids.into_iter().filter(|id| seen.insert(*id)) {
            let entry = self.lib.lookup(id)?;
            let size = file_size(&entry);
            let skip = self.data.lock().catalog.vault_skips(&entry, size, alone);
            if let (Some(size), None) = (size, skip) {
                rows.push((vault_name(&entry), size, What::Keep { id, alone }));
            }
        }
        self.vault_queue(rows);
        Ok(())
    }
    fn queue_downloads(&self, v: &Value) -> Result<()> {
        self.vault_ready()?;
        let wanted: Vec<String> = field(v, "entries")?;
        let shelf = self.vault.lock().shelf.clone();
        let rows = wanted
            .iter()
            .map(|key| {
                let item = shelf
                    .iter()
                    .find(|s| s.entry == *key)
                    .context("Your vault changed. Refresh it first.")?;
                Ok((item.name.clone(), item.size, What::Get(item.clone())))
            })
            .collect::<Result<_>>()?;
        self.vault_queue(rows);
        Ok(())
    }
    fn vault_ready(&self) -> Result<()> {
        self.mode.lock().session()?;
        let member = self
            .services
            .selecta_member()
            .context("Sign in to Selecta first.")?;
        self.data.lock().catalog.use_vault(&member);
        Ok(())
    }
    fn has(&self, id: Id) -> bool {
        self.lib.lookup(id).is_ok_and(|e| e.path.is_file())
    }
    /// Another account may sign in next. Its vault is a different one.
    pub(in crate::desk) fn leave_vault(&self) {
        {
            let mut q = self.vault.lock();
            q.list.clear();
            q.shelf.clear();
        }
        // A failed write must never put a signed-out member's cache back.
        let cleared = {
            let _serialize = self.files.lock();
            let mut data = self.data.lock();
            if !data.catalog.clear_vault() {
                return;
            }
            self.write_collection(&mut data, false)
        };
        if let Err(e) = cleared {
            self.save_soon();
            self.warn(format!("Could not save your library. {e:#}"));
        } else {
            self.generation.fetch_add(1, Ordering::Relaxed);
        }
    }
    fn vault_refresh(&self) -> Result<Listing> {
        let owner = self
            .services
            .selecta_member()
            .context("Sign in to Selecta first.")?;
        let listing = self.services.vault_list()?;
        ensure!(
            self.services.selecta_member().as_ref() == Some(&owner),
            "The Selecta account changed. Refresh your vault."
        );
        let own = || {
            let folders = listing.folders.iter().filter(|f| f.owner.is_none());
            folders.flat_map(|f| &f.entries)
        };
        let mut mine: BTreeSet<_> = own().map(|e| e.id.to_string()).collect();
        self.vault.lock().shelf = listing
            .folders
            .iter()
            .flat_map(|f| f.entries.iter().cloned())
            .collect();
        let changed = {
            let cat = &mut self.data.lock().catalog;
            cat.use_vault(&owner);
            if !listing.complete {
                mine.extend(cat.selecta_vault.iter().cloned());
            }
            cat.selecta_vault != mine
                || own().any(|e| cat.selecta_files.get(&e.id.to_string()) != Some(&e.file))
        };
        if changed {
            self.keep_selecta(|cat| {
                cat.selecta_vault = mine;
                let known = own().map(|e| (e.id.to_string(), e.file.clone()));
                cat.selecta_files.extend(known);
                Ok(())
            })?;
        }
        Ok(listing)
    }
    /// What keeping these tracks would do, before it does it.
    fn vault_review(&self, ids: &[Id]) -> Result<Value> {
        self.vault_refresh()?;
        let mut seen = std::collections::HashSet::new();
        let (mut ready, mut skipped) = (vec![], vec![]);
        for id in ids.iter().filter(|id| seen.insert(**id)) {
            let Ok(entry) = self.lib.lookup(*id) else {
                skipped.push(json!({"id":id,"name":"","reason":"missing"}));
                continue;
            };
            let name = entry.label();
            let name = name.trim_start_matches(" / ");
            let size = file_size(&entry);
            let skip = self.data.lock().catalog.vault_skips(&entry, size, false);
            match skip {
                Some(reason) => skipped.push(json!({"id":id,"name":name,"reason":reason})),
                None => ready.push(json!({"id":id,"name":name,"size":size})),
            }
        }
        Ok(json!({"ready":ready,"skipped":skipped}))
    }
    fn vault_queue(&self, rows: Vec<(String, u64, What)>) {
        {
            let mut q = self.vault.lock();
            if !q.running {
                q.list.clear();
            }
            for (name, size, what) in rows {
                q.add(name, size, what);
            }
        }
        self.vault_run();
    }
    /// Work through the queue on the caller's thread. A second caller only
    /// adds to it.
    fn vault_run(&self) {
        {
            let mut q = self.vault.lock();
            if std::mem::replace(&mut q.running, true) {
                return;
            }
        }
        let _ending = Ending(self);
        let mut kept = false;
        loop {
            let next = {
                let mut q = self.vault.lock();
                let next = q.list.iter_mut().find(|t| t.step == Step::Waiting);
                if let Some(t) = next {
                    t.step = Step::Working;
                    Some((t.number, t.what.clone(), std::mem::take(&mut t.partial)))
                } else if !kept {
                    q.running = false;
                    q.paused = false;
                    return;
                } else {
                    None
                }
            };
            let Some((number, what, mut partial)) = next else {
                // Learn the website's files for them, then save once. The next
                // look at the vault repairs a failure.
                kept = false;
                let _ = self.vault_refresh();
                let _ = self.keep_selecta(|_| Ok(()));
                continue;
            };
            kept |= self.transfer_file(number, &what, &mut partial);
            if let Some(t) = self
                .vault
                .lock()
                .list
                .iter_mut()
                .find(|t| t.number == number)
            {
                t.partial = partial;
            }
        }
    }
    /// True when the website accepted a file and the listing needs refreshing.
    fn transfer_file(&self, number: u64, what: &What, partial: &mut Partial) -> bool {
        let mut dropped = 0;
        while self.vault_wait(number) {
            let gate = Gate {
                desk: self,
                number,
                done: Cell::new(partial.bytes()),
                quiet: Cell::new(true),
                asked: Cell::new(Instant::now()),
            };
            let result = match what {
                What::Keep { id, alone } => self.vault_keep(*id, *alone, &gate),
                What::Get(item) => self.vault_get(item, partial, &gate),
            };
            let kept = result.is_ok() && matches!(what, What::Keep { .. });
            if result.is_err() && !gate.quiet.get() {
                // Someone started to play. Take it up again afterwards.
                continue;
            }
            if let Err(e) = &result
                && !e.is::<Refusal>()
            {
                // One dropped connection is no reason to give up a file.
                let cut = e.to_string() == crate::https::CONNECTION_ERROR;
                dropped += usize::from(cut);
                if self.vault_offline(number) || (cut && dropped <= 3) {
                    continue;
                }
            }
            self.end_transfer(number, what, result);
            return kept;
        }

        false
    }
    fn end_transfer(&self, number: u64, what: &What, result: Result<String>) {
        let refusal = result.as_ref().err().and_then(|e| e.downcast_ref());
        let shared = refusal.is_some_and(Refusal::folder_shared);
        let gone = !self.services.selecta_ready()
            || refusal.is_some_and(|r| matches!(r.status, 401 | 403));
        let mut q = self.vault.lock();
        if let Some(t) = q.working(number) {
            match result {
                Ok(note) => {
                    (t.step, t.done, t.note) = (Step::Done, t.size, note);
                }
                Err(e) => (t.step, t.note) = (Step::Failed, format!("{e:#}")),
            }
            if gone || shared {
                // The next one would be refused for the same reason.
                let note = t.note.clone();
                let same = |t: &Transfer| gone || t.what.folder() == what.folder();
                let waiting = |t: &&mut Transfer| t.step == Step::Waiting && same(t);
                for t in q.list.iter_mut().filter(waiting) {
                    (t.step, t.note) = (Step::Failed, note.clone());
                }
            }
        }
    }
    /// Wait until the desk is quiet, and for a moment longer after a pause, so
    /// a short gap doesn't start a large file over. False once it was stopped.
    fn vault_wait(&self, number: u64) -> bool {
        let mut calm = 4;
        loop {
            let quiet = self.quiet();
            calm = if quiet { calm + 1 } else { 0 };
            {
                let mut q = self.vault.lock();
                if q.working(number).is_none() {
                    q.paused = false;
                    return false;
                }
                q.paused = calm < 5;
                if !q.paused {
                    return true;
                }
            }
            thread::sleep(Duration::from_millis(400));
        }
    }
    /// After a failure that Selecta didn't answer: if it can't be reached, wait
    /// until it can. False when the connection was not the reason.
    fn vault_offline(&self, number: u64) -> bool {
        let mut lost = false;
        while self.services.selecta_ready()
            && self
                .services
                .selecta_post("api/vault/list", &json!({}))
                .is_err_and(|e| !e.is::<Refusal>())
        {
            lost = true;
            let end = Instant::now() + RETRY;
            while Instant::now() < end {
                match self.vault.lock().working(number) {
                    Some(t) => t.note = "Can’t reach Selecta. Trying again.".into(),
                    None => return true,
                }
                thread::sleep(RETRY.min(Duration::from_millis(400)));
            }
        }
        if let Some(t) = self.vault.lock().working(number) {
            t.note.clear();
        }
        lost
    }
    fn vault_keep(&self, id: Id, alone: bool, gate: &Gate) -> Result<String> {
        let entry = self.lib.lookup(id)?;
        // It may have been marked private while it waited.
        let size = file_size(&entry);
        let skip = self.data.lock().catalog.vault_skips(&entry, size, alone);
        match skip {
            Some("stored") => return Ok(String::new()),
            Some("private") => bail!("Private tracks stay on this computer"),
            Some(_) => bail!("This file is missing or can’t be kept"),
            None => {}
        }
        let facts = selecta_engine::audio_id::audio_facts(&entry.path)?;
        ensure!(
            facts.file_sha == id.to_string(),
            "This file changed on disk"
        );
        self.services.vault_put(
            &entry.path,
            &facts,
            &vault_name(&entry),
            alone,
            &self.root.join("Selecta"),
            &|n| gate.step(n),
        )?;
        self.data
            .lock()
            .catalog
            .selecta_vault
            .insert(id.to_string());
        self.generation.fetch_add(1, Ordering::Relaxed);
        Ok(String::new())
    }
    fn vault_get(&self, item: &Stored, partial: &mut Partial, gate: &Gate) -> Result<String> {
        if self.has(item.id) {
            return Ok("Already on this computer".into());
        }
        let (mut row, file) =
            self.services
                .vault_get(item, &self.root.join("Selecta"), partial, &|n| gate.step(n))?;
        let (marks, note) = match self.services.vault_marks(&item.file) {
            Ok(marks) => (marks, ""),
            Err(_) => (Value::Null, "Saved without cues"),
        };
        let notes = adopt(&mut row, &marks);
        ensure!(gate.step(0), "Transfer stopped");
        self.place(row, file, Some(notes), item.private)?;
        Ok(note.into())
    }
}
/// A sleeping drive can take seconds to answer. Ask before taking a lock.
fn file_size(entry: &Entry) -> Option<u64> {
    entry.path.metadata().ok().map(|m| m.len())
}
impl Catalog {
    /// A restored library or an interrupted sign-out can still contain an old
    /// cache. Check ownership before using a badge to skip an upload.
    pub(super) fn use_vault(&mut self, member: &str) {
        if self.selecta_owner.as_deref() != Some(member) {
            self.clear_vault();
            self.selecta_owner = Some(member.to_owned());
        }
    }
    fn clear_vault(&mut self) -> bool {
        let changed = self.selecta_owner.take().is_some()
            || !self.selecta_files.is_empty()
            || !self.selecta_vault.is_empty();
        self.selecta_files.clear();
        self.selecta_vault.clear();
        changed
    }
    /// Why a track isn't kept. A private one goes only when it was chosen by
    /// itself. `size` is None for a file that isn't there.
    fn vault_skips(&self, entry: &Entry, size: Option<u64>, alone: bool) -> Option<&'static str> {
        let Some(size) = size else {
            return Some("missing");
        };
        let ext = entry.path.extension().unwrap_or_default().to_string_lossy();
        if self.selecta_vault.contains(&entry.id.to_string()) {
            Some("stored")
        } else if !alone && self.protected(entry.id) {
            Some("private")
        } else if !["wav", "wave", "aif", "aiff", "aifc", "flac", "mp3"]
            .contains(&ext.to_lowercase().as_str())
        {
            Some("format")
        } else if size > 1024 * 1024 * 1024 {
            Some("large")
        } else {
            None
        }
    }
}
#[cfg(test)]
mod tests;
