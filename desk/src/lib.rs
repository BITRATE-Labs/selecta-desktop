//! The desk: what a press, a fader or a load does, checked against the decks
//! before it reaches the coordinator. Selecta for Windows (src-tauri) and the
//! browser (web/wasm) share it. Nothing here starts a thread, opens a file or
//! touches a device; the host answers those questions through `Platform`.
pub mod catalog;
pub mod grids;
pub mod input;
pub mod motion;
pub mod preferences;
pub mod session;
pub mod sharing;
use anyhow::{Context, Result, bail, ensure};
use parking_lot::Mutex;
use preferences::Profile;
use selecta_engine::{take::*, *};
use selecta_room::{Library, Session, Status};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};

// The interface looks for the first sentence of these three refusals to offer
// the way out right there (src/stop-rules.ts). The third is in `Mode::session`.
pub const STOP_DECKS: &str = "Stop the decks first";
pub const FINISH_RECORDING: &str = "Finish your recording first. It will be saved in Recordings";
pub enum Mode {
    Active(Session),
    Review(String, Arc<Mutex<Player>>),
}
#[derive(Deserialize)]
pub struct ReviewConsent {
    shared: bool,
    decks: [(Id, u64, u32); DECKS],
}
impl Mode {
    /// The review saves an open recording. Without consent, one the DJ started
    /// only ends when it is the recording to open.
    pub fn check_review(&self, consent: Option<&ReviewConsent>, root: &Path) -> Result<()> {
        let Some(intent) = consent else {
            if let Self::Active(s) = self {
                ensure!(
                    s.live
                        .lock()
                        .recorder
                        .as_ref()
                        .is_none_or(|r| r.automatic || r.root == root),
                    FINISH_RECORDING
                );
            }
            return self.replaceable();
        };
        let session = self.session()?;
        let shared = session.status.lock().role != Actor::Solo;
        let live = session.live.lock();
        ensure!(
            intent.shared == shared
                && intent.decks == live.mix.board.decks.map(|d| (d.id, d.rev, d.starts)),
            "The decks changed. Choose the recording again."
        );
        Ok(())
    }
    pub fn session(&self) -> Result<&Session> {
        if let Self::Active(s) = self {
            Ok(s)
        } else {
            bail!("Go back to the decks first. A review is read-only")
        }
    }
    pub fn review(&self) -> Result<&Arc<Mutex<Player>>> {
        if let Self::Review(_, p) = self {
            Ok(p)
        } else {
            bail!("Open a recording first")
        }
    }
    /// Approval covers the solo decks shown in the prompt, including empty slots.
    /// Recheck after network admission before replacing the live mixer.
    pub fn room_switch(&self, v: &Value) -> Result<()> {
        if v["replaceDecks"].is_null() {
            return self.replaceable();
        }
        let expected: [Option<(Id, u64)>; DECKS] = field(v, "replaceDecks")?;
        let s = self.session()?;
        ensure!(
            s.status.lock().role == Actor::Solo,
            "Leave the current room first"
        );
        let matches =
            |board: &Board| board.decks.map(|d| d.ready().then_some((d.id, d.rev))) == expected;
        ensure!(matches(&s.planned()), "The decks changed. Try again.");
        let live = s.live.lock();
        ensure!(matches(&live.mix.board), "The decks changed. Try again.");
        Ok(())
    }
    /// Whoever replaces the mixer also saves an open recording.
    pub fn replaceable(&self) -> Result<()> {
        if let Self::Active(s) = self {
            let l = s.live.lock();
            ensure!(l.mix.board.decks.iter().all(|d| !d.playing), STOP_DECKS);
        }
        Ok(())
    }
}

pub fn field<T: DeserializeOwned>(v: &Value, name: &str) -> Result<T> {
    serde_json::from_value(
        v.get(name)
            .with_context(|| format!("Missing {name}"))?
            .clone(),
    )
    .map_err(Into::into)
}

// Changes stay local. Update only the touched control, even between two paints.
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Monitor {
    Eq { band: usize, value: f32 },
    Graphic { enabled: bool },
    Equalizer { band: usize, point: EqPoint },
    ResetEq,
    Cue { side: usize },
    Master,
    Sample,
    Blend { value: f32 },
    Level { value: f32 },
}
impl Monitor {
    pub fn apply(&self, h: &mut Phones) -> Result<()> {
        match *self {
            Self::Eq { band, value } => h.eq.set(band, value)?,
            Self::Graphic { enabled } => h.eq.graphic = enabled,
            Self::Equalizer { band, point } => h.eq.set_point(band, point)?,
            Self::ResetEq => h.eq = Tone::default(),
            Self::Cue { side } => {
                let c = h.cue.get_mut(side).context("Unknown headphone channel")?;
                *c = !*c;
            }
            Self::Master => h.master = !h.master,
            Self::Sample => h.sampler = !h.sampler,
            Self::Blend { value } => h.blend = value.clamp(0., 1.),
            Self::Level { value } => h.level = value.clamp(0., 1.),
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Default, Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Bank {
    #[default]
    Jump,
    Hot,
    Loop,
    Fx,
    Fx2,
    Keyboard,
    Key,
    Sampler,
}
impl Bank {
    const MODES: [Self; 8] = [
        Self::Hot,
        Self::Fx,
        Self::Jump,
        Self::Sampler,
        Self::Keyboard,
        Self::Fx2,
        Self::Loop,
        Self::Key,
    ];
    pub fn from_mode(n: u8) -> Result<Self> {
        Self::MODES
            .get(n as usize)
            .copied()
            .context("Unknown pad mode")
    }
    pub fn code(self) -> u8 {
        Self::MODES.iter().position(|v| *v == self).unwrap_or(2) as u8
    }
}
#[derive(Clone, Copy)]
pub struct Repeat {
    pub change: Change,
    pub next: std::time::Instant,
    pub until: std::time::Instant,
}
#[derive(Default, Serialize)]
pub struct Pads {
    pub dual: [bool; 2],
    pub layer_key: [bool; 2],
    #[serde(skip)]
    pub links: [(Id, u64); DECKS],
    #[serde(skip)]
    pub repeats: [Option<Repeat>; DECKS],
    pub banks: [Bank; DECKS],
    pub pages: [u8; DECKS],
    pub flash: [u32; DECKS],
    pub quant: [bool; DECKS],
    pub layer: [bool; DECKS],
    pub shift: [bool; DECKS],
    pub bend_only: [bool; DECKS],
    #[serde(skip)]
    pub time: [Option<bool>; DECKS],
    #[serde(skip)]
    pub classic: bool,
    #[serde(skip)]
    pub beat_blocked: bool,
    #[serde(skip)]
    pub last_color_fx: ColorFx,
    #[serde(skip)]
    pub owners: [u8; DECKS],
}

/// This computer's speaker level, ramped over 5 ms so a change never clicks.
/// The output receives bounded levels.
pub struct Speakers {
    gain: f32,
    target: f32,
    step: f32,
    frames: u32,
    left: u32,
}
impl Speakers {
    pub fn new(rate: u32, gain: f32) -> Self {
        Self {
            gain,
            target: gain,
            step: 0.,
            frames: (rate / 200).max(1),
            left: 0,
        }
    }
    pub fn set(&mut self, gain: f32) {
        if gain != self.target {
            self.target = gain;
            self.left = self.frames;
            self.step = (gain - self.gain) / self.frames as f32;
        }
    }
    pub fn output(&mut self, sample: Stereo) -> Stereo {
        if self.left > 0 {
            self.left -= 1;
            self.gain = if self.left == 0 {
                self.target
            } else {
                self.gain + self.step
            };
        }
        sample.map(|v| (v * self.gain).clamp(-1., 1.))
    }
}
/// Beat jump pad sizes until the DJ changes them, first and second page.
pub const JUMPS: [[i16; 8]; 2] = [
    [-1, 1, -4, 4, -16, 16, -64, 64],
    [-2, 2, -8, 8, -32, 32, -128, 128],
];

/// What the desk asks of the computer it runs on. The defaults describe a
/// host with one stereo output and nothing else: no line inputs, microphone,
/// file checks or private edits.
pub trait Platform {
    /// A deck that only waits for a copy. A newer explicit load may take it.
    fn copying(&self, _side: usize) -> bool {
        false
    }
    /// A file selected from another library is still being checked.
    fn checking(&self, _side: usize) -> bool {
        false
    }
    /// An explicit load replaces a pending check.
    fn settle(&self, _side: usize) {}
    /// This deck plays a switched-on line input instead of a file.
    fn line(&self, _side: usize) -> bool {
        false
    }
    /// The audio output is open and running.
    fn running(&self) -> bool;
    fn mic(&self) -> bool {
        false
    }
    /// Sharing this edit with a room needs consent first.
    fn private(&self, _id: Id) -> bool {
        false
    }
    /// Attach the assigned cut to a sampler pad, or refuse.
    fn sample(&self, s: &Session, m: &mut Change) -> Result<()>;
    /// A loaded edit without a grid: analyse it when the desk is idle.
    fn claim_grid(&self, _id: Id) {}
    /// Play was pressed (an input latency probe can listen for it).
    fn pressed(&self) {}
    /// Beat jump pad sizes, first and second page.
    fn jumps(&self) -> [[i16; 8]; 2];
    /// The change a hot cue pad makes, or None once a new cue is saved.
    fn hot_cue(&self, i: usize, d: &Deck, pad: usize, shift: bool) -> Result<Option<Change>>;
    /// A control change was accepted and queued, from any input.
    fn noted(&self, _m: &Change) {}
}

pub struct Core {
    pub lib: Library,
    pub mode: Mutex<Mode>,
    pub preferences: Profile,
    pub pads: Mutex<Pads>,
    pub screens: Mutex<VecDeque<(u64, Screen)>>,
    pub serial: AtomicU64,
    pub error: Mutex<String>,
    pub demo_ids: Vec<Id>,
    pub practice_ids: Vec<Id>,
}

// A first beat at frame zero is valid. Editing a title, cue or BPM alone
// does not confirm that zero is the first beat.
fn sets_grid(before: Marks, marks: Marks, v: &Value) -> bool {
    before.grid != marks.grid || v.get("gridSet").and_then(Value::as_bool) == Some(true)
}

/// Grid and track details from the editor, applied to a library row.
pub fn edited(e: &mut Entry, marks: Marks, v: &Value) {
    e.has_grid |= sets_grid(e.marks, marks, v);
    e.marks = marks;
    e.tagged = true;
    if let Ok(title) = field::<String>(v, "title") {
        e.title = title;
    }
    if let Ok(artist) = field::<String>(v, "artist") {
        e.artist = artist;
    }
    if let Ok(key) = field::<String>(v, "key") {
        e.key = key;
    }
}

// Older room clients preserve the fader on Select. Check the entire load
// against the current plan before sending a conventional, revision-bound
// fader move. The room clock assigns the actual selection revision later.
fn room_load_mute(
    mut plan: Board,
    role: Actor,
    shared: bool,
    mut select: Change,
) -> Result<Option<Change>> {
    let d = plan.decks[select.side];
    ensure!(
        !d.holding && !d.offered,
        "Release Cue or finish the handoff first"
    );
    if select.rev == 0 {
        select.rev = d
            .rev
            .checked_add(1)
            .context("Selection counter exhausted")?;
    }
    select.mute_on_load = false;
    if shared {
        plan.apply_shared(role, select)?;
    } else {
        plan.apply(role, select)?;
    }
    Ok((d.fader != 0.).then(|| Change::new(select.side, Op::Fader, 0.).on(&d)))
}

impl Core {
    pub fn new(
        lib: Library,
        session: Session,
        preferences: Profile,
        demo_ids: Vec<Id>,
        practice_ids: Vec<Id>,
        error: String,
    ) -> Self {
        Self {
            lib,
            mode: Mutex::new(Mode::Active(session)),
            pads: Mutex::new(preferences.get().pads()),
            preferences,
            screens: Mutex::new(VecDeque::new()),
            serial: AtomicU64::new(1),
            error: Mutex::new(error),
            demo_ids,
            practice_ids,
        }
    }
    /// Switch to a new practice or room session, with fresh pads and screens.
    pub fn enter(&self, mode: &mut Mode, session: Session) {
        session.live.lock().mix.phones.eq = self.preferences.get().monitor;
        self.screens.lock().clear();
        {
            let mut p = self.pads.lock();
            p.owners = [0; DECKS];
            p.dual = [false; 2];
            p.layer_key = [false; 2];
            p.repeats = [None; DECKS];
            p.shift = [false; DECKS];
            p.quant = [false; DECKS];
            p.beat_blocked = false;
            p.last_color_fx = ColorFx::Off;
        }
        *mode = Mode::Active(session);
    }
    pub fn warn(&self, s: String) {
        *self.error.lock() = s;
    }
    /// The desk for one paint. In practice and rooms, also the room status
    /// and the sounding board, for the host's own panels.
    pub fn view(&self) -> (Value, Option<(Status, Board)>) {
        let token = self.serial.fetch_add(1, Ordering::Relaxed);
        let mode = self.mode.lock();
        match &*mode {
            Mode::Active(s) => {
                let (view, record, wait, drop, planned) = {
                    let mut live = s.live.lock();
                    let mix = &mut live.mix;
                    let b = mix.board;
                    let v = Screen {
                        at: mix.frame,
                        sampled: mix.frame,
                        board: b,
                        phones: mix.phones,
                        levels: mix.levels.take(),
                    };
                    let leader = b
                        .clock_deck()
                        .or_else(|| b.decks.iter().position(|d| d.playing))
                        .unwrap_or(0);
                    let wait = b.wait_bars(leader);
                    let drop = std::array::from_fn::<_, DECKS, _>(|i| b.until_drop(i));
                    let plan = mix.forecast().2;
                    let rec = live
                        .recorder
                        .as_ref()
                        .map(|r| (v.at - r.origin, r.replay, r.wav, r.failed, r.backlog()));
                    (v, rec, wait, drop, plan)
                };
                if record.is_some_and(|r| r.1) {
                    let mut q = self.screens.lock();
                    q.push_back((token, view));
                    if q.len() > 32 {
                        q.pop_front();
                    }
                }
                let room = s.status.lock().clone();
                {
                    let mut p = self.pads.lock();
                    for l in 0..2 {
                        if p.dual[l]
                            && [l, l + 2].into_iter().any(|n| {
                                let d = planned.decks[n];
                                (d.id, d.rev) != p.links[n]
                                    || !d.ready()
                                    || (d.owner.is_some_and(|a| a != room.role)
                                        && !room.shared_control())
                            })
                        {
                            p.dual[l] = false;
                            p.repeats[l] = None;
                            p.repeats[l + 2] = None;
                        }
                    }
                }
                let (late, audition, cue_preview) = {
                    let l = s.live.lock();
                    (
                        l.mix.late,
                        l.audition
                            .as_ref()
                            .filter(|a| a.file_ticket().is_none())
                            .and_then(Audition::position),
                        l.audition.as_ref().and_then(Audition::cue_token),
                    )
                };
                let mut result = json!({"token":token,"view":view,"record":record,"wait":wait,"drop":drop,"room":room,"plan":planned,"late":late,"audition":audition,"cue_preview":cue_preview});
                if room.online
                    && room.group.as_ref().is_some_and(|g| {
                        (g.settings.listing.is_some() && g.settings.listed == "Listed")
                            || (g.settings.listing.is_none()
                                && matches!(
                                    g.settings.listed.as_str(),
                                    "Listener code active" | "Starting listener code"
                                ))
                    })
                    && let Some(id) = selecta_room::stage::public_id(&room.invite)
                {
                    result["room"]["public_id"] = json!(id);
                }
                (result, Some((room, view.board)))
            }
            Mode::Review(key, p) => {
                let (cursor, playing, seeks, inspect, version) = {
                    let p = p.lock();
                    let h = &p.history;
                    let inspect = h.inspect(p.cursor);
                    (p.cursor, p.playing, p.seeks, inspect, h.info.version)
                };
                let mut v = inspect.displayed.unwrap_or(Screen {
                    at: 0,
                    sampled: 0,
                    board: inspect.sound,
                    phones: inspect.row.phones,
                    levels: inspect.row.levels,
                });
                // Screens that only showed the decks playing on were left out.
                if version >= 7 {
                    let since = cursor.saturating_sub(v.at).min(SCREEN_FRAMES);
                    v.board.advance(since);
                    v.levels = inspect.row.levels;
                }
                let result = json!({"token":token,"view":v,"review":{"key":key,"cursor":cursor,"playing":playing,"seeks":seeks,"inspect":inspect}});
                (result, None)
            }
        }
    }
    /// Deck preferences for the snapshot. A storage failure becomes the warning.
    pub fn settings(&self, result: &mut Value) {
        result["deck_settings"] = json!(self.preferences.get());
        if let Some(e) = self.preferences.error() {
            self.warn(e);
        }
    }
    pub fn take_warning(&self) -> Value {
        json!(std::mem::take(&mut *self.error.lock()))
    }
    pub fn shown(&self, token: u64, board: Board, phones: Phones) {
        if let Mode::Active(s) = &*self.mode.lock() {
            let mut q = self.screens.lock();
            while q.front().is_some_and(|(i, _)| *i < token) {
                q.pop_front();
            }
            if q.front().is_some_and(|(i, _)| *i == token) {
                let (_, mut view) = q.pop_front().unwrap();
                drop(q);
                let mut live = s.live.lock();
                view.at = live.mix.frame;
                view.board = board;
                view.phones = phones;
                if let Some(r) = &mut live.recorder {
                    r.screen(view)
                }
            }
        }
    }
    pub fn control(&self, host: &dyn Platform, m: Change) -> Result<()> {
        self.control_in(host, m, None)
    }
    // A second double-click can arrive before React paints the first load.
    // Resolve free slots here, with the same lock as local and native picks.
    // Explicit destinations and approved private shares never move.
    pub fn first_free_deck(&self, host: &dyn Platform, s: &Session) -> Result<(usize, u64)> {
        let (role, shared) = {
            let status = s.status.lock();
            (status.role, status.shared_control())
        };
        let (live, plan) = {
            let live = s.live.lock();
            (live.mix.board, live.mix.forecast().2)
        };
        (0..DECKS)
            .find(|&i| {
                let d = plan.decks[i];
                !host.checking(i)
                    && d.id == Id::default()
                    && live.decks[i].id == Id::default()
                    && (shared || d.owner.is_none_or(|owner| owner == role))
                    && !d.playing
                    && !d.holding
                    && !d.jog.moving()
                    && !host.line(i)
            })
            .map(|i| (i, plan.decks[i].rev))
            .context("All decks are occupied")
    }
    pub fn control_in(
        &self,
        host: &dyn Platform,
        mut m: Change,
        approval: Option<(&str, Id)>,
    ) -> Result<()> {
        if m.op == Op::Play {
            host.pressed();
        }
        let mode = self.mode.lock();
        let s = mode.session()?;
        if m.op == Op::Select && m.empty_only && approval.is_none() {
            ensure!(m.side < DECKS, "Unknown deck");
            m.side = self.first_free_deck(host, s)?.0;
        }
        self.submit_control(host, s, m, approval)
    }
    pub fn submit_control(
        &self,
        host: &dyn Platform,
        s: &Session,
        mut m: Change,
        approval: Option<(&str, Id)>,
    ) -> Result<()> {
        m = input::tag(m);
        // Record the grid gesture in the command. Older takes used value zero
        // for hand-timed edges and must keep their original timing on replay.
        if matches!(m.op, Op::LoopIn | Op::LoopOut) {
            m.value = 1.;
        }
        if m.op == Op::Seek {
            m.seek_timeout_ms = Some(self.preferences.get().seek_timeout_ms);
        }
        ensure!(m.side < DECKS, "Unknown deck");
        ensure!(
            m.op != Op::DetailedParts,
            "Change stem quality from the deck"
        );
        if m.op == Op::Unload {
            ensure!(!host.checking(m.side), "Wait for this selection to finish");
            // Permission is for this explicit eject only. Loads, doubles,
            // MIDI and other peers still cannot replace a playing track.
            let current = s.planned().decks[m.side];
            if !self.preferences.get().live_eject && m.replace_before != Some(current.rev) {
                m.value = 0.;
            }
            ensure!(
                !current.playing || m.value == 1.,
                "Pause this deck before ejecting"
            );
        }
        let mut claim_grid = false;
        if m.op == Op::Select {
            // Browser rows can be one library refresh behind. Resolve the
            // exact edit under the mode lock shared with the idle worker.
            // A saved pair or an explicitly supplied grid is authoritative.
            let entry = self.lib.lookup(m.id)?;
            if m.marks.is_none() {
                m.marks = Some(entry.marks);
                claim_grid = !entry.tagged && s.status.lock().role == Actor::Solo;
            }
            let marks = m.marks.unwrap_or(entry.marks);
            m.has_grid = Some(
                marks.grid != 0.
                    || (entry.has_grid
                        && marks.grid == entry.marks.grid
                        && marks.bpm == entry.marks.bpm),
            );
            if let Some(before) = m.smart_before {
                let d = s.planned().decks[m.side];
                ensure!(
                    self.preferences.get().smart_load
                        && d.rev == before
                        && d.ready()
                        && !d.holding
                        && !d.offered
                        && !d.jog.moving()
                        && (!d.playing || d.fader == 0.),
                    "The deck changed. Choose the track again"
                );
            }
            if let Some(before) = m.replace_before {
                let d = s.planned().decks[m.side];
                let status = s.status.lock();
                ensure!(
                    status.online
                        && d.rev == before
                        && d.playing
                        && d.ready()
                        && !d.holding
                        && !d.offered
                        && !d.jog.moving()
                        && !m.empty_only
                        && m.smart_before.is_none()
                        && (d.owner.is_none()
                            || d.owner == Some(status.role)
                            || status.shared_control()),
                    "Deck changed. Choose the track again."
                );
            }
            if m.empty_only
                || m.smart_before.is_some()
                || m.replace_before.is_some()
                || m.mute_on_load
            {
                ensure!(
                    (!host.checking(m.side) || (!m.empty_only && host.copying(m.side)))
                        && !host.line(m.side),
                    "This deck is occupied"
                );
            }
            host.settle(m.side);
            m.load = self.preferences.get().load(m.side);
        }
        if m.op == Op::Sample {
            host.sample(s, &mut m)?;
            // Only an assigned pad can start a new voice. Existing recordings
            // can still render legacy events without a sample descriptor.
            if m.value > 0. && m.cut.is_none() {
                return Ok(());
            }
        }
        // Channel controls persist across a load. A just-painted old track
        // can still own the DOM callback when the new edit is already ready.
        // Attach continuous channel gestures at input time, before issuing a
        // ticket. Never rebind transport, another DJ's channel or a late packet.
        if matches!(
            m.op,
            Op::Fader | Op::Trim | Op::High | Op::Mid | Op::Low | Op::Color
        ) && !m.next_beat
            && m.partner.is_none()
        {
            let current = s.planned().decks[m.side];
            if current.rev > m.rev && current.owner == Some(s.status.lock().role) {
                m = m.on(&current);
            }
        }
        if m.op == Op::Select {
            let status = s.status.lock();
            if let Some((invite, id)) = approval {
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
        if m.side < 4 && m.op.linkable() && self.pads.lock().dual[m.side & 1] {
            let board = s.planned();
            let mut p = self.pads.lock();
            if p.dual[m.side & 1] {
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
                m = m.paired(&board.decks[m.side ^ 2]);
            }
        }
        if matches!(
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
            ensure!(
                !host.checking(m.side) && (m.partner.is_none() || !host.checking(m.partner_side())),
                "Checking the selected file. Press again when it is ready."
            );
            let sounding = s.live.lock().mix.board;
            let current = sounding.decks[m.side];
            if let Some(partner) = m.partner {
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
            }
            ensure!(
                (current.ready()
                    || (m.op == Op::Seek && !current.playing && s.status.lock().group.is_some()))
                    && current.rev == m.rev
                    && current.id == m.id,
                "Edit not ready. Press again once loaded"
            );
            ensure!(host.running(), "Open a working audio output first");
        }
        if m.op.output_setting() {
            let remember = {
                let status = s.status.lock();
                status.role == Actor::Solo
                    || status.group.as_ref().is_some_and(|g| {
                        g.people.iter().any(|p| {
                            p.role == status.role && p.access == selecta_room::stage::Access::Owner
                        })
                    })
            };
            // A guest's settings stay in the room. Keep only the owner's
            // own edits, never a whole board touched by another DJ.
            let mut personal = Board {
                output: self.preferences.get().output,
                ..Default::default()
            };
            personal.apply(Actor::Solo, m)?;
            s.request(m)?;
            if remember {
                self.preferences.output(personal.output);
            }
        } else if matches!(m.op, Op::Sync | Op::Lock | Op::Assign) {
            // Don't remember a stale press or a gesture on somebody else's deck.
            let mut planned = s.planned();
            let status = s.status.lock();
            if status.shared_control() {
                planned.apply_shared(status.role, m)?;
            } else {
                planned.apply(status.role, m)?;
            }
            drop(status);
            s.request(m)?;
            self.preferences.record(m);
        } else {
            // Older room clients understand ordered Pause, Fader and a revision-checked
            // Select. Never change a live channel until file and privacy checks pass.
            if m.op == Op::Select
                && let Some(before) = m.replace_before
                && s.status.lock().role != Actor::Solo
            {
                let d = s.planned().decks[m.side];
                ensure!(
                    d.rev == before && d.playing,
                    "Deck changed. Choose the track again."
                );
                s.request(Change::new(m.side, Op::Pause, 0.).on(&d))?;
                if m.mute_on_load {
                    s.request(Change::new(m.side, Op::Fader, 0.).on(&d))?;
                }
                m.smart_before = m.replace_before.take();
                m.mute_on_load = false;
            } else if m.op == Op::Select && m.mute_on_load {
                let (role, shared) = {
                    let status = s.status.lock();
                    (status.role, status.shared_control())
                };
                if role.shared() {
                    if let Some(mute) = room_load_mute(s.planned(), role, shared, m)? {
                        s.request(mute)?;
                    }
                    m.mute_on_load = false;
                }
            }
            s.request(m)?;
            if claim_grid {
                host.claim_grid(m.id);
            }
        }
        host.noted(&m);
        Ok(())
    }
    pub fn pair(v: &Value) -> Result<[usize; 2]> {
        let pair = if v.get("pair").is_some() {
            field(v, "pair")?
        } else {
            [0, 1]
        };
        ensure!(
            pair[0] != pair[1] && pair.iter().all(|&i| i < DECKS),
            "Select two different decks"
        );
        Ok(pair)
    }
    /// The editor's new grid for a loaded edit, sent to the deck. The caller
    /// saves the row with `edited`.
    pub fn regrid(&self, v: &Value) -> Result<catalog::TrackEdit> {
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
        let status = s.status.lock().clone();
        ensure!(
            status.online
                && (d.owner.is_none() || d.owner == Some(status.role) || status.shared_control()),
            "Take ownership of the deck first"
        );
        let edit = catalog::TrackEdit::parse(v, &d)?;
        let marks = edit.marks;
        ensure!(
            edit.phrases.is_none()
                || (v["rev"].as_u64() == Some(d.rev)
                    && catalog::supplies_phrases(&status, side, id)),
            "Only the track supplier can edit phrase markers"
        );
        if v["cmd"] == "cues" && marks == d.marks {
            return Ok(edit);
        }
        let mut change = Change::new(side, Op::Grid, 0.).on(&d);
        change.marks = Some(marks);
        change.has_grid = Some(d.has_grid == Some(true) || sets_grid(d.marks, marks, v));
        s.request(input::tag(change))?;
        Ok(edit)
    }
    pub fn phones(&self, v: Value) -> Result<()> {
        let monitor: Monitor = serde_json::from_value(v)?;
        let eq = {
            let mode = self.mode.lock();
            let mut live = mode.session()?.live.lock();
            monitor.apply(&mut live.mix.phones)?;
            live.mix.phones.eq
        };
        if matches!(
            monitor,
            Monitor::Eq { .. }
                | Monitor::ResetEq
                | Monitor::Equalizer { .. }
                | Monitor::Graphic { .. }
        ) {
            self.preferences.monitor(eq);
        }
        Ok(())
    }
    /// Quantize and key display choices for the pads.
    pub fn pad_view(&self, v: &Value) -> Result<()> {
        self.mode.lock().session()?;
        let mut p = self.pads.lock();
        if let Some(classic) = v["classic"].as_bool() {
            p.classic = classic
        }
        if let Some(i) = v["side"].as_u64() {
            ensure!(i < DECKS as u64, "Unknown deck");
            p.quant[i as usize] = field(v, "quant")?;
        }
        if v["reset"] == true {
            p.quant = [false; DECKS]
        }
        Ok(())
    }
    pub fn prepared(&self, i: usize) -> Result<Deck> {
        ensure!(i < DECKS, "Select a deck");
        let mode = self.mode.lock();
        let s = mode.session()?;
        let status = s.status.lock().clone();
        let d = s.live.lock().mix.board.decks[i];
        ensure!(
            d.ready() && status.online,
            "Wait for the selected edit to be ready"
        );
        ensure!(
            d.owner.is_none() || d.owner == Some(status.role) || status.shared_control(),
            "Your friend owns this deck"
        );
        let next = s.planned().decks[i];
        ensure!(
            d.id == next.id && d.rev == next.rev,
            "The selected track changed. Press again"
        );
        Ok(d)
    }
    pub fn bank(&self, i: usize, bank: Bank, page: u8) -> Result<()> {
        ensure!(i < DECKS && page < 2, "Unknown pad page");
        self.mode.lock().session()?;
        let mut p = self.pads.lock();
        p.banks[i] = bank;
        p.pages[i] = page;
        self.preferences.bank(i, bank, page);
        Ok(())
    }
    pub fn pad(
        &self,
        host: &dyn Platform,
        i: usize,
        slot: usize,
        expected: Option<(Id, u64, Bank, u8)>,
        down: bool,
        shift: bool,
    ) -> Result<()> {
        ensure!(slot < 8 && i < DECKS, "Unknown pad");
        let (bank, page) = {
            let p = self.pads.lock();
            (p.banks[i], p.pages[i])
        };
        let (bank, page) = if !down && let Some((_, _, bank, page)) = expected {
            (bank, page)
        } else {
            (bank, page)
        };
        if !down && !matches!(bank, Bank::Fx | Bank::Fx2 | Bank::Keyboard) {
            return Ok(());
        }
        let d = if bank == Bank::Sampler {
            self.mode.lock().session()?.planned().decks[i]
        } else {
            self.prepared(i)?
        };
        ensure!(
            expected.is_none_or(|t| t == (d.id, d.rev, bank, page)) && page < 2,
            "Deck or pad mode changed. Press again"
        );
        let pad = slot + page as usize * 8;
        let signed = if down { 1. } else { -1. };
        let action = match bank {
            Bank::Jump => {
                let beats = host.jumps()[page as usize][slot];
                Some(
                    Change::new(i, Op::BeatJump, (if shift { -beats } else { beats }) as f64)
                        .on(&d),
                )
            }
            Bank::Loop => {
                let beats = (1u32 << slot) as f64 * if page == 0 { 1. } else { 1. / 16. };
                let length = beats * beat(d.marks.bpm);
                let active = d.looping() && ((d.loop_out - d.loop_in) - length).abs() < 0.5;
                Some(Change::new(i, Op::Loop, if active || shift { 0. } else { beats / 4. }).on(&d))
            }
            Bank::Hot => host.hot_cue(i, &d, pad, shift)?,
            Bank::Fx | Bank::Fx2 => {
                let index = pad + 1 + if bank == Bank::Fx2 { 16 } else { 0 };
                Some(Change::new(i, Op::PadFx, index as f64 * signed).on(&d))
            }
            Bank::Keyboard => Some(Change::new(i, Op::Keyboard, (pad + 1) as f64 * signed).on(&d)),
            Bank::Key => Some(
                Change::new(i, Op::Transpose, if shift { 0. } else { KEYS[pad] as f64 }).on(&d),
            ),
            Bank::Sampler => Some(
                Change::new(
                    i,
                    Op::Sample,
                    (pad + 1) as f64 * if shift { -1. } else { 1. },
                )
                .on(&d),
            ),
        };
        if let Some(m) = action {
            self.control(host, m)?
        }
        if down {
            let mut pads = self.pads.lock();
            let counter = pads.flash[i] / 16;
            pads.flash[i] = ((counter + 1) % 1000000) * 16 + slot as u32 + 1;
        }
        Ok(())
    }
}

#[test]
fn room_load_mute_checks_ownership_revision_and_transport_before_moving_a_fader() {
    let mut board = Board::default();
    board.decks[1].fader = 1.;
    let owner = Actor::Dj(1);
    let other = Actor::Dj(2);
    let mut select = Change::select(0, Id([42; 32]), Marks::default(), 0);
    select.mute_on_load = true;
    let mute = room_load_mute(board, owner, false, select)
        .unwrap()
        .unwrap();
    assert_eq!(mute.op, Op::Fader);
    board.apply(owner, mute).unwrap();
    select.rev = 1;
    select.mute_on_load = false;
    board.apply(owner, select).unwrap();
    assert_eq!(board.decks[0].fader, 0.);
    assert_eq!(board.decks[1].fader, 1.);
    board
        .apply(
            Actor::System,
            Change::new(0, Op::Ready, 480_000.).on(&board.decks[0]),
        )
        .unwrap();
    board
        .apply(owner, Change::new(0, Op::Fader, 0.75).on(&board.decks[0]))
        .unwrap();
    assert!(board.apply(owner, mute).is_err());
    select.rev = 0;
    select.mute_on_load = true;
    select.smart_before = Some(1);
    assert!(room_load_mute(board, other, false, select).is_err());
    let fader = room_load_mute(board, other, true, select).unwrap().unwrap();
    assert_eq!(fader.rev, 1);
    assert_eq!(fader.id, board.decks[0].id);
    select.smart_before = Some(0);
    assert!(room_load_mute(board, owner, false, select).is_err());
    board
        .apply(owner, Change::new(0, Op::Play, 0.).on(&board.decks[0]))
        .unwrap();
    for smart in [None, Some(1)] {
        select.smart_before = smart;
        assert!(room_load_mute(board, owner, false, select).is_err());
    }
    assert_eq!(board.decks[0].fader, 0.75);
}

#[test]
fn only_a_grid_edit_confirms_a_first_beat_at_zero() {
    let marks = Marks::default();
    let mut tempo = marks;
    tempo.bpm = 109.;
    assert!(!sets_grid(
        marks,
        tempo,
        &serde_json::json!({"title":"Planet Dust"})
    ));
    assert!(sets_grid(
        marks,
        marks,
        &serde_json::json!({"gridSet":true})
    ));
    tempo.grid = 480.;
    assert!(sets_grid(marks, tempo, &Value::Null));
}
