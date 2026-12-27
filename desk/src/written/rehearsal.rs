//! A small journal per desk. Edits, comparisons, repairs, clocks and
//! positions are real. Only the network and the disk are in memory here.
use super::tests::marker;
use super::*;
use Part::*;
use rand::{Rng, SeedableRng, rngs::StdRng, seq::SliceRandom};

#[derive(Default, Clone)]
struct Library {
    items: BTreeMap<String, Change>,
    eras: Vec<Era>,
    heard: [Mark; 3],
}
struct Pc {
    data: Library,
    writer: Writer,
}

impl Pc {
    fn open(data: Library, session: u64) -> Self {
        let latest = data
            .items
            .values()
            .map(|c| c.when.here)
            .max()
            .unwrap_or_default();
        let writer = Writer {
            latest,
            start: format!("{session:016x}"),
        };
        Self { data, writer }
    }
    fn words(&self) -> BTreeSet<String> {
        self.data
            .items
            .values()
            .filter_map(|i| i.now.as_ref())
            .flat_map(|s| s.name.lines().chain(s.note.lines()))
            .map(String::from)
            .collect()
    }
    fn tidy(&mut self) -> Result<()> {
        self.writer
            .tidy("same file", &mut self.data.items, &mut self.data.eras)
    }
    fn send(&self, from: usize, to: &mut Pc, limit: usize) -> Result<usize> {
        let after = self.writer.since(&to.data.heard[from], &self.data.eras);
        let mut pending: Vec<_> = self
            .data
            .items
            .iter()
            .filter(|(_, c)| c.when.here > after)
            .collect();
        pending.sort_by_key(|(_, c)| c.when.here);
        let top = self.writer.mark(&self.data.eras);
        for (key, item) in pending.iter().take(limit).copied() {
            if let Some(result) = to.writer.receive(
                "same file",
                to.data.items.get(key),
                item.clone(),
                &mut to.data.eras,
            )? {
                to.data.items.insert(key.clone(), result);
            }
            to.data.heard[from] = (item.when.here, top.1.clone());
        }
        to.tidy()?;
        if pending.len() <= limit {
            to.data.heard[from] = top;
        }
        Ok(pending.len().min(limit))
    }
}

fn exchange(all: &mut [Pc], (a, b): (usize, usize), limit: usize) -> Result<usize> {
    let (left, right) = all.split_at_mut(b);
    let (x, y) = (&mut left[a], &mut right[0]);
    let sent = x.send(a, y, limit)?;
    Ok(sent + y.send(b, x, limit.saturating_sub(sent))?)
}

#[derive(Default)]
struct History {
    wanted: BTreeSet<String>,
    edits: Vec<(String, Dot)>,
    removed: Vec<(String, When)>,
}

impl History {
    fn write_note(&mut self, s: &mut State, line: String, rng: &mut StdRng) {
        if rng.gen_bool(0.6) {
            for word in s.note.lines() {
                self.wanted.remove(word);
            }
            s.note.clear();
        }
        if !s.note.is_empty() {
            s.note.push('\n');
        }
        s.note.push_str(&line);
        self.wanted.insert(line);
    }

    fn edit(&mut self, pc: &mut Pc, i: usize, n: u64, action: i32, rng: &mut StdRng) -> Result<()> {
        let k = rng.gen_range(0..8u64);
        let key = format!("mine-{k}");
        let time = [1_000_000u64, 12_000_000_000, 7_000_000_000][i] + rng.gen_range(0..100_000);
        let item = pc.data.items.entry(key.clone()).or_default();
        let mut parts = vec![];
        let mut new = false;
        if item.now.is_none() {
            item.now = Some(State {
                at: Some(k * 100),
                ..marker()
            });
            item.when.was = None;
            parts.extend([Place, Name, Look, Note]);
            new = true;
        }
        let s = item.now.as_mut().unwrap();
        let line = format!("line {n}");
        if action < 49 && !new {
            self.wanted.remove(&s.name);
            for word in s.note.lines() {
                self.wanted.remove(word);
            }
            item.when.was = s.at.map(|at| (at, s.end, s.pad));
            item.now = None;
            parts.extend([Place, Name, Look, Note]);
        } else if action < 65 {
            s.at = Some(k * 100 + rng.gen_range(0..90));
            s.pad = if rng.gen_bool(0.4) {
                Some(rng.gen_range(0..3))
            } else {
                None
            };
            parts.push(Place);
        } else if action < 80 {
            self.wanted.remove(&s.name);
            self.wanted.insert(line.clone());
            s.name = line;
            parts.push(Name);
        } else {
            self.write_note(s, line, rng);
            parts.push(Note);
        }
        let dot = pc
            .writer
            .change(&mut item.when, "same file", parts, time, &mut pc.data.eras)?;
        if item.now.is_some() {
            self.edits.push((key, dot));
        } else {
            self.removed.push((key, item.when.clone()));
        }
        pc.tidy()?;

        Ok(())
    }

    fn check(self, pcs: &[Pc], seed: u64) {
        for pc in pcs {
            let kept = pc.words();
            assert!(
                self.wanted.is_subset(&kept),
                "missing {:?}, seed {seed}",
                self.wanted.difference(&kept).collect::<Vec<_>>()
            );
            for (key, item) in &pcs[0].data.items {
                assert_eq!(item.now, pc.data.items[key].now, "{key} seed {seed}");
            }
        }
        for (key, dot) in self.edits {
            if let Some(item) = pcs[0].data.items.get(&key)
                && item.now.is_none()
                && item.when.has_seen(&dot)
            {
                assert!(
                    self.removed
                        .iter()
                        .any(|(k, when)| k == &key && when.has_seen(&dot)),
                    "unseen removal, seed {seed}"
                );
            }
        }
    }
}

fn trial(seed: u64) -> Result<usize> {
    let mut rng = StdRng::seed_from_u64(seed);
    let mut pcs: Vec<_> = (0..3).map(|i| Pc::open(Library::default(), i)).collect();
    let mut saved: [Option<Library>; 3] = Default::default();
    let mut pairs = [(0, 1), (0, 2), (1, 2)];
    let mut history = History::default();
    for n in 1..=60u64 {
        let i = rng.gen_range(0..3);
        let action = rng.gen_range(0..100);
        if action < 25 {
            let cap = if rng.gen_bool(0.4) {
                rng.gen_range(0..4)
            } else {
                usize::MAX
            };
            exchange(&mut pcs, *pairs.choose(&mut rng).unwrap(), cap)?;
            continue;
        }
        if action < 29 {
            saved[i] = Some(pcs[i].data.clone());
            continue;
        }
        if action < 33
            && let Some(old) = &saved[i]
        {
            pcs[i] = Pc::open(old.clone(), 10 + n);
            let kept: BTreeSet<_> = pcs.iter().flat_map(Pc::words).collect();
            history.wanted.retain(|line| kept.contains(line));
            continue;
        }
        history.edit(&mut pcs[i], i, n, action, &mut rng)?;
    }
    let rounds = settle(seed, &mut pcs, &mut pairs, &mut rng)?;
    history.check(&pcs, seed);
    Ok(rounds)
}

fn settle(
    seed: u64,
    pcs: &mut [Pc],
    pairs: &mut [(usize, usize)],
    rng: &mut StdRng,
) -> Result<usize> {
    let mut rounds = 0;
    loop {
        rounds += 1;
        assert!(rounds < 15, "exchange never went quiet, seed {seed}");
        pairs.shuffle(rng);
        let mut sent = 0;
        for &pair in pairs.iter() {
            sent += exchange(pcs, pair, usize::MAX)?;
        }
        if sent == 0 {
            break;
        }
    }
    Ok(rounds)
}

#[test]
fn three_computers_with_months_of_clock_skew_cuts_and_restored_copies() -> Result<()> {
    let runs = if cfg!(debug_assertions) { 120 } else { 6000 };
    let mut worst = 0;
    for i in 0..runs {
        worst = worst.max(trial(i)?);
    }
    println!("{runs} three-computer trials, quiet within {worst} rounds");
    Ok(())
}
