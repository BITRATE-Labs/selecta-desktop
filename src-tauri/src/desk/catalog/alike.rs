//! Which library tracks hold the same recording, whatever their names and
//! formats. While nothing plays, each track gets a small fingerprint. The few
//! others it resembles are then compared sample by sample. The answers say
//! what may be linked. Nothing here moves a cue or plays another file.
//! `Alike.jsonl` holds the answers and `Prints.bin` the fingerprints,
//! both on this computer.
use super::*;
use crate::desk::preload::local_file;
use selecta_engine::same::{ENOUGH, Level, Search, Sound, Stretch, Verdict, compare, print_while};
use std::{fs::File, io::Read};

const FILE: &str = "Alike.jsonl";
const PRINTS: &str = "Prints.bin";
/// Longer files are mixes. Two of these fit in the memory `room_for` asks for.
const LONGEST: usize = 15 * 60 * RATE as usize;

/// One track and those it was compared with. None where the other file could
/// not be read, such as on a drive that isn't connected.
#[derive(Clone, Serialize, Deserialize)]
struct Heard {
    id: Id,
    others: Vec<(Id, Option<Verdict>)>,
}
#[derive(Default)]
pub(in crate::desk) struct Alike {
    heard: Mutex<HashMap<Id, Heard>>,
    /// Fingerprints made while the audio was decoded for something else.
    ready: Mutex<Ready>,
}

/// At most 64 fingerprints from the grid worker, under 2 MiB of items even
/// at 15 minutes each. The comparer can always make one from the file later.
const AHEAD: usize = 64;
#[derive(Default)]
struct Ready {
    /// A reserved slot is empty only until the grid worker finishes.
    offered: HashMap<Id, Option<Vec<u32>>>,
    comparing: Option<Id>,
}
impl Ready {
    fn reserve(&mut self, id: Id) -> bool {
        if self.offered.len() >= AHEAD
            || self.comparing == Some(id)
            || self.offered.contains_key(&id)
        {
            return false;
        }
        self.offered.insert(id, None);
        true
    }
    /// Leave an unfinished offer to the grid worker and try again shortly.
    fn begin(&mut self, id: Id) -> bool {
        if matches!(self.offered.get(&id), Some(None)) {
            return false;
        }
        self.comparing = Some(id);
        true
    }
    fn finish(&mut self) {
        if let Some(id) = self.comparing.take() {
            self.offered.remove(&id);
        }
    }
}

/// Another library track and how it relates to the one asked about.
#[derive(Serialize)]
pub(super) struct Match {
    pub id: Id,
    #[serde(flatten)]
    pub verdict: Verdict,
}

impl Alike {
    pub fn open(root: &Path) -> Self {
        let mut heard = HashMap::new();
        if let Ok(file) = File::open(root.join(FILE)) {
            for line in BufReader::new(file).split(b'\n').map_while(Result::ok) {
                // A line cut short by a crash is read again as a new track.
                if let Ok(row) = serde_json::from_slice::<Heard>(&line) {
                    heard.insert(row.id, row);
                }
            }
        }
        Self {
            heard: Mutex::new(heard),
            ..Default::default()
        }
    }
    /// Keep the fingerprint of audio that was just decoded for another reason.
    pub(super) fn offer(&self, id: Id, clip: &Clip, current: &dyn Fn() -> bool) {
        if clip.data.len() > LONGEST || !self.ready.lock().reserve(id) {
            return;
        }
        // Playback and the library worker must never wait for a fingerprint.
        let heard = self.heard.lock().contains_key(&id);
        let made = if heard {
            None
        } else {
            print_while(&clip.data, current).ok()
        };
        let mut ready = self.ready.lock();
        if let Some(print) = made {
            ready.offered.insert(id, Some(print));
        } else {
            ready.offered.remove(&id);
        }
    }
    fn add(&self, root: &Path, row: Heard, items: Option<&[u32]>) -> Result<()> {
        // The answer comes last: with it, the fingerprint is there too.
        if let Some(items) = items {
            let mut bytes = row.id.0.to_vec();
            bytes.extend((items.len() as u32).to_le_bytes());
            bytes.extend(items.iter().flat_map(|v| v.to_le_bytes()));
            append(&root.join(PRINTS), &bytes)?;
        }
        let mut line = serde_json::to_vec(&row)?;
        line.push(b'\n');
        append(&root.join(FILE), &line)?;
        self.heard.lock().insert(row.id, row);
        Ok(())
    }
}
/// All of `bytes`, or the file as it was.
fn append(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)?;
    let size = file.metadata()?.len();
    if let Err(e) = file.write_all(bytes) {
        let _ = file.set_len(size);
        return Err(e.into());
    }
    Ok(())
}
/// Drops a record that a crash cut short.
fn prints(path: &Path, current: &dyn Fn() -> bool) -> Result<HashMap<Id, Vec<u32>>> {
    let mut all = HashMap::new();
    let Ok(file) = File::open(path) else {
        return Ok(all);
    };
    let mut file = BufReader::new(file);
    let mut whole = 0;
    let (mut id, mut count) = ([0; 32], [0; 4]);
    while file.read_exact(&mut id).is_ok() && file.read_exact(&mut count).is_ok() {
        // Cancellation is not a partial record. Leave the file untouched.
        ensure!(current(), "Stopped");
        let size = u64::from(u32::from_le_bytes(count)) * 4;
        let mut raw = vec![];
        if file.by_ref().take(size).read_to_end(&mut raw).is_err() || raw.len() as u64 != size {
            break;
        }
        whole += 36 + size;
        let items = raw.as_chunks().0.iter().map(|b| u32::from_le_bytes(*b));
        all.insert(Id(id), items.collect());
    }
    if let Ok(file) = fs::OpenOptions::new().write(true).open(path)
        && file.metadata().is_ok_and(|m| m.len() > whole)
    {
        let _ = file.set_len(whole);
    }
    Ok(all)
}

impl Desk {
    /// One pass over completed comparisons for All tracks. Do not decode
    /// files, expose fingerprints or group partial matches and other mixes.
    pub(super) fn recording_matches(&self, songs: &[Entry]) -> Vec<[Id; 2]> {
        let index: HashMap<_, _> = songs.iter().map(|e| (e.id, e)).collect();
        let mut pairs = self.sounds.exact_pairs(&index);
        for row in self.alike.heard.lock().values() {
            let Some(a) = index.get(&row.id) else {
                continue;
            };
            for (other, verdict) in &row.others {
                let (Some(b), Some(v)) = (index.get(other), verdict) else {
                    continue;
                };
                if v.level == Level::A
                    || v.level == Level::B && v.clone().heed_names(a, b).level == Level::B
                {
                    pairs.push([row.id, *other]);
                }
            }
        }
        pairs
    }
    /// Every library track that holds this recording (A and B, sure enough to
    /// link without asking) or a version of it (C, only a suggestion). None
    /// while this track hasn't been compared yet.
    pub(super) fn alike(&self, id: Id) -> Option<Vec<Match>> {
        let same = |id: Id| std::iter::once(id).chain(self.same_sound(id));
        let own: Vec<Id> = same(id).collect();
        let mut found: HashMap<Id, Verdict> = HashMap::new();
        {
            let heard = self.alike.heard.lock();
            if !own.iter().any(|id| heard.contains_key(id)) {
                return None;
            }
            // ponytail: reads every row, about a millisecond for 20,000
            // tracks. Index both sides if a list ever asks for each row.
            for row in heard.values() {
                let mine = own.contains(&row.id);
                for (other, verdict) in &row.others {
                    let Some(v) = verdict else { continue };
                    if mine {
                        found.insert(*other, v.clone());
                    } else if own.contains(other) {
                        found.entry(row.id).or_insert_with(|| v.turned());
                    }
                }
            }
        }
        let mut all: HashMap<Id, Verdict> = HashMap::new();
        for (other, verdict) in found {
            for id in same(other) {
                all.insert(id, verdict.clone());
            }
        }
        for id in own {
            // Equal sounds play the same samples from the same start.
            let whole = Stretch {
                from: 0.,
                to: MAX_FRAMES as f64 / HZ,
                offset: 0.,
                rate: 1.,
            };
            all.insert(
                id,
                Verdict {
                    level: Level::A,
                    stretches: vec![whole],
                    differs: vec![],
                },
            );
        }
        all.remove(&id);
        let entries = self.lib.entries.read();
        let own = entries.get(&id)?;
        let mut rows: Vec<Match> = all
            .into_iter()
            .filter_map(|(id, verdict)| {
                let verdict = verdict.heed_names(own, entries.get(&id)?);
                Some(Match { id, verdict })
            })
            .collect();
        rows.sort_by_key(|m| (m.verdict.level as u8, m.id.to_string()));
        Some(rows)
    }
    /// The audio of a track, from this file or one with the same sound.
    fn hear(&self, id: Id, current: &dyn Fn() -> bool) -> Result<Arc<Clip>> {
        if let Some(clip) = self.lib.cached(id).filter(|c| !c.data.is_empty()) {
            ensure!(clip.data.len() <= LONGEST, "Longer than a track");
            return Ok(clip);
        }
        let mut last = anyhow!("This file isn't here");
        for id in std::iter::once(id).chain(self.same_sound(id)) {
            let Ok(entry) = self.lib.lookup(id) else {
                continue;
            };
            if local_file(&entry.path) {
                match decode_bounded_while(&entry, LONGEST, current) {
                    Ok(clip) => return Ok(clip),
                    Err(e) => last = e,
                }
            }
            ensure!(current(), "Stopped");
        }
        Err(last)
    }
}

/// The track being compared now.
struct Work {
    id: Id,
    print: Vec<u32>,
    /// None when nothing resembles it.
    sound: Option<Sound>,
    left: Vec<Id>,
    row: Heard,
}
/// Fingerprints and compares while nothing plays, one file at a time, on the
/// music folders' low-priority thread.
#[derive(Default)]
pub(super) struct Comparer {
    queue: VecDeque<Id>,
    generation: Option<u64>,
    /// Unreadable, or open and tried again. Not again until the next start.
    tried: HashSet<Id>,
    /// Only in memory while there is something to do.
    prints: Option<HashMap<Id, Vec<u32>>>,
    work: Option<Work>,
    matches_changed: bool,
}
impl Comparer {
    fn plan(&mut self, desk: &Desk) {
        if !desk.begin_sound_plan(&mut self.generation) {
            return;
        }
        // Snapshot these in turn. Imports may take the sound index before
        // the library and neither should have to wait for a second lock.
        let (mut done, retry) = {
            let heard = desk.alike.heard.lock();
            let open = heard
                .values()
                .filter(|row| row.others.iter().any(|o| o.1.is_none()));
            (
                heard.keys().copied().collect(),
                open.map(|row| row.id).collect::<HashSet<_>>(),
            )
        };
        desk.sounds.include_copies(&mut done);
        let entries = desk.lib.entries.read();
        let waits = entries
            .keys()
            .filter(|id| !self.tried.contains(id) && (!done.contains(id) || retry.contains(id)));
        self.queue = waits.copied().collect();
    }
    /// Do one step. True when there is more to do right away.
    pub(super) fn turn(&mut self, desk: &Desk) -> bool {
        if !desk.music_idle() {
            // It holds a decoded track.
            self.stop(desk);
            return false;
        }
        let current = beatport::music::polled(|| desk.music_idle());
        if self.work.is_some() {
            if self.step(desk, &current).is_err() {
                self.stop(desk);
            }
            return true;
        }
        self.plan(desk);
        let Some(id) = self.queue.pop_front() else {
            self.prints = None;
            // Refresh a large import once, without rebuilding the plan on
            // every comparison. The next pass skips all completed work.
            if std::mem::take(&mut self.matches_changed) {
                desk.generation.fetch_add(1, Ordering::Relaxed);
            }
            // Renamed files and exact copies may never have needed this work.
            desk.alike.ready.lock().offered.retain(|_, p| p.is_none());
            return false;
        };
        if let Ok(entry) = desk.lib.lookup(id)
            && !desk.sounds.room_for(&entry.path)
        {
            self.queue.push_back(id);
            return false;
        }
        if !desk.alike.ready.lock().begin(id) {
            self.queue.push_back(id);
            return true;
        }
        match self.start(desk, id, &current) {
            Ok(work) => self.work = Some(work),
            Err(_) if current() => {
                desk.alike.ready.lock().finish();
                self.tried.insert(id);
            }
            Err(_) => {
                self.queue.push_front(id);
                self.stop(desk);
                return false;
            }
        }
        true
    }
    fn stop(&mut self, desk: &Desk) {
        if let Some(work) = self.work.take() {
            self.queue.push_front(work.id);
        }
        desk.alike.ready.lock().comparing = None;
        self.prints = None;
    }
    /// Fingerprint one track and find those it resembles.
    fn start(&mut self, desk: &Desk, id: Id, current: &dyn Fn() -> bool) -> Result<Work> {
        if self.prints.is_none() {
            let known = prints(&desk.root.join(PRINTS), current)?;
            // Without its fingerprint, no later track would find this one.
            desk.alike
                .heard
                .lock()
                .retain(|id, _| known.contains_key(id));
            self.generation = None;
            self.prints = Some(known);
        }
        let known = self.prints.as_ref().context("No fingerprints")?;
        let made = || desk.alike.ready.lock().offered.get(&id).cloned().flatten();
        let mut clip = None;
        let print = match known.get(&id).cloned().or_else(made) {
            Some(print) => print,
            None => print_while(&clip.insert(desk.hear(id, current)?).data, current)?,
        };
        let left = Self::candidates(desk, id, &print, known, current)?;
        let sound = if left.is_empty() {
            None
        } else {
            let clip = match clip {
                Some(clip) => clip,
                None => desk.hear(id, current)?,
            };
            Some(Sound::new_while(&clip.data, current)?)
        };
        Ok(Work {
            id,
            print,
            sound,
            left,
            row: Heard { id, others: vec![] },
        })
    }
    /// Scan in memory. On a large library this can take longer than a decode.
    fn candidates(
        desk: &Desk,
        id: Id,
        print: &[u32],
        known: &HashMap<Id, Vec<u32>>,
        current: &dyn Fn() -> bool,
    ) -> Result<Vec<Id>> {
        let own = desk.same_sound(id);
        let search = Search::new(print);
        let mut like: Vec<(usize, Id)> = vec![];
        for (other, theirs) in known.iter() {
            let votes = search.votes_while(theirs, current)?;
            if votes >= ENOUGH
                && *other != id
                && !own.contains(other)
                && desk.lib.entries.read().contains_key(other)
            {
                like.push((votes, *other));
            }
        }
        like.sort_by_key(|l| l.0);
        Ok(like.into_iter().map(|l| l.1).collect())
    }
    /// Compare with one more track, or save when there is none left.
    fn step(&mut self, desk: &Desk, current: &dyn Fn() -> bool) -> Result<()> {
        let work = self.work.as_mut().context("Nothing to compare")?;
        if let (Some(other), Some(sound)) = (work.left.pop(), &work.sound) {
            let verdict = match desk.hear(other, current) {
                Ok(clip) => Some(compare(
                    sound,
                    &Sound::new_while(&clip.data, current)?,
                    current,
                )?),
                Err(e) if !current() => return Err(e),
                Err(_) => None,
            };
            if verdict.as_ref().is_none_or(|v| v.level != Level::D) {
                work.row.others.push((other, verdict));
            }
            return Ok(());
        }
        let work = self.work.take().context("Nothing to save")?;
        if work.row.others.iter().any(|o| o.1.is_none()) {
            self.tried.insert(work.id);
        }
        let known = self.prints.get_or_insert_default();
        let new = !known.contains_key(&work.id);
        let items = new.then_some(work.print.as_slice());
        let matched = work.row.others.iter().any(|(_, v)| {
            v.as_ref()
                .is_some_and(|v| matches!(v.level, Level::A | Level::B))
        });
        let saved = desk.alike.add(&desk.root, work.row, items);
        desk.alike.ready.lock().finish();
        if saved.is_err() {
            // A full disk. Not again until the next start.
            self.tried.insert(work.id);
            return Ok(());
        }
        self.matches_changed |= matched;
        known.insert(work.id, work.print);
        Ok(())
    }
}

#[cfg(test)]
mod tests;
