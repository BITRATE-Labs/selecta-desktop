//! Resolve file and live deck edits against the revision the user reviewed.
use super::*;

fn checked_edit(s: &Session, side: usize, d: &Deck, v: &Value) -> Result<catalog::TrackEdit> {
    let status = s.status.lock().clone();
    ensure!(
        status.online && can_control(&status, d),
        "Take ownership of the deck first"
    );
    let edit = catalog::TrackEdit::parse(v, d)?;
    ensure!(
        edit.phrases.is_none()
            || (v["rev"].as_u64() == Some(d.rev) && catalog::supplies_phrases(&status, side, d.id)),
        "Only the track supplier can edit phrase markers"
    );
    Ok(edit)
}

fn undisturbed(d: &Deck) -> bool {
    !d.playing && !d.holding && !d.offered && !d.jog.touch && d.jog.frames == 0 && !d.looping()
}

impl Core {
    /// A file editor borrows the deck's time and bounds model without a
    /// transport, side or room owner. Never dispatch its changes to a deck.
    pub fn library_editor(&self, v: &Value) -> Result<(Deck, Arc<Clip>)> {
        self.mode.lock().session()?;
        ensure!(
            v.get("side").is_none() && v.get("rev").is_none_or(|r| r == 0),
            "Choose a file or a deck"
        );
        let id = field(v, "id")?;
        let clip = self.lib.load(id)?;
        let entry = self.lib.lookup(id)?;
        ensure!(
            clip.id == id && !clip.data.is_empty() && clip.frames() == clip.data.len(),
            "Wait for the complete track"
        );
        let d = Deck {
            id,
            rev: 0,
            length: clip.frames(),
            marks: entry.marks,
            pos: entry.marks.cue,
            has_grid: Some(entry.gridded()),
            no_tempo: !entry.has_tempo(),
            ..Deck::default()
        };
        Ok((d, clip))
    }

    pub fn library_analysis(&self, v: &Value, inputs: catalog::PhraseInputs) -> Result<Value> {
        let (d, clip) = self.library_editor(v)?;
        if let Some(request) = v.get("phrase_preview") {
            return catalog::preview_phrases(&clip, request, inputs);
        }
        let mut result = catalog::analysis(
            &clip,
            d.marks,
            d.has_grid == Some(true),
            self.lib.measure(&clip),
            inputs,
        );
        result["deck"] = json!(d);
        Ok(result)
    }
    fn check_auto_grid(&self, s: &Session, side: usize, d: &Deck, v: &Value) -> Result<()> {
        let from: Marks = field(v, "from")?;
        let cue = from.cue;
        ensure!(
            v["rev"] == d.rev
                && Marks { cue, ..d.marks } == from
                && self.lib.lookup(d.id)?.marks == from
                && undisturbed(d)
                && catalog::supplies_phrases(&s.status.lock(), side, d.id),
            "The deck changed while checking the grid"
        );
        Ok(())
    }

    fn file_edit(&self, v: &Value) -> Result<catalog::TrackEdit> {
        let (d, _) = self.library_editor(v)?;
        ensure!(
            field::<Marks>(v, "from")? == d.marks,
            "The grid changed. Reopen this track"
        );
        catalog::TrackEdit::parse(v, &d)
    }

    /// Only a live edit sends a grid to the deck. The caller saves the row.
    pub fn regrid(&self, v: &Value) -> Result<catalog::TrackEdit> {
        if v["library"] == true {
            return self.file_edit(v);
        }
        let id: Id = field(v, "id")?;
        let side: usize = field(v, "side")?;
        let mode = self.mode.lock();
        let s = mode.session()?;
        ensure!(side < DECKS, "Invalid side");
        let d = s.planned().decks[side];
        ensure!(
            d.id == id && d.ready() && v.get("rev").is_none_or(|r| r.as_u64() == Some(d.rev)),
            "Load this edit first"
        );
        if v["automatic"] == true {
            self.check_auto_grid(s, side, &d, v)?;
        }
        let edit = checked_edit(s, side, &d, v)?;
        let mut marks = edit.marks;
        // The edit is for the track. A memory cue called on this deck stays
        // its Cue, unless the DJ sets another one.
        if v["cueSet"] != true
            && self
                .lib
                .loadable(id)
                .is_ok_and(|e| e.marks.cue != d.marks.cue)
        {
            marks.cue = d.marks.cue;
        }
        if v["cmd"] == "cues" && marks == d.marks {
            return Ok(edit);
        }
        let change = input::tag(grid_change(s, side, &d, marks, v)?);
        s.request(change)?;
        if d.has_grid == Some(false) && change.has_grid == Some(true) {
            self.restore_sync(s, change)?;
        }
        Ok(edit)
    }

    /// Without a grid a deck loads with its Sync off, and so do the decks that
    /// would follow it. They still name themselves as their leader. Once
    /// `grid` has come, those not started yet are as their DJ left them.
    fn restore_sync(&self, s: &Session, grid: Change) -> Result<()> {
        let status = s.status.lock().clone();
        let mut board = s.planned();
        let apply = |board: &mut Board, m| {
            if status.shared_control() {
                board.apply_shared(status.role, m)
            } else {
                board.apply(status.role, m)
            }
        };
        apply(&mut board, grid)?;
        let settings = self.preferences.get();
        for i in 0..DECKS {
            let d = board.decks[i];
            let sync = Change::new(i, Op::Sync, 1.).on(&d);
            if settings.load(i).sync
                && (i == grid.side || board.tempo_master == Some(grid.side))
                && d.ready()
                && !d.sync
                && d.leader == i
                && !d.tempo_lock
                && !d.playing
                && d.starts == 0
                && d.owner == Some(status.role)
                && apply(&mut board, sync).is_ok()
            {
                s.request(sync)?;
            }
        }
        Ok(())
    }
}

fn grid_change(s: &Session, side: usize, d: &Deck, marks: Marks, v: &Value) -> Result<Change> {
    let mut change = Change::new(side, Op::Grid, 0.).on(d);
    change.automatic_grid = v["automatic"] == true;
    change.start_at_zero = change.automatic_grid
        && v["firstAtZero"] == true
        && !s.planned().decks.iter().any(|deck| deck.playing);
    change.marks = Some(marks);
    let grid = sets_grid(d.marks, marks, v);
    change.has_grid = Some(if v["restoreGrid"] == true {
        field(v, "sourceHasGrid")?
    } else {
        d.has_grid == Some(true) || grid
    });
    change.no_tempo = d.no_tempo && !grid && !sets_tempo(d.marks, marks, v);
    Ok(change)
}
