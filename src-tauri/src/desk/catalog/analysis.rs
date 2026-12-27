//! Analyze only audio already in memory for this deck and revision.
use super::*;

impl Desk {
    pub(in crate::desk) fn analyze_loaded(&self, v: &Value) -> Result<Value> {
        let id: Id = field(v, "id")?;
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
            .lib
            .lookup(id)
            .is_ok_and(|e| e.wants_key())
            .then(|| tonality::estimate(&clip.data, &|| true));
        if self.keep_measured(id, draft.as_ref(), key) {
            self.save_soon();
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
        Ok(shared::analysis(clip, marks, known, draft, inputs))
    }
}
