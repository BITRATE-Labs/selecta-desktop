//! Analyze a local file or the audio already in memory for a deck revision.
use super::*;

impl Catalog {
    /// Give both editor entry points and the deck comparison the same
    /// candidates. The original database and analysis files stay read-only.
    fn cue_choices(&self, id: Id, marks: Marks, length: usize, result: &mut Value) {
        let Some(timing) = self
            .linked
            .as_ref()
            .and_then(|l| l.items.get(&id.to_string()))
            .and_then(|item| item.cue_grid.as_ref())
        else {
            return;
        };
        let grid = |bpm: f64, grid: f64| shared::CueGrid {
            bpm,
            grid,
            length: length as u64,
        };
        let draft = &result["analysis"];
        let suggestion = draft["bpm"]
            .as_f64()
            .zip(draft["grid"].as_f64())
            .map(|(bpm, at)| timing.positions(Some(grid(bpm, at))));
        result["linked_cues"] = json!({
            "original": timing.project(None),
            "current": timing.positions(Some(grid(marks.bpm, marks.grid))),
            "suggested": suggestion
        });
    }

    pub(in crate::desk) fn apply_cue_grid(&mut self, id: Id) {
        let target = self.local.get(&id).and_then(|l| l.linked_grid);
        if let Some(item) = self
            .linked
            .as_mut()
            .and_then(|l| l.items.get_mut(&id.to_string()))
            && let Some(timing) = &item.cue_grid
        {
            timing.apply(&mut item.cues, target);
        }
    }
}

impl Desk {
    fn analyze_file(&self, v: &Value, id: Id) -> Result<Value> {
        let inputs = self.data.lock().catalog.phrase_inputs(id);
        let mut result = self.library_analysis(v, inputs)?;
        if v.get("phrase_preview").is_none() {
            let d: Deck = field(&result, "deck")?;
            self.data
                .lock()
                .catalog
                .cue_choices(id, d.marks, d.length, &mut result);
        }
        Ok(result)
    }

    pub(in crate::desk) fn analyze_loaded(&self, v: &Value) -> Result<Value> {
        let id: Id = field(v, "id")?;
        if v["library"] == true {
            return self.analyze_file(v, id);
        }
        let rev: u64 = field(v, "rev")?;
        let side: usize = field(v, "side")?;
        ensure!(side < DECKS, "Choose a deck");
        let (clip, marks) = {
            let mode = self.mode.lock();
            let s = mode.session()?;
            let status = s.status.lock();
            if v.get("phrase_preview").is_none() && !shared::supplies_phrases(&status, side, id) {
                return Ok(Value::Null);
            }
            drop(status);
            let live = s.live.lock();
            let d = live.mix.board.decks[side];
            if d.id != id || d.rev != rev || !d.ready() {
                return Ok(Value::Null);
            }
            (live.mix.clips[side].clone(), d.marks)
        };
        // Never fetch audio or hold the live lock while measuring a track.
        let Some(clip) = clip
            .filter(|c| c.id == id && !c.data.is_empty())
            .or_else(|| self.lib.cached(id).filter(|c| !c.data.is_empty()))
        else {
            return Ok(Value::Null);
        };
        if let Some(request) = v.get("phrase_preview") {
            {
                let mode = self.mode.lock();
                let session = mode.session()?;
                if !shared::supplies_phrases(&session.status.lock(), side, id) {
                    return Ok(Value::Null);
                }
            }
            let inputs = self.data.lock().catalog.phrase_inputs(id);
            return shared::preview_phrases(&clip, request, inputs);
        }

        self.measure_loaded(id, &clip, marks)
    }

    fn measure_loaded(&self, id: Id, clip: &Clip, marks: Marks) -> Result<Value> {
        let draft = self.lib.measure(clip);
        let key = self
            .pending_measurements(id)
            .is_some_and(|(_, [_, need_key])| need_key)
            .then(|| tonality::estimate(&clip.data, &|| true));
        if let Some(found) = clip.loudness() {
            self.keep_loudness(id, Some(found));
        }
        if self.keep_measured(id, draft.as_ref(), key) {
            self.save_named(&self.data.lock(), Named::Tracks(vec![id]));
        }
        // The estimate belongs to the file. Two decks may use different
        // downbeats on that very same edit.
        let (known, inputs) = {
            let data = self.data.lock();
            let local = data.catalog.local.get(&id);
            let linked = data
                .catalog
                .sources()
                .find_map(|l| l.items.get(&id.to_string()));
            (
                on_grid(
                    marks,
                    &self.lib.lookup(id)?,
                    local,
                    linked.is_some_and(|l| !l.tempos.is_empty()),
                ),
                data.catalog.phrase_inputs(id),
            )
        };
        let mut result = shared::analysis(clip, marks, known, draft, inputs);
        self.data
            .lock()
            .catalog
            .cue_choices(id, marks, clip.frames(), &mut result);
        Ok(result)
    }
}
