//! Decide which deck a gesture targets before asking the session to apply it.
//! Snapshot a board before checking its controls. The session takes its own
//! locks when queuing requests, so release the pad and status guards first.
use super::*;
use selecta_room::{DeckPress, Transport};

impl Core {
    pub fn submit_control(
        &self,
        host: &dyn Platform,
        s: &Session,
        m: Change,
        approval: Option<ShareOnce<'_>>,
    ) -> Result<()> {
        let Some(mut m) = self.prepare_input(host, s, m)? else {
            return Ok(());
        };
        // A called memory cue brings the deck's new Cue. It follows the jump.
        let called = matches!(m.op, Op::Seek | Op::CueLoop)
            .then(|| m.marks.take())
            .flatten();
        follow_channel(s, &mut m);
        check_access(host, s, &m, approval)?;
        self.link_layers(host, s, &mut m)?;
        if !check_playback(host, s, &m)? {
            return Ok(());
        }
        let snaps = m.input != InputSource::Unknown && self.pads.lock().quant[m.side];
        let quantize = snaps && (m.op == Op::Play || m.hot_cue) && s.planned().asks_beat(m.side);
        m.next_beat |= m.op == Op::Play && quantize;
        m.solo_fader = self.allow_fader_lift(host, s, &m);
        if self.keep_listener_press(s, m) {
            return Ok(());
        }
        if m.op.output_setting() {
            self.request_output(s, m)?;
        } else if matches!(m.op, Op::Sync | Op::Lock | Op::Assign) {
            self.request_deck_setting(s, m)?;
        } else if m.op == Op::Select {
            request_track(s, &mut m, approval)?;
        } else if starts_deck(s, &m, quantize) {
            // A jump and a start, so that it meets the beat as Play does.
            let jump = Change {
                hot_cue: false,
                ..m
            };
            s.request(jump)?;
            s.request(Change {
                op: Op::Play,
                value: 0.,
                loop_end: None,
                next_beat: quantize,
                ..jump
            })?;
        } else if m.op == Op::Pause && silent(s, &m) {
            // Nothing to stop yet but a start that waits. Every room clock
            // ends that one with Stop, and at once.
            let partner = m.partner.map(|p| (m.partner_side(), p.id, p.rev));
            s.transport(DeckPress {
                action: Transport::Stop { sampler: false },
                decks: std::iter::once((m.side, m.id, m.rev))
                    .chain(partner)
                    .collect(),
                input: m.input,
            })?;
        } else {
            m.keep_beat = m.hot_cue && snaps;
            s.request(m)?;
        }
        if let Some(marks) = called {
            move_cue(s, &m, marks.cue)?;
        }
        let waits = self.remember_start(s, &m);
        host.noted(&m);
        if !matches!(m.op, Op::Play | Op::Pause)
            && let Some(starts) = waits
        {
            host.starts(m.side, starts);
        }
        Ok(())
    }

    /// Remember a start until its deck plays or something else is asked of it.
    /// Returns whether this press asked for one or took one back.
    pub(super) fn remember_start(&self, s: &Session, m: &Change) -> Option<bool> {
        let (until, board) = {
            let mix = &s.live.lock().mix;
            (mix.frame + 2 * u64::from(RATE), mix.forecast().2)
        };
        let partner = m.partner.map(|_| m.partner_side());
        let mut changed = None;
        for i in std::iter::once(m.side).chain(partner) {
            let d = &board.decks[i];
            let starts = m.op == Op::Play || m.hot_cue;
            if starts && !d.playing && can_control(&s.status.lock(), d) {
                self.plays.lock()[i] = (d.id, d.rev, d.starts, until);
                changed = Some(true);
                continue;
            }
            match m.op {
                Op::Pause
                | Op::CueOn
                | Op::ReturnCue
                | Op::Seek
                | Op::Jump
                | Op::BeatJump
                | Op::CueLoop
                | Op::Unload => {
                    let was = std::mem::take(&mut self.plays.lock()[i]);
                    let now = until - 2 * u64::from(RATE);
                    if (was.0, was.1, was.2) == (d.id, d.rev, d.starts) && now < was.3 {
                        changed = Some(false);
                    }
                }
                _ => {}
            }
        }
        changed
    }

    /// Whether this deck still waits for its Play: a second press on the
    /// button takes it back.
    pub fn starting(&self, i: usize, d: &Deck) -> bool {
        let (id, rev, starts, until) = self.plays.lock()[i];
        d.id != Id::default()
            && (d.id, d.rev, d.starts) == (id, rev, starts)
            && self
                .mode
                .lock()
                .session()
                .is_ok_and(|s| s.live.lock().mix.frame < until)
    }

    // Decided here for every way to load or start: mouse, keys, controller,
    // Autoplay and Ask. The engine checks the fader and the other decks.
    pub(super) fn allow_fader_lift(&self, host: &dyn Platform, s: &Session, m: &Change) -> bool {
        let start = matches!(m.op, Op::Select | Op::Play)
            || (m.hot_cue && matches!(m.op, Op::Seek | Op::CueLoop));
        if !start || m.partner.is_some() || m.replace_before.is_some() {
            return false;
        }
        let role = s.status.lock().role;
        let decks = s.planned().decks;
        let owner = decks[m.side].owner;
        // Only the first track opens on load. Any later one, and a load in a
        // room, waits for its own start: by then something else can play.
        let first = role == Actor::Solo
            && !(0..DECKS)
                .any(|i| i != m.side && decks[i].id != Id::default() && decks[i].fader > 0.);
        self.preferences.get().solo_fader
            && (m.op != Op::Select || first)
            && owner.is_none_or(|who| who == role)
            && !host.has_channel_fader(m.side)
            && !(0..DECKS).any(|i| host.line(i))
            && !s.live.lock().mix.phones.cue[m.side]
    }

    fn can_practice_start(&self, host: &dyn Platform, s: &Session, m: &Change) -> bool {
        m.op == Op::Play
            && m.input != InputSource::Midi
            && self.preferences.practice_start()
            && !s.status.lock().with_djs()
            && !(0..DECKS).any(|i| host.line(i))
            && !s.live.lock().mix.phones.cue[m.side]
    }

    fn prepare_input(&self, host: &dyn Platform, s: &Session, m: Change) -> Result<Option<Change>> {
        let mut m = input::tag(m);
        // Record the grid gesture in the command. Older takes used value zero
        // for hand-timed edges and must keep their original timing on replay.
        if matches!(m.op, Op::LoopIn | Op::LoopOut) {
            m.value = 1.;
        }
        // Likewise the way back to the track's own tempo.
        if m.op == Op::ResetPitch || (m.op == Op::TempoLock && m.value != 0.) {
            m.value = TEMPO_RESET;
        }
        ensure!(m.side < DECKS, "Unknown deck");
        if m.play_if_idle && !self.can_practice_start(host, s, &m) {
            return Ok(None);
        }
        ensure!(
            m.op != Op::DetailedParts,
            "Change stem quality from the deck"
        );
        match m.op {
            Op::Wheel => m.jog_breaks_sync = Some(self.preferences.get().jog_breaks_sync),
            Op::Unload => self.prepare_eject(host, s, &mut m)?,
            Op::Select => self.prepare_load(host, s, &mut m)?,
            Op::Sample => {
                host.sample(s, &mut m)?;
                // Only an assigned pad can start a new voice. Existing recordings
                // can still render legacy events without a sample descriptor.
                if m.value > 0. && m.cut.is_none() {
                    return Ok(None);
                }
            }
            _ => {}
        }
        Ok(Some(m))
    }

    fn prepare_eject(&self, host: &dyn Platform, s: &Session, m: &mut Change) -> Result<()> {
        ensure!(!host.checking(m.side), "Wait for this selection to finish");
        // Permission is for this explicit eject only. Loads, doubles,
        // MIDI and other peers still cannot replace a playing track.
        let current = s.planned().decks[m.side];
        let skips = self.preferences.get().live_eject && !s.status.lock().with_djs();
        if !skips && m.replace_before != Some(current.rev) {
            m.value = 0.;
        }
        ensure!(
            !current.playing || m.value == 1.,
            "Pause this deck before ejecting"
        );
        Ok(())
    }

    fn prepare_load(&self, host: &dyn Platform, s: &Session, m: &mut Change) -> Result<()> {
        self.selection_marks(s, m)?;
        if let Some(before) = m.smart_before {
            self.check_smart_load(s, m, before)?;
        }
        if let Some(before) = m.replace_before {
            check_replacement(s, m, before)?;
        }
        if m.empty_only || m.smart_before.is_some() || m.replace_before.is_some() || m.mute_on_load
        {
            ensure!(
                (!host.checking(m.side) || (!m.empty_only && host.copying(m.side)))
                    && !host.line(m.side),
                "This deck is occupied"
            );
        }
        host.settle(m.side);
        m.load = self.preferences.get().load(m.side);
        Ok(())
    }

    fn selection_marks(&self, session: &Session, m: &mut Change) -> Result<()> {
        // Browser rows can be one library refresh behind. Prefer an explicit grid.
        let entry = if let Some(entry) = self.lib.borrowed_entry(m.side, m.id) {
            ensure!(
                session.status.lock().role == Actor::Solo,
                "Friend playback is for solo decks"
            );
            entry
        } else {
            self.lib.lookup(m.id)?
        };
        let marks = m.marks.get_or_insert(entry.marks);
        // A selection made before analysis may still have the default grid.
        if marks.bpm == Marks::default().bpm && marks.grid == 0. && entry.gridded() {
            *marks = Marks {
                cue: marks.cue,
                drop: marks.drop,
                ..entry.marks
            };
        }
        let marks = *marks;
        let same_grid = marks.grid == entry.marks.grid && marks.bpm == entry.marks.bpm;
        m.has_grid = Some(marks.grid != 0. || (entry.has_grid && same_grid));
        m.no_tempo = !entry.has_tempo() && same_grid;
        Ok(())
    }

    fn check_smart_load(&self, s: &Session, m: &Change, before: u64) -> Result<()> {
        let d = s.planned().decks[m.side];
        ensure!(
            self.preferences.get().smart_load
                && d.rev == before
                && can_replace(&d)
                && (!d.playing || d.fader == 0.),
            "The deck changed. Choose the track again"
        );
        Ok(())
    }

    fn link_layers(&self, host: &dyn Platform, s: &Session, m: &mut Change) -> Result<()> {
        if m.side >= 4 || !m.op.linkable() || !self.pads.lock().dual[m.side & 1] {
            return Ok(());
        }
        // Drop the pad guard before taking the live lock, then recheck the link.
        let board = s.planned();
        let mut p = self.pads.lock();
        if !p.dual[m.side & 1] {
            return Ok(());
        }
        if [m.side, m.side ^ 2].iter().any(|&n| {
            let d = board.decks[n];
            (d.id, d.rev) != p.links[n] || !d.ready() || host.line(n)
        }) {
            p.dual[m.side & 1] = false;
            p.repeats[m.side] = None;
            p.repeats[m.side ^ 2] = None;
            bail!(
                "Dual control released. Check both tracks and input switches before trying again"
            );
        }
        *m = m.paired(&board.decks[m.side ^ 2]);
        Ok(())
    }

    fn keep_listener_press(&self, s: &Session, m: Change) -> bool {
        // A knob or fader goes on, and the room refuses it.
        let press = matches!(m.op, Op::Select | Op::Play | Op::CueOn | Op::CopyDeck)
            || (m.op == Op::Sample && m.value > 0.);
        (press || m.op == Op::CueOff) && self.listener_touch(s, m, press)
    }

    fn request_output(&self, s: &Session, m: Change) -> Result<()> {
        let remember = {
            let status = s.status.lock();
            status.role == Actor::Solo
                || status.group.as_ref().is_some_and(|g| {
                    g.people
                        .iter()
                        .any(|p| p.role == status.role && p.access == Access::Owner)
                })
        };
        // A guest's settings stay in the room. Keep only the owner's
        // own edits, never a whole board touched by another DJ.
        let mut personal = Board {
            output: self.preferences.get().output,
            ..Default::default()
        };
        let rest = MasterBus::RESET.map(|(op, value)| Change { op, value, ..m });
        let rest = if m.op == Op::ResetOutput {
            &rest[..]
        } else {
            &[]
        };
        for &m in [m].iter().chain(rest) {
            personal.apply(Actor::Solo, m)?;
            s.request(m)?;
        }
        if remember {
            self.preferences.output(personal.output);
        }
        Ok(())
    }

    fn request_deck_setting(&self, s: &Session, m: Change) -> Result<()> {
        // Don't remember a stale press or a gesture on somebody else's deck.
        let mut planned = s.planned();
        let status = s.status.lock();
        let d = &planned.decks[m.side];
        if !d.ready() && d.id != Id::default() && (d.id, d.rev) == (m.id, m.rev) {
            // It waits for the track.
        } else if status.shared_control() {
            planned.apply_shared(status.role, m)?;
        } else {
            planned.apply(status.role, m)?;
        }
        drop(status);
        s.request(m)?;
        self.preferences.record(m);
        Ok(())
    }
}

/// Cue now returns to the place of this jump. The library keeps the saved one.
/// Always sent: in a room this board can still show the Cue before the last one.
fn move_cue(s: &Session, m: &Change, cue: f64) -> Result<()> {
    let d = s.planned().decks[m.side];
    if !d.ready() || (d.id, d.rev) != (m.id, m.rev) {
        return Ok(());
    }
    s.request(Change {
        input: m.input,
        marks: Some(Marks { cue, ..d.marks }),
        has_grid: Some(d.has_grid != Some(false)),
        no_tempo: d.no_tempo,
        ..Change::new(m.side, Op::Grid, 0.).on(&d)
    })
}

/// A hot cue on a stopped deck, with a beat to meet.
fn starts_deck(s: &Session, m: &Change, quantize: bool) -> bool {
    m.hot_cue && {
        let (now, planned) = boards(s);
        let d = planned.decks[m.side];
        // Alone, a start that waits for its beat is planned already. This one
        // takes its place.
        let waits = d.playing && !now.decks[m.side].playing;
        if waits && s.status.lock().role == Actor::Solo {
            return true;
        }
        // Sync is set, and finds its leader, only when the track is there.
        !d.playing && (quantize || d.follows(m.side) || !d.ready())
    }
}

fn can_replace(d: &Deck) -> bool {
    d.ready() && !d.holding && !d.offered && !d.jog.moving()
}

fn check_replacement(s: &Session, m: &Change, before: u64) -> Result<()> {
    let plan = s.planned();
    plan.check_live_replacement(m, before)?;
    let d = plan.decks[m.side];
    if m.off_master_only {
        let live = s.live.lock();
        let board = &live.mix.board;
        board.check_live_replacement(m, before)?;
    }
    let status = s.status.lock();
    ensure!(
        status.online && can_control(&status, &d),
        "Deck changed. Choose the track again."
    );
    Ok(())
}

// Channel controls persist across a load. A just-painted old track
// can still own the DOM callback when the new edit is already ready.
// Attach continuous channel gestures at input time, before issuing a
// ticket. Never rebind transport, another DJ's channel or a late packet.
fn follow_channel(s: &Session, m: &mut Change) {
    if matches!(
        m.op,
        Op::Fader | Op::Trim | Op::High | Op::Mid | Op::Low | Op::Color
    ) && !m.next_beat
        && m.partner.is_none()
    {
        let current = s.planned().decks[m.side];
        if current.rev > m.rev && current.owner == Some(s.status.lock().role) {
            *m = m.on(&current);
        }
    }
}

fn check_access(
    host: &dyn Platform,
    s: &Session,
    m: &Change,
    approval: Option<ShareOnce<'_>>,
) -> Result<()> {
    if m.op == Op::Select {
        let status = s.status.lock();
        if let Some(ShareOnce { invite, id, .. }) = approval {
            ensure!(
                status.group.is_some() && invite == status.invite && id == m.id,
                "The room or track changed. Choose it again to share."
            );
        } else if status.group.is_some() {
            drop(status);
            ensure!(
                !host.private(m.id),
                "This edit is private. Choose it in the library and confirm before sharing"
            );
        }
    }
    if m.op == Op::BeatTarget && m.value == MIC as f64 {
        ensure!(host.mic(), "Assign a local microphone in Audio first");
    }
    Ok(())
}

/// Whether these decks of this DJ stand still.
fn silent(s: &Session, m: &Change) -> bool {
    let role = s.status.lock().role;
    let (now, planned) = boards(s);
    let partner = m.partner.map(|_| m.partner_side());
    std::iter::once(m.side)
        .chain(partner)
        .all(|i| !now.decks[i].playing && planned.decks[i].owner == Some(role))
}

/// What sounds, and what it will be once every accepted move has happened.
pub(super) fn boards(s: &Session) -> (Board, Board) {
    let mix = &s.live.lock().mix;
    (mix.board, mix.forecast().2)
}

/// Whether there is anything to do.
fn check_playback(host: &dyn Platform, s: &Session, m: &Change) -> Result<bool> {
    if !matches!(
        m.op,
        Op::Play
            | Op::Split
            | Op::CopyDeck
            | Op::CueOn
            | Op::Seek
            | Op::Jump
            | Op::BeatJump
            | Op::CueLoop
            | Op::ReturnCue
            | Op::Keyboard
            | Op::Wheel
            | Op::Scrub
            | Op::ScrubTo
            | Op::Touch
    ) {
        return Ok(true);
    }
    ensure!(
        !host.checking(m.side) && (m.partner.is_none() || !host.checking(m.partner_side())),
        "Checking the selected file. Press again when it is ready."
    );
    let (sounding, planned) = boards(s);
    // A room plans a load a moment before it is here.
    let current = [planned, sounding]
        .map(|b| b.decks[m.side])
        .into_iter()
        .find(|d| (d.id, d.rev) == (m.id, m.rev))
        .unwrap_or_default();
    check_partner(host, &sounding, m)?;
    // No record to hold.
    if !current.ready() && matches!(m.op, Op::Wheel | Op::Scrub | Op::ScrubTo | Op::Touch) {
        return Ok(false);
    }
    // A loading deck keeps the press until its track is there.
    ensure!(
        current.id != Id::default(),
        "Edit not ready. Press again once loaded"
    );
    if !current.ready()
        && let Some(why) = load_error(s, m)
    {
        bail!(why)
    }
    ensure!(host.running(), "Open a working audio output first");
    Ok(true)
}

/// Why this load will never be ready.
fn load_error(s: &Session, m: &Change) -> Option<String> {
    let status = s.status.lock();
    if let Some((id, rev, why)) = &status.loading_error[m.side]
        && (*id, *rev) == (m.id, m.rev)
    {
        return Some(why.clone());
    }
    let load = status.group.as_ref()?.decks[m.side].as_ref()?;
    (load.failed && load.card.id == m.id)
        .then(|| "Track unavailable. Try another copy or reload it.".into())
}

fn check_partner(host: &dyn Platform, sounding: &Board, m: &Change) -> Result<()> {
    let Some(partner) = m.partner else {
        return Ok(());
    };
    let j = m.partner_side();
    let other = sounding.decks[j];
    if m.replaces_partner() {
        for n in [m.side, j] {
            ensure!(
                !host.line(n),
                "Switch deck {} to a computer input first",
                n + 1
            );
        }
    }
    ensure!(
        other.rev == partner.rev
            && other.id == partner.id
            && (other.ready() || m.replaces_partner()),
        "Check the other layer and press again"
    );
    Ok(())
}

fn request_track(s: &Session, m: &mut Change, approval: Option<ShareOnce<'_>>) -> Result<()> {
    prepare_room_load(s, m)?;
    if approval.is_some_and(|share| !share.show_title) {
        s.select_without_title(*m)
    } else {
        s.request(*m)
    }
}

fn prepare_room_load(s: &Session, m: &mut Change) -> Result<()> {
    // The clock checks the route and reserves the file before committing
    // any part of the replacement.
    if m.replace_before.is_some() {
        return Ok(());
    }
    if m.mute_on_load {
        let (role, shared) = {
            let status = s.status.lock();
            (status.role, status.shared_control())
        };
        if role.shared() {
            if let Some(mute) = room_load_mute(s.planned(), role, shared, *m)? {
                s.request(mute)?;
            }
            m.mute_on_load = false;
        }
    }
    Ok(())
}
