//! A track from the owner's other computer that plays while it arrives. The
//! room clock orders pages when sharing. Offline, the local decks order
//! them and use the same pause before a gap.
use super::*;
use crate::Coordinator;
use selecta_engine::predict;

/// Half a minute ahead of a playing deck, longer than it takes to notice that
/// the other computer is gone.
const AHEAD: usize = 120;

/// One track on its way.
pub struct Arriving {
    pub clip: Arc<Clip>,
    /// A link brings it now.
    pub coming: AtomicBool,
    /// The link has finished or stopped for good. A temporary disconnect
    /// leaves the requests open for the next link.
    done: AtomicBool,
    hints: Mutex<predict::Hints>,
    /// Pages for the next seconds and for what may come after, in order.
    wanted: Mutex<[Vec<usize>; 2]>,
}
impl Arriving {
    fn queue_deck(&self, d: &Deck, to: Option<&Deck>, [urgent, spare]: &mut [Vec<usize>; 2]) {
        let n = self.clip.frames();
        let focus = if d.ready() { d.pos } else { d.marks.cue } as usize;
        let back = d.jog.reverse;
        if d.sounding() {
            urgent.extend(media::near(n, focus, 5, back));
        }
        for d in to.into_iter().chain([d]) {
            let start = if d.ready() { d.pos } else { focus as f64 };
            for at in [Some(start), d.looping().then_some(d.loop_in)]
                .into_iter()
                .flatten()
            {
                urgent.extend(media::near(n, at as usize, media::LEAD, false));
            }
        }
        urgent.extend(media::near(n, focus, 16, back));
        let hints = *self.hints.lock();
        for mark in predict::landmarks(d.marks, n, hints) {
            spare.extend(media::near(n, mark, media::LEAD, false));
        }
        spare.extend(media::around(n, focus, 0, AHEAD));
    }
    /// `at` is where the deck will start.
    pub fn new(clip: Clip, at: usize) -> Self {
        let first = around(&clip, at);
        Self {
            clip: Arc::new(clip),
            coming: AtomicBool::new(false),
            done: AtomicBool::new(false),
            hints: Default::default(),
            wanted: Mutex::new([first.collect(), vec![]]),
        }
    }
    pub fn missing(&self) -> Vec<usize> {
        self.lacking((0..self.clip.frames().div_ceil(PAGE)).collect())
    }
    fn lacking(&self, mut pages: Vec<usize>) -> Vec<usize> {
        pages.retain(|i| self.clip.page(*i).is_none());
        pages
    }
    /// A deck stops or can't start without these.
    pub fn urgent(&self) -> Vec<usize> {
        self.lacking(self.wanted.lock()[0].clone())
    }
    /// Cues, the drop and the next half minute.
    pub fn spare(&self) -> Vec<usize> {
        self.lacking(self.wanted.lock()[1].clone())
    }
    pub fn hint(&self, positions: &[usize]) {
        *self.hints.lock() = std::array::from_fn(|i| positions.get(i).copied());
    }
    pub(super) fn room_wants(&self, pages: &[usize]) {
        let mut wanted = self.wanted.lock();
        wanted[0].clear();
        wanted[0].extend_from_slice(pages);
        wanted[1].clear();
    }
    pub fn finished(&self) {
        self.done.store(true, Ordering::Release);
    }
    pub(super) fn done(&self) -> bool {
        self.done.load(Ordering::Acquire)
    }
    /// Keep one `page` of the other computer.
    pub fn receive_page(&self, expected: usize, bytes: &[u8]) -> Result<()> {
        let spec = Spec {
            key: 0,
            id: self.clip.id,
            frames: self.clip.frames(),
            peaks: vec![],
            audio: None,
            grid: None,
            match_gain: None,
        };
        let page = media::valid(bytes, &spec)?;
        ensure!(page == expected, "The other computer sent the wrong page");
        self.clip.publish(page, media::unpack(bytes)?)
    }
}
/// One page as `receive_page` takes it.
pub fn page(clip: &Clip, i: usize) -> Result<Vec<u8>> {
    let samples = clip.page(i).context("Position outside the track")?;
    Ok(media::pack(0, i, samples).to_vec())
}
fn around(clip: &Clip, at: usize) -> std::ops::Range<usize> {
    media::around(clip.frames(), at, media::LOOKBACK, media::LEAD)
}
fn here(clip: &Clip, at: usize) -> bool {
    around(clip, at).all(|i| clip.page(i).is_some())
}

/// The decks of this computer at one moment, for one or more moves.
pub(crate) struct Seat<'a> {
    pub desk: &'a mut Coordinator,
    pub mix: &'a mut Mixer,
    pub at: u64,
    pub board: Board,
    /// What happened, with the board before it.
    pub done: Vec<(Event, Board)>,
}
impl Waiting for Seat<'_> {
    fn waits(&self) -> &Vec<Wait> {
        &self.desk.waits
    }
    fn waits_mut(&mut self) -> &mut Vec<Wait> {
        &mut self.desk.waits
    }
    fn now(&self) -> u64 {
        self.at
    }
    fn board(&self) -> &Board {
        &self.board
    }
    fn try_on(&self, mut board: Board, who: Actor, m: Change) -> Result<Board> {
        board.apply(who, m)?;
        Ok(board)
    }
    fn happen(&mut self, who: Actor, m: Change) -> Result<()> {
        let board = self.try_on(self.board, who, m)?;
        let (_, seq, _, mut clips) = self.mix.forecast();
        let side = m.side;
        if matches!(m.op, Op::Select | Op::Unload) {
            clips[side] = None;
        }
        if m.op == Op::Ready {
            clips[side] = self.desk.local[side].clone();
        }
        if m.replaces_partner() {
            clips[m.partner_side()] = clips[side].clone();
        }
        let event = Event {
            at: self.at,
            seq: seq + 1,
            who,
            change: m,
            board,
        };
        self.mix.queue(Prepared { event, clips })?;
        self.replace(m, &board);
        self.done.push((event, self.board));
        self.board = board;
        Ok(())
    }
    fn coming(&self, side: usize) -> Option<usize> {
        self.desk.coming(side).map(|clip| clip.frames())
    }
    fn lacking(&mut self, side: usize, at: usize) -> Result<bool> {
        Ok(self.desk.coming(side).is_some_and(|clip| !here(clip, at)))
    }
}

impl Coordinator {
    pub(crate) fn coming(&self, side: usize) -> Option<&Arc<Clip>> {
        self.local[side].as_ref().filter(|c| c.arriving())
    }
    /// What the room's clock does for its decks, for tracks that arrive here.
    pub(crate) fn stream(&mut self) -> Result<()> {
        let arriving = self.local.iter().flatten().any(|c| c.arriving());
        if !arriving && !self.streaming && self.waits.is_empty() {
            return Ok(());
        }
        self.streaming = arriving;
        // As sounding now, not as planned.
        let board = self.live.lock().mix.board;
        for (i, d) in board.decks.iter().enumerate() {
            let clip = self.local[i]
                .clone()
                .filter(|c| c.id == d.id && d.sounding());
            let mut next = clip.iter().flat_map(|clip| {
                media::next(clip.frames(), d.pos as usize, board.speed(i))
                    .filter(move |page| clip.page(*page).is_none())
            });
            if next.next().is_some() {
                self.commit(self.role, Change::new(i, Op::Pause, 0.).on(d), None)?;
                self.notice(media::paused(i));
            }
        }
        let (starts, board, now) = self.seated(None, None, false, |seat| {
            let starts: [usize; DECKS] = std::array::from_fn(|i| seat.focus(i));
            (starts, seat.board, seat.at)
        })?;
        for (i, at) in starts.into_iter().enumerate() {
            let d = &board.decks[i];
            let clip = self.local[i].as_ref().filter(|c| c.id == d.id);
            if !d.ready() && clip.is_some_and(|clip| here(clip, at)) {
                self.ready(i)?;
            }
        }
        for (_, e) in self.seated(None, None, false, |seat| seat.land())? {
            self.notice(e.to_string());
        }
        self.want(now);
        Ok(())
    }
    /// Tell the links what the decks need, and the window what is here.
    fn want(&self, now: u64) {
        if !self.streaming {
            self.status.lock().arriving.clear();
            return;
        }
        let board = self.planned();
        let mut wanted = HashMap::<Id, [Vec<usize>; 2]>::new();
        let mut shown = Vec::with_capacity(DECKS);
        for (i, d) in board.decks.iter().enumerate() {
            let Some(track) = self.lib.arriving(d.id) else {
                shown.push(None);
                continue;
            };
            let wait = self.waits.iter().find_map(|w| Some((w, w.on(i)?)));
            track.queue_deck(
                d,
                wait.map(|(_, target)| target),
                wanted.entry(d.id).or_default(),
            );
            shown.push(Some(self.loading(d, &track.clip, wait, now)));
        }
        for (id, mut pages) in wanted {
            let mut seen = HashSet::new();
            for list in &mut pages {
                list.retain(|page| seen.insert(*page));
            }
            if let Some(track) = self.lib.arriving(id) {
                *track.wanted.lock() = pages;
            }
        }
        self.status.lock().arriving = shown;
    }
    fn loading(&self, d: &Deck, clip: &Clip, wait: Option<(&Wait, &Deck)>, now: u64) -> Loading {
        let (prepared, ranges) = media::coverage(clip.frames(), |i| clip.page(i).is_some());
        let live = wait.is_some_and(|(w, _)| now < w.until);
        let focus = if d.ready() { d.pos } else { d.marks.cue } as usize;
        let around = ranges.iter().find(|r| (r[0]..r[1]).contains(&focus));
        Loading {
            card: self
                .lib
                .lookup(d.id)
                .map(Card::from_entry)
                .unwrap_or_default(),
            source: self.role,
            cue_source: Some(self.role),
            focus,
            pending_seek: wait.map(|(w, to)| PendingPosition {
                who: w.who,
                at: to.pos,
                automatic: live,
                ready: here(clip, to.pos as usize),
            }),
            waiting: !d.ready() || live && !d.playing,
            prepared,
            pages: clip.frames().div_ceil(PAGE),
            available: around.copied().unwrap_or_default(),
            available_ranges: ranges,
            ..Default::default()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Faults, Session, take::Live};

    const LENGTH: usize = 200 * PAGE + 777;
    const ID: Id = Id([5; 32]);
    fn noise() -> Clip {
        let mut n = 9u32;
        let mut next = || {
            n = n.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (n >> 8) as f32 / (1 << 24) as f32 - 0.5
        };
        let samples = (0..LENGTH).map(|_| [next(), next()]).collect();
        Clip::new(ID, samples)
    }
    /// A desk without threads. Each step mixes 10 ms.
    struct Desk {
        session: Session,
        lib: Library,
        heard: Vec<u32>,
    }
    impl Desk {
        fn new(prepare: impl FnOnce(&Library)) -> Self {
            let lib = Library::default();
            let entry = Entry {
                id: ID,
                path: "on its way.wav".into(),
                title: "Tide".into(),
                artist: String::new(),
                key: String::new(),
                marks: Marks::default(),
                tagged: true,
                has_grid: false,
                meta: Default::default(),
            };
            lib.entries.write().insert(ID, entry);
            prepare(&lib);
            let session = Session::polled(lib.clone(), Live::default(), Faults::default());
            session
                .request(Change::select(0, ID, Marks::default(), 0))
                .unwrap();
            Self {
                session,
                lib,
                heard: vec![],
            }
        }
        fn with_first_pages(whole: &Clip) -> (Self, Arc<Arriving>) {
            let mut track = None;
            let desk = Self::new(|lib| {
                let clip = Clip::paged(ID, LENGTH, whole.peaks.clone()).unwrap();
                track = lib.expect(Arriving::new(clip, 0));
            });
            let track = track.unwrap();
            give(&track, whole, &(0..12).collect::<Vec<_>>());
            (desk, track)
        }
        fn step(&mut self, n: usize) {
            let mut out = [Output::default(); 480];
            for _ in 0..n {
                self.session.pump();
                self.session.live.lock().render(&mut out);
                let sound = out.iter().flat_map(|o| o.master);
                self.heard.extend(sound.map(f32::to_bits));
            }
            self.session.pump();
        }
        fn act(&mut self, op: Op, value: f64) {
            self.session
                .request(self.session.change(0, op, value))
                .unwrap();
            self.step(1);
        }
        fn deck(&self) -> Deck {
            self.session.planned().decks[0]
        }
        fn waits(&self) -> Option<PendingPosition> {
            let shown = self.session.status.lock().arriving.clone();
            shown.first()?.as_ref()?.pending_seek
        }
    }
    fn give(track: &Arriving, from: &Clip, pages: &[usize]) {
        for i in pages {
            track.receive_page(*i, &page(from, *i).unwrap()).unwrap();
        }
    }

    #[test]
    fn a_deck_plays_what_is_here_and_its_moves_wait_for_the_rest() {
        let whole = Arc::new(noise());
        let mut track = None;
        let mut desk = Desk::new(|lib| {
            let clip = Clip::paged(ID, LENGTH, whole.peaks.clone()).unwrap();
            track = lib.expect(Arriving::new(clip, 0));
            let again = Clip::paged(ID, LENGTH, vec![]).unwrap();
            assert!(lib.expect(Arriving::new(again, 0)).is_none());
        });
        let track = track.unwrap();
        // The pages around its start make it ready.
        assert_eq!(track.urgent(), [0, 1, 2, 3, 4]);
        desk.step(1);
        assert!(!desk.deck().ready());
        give(&track, &whole, &[4, 3, 2, 1, 0]);
        desk.step(1);
        assert_eq!(desk.deck().length, LENGTH);
        assert!(!desk.lib.starving(), "Nothing brings it");
        track.coming.store(true, Ordering::Relaxed);
        assert!(desk.lib.starving(), "It would stop soon");
        desk.act(Op::Play, 0.);
        assert!(desk.deck().playing);
        // What is ahead comes before the cues.
        assert_eq!(track.urgent()[..3], [5, 6, 7]);

        // The music goes on until the jump has its audio.
        desk.act(Op::Seek, 100.5 * PAGE as f64);
        desk.step(10);
        assert!(desk.deck().playing && desk.deck().pos < 2. * PAGE as f64);
        let waits = desk.waits().unwrap();
        assert!(waits.automatic && !waits.ready);
        assert_eq!(track.urgent()[0], 5);
        let pages: Vec<_> = (98..105).collect();
        assert!(pages.iter().all(|p| track.urgent().contains(p)));
        give(&track, &whole, &pages);
        desk.step(1);
        assert!(desk.deck().pos >= 100.5 * PAGE as f64);
        assert!(desk.waits().is_none());

        // Too late, it stays where it is until another press.
        // Enough of the current passage to keep playing past the deadline.
        give(&track, &whole, &(105..113).collect::<Vec<_>>());
        let late = desk.session.change(0, Op::Seek, 60. * PAGE as f64);
        desk.session.request(late).unwrap();
        desk.step(199);
        assert!(desk.waits().unwrap().automatic && desk.deck().playing);
        desk.step(2);
        give(&track, &whole, &(58..65).collect::<Vec<_>>());
        desk.step(2);
        assert!(desk.deck().pos > 100. * PAGE as f64);
        assert!(!desk.waits().unwrap().automatic && desk.waits().unwrap().ready);

        // It stops before a gap, not in it.
        desk.step(200);
        assert!(!desk.deck().playing && desk.deck().pos < 113. * PAGE as f64);
        let clip = desk.session.live.lock().mix.clips[0].clone().unwrap();
        assert_eq!(clip.misses(), 0);
        assert!(desk.session.status.lock().message.contains("paused"));

        // A stopped deck goes there when it can, and Play starts it there.
        desk.act(Op::Seek, 150. * PAGE as f64);
        assert!(desk.deck().pos < 113. * PAGE as f64);
        assert_eq!(desk.waits().unwrap().at, 150. * PAGE as f64);
        desk.act(Op::Play, 0.);
        desk.step(100);
        assert!(!desk.deck().playing && desk.waits().unwrap().automatic);
        give(&track, &whole, &(148..155).collect::<Vec<_>>());
        desk.step(1);
        assert!(desk.deck().playing && desk.deck().pos == 150. * PAGE as f64 + 480.);
        // Another move takes the place of one that waits.
        desk.act(Op::Seek, 20. * PAGE as f64);
        desk.act(Op::Pause, 0.);
        give(&track, &whole, &(18..25).collect::<Vec<_>>());
        desk.step(3);
        assert!(!desk.deck().playing && desk.deck().pos > 149. * PAGE as f64);
        assert_eq!(clip.misses(), 0);
    }

    #[test]
    fn a_jump_that_waited_lands_where_it_would_be_by_then() {
        let whole = Arc::new(noise());
        let mut here = Desk::new(|lib| lib.remember(whole.clone()));
        let (mut there, track) = Desk::with_first_pages(&whole);
        for desk in [&mut here, &mut there] {
            desk.step(2);
            desk.act(Op::Pitch, 3.);
            desk.act(Op::Play, 0.);
            desk.act(Op::BeatJump, 32.);
            desk.act(Op::BeatJump, 32.);
            desk.step(57);
        }
        assert!(there.deck().pos < 12. * PAGE as f64);
        let missing = track.missing();
        give(&track, &whole, &missing);
        for desk in [&mut here, &mut there] {
            desk.step(3);
        }
        let (a, b) = (here.deck(), there.deck());
        assert!(a.pos > 128. * PAGE as f64 && (a.pos - b.pos).abs() < 0.001);
    }

    #[test]
    fn hot_pad_at_frame_zero_waits_for_the_matching_phase_in_practice() {
        let mut desk = Desk::new(|lib| lib.remember(Arc::new(noise())));
        desk.step(2);
        let mut copy = Change::select(1, ID, Marks::default(), 0);
        copy.load.sync = true;
        desk.session.request(copy).unwrap();
        desk.step(3);
        desk.act(Op::Play, 0.);
        desk.session
            .request(desk.session.change(1, Op::Play, 0.))
            .unwrap();
        desk.step(62);
        let board = desk.session.planned();
        assert!(board.decks[1].follows(1));
        let mut pad = desk.session.change(1, Op::Seek, 0.);
        pad.hot_cue = true;
        let wait = board.hot_cue_delay(&pad).unwrap();
        assert!(wait > 0);
        desk.session.request(pad).unwrap();
        desk.step(1);
        let future = desk.session.planned().decks;
        assert_eq!(future[1].pos, 0.);
        assert!(future[1].follows(1) && future[1].playing);
        assert_eq!(future[0].pos, board.decks[0].pos + wait as f64);
        desk.step(100);
        let decks = desk.session.planned().decks;
        assert_eq!(decks[0].starts, 1);
        assert_eq!(decks[1].starts, 1);
        assert!(decks[1].follows(1));
        assert_eq!(
            (decks[0].pos - decks[1].pos).rem_euclid(2. * PAGE as f64),
            0.
        );
    }

    #[test]
    fn a_start_that_waits_for_its_beat_can_be_taken_back() {
        let whole = Arc::new(noise());
        let mut desk = Desk::new(|lib| lib.remember(whole.clone()));
        desk.step(2);
        let mut copy = Change::select(1, ID, Marks::default(), 0);
        copy.load.sync = true;
        copy.has_grid = Some(true);
        desk.session.request(copy).unwrap();
        desk.step(2);
        desk.act(Op::Play, 0.);
        desk.step(20);
        let play = desk.session.change(1, Op::Play, 0.);
        desk.session.request(play).unwrap();
        desk.step(1);
        let sounding = |desk: &Desk| desk.session.live.lock().mix.board.decks;
        assert!(desk.session.planned().decks[1].playing && !sounding(&desk)[1].playing);
        let d = desk.session.planned().decks[1];
        let press = DeckPress {
            action: Transport::Stop { sampler: false },
            decks: vec![(1, d.id, d.rev)],
            input: InputSource::Mouse,
        };
        desk.session.transport(press).unwrap();
        desk.step(1);
        assert!(!desk.session.planned().decks[1].playing, "at once");
        let before = sounding(&desk)[0].pos;
        desk.step(100);
        let decks = sounding(&desk);
        assert_eq!((decks[1].starts, decks[1].pos), (0, 0.));
        assert_eq!(decks[0].pos - before, 48000., "the other deck plays on");
        // And a later press starts it as usual.
        let play = desk.session.change(1, Op::Play, 0.);
        desk.session.request(play).unwrap();
        desk.step(100);
        let decks = sounding(&desk);
        assert!(decks[1].playing && decks[1].starts == 1 && decks[1].follows(1));
    }

    #[test]
    fn a_snapped_start_that_waited_is_on_the_beat() {
        let whole = Arc::new(noise());
        let (mut desk, track) = Desk::with_first_pages(&whole);
        desk.step(1);
        let copy = Change::select(1, ID, Marks::default(), 0);
        desk.session.request(copy).unwrap();
        desk.step(2);
        desk.act(Op::Play, 0.);
        desk.step(7);
        // Deck 2 starts at a place that is not here, on the next beat.
        let far = 100. * PAGE as f64;
        let mut m = desk.session.change(1, Op::Seek, far);
        desk.session.request(m).unwrap();
        desk.step(1);
        m = desk.session.change(1, Op::Play, 0.);
        m.next_beat = true;
        desk.session.request(m).unwrap();
        desk.step(80);
        let decks = desk.session.planned().decks;
        assert!(decks[0].playing && !decks[1].playing);
        let missing = track.missing();
        give(&track, &whole, &missing);
        desk.step(3);
        let decks = desk.session.planned().decks;
        let beat = 2. * PAGE as f64;
        assert!(decks[1].playing && decks[1].pos > far);
        let apart = (decks[1].pos - far - decks[0].pos).rem_euclid(beat);
        assert!(
            apart.min(beat - apart) < 0.001,
            "{apart} frames off the beat"
        );
    }

    #[test]
    fn the_finished_copy_takes_over_without_a_change_in_the_sound() {
        let whole = Arc::new(noise());
        let mut here = Desk::new(|lib| lib.remember(whole.clone()));
        let (mut there, track) = Desk::with_first_pages(&whole);
        for desk in [&mut here, &mut there] {
            desk.step(2);
            desk.act(Op::Play, 0.);
            desk.act(Op::Pitch, 3.);
            desk.step(150);
        }
        let mut other = noise();
        other.data[5 * PAGE][0] = 0.25;
        assert!(!track.clip.agrees(&other) && track.clip.agrees(&whole));
        track.clip.adopt(whole.clone()).unwrap();
        there.lib.arrived(ID, Some(whole.clone()));
        for desk in [&mut here, &mut there] {
            desk.step(300);
            desk.act(Op::Seek, 170. * PAGE as f64);
            desk.step(50);
        }
        assert!(there.session.status.lock().arriving.is_empty());
        assert!(here.heard.iter().any(|x| *x != 0) && here.heard == there.heard);
        assert_eq!(track.clip.misses(), 0);
    }
}
