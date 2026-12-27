use super::*;
use rand::{Rng, SeedableRng, rngs::StdRng, seq::SliceRandom};
use selecta_desk::{
    lists::{Row, arrange},
    written::Part,
};

mod edits;
mod history;
use history::History;

#[derive(Clone, Default)]
struct Image {
    lists: Vec<List>,
    locked: BTreeSet<String>,
    shelf: BTreeMap<String, Shelf>,
    heard: HashMap<String, Mark>,
    eras: Vec<Era>,
    replaced: HashMap<Id, Id>,
}
impl Image {
    fn save(c: &Catalog) -> Self {
        Self {
            lists: c.playlists.clone(),
            locked: c.private_lists.clone(),
            shelf: c.shelf.clone(),
            heard: c.heard.clone(),
            eras: c.eras.clone(),
            replaced: c.replaced.clone(),
        }
    }

    fn open(&self, c: &mut Catalog) {
        c.playlists.clone_from(&self.lists);
        c.private_lists.clone_from(&self.locked);
        c.shelf.clone_from(&self.shelf);
        c.heard.clone_from(&self.heard);
        c.eras.clone_from(&self.eras);
        c.replaced.clone_from(&self.replaced);
        c.start_writer();
    }
}

#[derive(Default)]
struct Computer {
    db: Catalog,
    disk: Image,
    backup: Option<Image>,
    skew: i64,
}

fn take(c: &mut Catalog, key: &str, other: &Shelf, source: &Catalog) -> Result<()> {
    if c.shelf.get(key).is_some_and(|s| s.same_content(other)) {
        return Ok(());
    }
    let mut changes = Changes {
        writer: &mut c.writer,
        eras: &mut c.eras,
    };
    let mut item = if let Some(local) = c.shelf.get(key) {
        changes.join(key, local, other)?
    } else {
        let mut item = other.clone();
        changes.writer.stamp(&mut item.when, 0, changes.eras)?;
        item
    };
    if !item.folder && key != TREE {
        apply_playlist(c, key, &mut item, source);
    }
    c.shelf.insert(key.into(), item);
    Ok(())
}

fn apply_playlist(c: &mut Catalog, key: &str, item: &mut Shelf, source: &Catalog) {
    let old = c
        .playlists
        .iter()
        .position(|l| l.key == key)
        .map(|i| c.playlists.remove(i));
    c.private_lists.remove(key);
    if !item.gone {
        let known = old
            .iter()
            .chain(source.playlists.iter().filter(|l| l.key == key))
            .flat_map(|l| l.rows.iter().zip(&l.ids));
        let mut tracks = HashMap::new();
        for (k, id) in known {
            tracks.entry(k).or_insert(id);
        }
        let mut l = List {
            key: key.into(),
            name: item.name.clone(),
            group: item.group.clone(),
            ..Default::default()
        };
        for row in &item.rows {
            let raw = Id::try_from(tracks[&row.key].clone()).unwrap();
            l.ids.push(sounds::current(&c.replaced, raw).to_string());
            l.rows.push(row.key.clone());
        }
        if item.private {
            c.private_lists.insert(key.into());
        }
        item.bind(&l);
        c.playlists.push(l);
    }
}

fn tidy(c: &mut Catalog, trace: &mut History) -> Result<()> {
    let mut changes = Changes {
        writer: &mut c.writer,
        eras: &mut c.eras,
    };
    c.playlists.sort_by(|a, b| a.key.cmp(&b.key));
    let mut seen = HashMap::new();
    for l in &c.playlists {
        let Some(&first) = seen.get(&(&l.name, &l.rows)) else {
            seen.insert((&l.name, &l.rows), &l.key);
            continue;
        };
        let other = c.shelf.remove(&l.key).unwrap();
        let kept = c.shelf.get_mut(first).unwrap();
        let lock = kept.private || other.private;
        changes.combine(first, kept, &other)?;
        assert_eq!(kept.private, lock);
        if lock {
            c.private_lists.insert(first.clone());
        }
        c.private_lists.remove(&l.key);
        trace.twins.insert(l.key.clone(), first.clone());
        c.shelf
            .insert(l.key.clone(), changes.remove(&l.key, &other, 0)?);
    }
    c.playlists.retain(|l| !c.shelf[&l.key].gone);
    let tree = c.shelf.entry(TREE.into()).or_default();
    let visible: Vec<_> = c.playlists.iter().map(|l| l.key.as_str()).collect();
    let mut order: Vec<_> = arrange(&tree.keys().collect::<Vec<_>>(), &visible)
        .into_iter()
        .filter(|k| visible.contains(k))
        .map(|k| Row {
            key: k.into(),
            ..Default::default()
        })
        .collect();
    if order != tree.rows {
        std::mem::swap(&mut tree.rows, &mut order);
        changes.writer.stamp(&mut tree.when, 0, changes.eras)?;
    }
    c.playlists
        .sort_by_key(|l| tree.keys().position(|k| k == l.key).unwrap());
    Ok(())
}

fn pull(
    pcs: &mut [Computer],
    from: usize,
    to: usize,
    limit: usize,
    trace: &mut History,
) -> Result<usize> {
    let [a, b] = pcs.get_disjoint_mut([from, to]).unwrap();
    let (src, dest) = (&a.db, &mut b.db);
    let id = from.to_string();
    let start = src
        .writer
        .since(dest.heard.get(&id).unwrap_or(&Mark::default()), &src.eras);
    let mut page: Vec<_> = src
        .shelf
        .iter()
        .filter(|(_, l)| l.when.here > start)
        .collect();
    page.sort_by_key(|(_, l)| l.when.here);
    let mut mark = src.writer.mark(&src.eras);
    let n = page.len();
    for (key, l) in page.into_iter().take(limit) {
        take(dest, key, l, src)?;
        mark.0 = l.when.here;
    }
    if n <= limit {
        mark = src.writer.mark(&src.eras);
    }
    if limit > 0 {
        dest.heard.insert(id, mark);
    }
    tidy(dest, trace)?;
    Ok(n)
}

struct Simulation {
    rng: StdRng,
    trace: History,
    pcs: [Computer; 3],
}

impl Simulation {
    fn new(seed: u64, first: usize) -> Result<Self> {
        let mut rng = StdRng::seed_from_u64(seed);
        let mut trace = History::default();
        let mut pcs: [Computer; 3] = std::array::from_fn(|_| Computer::default());
        let id = |t: u8| Id([t; 32]).to_string();
        for (i, pc) in pcs.iter_mut().enumerate() {
            pc.skew = *[0, 0, 3600, -3600, 10_000_000, -10_000_000]
                .choose(&mut rng)
                .unwrap();
            let c = &mut pc.db;
            for (j, range) in [(0, 0..6), (1, 4..9)] {
                let key = format!("l{j}{}", if first == 2 { 0 } else { i });
                let mut ids: Vec<_> = range.map(id).collect();
                if first != 0 && rng.gen_bool(0.6) {
                    ids.remove(rng.gen_range(0..ids.len()));
                }
                if first != 2 && rng.gen_bool(0.3) {
                    c.private_lists.insert(key.clone());
                }
                c.playlists.push(List {
                    key,
                    name: format!("List {j}"),
                    ids,
                    ..Default::default()
                });
            }
            c.settle_at(1)?;
            trace.edited(&Image::default(), c);
            pc.disk = Image::save(c);
        }

        Ok(Self { rng, trace, pcs })
    }

    fn exchange(&mut self, i: usize, peer: usize) -> Result<()> {
        let Self { pcs, rng, trace } = self;
        for (a, b) in [(i, peer), (peer, i)] {
            let limit = if rng.gen_bool(0.4) {
                rng.gen_range(0..5)
            } else {
                usize::MAX
            };
            if pull(pcs, a, b, limit, trace)? > limit {
                break;
            }
        }
        for j in [i, peer] {
            let pc = &mut pcs[j];
            if rng.gen_bool(0.08) {
                pc.disk.open(&mut pc.db);
                trace.lost_copy(pcs);
            } else {
                pc.disk = Image::save(&pc.db);
            }
        }
        Ok(())
    }

    fn step(&mut self, step: u8, clock: i64, restores: bool, seed: u64) -> Result<()> {
        let rng = &mut self.rng;
        let i = rng.gen_range(0..3);
        let peer = (i + rng.gen_range(1..3)) % 3;
        let op = rng.gen_range(0..100);

        match op {
            0..=1 => {
                self.pcs[i].skew += [-7200, 7200, -1_000_000, 1_000_000].choose(rng).unwrap();
            }
            2..=23 => self.exchange(i, peer)?,
            24..=26 => self.pcs[i].backup = Some(Image::save(&self.pcs[i].db)),
            27..=28 => {
                let pc = &mut self.pcs[i];
                if restores && let Some(backup) = &pc.backup {
                    backup.open(&mut pc.db);
                    pc.disk = backup.clone();
                    self.trace.lost_copy(&self.pcs);
                }
            }
            _ => {
                let now = (clock + self.pcs[i].skew) as u64;
                self.save(i, peer, op, step, now, seed)?;
            }
        }
        Ok(())
    }

    fn save(
        &mut self,
        i: usize,
        peer: usize,
        op: i32,
        step: u8,
        now: u64,
        seed: u64,
    ) -> Result<()> {
        let Self { pcs, rng, trace } = self;
        let c = &mut pcs[i].db;
        let before = Image::save(c);

        let draft = edits::apply(c, op, step, now, rng)?;
        let pending = c.settle_at(now)?;
        draft.check(c, &before, op, seed, step);
        let wrote = draft.write_note(c, step, now, rng, trace)?;
        let fate = rng.gen_range(0..100);
        let rollback = fate < 5 && op >= 37 && !wrote;
        // An outgoing page can already have been read while the save
        // was pending, even if this computer subsequently rolls it back.
        trace.edited(&before, c);
        if fate < 10 {
            if rng.gen_bool(0.6) {
                pull(pcs, i, peer, usize::MAX, trace)?;
            }
            let pc = &mut pcs[i];
            if rollback {
                pc.db.writer.restart();
                pending.put_back(&mut pc.db);
                pc.db.playlists = before.lists;
                pc.db.private_lists = before.locked;
                assert_eq!(pc.db.shelf, before.shelf);
                assert_eq!(pc.db.eras, before.eras);
            } else {
                pc.disk.open(&mut pc.db);
            }
            trace.lost_copy(pcs);
        } else {
            tidy(c, trace)?;
            pcs[i].disk = Image::save(c);
            if fate < 13 {
                c.writer.restart();
            }
        }
        Ok(())
    }

    fn deleted_everywhere(&self) -> HashSet<String> {
        let pcs = &self.pcs;
        let mut removed = HashSet::new();
        for c in pcs {
            for (k, s) in &c.db.shelf {
                if s.gone
                    && pcs
                        .iter()
                        .filter_map(|p| p.db.shelf.get(k))
                        .all(|p| p.gone || s.when.covers(&p.when))
                {
                    removed.insert(k.clone());
                }
            }
        }
        removed
    }

    fn converge(&mut self, first: usize, seed: u64) -> Result<(usize, usize)> {
        let removed = self.deleted_everywhere();
        let Self { pcs, rng, trace } = self;
        let mut pairs = [(0, 1), (0, 2), (1, 2)];
        let mut last_change = 0;
        for round in 1..=40 {
            pairs.shuffle(rng);
            let before = pcs.each_ref().map(|pc| pc.db.shelf.clone());
            let mut sent = 0;
            for (a, b) in pairs {
                sent += pull(pcs, a, b, usize::MAX, trace)?;
                sent += pull(pcs, b, a, usize::MAX, trace)?;
            }
            // A final exchange can advance a reader's position without
            // changing a playlist on any computer. Check both properties.
            if pcs.iter().zip(before).any(|(pc, old)| {
                let next = &pc.db.shelf;
                next.len() != old.len()
                    || next
                        .iter()
                        .any(|(k, s)| old.get(k).is_none_or(|p| !p.same_content(s)))
            }) {
                last_change = round;
            }
            if sent == 0 {
                trace.check(pcs, first == 2, seed);
                for key in removed {
                    assert!(
                        pcs[0].db.shelf[&key].gone || trace.twins.values().any(|k| k == &key),
                        "removed list returned, seed {seed}"
                    );
                }
                return Ok((last_change, round));
            }
        }
        panic!("changes did not settle, seed {seed}")
    }
}

fn run(seed: u64, first: usize, restores: bool) -> Result<(usize, usize)> {
    let mut simulation = Simulation::new(seed, first)?;
    let mut clock = 1_000_000_000i64;
    for step in 0..70 {
        clock += [0, 1, 60, 5000].choose(&mut simulation.rng).unwrap();
        simulation.step(step, clock, restores, seed)?;
    }
    simulation.converge(first, seed)
}

fn exercise(trials: u64) -> Result<()> {
    for first in (0..3).rev() {
        for restores in [true, false] {
            let (mut changes, mut rounds) = (0, 0);
            for seed in 0..trials {
                let (changed, quiet) = run(seed, first, restores)?;
                changes = changes.max(changed);
                rounds = rounds.max(quiet);
            }
            eprintln!(
                "{trials} histories, start {first}, restore {restores}, last change by round {changes}, empty exchange by round {rounds}"
            );
        }
    }
    Ok(())
}

#[test]
fn disconnected_playlist_edits() -> Result<()> {
    exercise(10)
}

#[test]
#[ignore = "12,000 histories of 70 actions on three independent computers"]
fn long_playlist_simulation() -> Result<()> {
    exercise(2000)
}
