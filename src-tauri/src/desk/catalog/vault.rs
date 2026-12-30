//! Keep chosen tracks in the member's own vault and get them back. Only a
//! request from the window queues anything. Transfers slow down during a
//! set and finish in the background. Restarting skips files already kept.
mod plan;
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
    background: bool,
    /// Session-only hold for automated checks and playlist sync.
    sync_paused: bool,
    count: u64,
    /// What the window last saw, so it can only ask for an entry by name.
    shelf: Vec<Stored>,
    /// Exact local copies checked during the last complete listing. A shared
    /// folder or a private upload must never become a friend playback offer.
    checked: BTreeMap<String, Id>,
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
    #[serde(skip)]
    sync: bool,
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
    fn target(&self) -> (bool, Id) {
        match self {
            Self::Keep { id, .. } => (true, *id),
            Self::Get(item) => (false, item.id),
        }
    }
    /// Which of the two vault folders it goes to.
    fn folder(&self) -> Option<bool> {
        match self {
            Self::Keep { alone, .. } => Some(*alone),
            Self::Get(_) => None,
        }
    }
}
impl Vault {
    pub(in crate::desk) fn unfinished(&self) -> bool {
        self.running
            || self
                .list
                .iter()
                .any(|t| matches!(t.step, Step::Waiting | Step::Working))
    }

    fn add(&mut self, name: String, size: u64, what: What, sync: bool) {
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
            sync,
        });
    }
    fn working(&mut self, number: u64) -> Option<&mut Transfer> {
        self.list
            .iter_mut()
            .find(|t| t.number == number && t.step == Step::Working)
    }
    // Yield at a chunk boundary. Never sleep here, since the caller holds
    // the account read lock until its request returns to the window.
    fn advance(&mut self, number: u64) -> Option<&mut Transfer> {
        let paused = self.sync_paused;
        let t = self.working(number)?;
        if paused && t.sync {
            t.step = Step::Waiting;
            t.note.clear();
            return None;
        }
        Some(t)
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
    fn progress(&self) -> Value {
        let (mut bytes, mut total, mut complete, mut failed) = (0u64, 0u64, 0, 0);
        let mut current = None;
        for t in &self.list {
            bytes += t.done;
            total += t.size;
            match t.step {
                Step::Working => current = Some(t),
                Step::Done => complete += 1,
                Step::Failed => failed += 1,
                _ => {}
            }
        }
        json!({"running":self.running,"background":self.background,"bytes":bytes,"total":total,
            "count":self.list.len(),"complete":complete,"failed":failed,
            "current":current.map_or("", |t| t.name.as_str()),
            "up":current.map(|t| t.up),"currentBytes":current.map(|t| t.done),
            "currentSize":current.map(|t| t.size)})
    }
    fn status(&self) -> Value {
        let held = !self.running && self.list.iter().any(|t| t.sync && t.step == Step::Waiting);
        json!({"running":self.running,"held":held,"background":self.background,"transfers":self.list})
    }
}
/// One transfer's way to report progress and to learn that it has to end.
struct Gate<'a> {
    desk: &'a Desk,
    number: u64,
    done: Cell<u64>,
    background: Cell<bool>,
    asked: Cell<Instant>,
    due: Cell<Instant>,
    rate: u64,
    size: u64,
}
impl<'a> Gate<'a> {
    fn new(desk: &'a Desk, number: u64, bytes: u64) -> Option<Self> {
        let background = !desk.quiet();
        let size = {
            let mut q = desk.vault.lock();
            let t = q.advance(number)?;
            t.done = bytes;
            let size = t.size;
            q.background = background;
            size
        };
        let now = Instant::now();
        // Leave headroom for the storage service's upload timeout on long files.
        Some(Self {
            desk,
            number,
            done: Cell::new(bytes),
            background: Cell::new(background),
            asked: Cell::new(now),
            due: Cell::new(now),
            size,
            rate: (512 * 1024).max(size.div_ceil(80)),
        })
    }
    fn step(&self, bytes: usize) -> bool {
        let now = Instant::now();
        if now.duration_since(self.asked.get()) >= Duration::from_millis(200) {
            self.asked.set(now);
            self.background.set(!self.desk.quiet());
        }
        self.done.set(self.done.get().saturating_add(bytes as u64));
        {
            let mut q = self.desk.vault.lock();
            let Some(t) = q.advance(self.number) else {
                return false;
            };
            t.done = self.done.get().min(t.size);
            q.background = self.background.get();
        }
        if !self.background.get() {
            self.due.set(now);
            return true;
        }
        if bytes == 0 {
            return true;
        }
        // Charge network time against the delay. Never hold a lock while
        // pacing, and keep Stop responsive even on a large network buffer.
        let interval = Duration::from_secs_f64(bytes as f64 / self.rate as f64);
        let due = (self.due.get() + interval).max(now);
        self.due.set(due);
        while let Some(left) = due.checked_duration_since(Instant::now()) {
            thread::sleep(left.min(Duration::from_millis(40)));
            if self.desk.vault.lock().advance(self.number).is_none() {
                return false;
            }
        }
        true
    }
}
/// A decoder can panic on a damaged file. The queue must not stay stuck.
struct Ending<'a>(&'a Desk);
impl Drop for Ending<'_> {
    fn drop(&mut self) {
        if thread::panicking() {
            let mut q = self.0.vault.lock();
            q.running = false;
            q.background = false;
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
    /// Recording alone is normal idle operation. Give active decks and rooms priority.
    pub(in crate::desk) fn quiet(&self) -> bool {
        let mode = self.mode.lock();
        let Ok(s) = mode.session() else { return false };
        if s.status.lock().role != Actor::Solo || selecta_room::stage::keeping_time_for_others() {
            return false;
        }
        let l = s.live.lock();
        l.mix.board.decks.iter().all(|d| !d.playing)
    }
    fn retry_vault(&self) -> Result<()> {
        self.vault_ready()?;
        self.vault.lock().retry();
        self.vault_run();
        Ok(())
    }

    fn vault_action(&self, op: &str, v: &Value) -> Result<Value> {
        match op {
            "status" => {}
            "stop" => self.vault.lock().stop(),
            "hold_sync" | "continue_sync" => {
                let owner: String = field(v, "member")?;
                ensure!(
                    self.services.selecta_member().as_ref() == Some(&owner),
                    "Selecta account changed."
                );
                if op == "hold_sync" {
                    self.vault.lock().sync_paused = field(v, "paused")?;
                    return Ok(Value::Null);
                }
                ensure!(!self.vault.lock().sync_paused, "Sync is paused.");
                self.vault_run();
            }
            "keep" => self.queue_selected(v)?,
            "get" => self.queue_downloads(v)?,
            "retry" => self.retry_vault()?,
            _ => bail!("Unknown vault request"),
        }
        Ok(self.vault.lock().status())
    }

    pub(in crate::desk) fn vault_request(&self, v: &Value) -> Result<Value> {
        match field::<String>(v, "op")?.as_str() {
            "progress" => Ok(self.vault.lock().progress()),
            "plan" => self.vault_plan(v),
            "fetch" => self.vault_fetch(v),
            "list" => self.vault_listing(),
            "review" => self.vault_review(&field::<Vec<Id>>(v, "ids")?),
            op => self.vault_action(op, v),
        }
    }
    fn vault_listing(&self) -> Result<Value> {
        let listing = self.vault_refresh()?;
        let mut out = json!(listing);
        let mut checked = BTreeMap::new();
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
                let here = self.has(entry.id);
                if here && listing.complete && !entry.private && folder.owner.is_none() {
                    checked.insert(entry.entry.clone(), entry.id);
                }
                view["here"] = json!(here);
                if !entry.private && folder.owner.is_none() {
                    view["shareable"] = json!(true);
                }
            }
        }
        self.vault.lock().checked = checked;
        Ok(out)
    }

    /// A library edit can land between the window building a page and sending
    /// it. Recheck the live locks here too, without disk or network I/O under
    /// the catalogue lock. Empty pages can withdraw access even while paused.
    pub(in crate::desk) fn check_friend_page(&self, v: &Value) -> Result<()> {
        let owner: String = field(v, "member")?;
        ensure!(
            self.services.selecta_member().as_ref() == Some(&owner),
            "Selecta account changed."
        );
        let rows = v["args"]["tracks"]
            .as_array()
            .context("Check your Vault again.")?;
        ensure!(rows.len() <= 48, "Check your Vault again.");
        if rows.is_empty() {
            return Ok(());
        }
        let mut ids = Vec::with_capacity(rows.len());
        {
            let vault = self.vault.lock();
            for row in rows {
                let entry: String = field(row, "entryId")?;
                let id: Id = field(row, "fileSha")?;
                ensure!(
                    vault.checked.get(&entry) == Some(&id),
                    "Refresh your Vault to check local copies."
                );
                ids.push(id);
            }
        }
        ensure!(
            ids.iter()
                .all(|id| self.lib.entries.read().contains_key(id)),
            "A local copy changed. Refresh your Vault."
        );
        let data = self.data.lock();
        ensure!(
            data.catalog.selecta_owner.as_ref() == Some(&owner)
                && ids.iter().all(|&id| !data.catalog.protected(id)),
            "Track access changed. Check your Vault again."
        );
        Ok(())
    }
    /// A signed-in owner may explicitly grant one download, even when the
    /// only remaining copy is in their Vault. Never forward a borrowed file.
    pub(in crate::desk) fn check_track_share(&self, v: &Value) -> Result<()> {
        let owner: String = field(v, "member")?;
        let entry: String = field(&v["args"], "entryId")?;
        let id: Id = field(&v["args"], "fileSha")?;
        ensure!(
            self.vault
                .lock()
                .shelf
                .iter()
                .any(|file| { file.entry == entry && file.id == id && !file.private }),
            "Refresh your Vault and choose one of your own tracks."
        );
        let data = self.data.lock();
        ensure!(
            data.catalog.selecta_owner.as_ref() == Some(&owner) && !data.catalog.protected(id),
            "Track access changed. Check your Vault again."
        );
        Ok(())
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
        self.vault_queue(rows, v["sync"] == true && !alone);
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
        self.vault_queue(rows, v["sync"] == true);
        Ok(())
    }
    fn prioritize_download(&self, item: Stored) -> u64 {
        let id = item.id;
        let mut q = self.vault.lock();
        if !q.unfinished() {
            q.list.clear();
        }
        let found = q.list.iter().position(|t| {
            t.what.target() == (false, id) && matches!(t.step, Step::Waiting | Step::Working)
        });
        let pos = found.unwrap_or_else(|| {
            q.add(item.name.clone(), item.size, What::Get(item), false);
            q.list.len() - 1
        });
        let mut t = q.list.remove(pos);
        t.sync = false;
        let number = t.number;
        q.list.insert(0, t);
        number
    }
    fn await_download(&self, number: u64) -> Result<()> {
        loop {
            {
                let q = self.vault.lock();
                match q.list.iter().find(|t| t.number == number) {
                    Some(t) if t.step == Step::Stopped => bail!("Vault download stopped"),
                    Some(t) if t.step == Step::Failed => bail!("{}", t.note),
                    Some(t) if t.step != Step::Done && q.running => {}
                    _ => break,
                }
            }
            thread::sleep(Duration::from_millis(60));
        }
        Ok(())
    }
    /// A load can join a download already queued. Move it ahead of background
    /// work and wait for this file only if another caller is running the queue.
    fn vault_fetch(&self, v: &Value) -> Result<Value> {
        let owner = field::<String>(v, "member")?;
        ensure!(
            self.services.selecta_member().as_ref() == Some(&owner),
            "Selecta account changed."
        );
        self.vault_ready()?;
        let id: Id = field(v, "id")?;
        let entry: String = field(v, "entry")?;
        let item = self
            .vault
            .lock()
            .shelf
            .iter()
            .find(|item| item.entry == entry && item.id == id)
            .cloned()
            .context("This track changed. Refresh your Vault.")?;
        if !self.has(id) {
            let number = self.prioritize_download(item);
            self.vault_run();
            self.await_download(number)?;
        }
        ensure!(self.has(id), "Vault download did not finish");
        let private = self.data.lock().catalog.protected(id);
        Ok(json!({"id":id,"private":private}))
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
            q.checked.clear();
            q.sync_paused = false;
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
        let mut listing = self.services.vault_list()?;
        ensure!(
            self.services.selecta_member().as_ref() == Some(&owner),
            "The Selecta account changed. Refresh your vault."
        );
        for file in listing.folders.iter_mut().flat_map(|f| &mut f.entries) {
            file.use_local_credit(|id| self.lib.lookup(id).ok());
        }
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
    fn vault_queue(&self, rows: Vec<(String, u64, What)>, sync: bool) {
        {
            let mut q = self.vault.lock();
            if !q.unfinished() {
                q.list.clear();
            }
            let mut targets: std::collections::HashSet<_> = q
                .list
                .iter()
                .filter(|t| matches!(t.step, Step::Waiting | Step::Working))
                .map(|t| t.what.target())
                .collect();
            for (name, size, what) in rows {
                if targets.insert(what.target()) {
                    q.add(name, size, what, sync);
                }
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
                let paused = q.sync_paused;
                let next = q
                    .list
                    .iter_mut()
                    .find(|t| t.step == Step::Waiting && !(paused && t.sync));
                if let Some(t) = next {
                    t.step = Step::Working;
                    Some((t.number, t.what.clone(), std::mem::take(&mut t.partial)))
                } else if !kept {
                    q.running = false;
                    q.background = false;
                    return;
                } else {
                    None
                }
            };
            let Some((number, what, mut partial)) = next else {
                // Learn the website's files for them, then save once. The next
                // look at the vault repairs a failure.
                kept = false;
                if !self.vault.lock().sync_paused {
                    let _ = self.vault_refresh();
                }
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
                if t.step == Step::Waiting {
                    // A download retains its partial file. An interrupted
                    // single-request upload restarts only the current file.
                    t.done = partial.bytes();
                }
                t.partial = partial;
            }
        }
    }
    fn room_for_transfer(&self, what: &What, size: u64, received: u64) -> bool {
        // An upload has a temporary encrypted copy. A download has both
        // encrypted and verified copies until the final file is in place.
        let dir = self.root.join("Selecta");
        let free = takes::free_bytes(&dir).or_else(|| takes::free_bytes(&self.root));
        #[cfg(test)]
        let free = self.recordings.free_in(&dir).or(free);
        let needed = match what {
            What::Keep { .. } => size,
            What::Get(item) if self.has(item.id) => 0,
            What::Get(_) => size.saturating_mul(2).saturating_sub(received),
        };
        needed == 0 || takes::leaves_room(free, needed.saturating_add(1 << 20))
    }
    fn retry_transfer(&self, number: u64, e: &anyhow::Error, dropped: &mut usize) -> bool {
        if e.is::<Refusal>() {
            return false;
        }
        // One dropped connection is no reason to give up a file.
        let cut = e.to_string() == crate::https::CONNECTION_ERROR;
        *dropped += usize::from(cut);
        self.vault_offline(number) || (cut && *dropped <= 3)
    }

    /// True when the website accepted a file and the listing needs refreshing.
    fn transfer_file(&self, number: u64, what: &What, partial: &mut Partial) -> bool {
        let mut dropped = 0;
        while let Some(gate) = Gate::new(self, number, partial.bytes()) {
            if !self.room_for_transfer(what, gate.size, partial.bytes()) {
                self.end_transfer(
                    number,
                    what,
                    Err(anyhow::anyhow!(
                        "Free some disk space to leave room for recording."
                    )),
                );
                return false;
            }
            let result = match what {
                What::Keep { id, alone } => self.vault_keep(*id, *alone, &gate),
                What::Get(item) => self.vault_get(item, partial, &gate),
            };
            let kept = result.is_ok() && matches!(what, What::Keep { .. });
            if self.vault.lock().working(number).is_none() {
                return kept;
            }
            if let Err(e) = &result
                && self.retry_transfer(number, e, &mut dropped)
            {
                continue;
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
    /// After a failure that Selecta didn't answer: if it can't be reached, wait
    /// until it can. False when the connection was not the reason.
    fn vault_offline(&self, number: u64) -> bool {
        let mut lost = false;
        while self.services.selecta_ready()
            && self.vault.lock().advance(number).is_some()
            && self
                .services
                .selecta_post("api/vault/list", &json!({}))
                .is_err_and(|e| !e.is::<Refusal>())
        {
            lost = true;
            let end = Instant::now() + RETRY;
            while Instant::now() < end {
                match self.vault.lock().advance(number) {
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
        let locked = Cell::new(false);
        let result = self.services.vault_put(
            &entry.path,
            &facts,
            &vault_name(&entry),
            alone,
            &self.root.join("Selecta"),
            &|n| {
                // A lock can change after the queue review, even while the
                // last bytes are in transit. A private upload selected by
                // itself has separate, explicit permission.
                if !alone
                    && n == 0
                    && Some(gate.done.get()) == size
                    && self.data.lock().catalog.protected(id)
                {
                    locked.set(true);
                    return false;
                }
                gate.step(n)
            },
        );
        ensure!(!locked.get(), "Private tracks stay on this computer");
        result?;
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
