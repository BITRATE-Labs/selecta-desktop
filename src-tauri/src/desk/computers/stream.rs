//! A track plays while its file arrives. The pages a deck needs come first
//! and the file fills the rest of the line. Once it is whole and checked, the
//! deck goes on with it, and the track is one of this library.
use super::*;
use selecta_engine::PAGE;
use std::collections::VecDeque;

const STEP: u64 = BLOCK as u64;
/// The most bytes of one page.
const PAGE_SIZE: u64 = 8 * PAGE as u64;
/// How long a track may go without a deck, such as during the load itself.
const NOBODY: Duration = Duration::from_secs(2);

/// The file as far as it is here.
pub(super) struct Part {
    file: fs::File,
    path: PathBuf,
    have: u64,
    asked: u64,
    size: u64,
    checked: Instant,
}
impl Part {
    /// Go on where an earlier try stopped. The whole file is checked at the
    /// end, so a damaged start can't survive.
    pub(super) fn open(desk: &Desk, away: &Away) -> Result<Self> {
        let folder = desk.root.join(FOLDER);
        fs::create_dir_all(&folder)?;
        ensure!(
            available_folder(&folder),
            "Invalid folder for copied tracks"
        );
        // Copies someone stopped and never came back to.
        for old in fs::read_dir(&folder)?.flatten() {
            let stale = old.metadata().and_then(|m| m.modified()).is_ok_and(|t| {
                t.elapsed()
                    .is_ok_and(|age| age > Duration::from_secs(7 * 24 * 3600))
            });
            if stale
                && old.path() != away.partial
                && old.file_name().to_string_lossy().starts_with("partial-")
            {
                let _ = fs::remove_file(old.path());
            }
        }
        let mut file = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&away.partial)?;
        let had = file.metadata()?.len();
        let have = match had.cmp(&away.size) {
            std::cmp::Ordering::Less => had - had % STEP,
            std::cmp::Ordering::Equal => had,
            std::cmp::Ordering::Greater => 0,
        };
        file.set_len(have)?;
        file.seek(SeekFrom::Start(have))?;
        let part = Self {
            file,
            path: away.partial.clone(),
            have,
            asked: have,
            size: away.size,
            checked: Instant::now(),
        };
        if have < part.size {
            part.check_space(desk)?;
        }
        Ok(part)
    }
    /// A copy must leave a recording its space, on any drive they share. The
    /// part that arrived goes, so its space comes back at once.
    fn check_space(&self, desk: &Desk) -> Result<()> {
        let free = self.path.parent().and_then(takes::free_bytes);
        #[cfg(test)]
        let free = desk.computers.free.lock().or(free);
        #[cfg(not(test))]
        let _ = desk;
        if !takes::leaves_room(free, self.size - self.have) {
            let _ = fs::remove_file(&self.path);
            bail!(NoSpace);
        }
        Ok(())
    }
    fn next(&self) -> Option<(u64, u64)> {
        let left = self.size - self.asked;
        (left > 0).then_some((self.asked, left.min(STEP)))
    }
    fn write(&mut self, desk: &Desk, bytes: &[u8]) -> Result<()> {
        if self.checked.elapsed() >= SPACE {
            self.check_space(desk)?;
            self.checked = Instant::now();
        }
        self.file.write_all(bytes).map_err(unsaved)?;
        self.have += bytes.len() as u64;
        Ok(())
    }
    /// The original, under its lasting name.
    pub(super) fn check(self, away: &Away, current: &dyn Fn() -> bool) -> Result<Entry> {
        self.file.sync_all().map_err(unsaved)?;
        drop(self.file);
        let found = scan_while(&away.partial, current);
        ensure!(current(), "Stopped");
        if !found.as_ref().is_ok_and(|e| e.id == away.id) {
            fs::remove_file(&away.partial)?;
            bail!("Copy failed. Load it again");
        }
        fs::rename(&away.partial, &away.target)?;
        let mut entry = found?;
        entry.path.clone_from(&away.target);
        Ok(entry)
    }
}

#[derive(PartialEq)]
enum Ask {
    Page(usize),
    Block(u64, u64),
}

impl Ask {
    fn send(&self, link: &mut Link, transfer: &str, part: Option<&mut Part>) -> Result<()> {
        let transfer = transfer.to_owned();
        let request = match *self {
            Ask::Page(page) => Request::Page { transfer, page },
            Ask::Block(offset, _) => Request::Block { transfer, offset },
        };
        link.send(&request, &[])?;
        if let (Ask::Block(_, size), Some(part)) = (self, part) {
            part.asked += size;
        }
        Ok(())
    }
    fn receive(
        self,
        desk: &Desk,
        reply: Reply,
        bytes: &[u8],
        track: Option<&Arriving>,
        part: Option<&mut Part>,
    ) -> Result<()> {
        match (self, reply, track, part) {
            (Ask::Page(page), Reply::Page, Some(track), _) => track.receive_page(page, bytes)?,
            (Ask::Block(at, size), Reply::Block { offset }, _, Some(part))
                if at == offset && bytes.len() as u64 == size =>
            {
                part.write(desk, bytes)?;
            }
            _ => bail!("The other computer sent the wrong part of the track"),
        }
        Ok(())
    }
}
impl Desk {
    /// Bring what `track` lacks and all of `part`, over one link. `step` hears
    /// how much of the file is here, several times a second. False stops.
    pub(super) fn pull(
        &self,
        link: &mut Link,
        transfer: &str,
        track: Option<&Arriving>,
        part: Option<&mut Part>,
        step: &dyn Fn(u64) -> bool,
    ) -> Result<()> {
        Pull::new(track, part).fill(self, link, transfer, step)
    }
}

/// A link may carry pages for the deck, a file for the library, or both.
/// Release both reservations together on completion, cancellation, or reconnect.
struct Pull<'a> {
    track: Option<&'a Arriving>,
    part: Option<&'a mut Part>,
}
impl Drop for Pull<'_> {
    fn drop(&mut self) {
        if let Some(track) = self.track {
            track.coming.store(false, Ordering::Relaxed);
        }
        if let Some(part) = &mut self.part {
            // Retry only the requests whose bytes have not arrived.
            part.asked = part.have;
        }
    }
}
impl<'a> Pull<'a> {
    fn new(track: Option<&'a Arriving>, part: Option<&'a mut Part>) -> Self {
        if let Some(track) = track {
            track.coming.store(true, Ordering::Relaxed);
        }
        Self { track, part }
    }

    fn fill(
        &mut self,
        desk: &Desk,
        link: &mut Link,
        transfer: &str,
        step: &dyn Fn(u64) -> bool,
    ) -> Result<()> {
        let mut asked = VecDeque::new();
        loop {
            let have = self.part.as_ref().map_or(0, |p| p.have);
            let current = || step(have);
            ensure!(current(), "Stopped");
            while let Some(ask) = desk.next_ask(self.track, self.part.as_deref(), &asked) {
                ask.send(link, transfer, self.part.as_deref_mut())?;
                asked.push_back(ask);
            }
            let Some(ask) = asked.pop_front() else {
                let whole = self.part.as_ref().is_none_or(|p| p.have == p.size);
                // A file that differs from the pages can't stand in for them.
                let filled =
                    self.part.is_some() || self.track.is_none_or(|t| t.missing().is_empty());
                if whole && filled {
                    return Ok(());
                }
                std::thread::sleep(Duration::from_millis(5));
                continue;
            };
            let (reply, bytes) = within(GONE, link, &current)?;
            ask.receive(desk, reply, &bytes, self.track, self.part.as_deref_mut())?;
        }
    }
}

impl Desk {
    fn next_ask(
        &self,
        track: Option<&Arriving>,
        part: Option<&Part>,
        asked: &VecDeque<Ask>,
    ) -> Option<Ask> {
        let size = |ask: &Ask| match ask {
            Ask::Page(_) => PAGE_SIZE,
            Ask::Block(_, size) => *size,
        };
        if asked.iter().map(size).sum::<u64>() >= WINDOW as u64 * STEP {
            return None;
        }
        let new = |mut pages: Vec<usize>| {
            pages.retain(|page| !asked.contains(&Ask::Page(*page)));
            pages
        };
        if let Some(page) = track.and_then(|t| new(t.urgent()).first().copied()) {
            return Some(Ask::Page(page));
        }
        // No file goes on while a deck lacks something, on any link.
        if self.lib.starving() {
            return None;
        }
        // The rest of a small file is here sooner than the cues in pages.
        let spare = track.map(|t| new(t.spare())).unwrap_or_default();
        let page = spare.first().map(|page| Ask::Page(*page));
        let ahead = spare.len() as u64 * PAGE_SIZE;
        let block = part.and_then(Part::next);
        if page.is_some() && block.is_none_or(|_| part.is_some_and(|p| p.size - p.asked > ahead)) {
            return page;
        }
        let Some((at, size)) = block else {
            return track
                .filter(|_| part.is_none())
                .and_then(|t| new(t.missing()).first().copied())
                .map(Ask::Page);
        };
        if self.in_a_set() {
            let mut due = self.computers.due.lock();
            let now = Instant::now();
            if due.is_some_and(|at| at > now) {
                return page;
            }
            *due = Some(now + Duration::from_secs_f64(size as f64 / CAREFUL));
        }
        Some(Ask::Block(at, size))
    }

    /// Start to bring a track and return at once. The caller loads it on a
    /// deck, which plays as soon as the first pages are here.
    pub(super) fn stream(
        self: &Arc<Self>,
        id: &str,
        key: &str,
        current: &dyn Fn() -> bool,
    ) -> Result<Id> {
        let started = Instant::now();
        let computer = self.computer(id)?;
        let known = whole(key).or_else(|| self.copies(id).get(key).copied());
        if let Some(track) = known
            .filter(|id| self.lib.arriving(*id).is_some())
            .or_else(|| whole(key).filter(|id| self.complete_track(*id)))
        {
            return Ok(track);
        }
        let watch = self.watch(id);
        let found = self.dial(&computer, current).and_then(|mut open| {
            let details = self.ask_track(&mut open, key, current)?;
            Ok((open, self.place_track(*details, current)?))
        });
        let (mut open, away) = match found {
            Err(e) => return self.earlier_copy(id, key, &e).ok_or(e),
            Ok((_, Asked::Here(track))) => {
                self.keep_track(id, key, track);
                return Ok(track);
            }
            Ok((open, Asked::Away(away))) => (open, *away),
        };
        let asked = started.elapsed();
        let track = away.id;
        let clip = self.open_track(&mut open, track, &away.transfer, current)?;
        crate::logs::line(&format!(
            "computer track: {} kB, found after {} ms, decoded after {} ms",
            away.size / 1000,
            asked.as_millis(),
            started.elapsed().as_millis()
        ));
        let (frames, part) = (clip.frames(), Part::open(self, &away)?);
        let start = away.row.analysis.as_ref().map_or(0., |a| a.marks.cue);
        let Some(arriving) = self.lib.expect(Arriving::new(clip, start as usize)) else {
            return Ok(track);
        };
        let entry = Entry {
            id: track,
            path: away.target.clone(),
            title: String::new(),
            artist: String::new(),
            key: String::new(),
            marks: Marks::default(),
            tagged: false,
            has_grid: false,
            meta: [("TotalTime".into(), (frames as f64 / HZ).to_string())].into(),
        };
        let expected = self
            .expect_track(&away.row, entry, frames)
            .inspect_err(|_| self.lib.arrived(track, None))?;
        // As on the way of any track to a deck.
        if self.lib.lookup(track).is_ok_and(|e| e.takes_grid()) {
            self.lib.measure(&arriving.clip);
        }
        let (desk, key) = (self.clone(), key.to_owned());
        std::thread::Builder::new()
            .name("computer-track".into())
            .spawn(move || {
                let _watch = watch;
                let delivery = Delivery {
                    desk: &desk,
                    computer: &computer,
                    key: &key,
                    track: &arriving,
                    seen: Cell::new(Instant::now()),
                };
                if let Err(e) = delivery.finish(open, away, part) {
                    let held = &|| delivery.held();
                    if held() {
                        desk.warn(format!("{e}"));
                        // Without a file, the deck still plays to the end.
                        let _ = delivery.follow(&mut None, &mut String::new(), None, held);
                    }
                    // All pages arrived, or no more can come. A room may
                    // still be waiting for one of them.
                    arriving.finished();
                    while held() {
                        std::thread::sleep(Duration::from_millis(100));
                    }
                    desk.lib.arrived(track, None);
                    if !desk.complete_file(track) {
                        desk.withdraw_track(expected);
                    }
                }
            })?;
        Ok(track)
    }
    pub(super) fn complete_file(&self, id: Id) -> bool {
        self.lib.lookup(id).is_ok_and(|e| available_file(&e.path))
    }
    fn on_a_deck(&self, id: Id) -> bool {
        // A join can hold the mode for a while. Ask again next time.
        self.mode.try_lock().is_none_or(|mode| {
            mode.session().is_ok_and(|s| {
                let active = s
                    .status
                    .lock()
                    .group
                    .as_ref()
                    .is_none_or(|g| g.ended.is_none());
                active && s.planned().decks.iter().any(|d| d.id == id)
            })
        })
    }
    /// The other computer's decode, still without its audio.
    fn open_track(
        &self,
        open: &mut Open,
        id: Id,
        transfer: &str,
        current: &dyn Fn() -> bool,
    ) -> Result<Clip> {
        let transfer = transfer.to_owned();
        open.link.send(&Request::Open { transfer }, &[])?;
        let (reply, bytes) = self.reply(open, current)?;
        let Reply::Open {
            frames,
            bins,
            loudness,
        } = reply
        else {
            bail!("Update Selecta on both computers")
        };
        let wave = bytes.split_at_checked(bins.saturating_mul(4));
        let (peaks, swings) = wave.context("Incomplete message")?;
        let mut clip = Clip::paged(id, frames, peaks.as_chunks().0.to_vec())?;
        clip.swings = swings.as_chunks().0.to_vec();
        clip.find_loudness(loudness);
        Ok(clip)
    }
}

/// One track that plays while it arrives.
struct Delivery<'a> {
    desk: &'a Arc<Desk>,
    computer: &'a Computer,
    key: &'a str,
    track: &'a Arriving,
    seen: Cell<Instant>,
}
impl Delivery<'_> {
    fn held(&self) -> bool {
        if self.desk.on_a_deck(self.track.clip.id) {
            self.seen.set(Instant::now());
        }
        self.seen.get().elapsed() < NOBODY && self.desk.paired(&self.computer.id)
    }
    fn finish(&self, open: Open, mut away: Away, mut part: Part) -> Result<()> {
        let desk = self.desk;
        let mut open = Some(open);
        let held = &|| self.held();
        self.follow(&mut open, &mut away.transfer, Some(&mut part), held)?;
        // The deck plays on from the pages during the check.
        let (row, transfer) = (away.row.clone(), &mut away.transfer.clone());
        let mut link = open.take();
        let (entry, own) = std::thread::scope(|s| {
            let check = s.spawn(|| -> Result<_> {
                selecta_room::scheduler::background();
                let entry = part.check(&away, &|| true)?;
                let bare = Entry {
                    marks: Marks::default(),
                    ..entry.clone()
                };
                Ok((entry, decode_while(&bare, &|| true)?))
            });
            if let Some(open) = &mut link {
                let waits = &|_| self.held() && !check.is_finished();
                let _ = desk.pull(&mut open.link, transfer, Some(self.track), None, waits);
            }
            check
                .join()
                .map_err(|_| anyhow!("Could not read the copy"))?
        })?;
        let id = desk.import_track(&row, entry, Some(own.frames()))?;
        desk.keep_track(&self.computer.id, self.key, id);
        // Another version of Selecta may decode the file differently.
        if self.track.clip.agrees(&own) {
            self.track.clip.adopt(own.clone())?;
        } else {
            crate::logs::line("a copied track decodes differently here");
            self.follow(&mut open, transfer, None, held)?;
        }
        own.find_loudness(self.track.clip.loudness());
        desk.lib.arrived(id, Some(own));
        Ok(())
    }
    /// `pull` over as many links as it takes.
    fn follow(
        &self,
        open: &mut Option<Open>,
        transfer: &mut String,
        mut part: Option<&mut Part>,
        held: &dyn Fn() -> bool,
    ) -> Result<()> {
        loop {
            if let Some(link) = open {
                let result = self.desk.pull(
                    &mut link.link,
                    transfer,
                    Some(self.track),
                    part.as_deref_mut(),
                    &|_| held(),
                );
                let Err(error) = result else { return Ok(()) };
                // Outstanding replies belong only to this link.
                *open = None;
                if !error.is::<Cut>() {
                    return Err(error);
                }
            }
            *open = Some(self.reconnect(transfer, held)?);
        }
    }
    fn reconnect(&self, transfer: &mut String, held: &dyn Fn() -> bool) -> Result<Open> {
        let desk = self.desk;
        let mut said = false;
        loop {
            if desk.gone(&self.computer.id) && !said {
                said = true;
                self.say_offline();
            }
            while held() && !desk.online(&self.computer.id) {
                std::thread::sleep(Duration::from_millis(50));
            }
            ensure!(held(), "Stopped");
            match self.resume(transfer, held) {
                Err(error) if error.is::<Cut>() => continue,
                result => return result,
            }
        }
    }
    fn resume(&self, transfer: &mut String, held: &dyn Fn() -> bool) -> Result<Open> {
        let desk = self.desk;
        let mut open = desk.dial(self.computer, held)?;
        let details = desk.ask_track(&mut open, self.key, held)?;
        ensure!(
            details.id == self.track.clip.id,
            "The file changed on that computer. Load the track again"
        );
        transfer.clone_from(&details.transfer);
        // A new link decodes it again, which takes longer than a page.
        desk.open_track(&mut open, details.id, transfer, held)?;
        Ok(open)
    }
    /// Early, with the time that is left.
    fn say_offline(&self) {
        let name = &self.computer.name;
        let clip = &self.track.clip;
        let board = {
            let mode = self.desk.mode.lock();
            mode.session().map(|s| s.planned()).unwrap_or_default()
        };
        let ends = board.decks.iter().enumerate().filter_map(|(i, d)| {
            let here = (d.pos as usize / PAGE..).take_while(|p| clip.page(*p).is_some());
            let end = (d.pos as usize / PAGE + here.count()) * PAGE;
            let stops = d.id == clip.id && d.playing && !d.looping() && end < clip.frames();
            let frames = (end as f64 - d.pos).max(0.);
            stops.then(|| (frames / board.speed(i).abs().max(0.01) / HZ, i + 1))
        });
        let first = ends.min_by(|a, b| a.0.total_cmp(&b.0));
        self.desk.warn(match first {
            Some((left, deck)) => {
                let left = left as u64;
                format!(
                    "{name} is offline · Deck {deck} stops in {}:{:02}",
                    left / 60,
                    left % 60
                )
            }
            None => format!("{name} is offline"),
        });
    }
}

#[cfg(test)]
#[test]
fn a_deck_comes_before_the_file_and_little_is_under_way() -> Result<()> {
    let root = tempfile::tempdir()?;
    let folder = root.path();
    let desk = Desk::new(folder.join("a"), folder.to_owned(), "auto-a".into())?;
    let id = Id([3; 32]);
    let away = Away {
        id,
        transfer: String::new(),
        size: 9 * STEP + 5,
        row: Row {
            id: id.to_string(),
            title: String::new(),
            artist: String::new(),
            key: String::new(),
            bpm: None,
            audio: None,
            analysis: None,
        },
        partial: desk.root.join(FOLDER).join("partial-a.wav"),
        target: desk.root.join(FOLDER).join("a.wav"),
    };
    let track = Arriving::new(Clip::paged(id, 400 * PAGE, vec![])?, 0);
    let mut part = Part::open(&desk, &away)?;
    let ask = |mut part: Option<&mut Part>| {
        let mut asked = VecDeque::new();
        while let Some(next) = desk.next_ask(Some(&track), part.as_deref(), &asked) {
            if let (Ask::Block(_, size), Some(part)) = (&next, &mut part) {
                part.asked += size;
            }
            asked.push_back(next);
        }
        asked
    };
    let mut both: VecDeque<_> = (0..5).map(Ask::Page).collect();
    both.extend((0..3).map(|n| Ask::Block(n * STEP, STEP)));
    assert!(ask(Some(&mut part)) == both);
    // A late answer for a different block must not advance the file. A new
    // connection retries the same window, including every unreceived block.
    {
        let mut pull = Pull::new(Some(&track), Some(&mut part));
        assert!(track.coming.load(Ordering::Relaxed));
        let wrong = Ask::Block(0, STEP).receive(
            &desk,
            Reply::Block { offset: STEP },
            &vec![0; STEP as usize],
            pull.track,
            pull.part.as_deref_mut(),
        );
        assert!(wrong.is_err());
    }
    assert!(!track.coming.load(Ordering::Relaxed));
    assert_eq!((part.have, part.asked), (0, 0));
    assert!(ask(Some(&mut part)) == both);
    // Without a file to wait for, every page is wanted.
    assert!(ask(None) == (0..11).map(Ask::Page).collect::<VecDeque<_>>());
    part.asked = part.size - 5;
    assert!(ask(Some(&mut part)).back() == Some(&Ask::Block(9 * STEP, 5)));
    Ok(())
}
