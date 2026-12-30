//! A VirtualDJ snapshot lives in the current browser profile, outside the
//! audio thread. Only local matches and their playable marks come here.
//! Keep the original row underneath so the shared song pool stays independent.
use super::*;
use catalog::{Cue, Edits, Field};

#[derive(Deserialize)]
struct Match {
    id: Id,
    size: u64,
    name: String,
    title: Option<String>,
    artist: Option<String>,
    key: Option<String>,
    bpm: Option<f64>,
    grid: Option<f64>,
    cues: Vec<Cue>,
}

enum Original {
    Grid(f64, f64, bool, bool),
    Tempo(f64, bool),
}

struct Overlay {
    cues: Vec<Cue>,
    title: Option<String>,
    artist: Option<String>,
    key: Option<String>,
    grid: Option<Original>,
    cue: Option<f64>,
    drop: Option<f64>,
}

fn own(local: Option<&Edits>, field: Field) -> bool {
    local.is_some_and(|e| e.keeps(field) || (field == Field::Grid && e.selecta_grid))
}

impl Match {
    fn apply(mut self, row: &mut Entry, local: Option<&Edits>) -> Overlay {
        let length = row
            .meta
            .get("TotalTime")
            .and_then(|v| v.parse::<f64>().ok())
            .filter(|n| *n > 0.0)
            .map_or(f64::INFINITY, |n| n * HZ);
        self.cues.retain(|c| {
            (c.at as f64) < length && c.end.is_none_or(|end| end > c.at && end as f64 <= length)
        });
        let replace = |target: &mut String, value: Option<String>, field: Field| {
            value
                .filter(|v| !v.trim().is_empty() && !own(local, field))
                .map(|v| std::mem::replace(target, v))
        };
        let grid = self
            .bpm
            .filter(|bpm| !own(local, Field::Grid) && (30.0..=360.0).contains(bpm))
            .and_then(|bpm| {
                if let Some(at) = self.grid.filter(|v| (0.0..length).contains(v)) {
                    let old =
                        Original::Grid(row.marks.bpm, row.marks.grid, row.tagged, row.has_grid);
                    (row.marks.bpm, row.marks.grid, row.tagged, row.has_grid) =
                        (bpm, at.round(), true, true);
                    Some(old)
                } else if !row.gridded() {
                    // A tag alone must not manufacture a downbeat or displace
                    // a known grid. Leave the detector free to measure one.
                    let old = Original::Tempo(row.marks.bpm, row.tagged);
                    (row.marks.bpm, row.tagged) = (bpm, true);
                    Some(old)
                } else {
                    None
                }
            });
        let cue = self
            .cues
            .iter()
            .find(|c| c.kind == "cue" && c.is_memory())
            .or_else(|| self.cues.iter().find(|c| c.kind == "cue"))
            .filter(|_| !own(local, Field::Cue))
            .map(|c| std::mem::replace(&mut row.marks.cue, c.at as f64));
        let drop = self
            .cues
            .iter()
            .find(|c| c.name.eq_ignore_ascii_case("drop"))
            .filter(|_| !own(local, Field::Drop))
            .map(|c| std::mem::replace(&mut row.marks.drop, c.at as f64));
        Overlay {
            title: replace(&mut row.title, self.title, Field::Title),
            artist: replace(&mut row.artist, self.artist, Field::Artist),
            key: replace(&mut row.key, self.key, Field::Key),
            cues: self.cues,
            grid,
            cue,
            drop,
        }
    }
}

#[derive(Default)]
pub(super) struct Source {
    active: HashMap<Id, Overlay>,
    pending: Vec<Match>,
}

impl Source {
    pub(super) fn cues(&self, id: Id) -> &[Cue] {
        self.active.get(&id).map_or(&[], |o| o.cues.as_slice())
    }

    /// Remove imported fields before saving the shared catalogue or changing
    /// links. A field the DJ changed while the link was active is theirs.
    pub(super) fn restore(&self, row: &mut Entry, local: Option<&Edits>) {
        let Some(o) = self.active.get(&row.id) else {
            return;
        };
        for (field, dest, value) in [
            (Field::Title, &mut row.title, &o.title),
            (Field::Artist, &mut row.artist, &o.artist),
            (Field::Key, &mut row.key, &o.key),
        ] {
            if let Some(text) = value
                && !own(local, field)
            {
                dest.clone_from(text);
            }
        }
        if !own(local, Field::Grid) {
            match o.grid {
                Some(Original::Grid(bpm, at, tagged, known)) => {
                    (row.marks.bpm, row.marks.grid, row.tagged, row.has_grid) =
                        (bpm, at, tagged, known)
                }
                Some(Original::Tempo(bpm, tagged)) if !row.gridded() => {
                    (row.marks.bpm, row.tagged) = (bpm, tagged)
                }
                _ => (),
            }
        }
        if let Some(cue) = o.cue
            && !own(local, Field::Cue)
        {
            row.marks.cue = cue;
        }
        if let Some(drop) = o.drop
            && !own(local, Field::Drop)
        {
            row.marks.drop = drop;
        }
    }
}

fn filename(path: &std::path::Path) -> Option<&str> {
    path.to_str()?
        .rsplit(['/', '\\'])
        .next()
        .filter(|s| !s.is_empty())
}

impl Desk {
    pub(super) fn virtualdj(&mut self, v: &Value) -> Result<Value> {
        let shelf = self.shelf.get_mut();
        match v["action"].as_str() {
            Some("files") => {
                let entries = self.core.lib.entries.read();
                let mut files = Vec::new();
                for row in entries.values() {
                    if self.core.demo_ids.contains(&row.id) || shelf.temporary.contains_key(&row.id)
                    {
                        continue;
                    }
                    let Some(size) = row
                        .meta
                        .get("Size")
                        .and_then(|n| n.parse::<u64>().ok())
                        .filter(|n| *n > 0)
                    else {
                        continue;
                    };
                    for name in std::iter::once(&row.path)
                        .chain(shelf.copies.get(&row.id).into_iter().flatten())
                        .filter_map(|p| filename(p))
                    {
                        files.push(json!([row.id, name, size]));
                    }
                }
                Ok(Value::Array(files))
            }
            Some("stage") => {
                if v["first"] == true {
                    shelf.virtualdj.pending.clear();
                }
                let rows: Vec<Match> = field(v, "rows")?;
                ensure!(
                    rows.len() <= 200
                        && shelf.virtualdj.pending.len() + rows.len()
                            <= self.core.lib.entries.read().len(),
                    "Check the VirtualDJ import and retry."
                );
                shelf.virtualdj.pending.extend(rows);
                Ok(Value::Null)
            }
            Some("apply") => {
                let mut entries = self.core.lib.entries.write();
                let pending = std::mem::take(&mut shelf.virtualdj.pending);
                // Recheck the chosen files immediately before replacing the
                // active snapshot. Never bind a visit, a demo or a stale row.
                let mut seen = HashSet::new();
                for item in &pending {
                    let row = entries
                        .get(&item.id)
                        .context("Music changed. Try linking again.")?;
                    ensure!(
                        seen.insert(item.id)
                            && !shelf.temporary.contains_key(&item.id)
                            && !self.core.demo_ids.contains(&item.id)
                            && item.size > 0
                            && row.meta.get("Size").and_then(|v| v.parse().ok()) == Some(item.size)
                            && std::iter::once(&row.path)
                                .chain(shelf.copies.get(&item.id).into_iter().flatten())
                                .filter_map(|p| filename(p))
                                .any(|name| name.to_lowercase() == item.name.to_lowercase()),
                        "Music changed. Try linking again."
                    );
                }
                for id in shelf.virtualdj.active.keys() {
                    if let Some(entry) = entries.get_mut(id) {
                        shelf.virtualdj.restore(entry, shelf.local.get(id));
                    }
                }
                shelf.virtualdj.active.clear();
                for record in pending {
                    let id = record.id;
                    let row = entries.get_mut(&id).expect("validated while locked");
                    shelf
                        .virtualdj
                        .active
                        .insert(id, record.apply(row, shelf.local.get(&id)));
                }
                drop(entries);
                shelf.follow();
                self.displayed.invalidate();
                self.generation += 1;
                Ok(Value::Null)
            }
            _ => bail!("Choose a VirtualDJ library"),
        }
    }
}
