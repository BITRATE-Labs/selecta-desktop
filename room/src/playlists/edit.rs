//! Validate a playlist change before mutating its rows.
use super::*;

impl Edit {
    /// Validate before changing a list. A failed edit is a no-op.
    pub fn apply(
        self,
        native: &mut Vec<List>,
        linked: &[List],
        lib: &Library,
        new_key: String,
    ) -> Result<String> {
        match self {
            Self::Create {
                name,
                id,
                ids,
                labels,
            } => create(native, new_key, lib, name, id, ids, labels),
            Self::Duplicate { key, name } => duplicate(native, new_key, linked, lib, key, name),
            Self::Reorder { key, anchor, after } => reorder(native, key, anchor, after),
            Self::Rename { key, name } => rename(native, key, name),
            Self::Delete { key } => delete(native, key),
            Self::Include { key, id } => edit_rows(native, key, |list| {
                lib.lookup(id)?;
                let token = id.to_string();
                if !list.ids.contains(&token) {
                    let at = list.ids.len();
                    list.insert(at, vec![token]);
                }
                Ok(())
            }),
            Self::Insert {
                key,
                ids,
                anchor,
                allow_duplicates,
                labels,
            } => insert_many(native, key, ids, anchor, allow_duplicates, labels, lib),
            Self::Place {
                key,
                id,
                from,
                row,
                anchor,
                allow_duplicates,
            } => edit_rows(native, key, |list| {
                list.place(id, from, row, anchor, allow_duplicates, lib)
            }),
            Self::Exclude { key, id } => edit_rows(native, key, |list| {
                let token = id.to_string();
                let keep: Vec<_> = list.ids.iter().map(|s| s != &token).collect();
                list.retain(&keep);
                Ok(())
            }),
            Self::RemoveAt { key, id, index } => edit_rows(native, key, |list| {
                let ids = &mut list.ids;
                ensure!(
                    ids.get(index) == Some(&id),
                    "The playlist changed. Select the track again"
                );
                list.take(index);
                Ok(())
            }),
            Self::RemoveRows { key, rows, keys } => {
                edit_rows(native, key, |list| list.remove_rows(rows, keys))
            }
            Self::Restore {
                key,
                before,
                rows,
                keys,
            } => edit_rows(native, key, |list| list.restore(before, rows, keys)),
            Self::Move { key, from, to } => edit_rows(native, key, |list| {
                let ids = &mut list.ids;
                ensure!(
                    (1..=ids.len()).contains(&from) && (1..=ids.len()).contains(&to),
                    "Use positions from 1 to the track count"
                );
                let (id, row) = list.take(from - 1);
                list.ids.insert(to - 1, id);
                list.rows.insert(to - 1, row);
                Ok(())
            }),
            Self::Replace { key, ids } => edit_rows(native, key, |list| {
                let ids = ids.iter().map(Id::to_string).collect();
                let ids = validated(ids, &Labels::new(), lib)?;
                list.align_rows();
                let old = std::mem::replace(&mut list.ids, ids);
                let rows = std::mem::take(&mut list.rows);
                list.match_rows(old.into_iter().zip(rows));
                Ok(())
            }),
        }
    }
}

fn validate_name(raw: &str, current: Option<&str>, lists: &[List]) -> Result<String> {
    let name = raw.trim();
    ensure!(
        !name.is_empty() && name.chars().count() <= 120 && !name.chars().any(char::is_control),
        "Enter a playlist name of 1 to 120 characters"
    );
    ensure!(
        !lists.iter().any(
            |l| Some(l.key.as_str()) != current && l.name.to_lowercase() == name.to_lowercase()
        ),
        "Enter a unique playlist name"
    );
    Ok(name.to_owned())
}

/// Tracks of this library, and rows that bring their label.
fn validated(ids: Vec<String>, labels: &Labels, lib: &Library) -> Result<Vec<String>> {
    let entries = lib.entries.read();
    ids.into_iter()
        .map(|id| {
            let own = Id::try_from(id.clone()).ok();
            if let Some(own) = own.filter(|own| entries.contains_key(own)) {
                return Ok(own.to_string());
            }
            ensure!(
                labels.contains_key(&id),
                "Exact edit {id} is missing from this library"
            );
            Ok(id)
        })
        .collect()
}

fn locate(lists: &[List], key: &str) -> Result<usize> {
    lists
        .iter()
        .position(|l| l.key == key)
        .context("Select a native playlist. Copy a linked playlist first")
}

fn insertion(ids: &[String], keys: &[String], anchor: Option<Anchor>) -> Result<usize> {
    if let Some(row) = anchor {
        ensure!(
            ids.get(row.index) == Some(&row.id)
                && row
                    .row
                    .as_ref()
                    .is_none_or(|key| keys.get(row.index) == Some(key)),
            "The playlist changed. Drop the track again"
        );
        return Ok(row.index + usize::from(row.after));
    }
    Ok(ids.len())
}

fn prepend(
    native: &mut Vec<List>,
    new_key: String,
    name: String,
    ids: Vec<String>,
    rows: Vec<String>,
) -> Result<String> {
    ensure!(
        !native.iter().any(|p| p.key == new_key),
        "List key changed. Preview again"
    );
    let name = validate_name(&name, None, native)?;
    native.insert(
        0,
        List {
            key: new_key.clone(),
            name,
            folder: vec![],
            ids,
            rows,
            ..Default::default()
        },
    );
    native[0].number_rows();
    Ok(new_key)
}

fn create(
    native: &mut Vec<List>,
    new_key: String,
    lib: &Library,
    name: String,
    id: Option<Id>,
    mut ids: Vec<String>,
    labels: Labels,
) -> Result<String> {
    ensure!(id.is_none() || ids.is_empty(), "Supply id or ids");
    ids.extend(id.map(|id| id.to_string()));
    prepend(native, new_key, name, validated(ids, &labels, lib)?, vec![])
}

fn duplicate(
    native: &mut Vec<List>,
    new_key: String,
    linked: &[List],
    lib: &Library,
    key: String,
    name: String,
) -> Result<String> {
    if let Some(own) = native.iter().find(|p| p.key == key) {
        let (ids, rows) = (own.ids.clone(), own.rows.clone());
        return prepend(native, new_key, name, ids, rows);
    }
    let list = linked.iter().find(|p| p.key == key);
    let list = list.context("Source list missing")?;
    let ids = list
        .ids
        .iter()
        .filter(|s| Id::try_from((*s).clone()).is_ok());
    let ids = validated(ids.cloned().collect(), &Labels::new(), lib)?;
    prepend(native, new_key, name, ids, vec![])
}

fn reorder(native: &mut Vec<List>, key: String, anchor: String, after: bool) -> Result<String> {
    let from = locate(native, &key)?;
    let to = locate(native, &anchor)?;
    if from != to {
        let row = native.remove(from);
        native.insert(to + usize::from(after) - usize::from(from < to), row);
    }
    Ok(key)
}

fn rename(native: &mut [List], key: String, name: String) -> Result<String> {
    let i = locate(native, &key)?;
    native[i].name = validate_name(&name, Some(&key), native)?;
    Ok(key)
}

fn delete(native: &mut Vec<List>, key: String) -> Result<String> {
    let i = locate(native, &key)?;
    native.remove(i);
    Ok(key)
}

fn insert_many(
    native: &mut Vec<List>,
    key: String,
    ids: Vec<String>,
    anchor: Option<Anchor>,
    allow_duplicates: bool,
    labels: Labels,
    lib: &Library,
) -> Result<String> {
    let existing = native.iter().position(|l| l.key == key);
    let rows = if let Some(i) = existing {
        native[i].ids.as_slice()
    } else {
        ensure!(
            key == "mine-queue" && !ids.is_empty(),
            "Select a native playlist. Copy a linked playlist first"
        );
        &[]
    };
    let keys = existing.map_or(&[][..], |i| native[i].rows.as_slice());
    let at = insertion(rows, keys, anchor)?;
    let incoming = validated(ids, &labels, lib)?;
    if !allow_duplicates {
        let mut seen: std::collections::HashSet<_> = rows.iter().collect();
        ensure!(
            incoming.iter().all(|id| seen.insert(id)),
            "Duplicate track. Check the playlist and try again."
        );
    }
    if let Some(i) = existing {
        native[i].insert(at, incoming);
    } else {
        let mut name = "Play queue".to_owned();
        let mut n = 2;
        while native.iter().any(|l| l.name.eq_ignore_ascii_case(&name)) {
            name = format!("Play queue ({n})");
            n += 1;
        }
        native.push(List {
            key: key.clone(),
            name,
            ids: incoming,
            ..Default::default()
        });
    }
    Ok(key)
}

fn edit_rows(
    native: &mut [List],
    key: String,
    edit: impl FnOnce(&mut List) -> Result<()>,
) -> Result<String> {
    let index = locate(native, &key)?;
    edit(&mut native[index])?;
    Ok(key)
}

impl List {
    fn place(
        &mut self,
        id: String,
        from: Option<usize>,
        row: Option<String>,
        anchor: Option<Anchor>,
        allow_duplicates: bool,
        lib: &Library,
    ) -> Result<()> {
        let id = if from.is_none() {
            validated(vec![id], &Labels::new(), lib)?.remove(0)
        } else {
            id
        };
        let mut at = insertion(&self.ids, &self.rows, anchor)?;
        if let Some(old) = from {
            ensure!(
                self.ids.get(old) == Some(&id)
                    && row
                        .as_ref()
                        .is_none_or(|key| self.rows.get(old) == Some(key)),
                "The track moved. Drop it again"
            );
            let (_, row) = self.take(old);
            at -= usize::from(old < at);
            self.ids.insert(at, id);
            self.rows.insert(at, row);
        } else {
            ensure!(
                allow_duplicates || !self.ids.contains(&id),
                "Track already in the playlist. Try again to add a copy."
            );
            self.insert(at, vec![id]);
        }
        Ok(())
    }

    fn remove_rows(&mut self, rows: Vec<(usize, String)>, keys: Vec<String>) -> Result<()> {
        ensure!(
            keys.is_empty() || keys == self.rows,
            "The playlist changed. Select the tracks again"
        );
        let ids = &mut self.ids;
        let mut keep = vec![true; ids.len()];
        for (index, id) in rows {
            ensure!(
                ids.get(index) == Some(&id) && keep[index],
                "The playlist changed. Select the tracks again"
            );
            keep[index] = false;
        }
        self.retain(&keep);
        Ok(())
    }

    fn restore(
        &mut self,
        before: Vec<String>,
        rows: HashSet<usize>,
        keys: Vec<String>,
    ) -> Result<()> {
        if !keys.is_empty() {
            let valid = keys.len() == before.len()
                && keys.iter().collect::<HashSet<_>>().len() == keys.len()
                && keys
                    .iter()
                    .all(|k| k.len() == 16 && k.bytes().all(|c| c.is_ascii_hexdigit()));
            ensure!(valid, "Invalid playlist row keys");
        }
        let ids = &self.ids;
        // Where the other rows stand now. Copies of a track count in order.
        let mut now: HashMap<_, VecDeque<_>> = HashMap::new();
        let positions = if keys.is_empty() { ids } else { &self.rows };
        for (n, id) in positions.iter().enumerate() {
            now.entry(id).or_default().push_back(n);
        }
        let at: Vec<_> = (before.iter().enumerate())
            .map(|(row, id)| {
                let kept = !rows.contains(&row);
                kept.then(|| now.get_mut(keys.get(row).unwrap_or(id))?.pop_front())?
            })
            .collect();
        // Behind the closest old row above still here, or before the first below.
        let mut to = at.iter().flatten().next().copied().unwrap_or(ids.len());
        let mut back = vec![vec![]; ids.len() + 1];
        for (row, id) in before.into_iter().enumerate() {
            if rows.contains(&row) {
                let prior = keys.get(row);
                if prior.is_none_or(|k| !now.contains_key(k)) {
                    back[to].push((id, prior.cloned().unwrap_or_default()));
                }
            } else if let Some(n) = at[row] {
                to = n + 1;
            }
        }
        self.rows.resize(ids.len(), String::new());
        let mut others = std::mem::take(&mut self.ids)
            .into_iter()
            .zip(std::mem::take(&mut self.rows));
        (self.ids, self.rows) = back
            .into_iter()
            .flat_map(|rows| rows.into_iter().chain(others.next()))
            .unzip();
        self.number_rows();
        Ok(())
    }
}
