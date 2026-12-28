//! A shared playlist has one writer, its owner. Additions use the current
//! end of the list. A move or removal must match a page the owner offered.
use super::*;
use selecta_desk::sharing::{PlaylistChange as Change, PlaylistResult as Outcome, PlaylistRow};
use selecta_room::playlists::{Edit, List};
use std::collections::HashSet;

pub(super) struct SharedRow {
    pub id: String,
    pub row: Option<String>,
}

pub(super) fn rows(desk: &Desk, scope: &str) -> Vec<SharedRow> {
    if !scope.starts_with("mine-") {
        return desk
            .shared_tracks(scope)
            .into_iter()
            .map(|id| SharedRow { id, row: None })
            .collect();
    }
    let data = desk.data.lock();
    let cat = &data.catalog;
    let Some(mut list) = cat.public_lists().find(|l| l.key == scope).cloned() else {
        return vec![];
    };
    list.number_rows();
    let excluded = cat.excluded_edits();
    let entries = desk.lib.entries.read();
    list.ids
        .into_iter()
        .zip(list.rows)
        .filter_map(|(id, row)| {
            if excluded.contains(&id) {
                return None;
            }
            let exact = Id::try_from(id.clone()).ok()?;
            if !entries.contains_key(&exact) && !contributions::submitted(cat, scope, &id, &row) {
                return None;
            }
            Some(SharedRow { id, row: Some(row) })
        })
        .collect()
}

/// Only the DJ who removed the rows can undo. Never accept old playlist
/// contents or insertion positions from a guest.
pub(super) struct Removal {
    request: u32,
    when: Instant,
    key: String,
    prior: List,
    removed: HashSet<usize>,
}
impl Removal {
    pub(super) fn expired(&self) -> bool {
        self.when.elapsed() > Duration::from_secs(45)
    }
}

fn position(list: &List, row: &PlaylistRow) -> Result<usize> {
    list.rows
        .iter()
        .position(|r| r == &row.row)
        .filter(|&i| list.ids[i] == row.id.to_string())
        .context("Playlist changed")
}

fn arrange(list: &List, request: u32, change: Change) -> Result<(Edit, Option<Removal>)> {
    let key = list.key.clone();
    match change {
        Change::Move { row, anchor, after } => {
            let from = position(list, &row)?;
            let at = position(list, &anchor)?;
            ensure!(from != at, "Choose another row");
            let to = at + usize::from(after) - usize::from(from < at);
            Ok((
                Edit::Move {
                    key,
                    from: from + 1,
                    to: to + 1,
                },
                None,
            ))
        }
        Change::Remove { rows } => {
            let rows = rows
                .iter()
                .map(|r| Ok((position(list, r)?, r.id.to_string())))
                .collect::<Result<Vec<_>>>()?;
            let removed: HashSet<_> = rows.iter().map(|(i, _)| *i).collect();
            ensure!(removed.len() == rows.len(), "Select each row once");
            let undo = Removal {
                key: key.clone(),
                request,
                when: Instant::now(),
                prior: list.clone(),
                removed,
            };
            Ok((
                Edit::RemoveRows {
                    key,
                    rows,
                    keys: list.rows.clone(),
                },
                Some(undo),
            ))
        }
        _ => bail!("Choose a move or removal"),
    }
}

fn undo(cat: &catalog::Catalog, list: &List, last: &Removal, removal: u32) -> Result<Edit> {
    ensure!(
        last.request == removal && last.key == list.key && !last.expired(),
        "Undo expired"
    );
    let prior = &last.prior;
    let keys: HashSet<_> = list.rows.iter().collect();
    for i in &last.removed {
        let id = Id::try_from(prior.ids[*i].clone())?;
        ensure!(
            cat.visible_edit(id) && !keys.contains(&prior.rows[*i]),
            "Playlist changed"
        );
    }
    ensure!(
        list.ids.len() + last.removed.len() <= 100_000,
        "Playlist full"
    );
    Ok(Edit::Restore {
        key: list.key.clone(),
        before: prior.ids.clone(),
        rows: last.removed.clone(),
        keys: prior.rows.clone(),
    })
}

impl Sharing {
    fn validate_rows(
        &self,
        desk: &Desk,
        key: &str,
        revision: u64,
        change: &Change,
    ) -> std::result::Result<(), Outcome> {
        if revision != self.revision {
            return Err(Outcome::Stale);
        }
        let Some(offered) = self.tracks.get(key) else {
            return Err(Outcome::Stale);
        };
        let wanted: Vec<_> = match change {
            Change::Remove { rows } if (1..=256).contains(&rows.len()) => rows.iter().collect(),
            Change::Move { row, anchor, .. } => vec![row, anchor],
            _ => return Err(Outcome::Denied),
        };
        let visible: HashSet<_> = offered
            .iter()
            .filter_map(|r| Some((r.row.as_deref()?, r.id.as_str())))
            .collect();
        for row in wanted {
            if !visible.contains(&(row.row.as_str(), row.id.to_string().as_str())) {
                return Err(Outcome::Denied);
            }
            if desk.lib.lookup(row.id).is_ok() && catalogue::entry(desk, row.id).is_none() {
                return Err(Outcome::Stale);
            }
        }
        Ok(())
    }

    pub(super) fn edit(
        &mut self,
        desk: &Arc<Desk>,
        who: Actor,
        key: &str,
        request: u32,
        revision: u64,
        change: Change,
    ) -> Result<Outcome> {
        let Some(scope) = self.lists.get(key).map(|item| item.key.clone()) else {
            return Ok(Outcome::Denied);
        };
        let rights = self.rights(who, &scope);
        if !scope.starts_with("mine-") || !rights.browse {
            return Ok(Outcome::Denied);
        }
        ensure!(
            desk.mode.lock().session()?.library_generation() == self.room,
            "Room changed"
        );
        if let Change::Append { ids, tracks } = change {
            if !rights.contribute {
                return Ok(Outcome::Denied);
            }
            self.sources_changed = true;
            return contributions::append(
                desk,
                &scope,
                self.peers.get_mut(&who).context("DJ left")?,
                ids,
                tracks,
            );
        }
        if !rights.organize {
            return Ok(Outcome::Denied);
        }
        if !matches!(change, Change::Undo { .. })
            && let Err(outcome) = self.validate_rows(desk, key, revision, &change)
        {
            return Ok(outcome);
        }
        self.organize(desk, who, &scope, request, change)
    }

    fn organize(
        &mut self,
        desk: &Arc<Desk>,
        who: Actor,
        scope: &str,
        request: u32,
        change: Change,
    ) -> Result<Outcome> {
        let is_undo = matches!(change, Change::Undo { .. });
        let peer = self.peers.get_mut(&who).context("DJ left")?;
        let mut stale = false;
        let result = desk.change_playlists(|cat| {
            stale = true;
            let current =
                desk.generation.load(Ordering::Acquire) - desk.opened.load(Ordering::Acquire);
            ensure!(is_undo || self.source == Some(current), "Playlist changed");
            let list = cat
                .public_lists()
                .find(|l| l.key == scope)
                .context("Playlist unavailable")?;
            let (edit, removed) = if let Change::Undo { removal } = change {
                (
                    undo(
                        cat,
                        list,
                        peer.undo.as_ref().context("Undo expired")?,
                        removal,
                    )?,
                    None,
                )
            } else {
                arrange(list, request, change)?
            };
            edit.apply(&mut cat.playlists, &[], &desk.lib, String::new())?;
            stale = false;
            Ok(removed)
        });
        if result.is_err() && stale {
            return Ok(Outcome::Stale);
        }
        let pending = result?;
        if is_undo || pending.is_some() {
            peer.undo = pending;
        }
        desk.generation.fetch_add(1, Ordering::Release);
        desk.clear_previews();
        Ok(Outcome::Saved)
    }
}
