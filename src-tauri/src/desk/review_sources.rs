//! A replay uses the grid and control changes from the recorded performance.
//! Resolve its exact files without running grid analysis or displacing audio
//! prepared for the live decks.
use super::*;
use std::{collections::HashSet, path::Path, thread};

type Clips = HashMap<Id, Arc<Clip>>;

fn recorded_ids(history: &History) -> impl Iterator<Item = Id> + '_ {
    history
        .events
        .iter()
        .flat_map(|e| e.board.decks.iter().filter(|d| d.ready()).map(|d| d.id))
        .chain(history.sample_cuts().map(|cut| cut.source))
}

pub(super) fn describe_timeline(result: &mut Value, h: &History, missing: bool) {
    result["timeline_loading"] = json!(!h.has_timeline());
    result["missing_sources"] = json!(missing);
    result["notes"] = json!(h.notes);
    result["passages"] = json!(h.entries);
    result["events"] = Value::Array(
        h.events
            .iter()
            .map(|e| {
                let part_eq = e.board.decks.get(e.change.side).is_some_and(|d| d.part_eq);
                json!({"at":e.at,"seq":e.seq,"who":e.who,"change":e.change,"partEq":part_eq})
            })
            .collect(),
    );
}

impl Desk {
    /// The deck display can ask for both the full edit and a split at once.
    /// Share that read, without taking a slot from the live decks or making
    /// the stereo player wait for an original file.
    pub(crate) fn prepare_display_edit(&self, id: Id) {
        let current = {
            let mode = self.mode.lock();
            let Ok(player) = mode.review() else { return };
            if !player.lock().from_master() {
                return;
            }
            Arc::downgrade(player)
        };
        let _reading = self.review_read.lock();
        let history = {
            let Some(player) = current.upgrade() else {
                return;
            };
            let p = player.lock();
            if p.source_clip(id).is_some() || !p.displayed_edits().contains(&Some(id)) {
                return;
            }
            p.history.clone()
        };
        let Ok(entry) = self.lib.lookup(id) else {
            return;
        };
        let Some(clip) = self
            .lib
            .cached(id)
            .filter(|c| !c.data.is_empty())
            .or_else(|| decode_while(&entry, &|| current.strong_count() > 0).ok())
        else {
            return;
        };
        stems::restore_history(&self.root, &history, &HashMap::from([(id, clip.clone())]));
        if let Some(player) = current.upgrade() {
            let displaced = player.lock().show_edit(clip);
            drop(displaced);
        }
    }

    pub(super) fn prepare_review(
        &self,
        root: &Path,
        favorite: Option<u64>,
        listen_first: bool,
    ) -> Result<(Player, bool, bool)> {
        if listen_first && let Ok(p) = Player::listen_first(root, favorite) {
            return Ok((p, false, false));
        }
        let history = Arc::new(History::open(root)?);
        // A transition can be the last instant of a take. Only an explicit
        // bookmark should change where playback starts.
        let focus = favorite.filter(|&at| at < history.info.frames).unwrap_or(0);
        Ok(self.review_player(&history, root, focus))
    }

    fn missing_sources(&self, history: &History) -> bool {
        let ids: HashSet<_> = recorded_ids(history).collect();
        let entries = self.lib.entries.read();
        ids.iter().any(|id| !entries.contains_key(id))
    }

    pub(super) fn review_timeline(&self, key: &str) -> Result<Value> {
        // Retain no strong player reference while reading. A closed or
        // replaced review cancels the file workers, even for the same key.
        let current = {
            let mode = self.mode.lock();
            let Mode::Review(name, p) = &*mode else {
                bail!("Recording closed")
            };
            ensure!(name == key, "The recording changed");
            let guard = p.lock();
            ensure!(
                guard.from_master() && !guard.history.has_timeline(),
                "Timeline already loaded"
            );
            Arc::downgrade(p)
        };
        let history = Arc::new(History::open_timeline(&self.take_dir(key)?, &|| {
            current.strong_count() > 0
        })?);
        let mut result = json!({});
        describe_timeline(&mut result, &history, self.missing_sources(&history));
        let mode = self.mode.lock();
        let p = mode.review()?;
        ensure!(current.ptr_eq(&Arc::downgrade(p)), "The recording changed");
        p.lock().attach_timeline(history)?;
        Ok(result)
    }

    fn review_player(
        &self,
        history: &Arc<History>,
        root: &Path,
        focus: u64,
    ) -> (Player, bool, bool) {
        // A locally recorded master already contains the exact mix, including
        // the live mic and any stem changes. Keep original tracks on demand.
        let master_error = if history.info.wav {
            match Player::recorded(history.clone(), &root.join("master.wav"), focus) {
                Ok(player) => return (player, false, self.missing_sources(history)),
                Err(e) => Some(e),
            }
        } else {
            None
        };
        let clips = self.review_sources(recorded_ids(history));
        let missing_parts = !stems::restore_history(&self.root, history, &clips);
        let mut player = Player::new(history.clone(), clips);
        if focus != 0 {
            player.seek(focus);
        }
        if let Some(e) = master_error
            && !player.complete()
        {
            self.warn(format!("Could not open the recorded master ({e})"));
        }
        (player, missing_parts, false)
    }

    /// Also serves the handful of decks at a retry point. Call from a worker
    /// without holding the mode or player lock. Missing edits stay missing.
    pub(super) fn review_sources(&self, ids: impl IntoIterator<Item = Id>) -> Clips {
        let mut clips = Clips::new();
        let mut needed = Vec::new();
        // The open review may still own far more than the deck cache holds.
        // Pin these references before trying any files, then let go of it.
        let previous = self.mode.lock().review().ok().cloned();
        for id in ids.into_iter().collect::<HashSet<_>>() {
            let Ok(entry) = self.lib.lookup(id) else {
                continue;
            };
            let known = self
                .lib
                .cached(id)
                .or_else(|| previous.as_ref().and_then(|p| p.lock().source_clip(id)));
            if let Some(clip) = known.filter(|c| !c.data.is_empty()) {
                clips.insert(id, clip);
            } else {
                needed.push(entry);
            }
        }
        drop(previous);
        if !needed.is_empty() {
            self.decode_review_sources(needed, &mut clips);
        }
        clips
    }

    fn decode_review_sources(&self, entries: Vec<Entry>, clips: &mut Clips) {
        let spare = || !self.health.strained() && preload::headroom(2048);
        let parallel = entries.len() > 1
            && thread::available_parallelism().is_ok_and(|n| n.get() >= 4)
            && spare();
        let pending = Mutex::new(entries);
        let read = |out: &mut Clips, helper: bool| {
            while !helper || spare() {
                let Some(entry) = pending.lock().pop() else {
                    break;
                };
                // The decoder checks the complete file against the saved ID.
                if let Ok(clip) = decode(&entry) {
                    out.insert(entry.id, clip);
                }
            }
        };
        let mut more = Clips::new();
        thread::scope(|scope| {
            if parallel {
                // The calling worker drains every remaining job if the helper
                // cannot start or has to yield to live audio.
                let _ = thread::Builder::new()
                    .name("replay-decode".into())
                    .spawn_scoped(scope, || {
                        selecta_room::scheduler::background();
                        read(&mut more, true);
                    });
            }
            read(clips, false);
        });
        clips.extend(more);
    }
}
