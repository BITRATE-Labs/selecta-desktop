//! One or more edits made between simulated saves.
use super::*;

#[derive(Default)]
pub(super) struct Draft {
    note: Option<String>,
    removed: Vec<(String, String)>,
}

pub(super) fn apply(
    c: &mut Catalog,
    op: i32,
    step: u8,
    now: u64,
    rng: &mut StdRng,
) -> Result<Draft> {
    let dirs: Vec<_> = c
        .shelf
        .iter()
        .filter(|(_, l)| l.folder && !l.gone)
        .map(|(k, _)| k.clone())
        .collect();

    let mut draft = Draft::default();
    if op < 31 {
        retag(c, step, rng);
    } else if op < 37 {
        edit_folder(c, op, step, now, rng, &dirs)?;
    } else {
        draft.edit_playlists(c, step, rng, &dirs)?;
    }
    Ok(draft)
}

fn retag(c: &mut Catalog, step: u8, rng: &mut StdRng) {
    let old = sounds::current(&c.replaced, Id([rng.gen_range(0..14); 32]));
    let new = Id([step + 20; 32]);
    for track in c.playlists.iter_mut().flat_map(|l| &mut l.ids) {
        if *track == old.to_string() {
            *track = new.to_string();
        }
    }
    c.replaced.insert(old, new);
}

fn edit_folder(
    c: &mut Catalog,
    op: i32,
    step: u8,
    now: u64,
    rng: &mut StdRng,
    dirs: &[String],
) -> Result<()> {
    let create = dirs.is_empty() || op < 33;
    let key = if create {
        format!("f{step}")
    } else {
        dirs.choose(rng).unwrap().clone()
    };
    let folder = c.shelf.entry(key.clone()).or_default();
    if create || op < 35 {
        folder.folder = true;
        folder.name = format!("Folder {step}");
        c.writer
            .change(&mut folder.when, &key, [Part::Name], now, &mut c.eras)?;
    } else {
        *folder = Changes {
            writer: &mut c.writer,
            eras: &mut c.eras,
        }
        .remove(&key, folder, now)?;
    }
    Ok(())
}

fn edit_list(
    c: &mut Catalog,
    j: usize,
    edit: i32,
    step: u8,
    part: i32,
    rng: &mut StdRng,
    dirs: &[String],
) {
    let l = &mut c.playlists[j];
    match edit {
        11..=15 => {
            c.playlists.remove(j);
        }
        16..=21 => l.name = format!("Name {step}-{part}"),
        22..=29 => {
            l.group = if rng.gen_bool(0.5) {
                dirs.choose(rng).cloned().unwrap_or_default()
            } else {
                String::new()
            }
        }
        30..=32 => {
            if !c.private_lists.remove(&l.key) {
                c.private_lists.insert(l.key.clone());
            }
        }
        _ => unreachable!(),
    }
}

impl Draft {
    fn edit_playlists(
        &mut self,
        c: &mut Catalog,
        step: u8,
        rng: &mut StdRng,
        dirs: &[String],
    ) -> Result<()> {
        for part in 0..if rng.gen_bool(0.25) { 3 } else { 1 } {
            let edit = rng.gen_range(0..100);
            if edit < 6 || c.playlists.is_empty() {
                c.playlists.insert(
                    0,
                    List {
                        key: format!("n{step}-{part}"),
                        name: format!("New {}", rng.gen_range(0..3)),
                        ..Default::default()
                    },
                );
                continue;
            }
            if edit < 11 {
                c.playlists.shuffle(rng);
                continue;
            }
            let j = rng.gen_range(0..c.playlists.len());
            if edit < 33 {
                edit_list(c, j, edit, step, part, rng, dirs);
            } else if self.edit_rows(c, j, edit, rng)? {
                break;
            }
        }
        Ok(())
    }

    // Clearing all row keys simulates a legacy save. It must be the last
    // operation in this batch because a later edit would expect valid keys.
    fn edit_rows(
        &mut self,
        c: &mut Catalog,
        j: usize,
        edit: i32,
        rng: &mut StdRng,
    ) -> Result<bool> {
        let l = &mut c.playlists[j];
        let n = l.ids.len();
        match edit {
            33..=55 => {
                let ids = (0..if rng.gen_bool(0.33) { 3 } else { 1 })
                    .map(|_| {
                        sounds::current(&c.replaced, Id([rng.gen_range(0..14); 32])).to_string()
                    })
                    .collect();
                l.insert(rng.gen_range(0..=n), ids);
                if self.removed.is_empty() && rng.gen_bool(0.1) {
                    l.rows.clear();
                    return Ok(true);
                }
            }
            56..=71 if n > 0 => {
                let index = rng.gen_range(0..n);
                self.removed.push((l.key.clone(), l.rows[index].clone()));
                let edit = selecta_room::playlists::Edit::RemoveAt {
                    key: l.key.clone(),
                    id: l.ids[index].clone(),
                    index,
                };
                edit.apply(&mut c.playlists, &[], &Library::default(), String::new())?;
            }
            72..=81 if n > 1 => {
                let edit = selecta_room::playlists::Edit::Move {
                    key: l.key.clone(),
                    from: rng.gen_range(1..=n),
                    to: rng.gen_range(1..=n),
                };
                edit.apply(&mut c.playlists, &[], &Library::default(), String::new())?;
            }
            _ => self.note = Some(l.key.clone()),
        }
        Ok(false)
    }

    pub(super) fn check(&self, c: &Catalog, before: &Image, op: i32, seed: u64, step: u8) {
        if op < 31 {
            assert!(
                c.shelf.iter().all(|(k, s)| s.same_content(&before.shelf[k])
                    && s.when.here == before.shelf[k].when.here),
                "file replacement, seed {seed}"
            );
        }
        for l in &c.playlists {
            let item = &c.shelf[&l.key];
            assert!(item.keys().eq(l.rows.iter()));
            if let Some(old) = before.shelf.get(&l.key) {
                for key in old.keys().filter(|k| !item.keys().any(|x| x == *k)) {
                    assert!(
                        self.removed
                            .iter()
                            .any(|(list, r)| *list == l.key && r == key),
                        "unexpected removal, seed {seed} step {step}, key {key}"
                    );
                }
            }
        }
    }

    pub(super) fn write_note(
        self,
        c: &mut Catalog,
        step: u8,
        now: u64,
        rng: &mut StdRng,
        trace: &mut History,
    ) -> Result<bool> {
        let mut wrote = false;
        if let Some(key) = self.note
            && let Some(item) = c.shelf.get_mut(&key)
            && let Some(row) = item.rows.choose_mut(rng)
        {
            wrote = true;
            let text = format!("line{step}");
            trace.typed.insert(text.clone());
            if !row.note.is_empty() && rng.gen_bool(0.5) {
                row.note.push('\n');
                row.note.push_str(&text);
            } else {
                row.note = text;
            }
            row.dot = c
                .writer
                .change(&mut item.when, &key, [], now, &mut c.eras)?;
        }
        Ok(wrote)
    }
}
