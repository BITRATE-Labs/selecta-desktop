//! Read a complete recording or the committed prefix of a checkpoint.
use super::*;

impl Checkpoint {
    fn read(root: &Path) -> Result<Self> {
        let path = root.join("take.json");
        if !path.is_file() {
            return Ok(serde_json::from_slice(&fs::read(
                root.join("checkpoint.json"),
            )?)?);
        }
        Ok(Self {
            info: serde_json::from_slice(&fs::read(path)?)?,
            bytes: [u64::MAX; 4],
            phrase_bytes: None,
            voice_bytes: u64::MAX,
            tail: None,
        })
    }
}

impl Inspection {
    // Keep the decks clear until the real control history has arrived.
    // This neutral view is never inserted into the recorded events.
    fn waiting() -> Self {
        let sound = Board::default();
        Self {
            sound,
            displayed: None,
            row: Row::default(),
            last: Event {
                at: 0,
                seq: 0,
                who: Actor::System,
                change: Change::new(0, Op::Resume, 0.),
                board: sound,
            },
        }
    }
}

impl Info {
    fn check_replay(&self) -> Result<()> {
        ensure!(
            self.replay && self.frames > 0 && matches!(self.version, 2..=REPLAY_VERSION),
            "No compatible replay"
        );
        Ok(())
    }
}

impl History {
    pub fn has_timeline(&self) -> bool {
        !self.events.is_empty()
    }

    pub(super) fn header(root: &Path) -> Result<Self> {
        // A recovery checkpoint still needs a full validation of its prefix.
        let info: Info = serde_json::from_slice(&fs::read(root.join("take.json"))?)?;
        info.check_replay()?;
        ensure!(info.wav, "No stereo recording");
        Ok(Self {
            info,
            notes: None,
            previews: HashMap::new(),
            events: Vec::new(),
            rows: Vec::new(),
            screens: Vec::new(),
            entries: Vec::new(),
            pointers: Vec::new(),
            voice: Vec::new(),
        })
    }

    pub fn sample_cuts(&self) -> impl Iterator<Item = SampleCut> + '_ {
        self.events
            .iter()
            .flat_map(|e| e.board.sampler.cuts.iter().flatten().copied())
    }
    pub fn open(root: &Path) -> Result<Self> {
        Self::load(root, None)
    }

    /// Meter data and display snapshots can dwarf the audio in older sets.
    /// A verified stereo master does not need the DSP state or voice logs.
    pub fn open_timeline(root: &Path, keep: &(dyn Fn() -> bool + Sync)) -> Result<Self> {
        Self::load(root, Some(keep))
    }

    fn load(root: &Path, keep: KeepReading<'_>) -> Result<Self> {
        let Checkpoint {
            info,
            bytes: limits,
            phrase_bytes,
            voice_bytes,
            tail,
        } = Checkpoint::read(root)?;
        info.check_replay()?;
        let mut events: Vec<Event> = lines_into(
            &root.join("moves.jsonl"),
            limits[0],
            info.version,
            Vec::push,
            keep,
        )?;
        let ends = info.version < 8;
        for e in &mut events {
            e.board.range_ends_sync = ends;
            e.board.audible_handoff_only = info.version < 9;
        }
        let joined = info.version >= 7;
        let mut rows = levels(root, limits[1], info.version, tail, keep)?;
        let mut screens: Vec<Screen> = lines_into(
            &root.join("display.jsonl"),
            limits[2],
            info.version,
            Vec::push,
            keep,
        )?;
        for s in &mut screens {
            s.board.range_ends_sync = ends;
            s.board.audible_handoff_only = info.version < 9;
        }
        // Past the last checkpoint, or past a silent end that was left out.
        let trimmed = joined || limits[0] != u64::MAX;
        if trimmed {
            events.retain(|event| event.at <= info.frames);
            screens.retain(|screen| screen.at <= info.frames);
            trim_levels(&mut rows, info.frames);
        }
        validate(&events, &rows, &screens, info.frames, joined)?;
        let (pointers, voice) =
            reconstruction(root, &info, limits[3], voice_bytes, trimmed, keep.is_some())?;
        let entries = passages(&rows, &events, &info)?;
        let notes = read_notes(root, &info, phrase_bytes, &events);
        let previews = fs::read(root.join("overviews.json"))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Ok(Self {
            notes,
            previews,
            info,
            events,
            rows,
            screens,
            entries,
            pointers,
            voice,
        })
    }
    pub fn inspect(&self, t: u64) -> Inspection {
        if !self.has_timeline() {
            return Inspection::waiting();
        }
        let t = t.min(self.info.frames - 1);
        let row = self.rows[self.rows.partition_point(|r| r.at <= t) - 1];
        let last = self.events[before(self.info.version, &self.events, &row) - 1];
        let mut sound = last.board;
        sound.advance(row.at.saturating_sub(last.at));
        for i in 0..DECKS {
            sound.decks[i].pos = row.pos[i];
            sound.decks[i].playing = row.play[i];
            if !row.play[i] {
                sound.decks[i].holding = false
            }
        }
        sound.advance(t - row.at);
        let displayed = self
            .screens
            .partition_point(|s| s.at <= t)
            .checked_sub(1)
            .map(|p| self.screens[p]);
        Inspection {
            sound,
            displayed,
            row,
            last,
        }
    }
}

fn levels(
    root: &Path,
    limit: u64,
    version: u32,
    tail: Option<Row>,
    keep: KeepReading<'_>,
) -> Result<Vec<Row>> {
    let mut rows: Vec<Row> = lines_into(
        &root.join("levels.jsonl"),
        limit,
        version,
        // Older versions wrote a row for every block, silent or not.
        if version >= 7 {
            Vec::push
        } else {
            |rows: &mut Vec<Row>, row| {
                if !rows.last_mut().is_some_and(|last| last.absorb(&row)) {
                    rows.push(row)
                }
            }
        },
        keep,
    )?;
    rows.extend(tail);
    Ok(rows)
}

fn trim_levels(rows: &mut Vec<Row>, frames: u64) {
    rows.truncate(rows.partition_point(|r| r.at < frames));
    if let Some(last) = rows.last_mut() {
        last.n = last.n.min((frames - last.at).min(u32::MAX.into()) as u32);
    }
}

fn validate(
    events: &[Event],
    rows: &[Row],
    screens: &[Screen],
    frames: u64,
    joined: bool,
) -> Result<()> {
    ensure!(
        !events.is_empty() && !rows.is_empty() && events[0].at == 0 && rows[0].at == 0,
        "Empty take"
    );
    ensure!(
        events.windows(2).all(|w| w[1].at >= w[0].at
            && (w[1].seq > w[0].seq
                || (joined && w[1].change.op == Op::Resume && w[1].seq == w[0].seq))),
        "Event order"
    );
    ensure!(
        events.iter().all(|e| e.change.side < DECKS
            && e.board.sampler.valid()
            && e.board.output.valid()
            && e.board.tempo_master.is_none_or(|i| i < DECKS)
            && e.change.destination.is_none_or(|i| i < DECKS)
            && e.board.beat_fx.valid()
            && e.board.decks.iter().all(|d| d.leader < DECKS
                && parts::valid(d.parts)
                && d.detail.is_none_or(|s| s.valid(d.length)))
            && e.at <= frames),
        "Invalid event outside the take"
    );
    ensure!(
        screens.windows(2).all(|w| w[1].at >= w[0].at),
        "Screen order"
    );
    Ok(())
}

fn reconstruction(
    root: &Path,
    info: &Info,
    state_bytes: u64,
    voice_bytes: u64,
    trimmed: bool,
    timeline_only: bool,
) -> Result<(Vec<Pointer>, Vec<Spoken>)> {
    if timeline_only {
        return Ok((Vec::new(), Vec::new()));
    }
    let pointers = read_pointers(root, state_bytes, info, trimmed)?;
    validate_pointers(&pointers, info.frames)?;
    Ok((pointers, read_voice(root, voice_bytes, info.version)?))
}

fn read_pointers(root: &Path, limit: u64, info: &Info, trimmed: bool) -> Result<Vec<Pointer>> {
    let pointer_file = root.join("readers.jsonl");
    if !pointer_file.is_file() {
        return Ok(vec![]);
    }
    let mut pointers: Vec<Pointer> = lines(&pointer_file, limit, info.version)?;
    if trimmed {
        pointers.retain(|p| p.at() <= info.frames);
    }
    Ok(pointers)
}

fn read_voice(root: &Path, limit: u64, version: u32) -> Result<Vec<Spoken>> {
    let path = root.join("voice.jsonl");
    if !path.is_file() {
        return Ok(vec![]);
    }
    let voice: Vec<Spoken> = lines(&path, limit, version)?;
    ensure!(voice.is_sorted_by_key(|s| s.at), "Voice order");
    Ok(voice)
}

fn validate_pointers(pointers: &[Pointer], frames: u64) -> Result<()> {
    let mut previous = 0;
    for (i, p) in pointers.iter().enumerate() {
        ensure!(
            (previous..=frames).contains(&p.at()),
            "Invalid timing address"
        );
        p.validate(i)?;
        previous = p.at();
    }
    Ok(())
}

fn passages(rows: &[Row], events: &[Event], info: &Info) -> Result<Vec<Passage>> {
    let mut entries = vec![];
    let mut prev: [Option<Passage>; DECKS] = std::array::from_fn(|_| None);
    let mut pos = 0;
    for row in rows {
        ensure!(
            row.at == pos && row.n > 0,
            "Gap in captured levels at {pos}"
        );
        let e = before(info.version, events, row)
            .checked_sub(1)
            .map(|i| &events[i])
            .filter(|e| e.seq == row.seq)
            .context("Missing event")?;
        for (i, last) in prev.iter_mut().enumerate() {
            let id = e.board.decks[i].id;
            let audible = row.levels.channels()[i] > 0. && e.board.master > 0.;
            if last.as_ref().is_some_and(|p| p.id != id || !audible) {
                entries.push(last.take().unwrap())
            }
            if audible {
                let p = last.get_or_insert(Passage {
                    side: i,
                    id,
                    start: row.at,
                    end: row.at,
                    bars: 0.,
                });
                p.extend(&e.board, row.n);
            }
        }
        pos += row.n as u64;
    }
    ensure!(pos == info.frames, "Incomplete levels");
    entries.extend(prev.into_iter().flatten());
    entries.sort_by_key(|p| p.start);
    Ok(entries)
}

fn read_notes(
    root: &Path,
    info: &Info,
    phrase_bytes: Option<u64>,
    events: &[Event],
) -> Option<RoomNotes> {
    let mut notes = fs::read(root.join("room.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<RoomNotes>(&bytes).ok());
    if let Some(bytes) = phrase_bytes {
        // A crash during close can leave a newer room.json. Only expose
        // the journal prefix committed alongside the rest of this replay.
        let mut phrases: Vec<PhraseSnapshot> = if bytes > 0 {
            lines(&root.join("phrases.jsonl"), bytes, info.version).unwrap_or_default()
        } else {
            Vec::new()
        };
        phrases.retain(|p| p.at <= info.frames && p.side < DECKS);
        if !phrases.is_empty() || notes.is_some() {
            notes.get_or_insert_default().phrases = phrases;
        }
    }
    if let Some(notes) = &mut notes {
        notes.align_phrases(events);
    }
    notes
}
