//! A DJ can fill gaps in a playlist without giving the playlist to the room.
//! Advertise only known recordings the other DJ may both browse and load.
//! A hint is not a grant. A deck load still checks the file and current policy.
use super::*;
use crate::exchange::beatport::{self, Choices, links::number_id};
use selecta_desk::sharing::{COPY_LIMIT, COPY_PAGE, CopyPage, RoomCopy};
use std::collections::{BTreeMap, HashSet};

fn number(key: &str) -> Option<u64> {
    number_id(key)?.parse().ok()
}

/// A number in a filename, similar title or artist alone is not a binding.
/// Never guess between competing edits, or revive an unlinked recording.
fn reliable_number(bp: &Choices, e: &Entry) -> Option<u64> {
    let key = bp.files.get(&e.id).or_else(|| e.meta.get("BeatportTag"))?;
    if bp.review.contains(key) || bp.unavailable.contains(&e.id) {
        return None;
    }
    if e.meta.contains_key("BeatportTag") && beatport::file_id(e).as_ref() != Some(key) {
        return None;
    }
    number(key)
}

fn bindings<'a>(
    bp: &Choices,
    entries: impl Iterator<Item = &'a Entry>,
) -> BTreeMap<u64, Option<Id>> {
    let mut selected = BTreeMap::new();
    for e in entries {
        if let Some(n) = reliable_number(bp, e) {
            selected
                .entry(n)
                .and_modify(|v| *v = None)
                .or_insert(Some(e.id));
        }
    }
    for (key, pick) in &bp.automatic {
        if let Some(n) = number(key)
            && !bp.review.contains(key)
            && !pick.other_edits
            && matches!(pick.reason.as_str(), "audio" | "number")
        {
            selected.insert(n, Some(pick.edit));
        }
    }
    for (key, choice) in &bp.pinned {
        if let Some(n) = number(key) {
            selected.insert(n, *choice);
        }
    }
    selected
}

impl Sharing {
    fn allowed_copies(&self, who: Actor, scope: &str) -> bool {
        let rights = self.rights(who, scope);
        rights.browse && rights.dj
    }

    fn copies(&self, desk: &Desk, who: Actor) -> Vec<RoomCopy> {
        let data = desk.data.lock();
        let c = &data.catalog;
        let permitted = |scope: &str| self.allowed_copies(who, scope);
        let scopes = (!permitted("all")).then(|| {
            c.public_lists()
                .filter(|list| permitted(&list.key))
                .flat_map(|list| c.shared_rows(&list.key, &desk.native))
                .collect::<HashSet<_>>()
        });
        if scopes.as_ref().is_some_and(HashSet::is_empty) {
            return vec![];
        }
        let excluded = c.excluded_edits();
        let entries = desk.lib.entries.read();
        let selected = bindings(&c.beatport, entries.values());
        selected
            .into_iter()
            .filter_map(|(number, edit)| {
                let id = edit?;
                let token = id.to_string();
                if excluded.contains(&token)
                    || scopes.as_ref().is_some_and(|ids| !ids.contains(&token))
                {
                    return None;
                }
                let e = entries.get(&id)?;
                let seconds = e
                    .meta
                    .get("TotalTime")
                    .and_then(|s| s.parse::<f64>().ok())
                    .unwrap_or_default()
                    .round() as u32;
                Some(RoomCopy {
                    number,
                    id,
                    seconds,
                })
            })
            .take(COPY_LIMIT)
            .collect()
    }

    pub(super) fn offer_copies(
        &mut self,
        desk: &Desk,
        who: Actor,
        revision: u64,
        offset: usize,
    ) -> Result<()> {
        if revision != self.revision {
            return Ok(());
        }
        if offset == 0 && self.peers[&who].offered.is_none() {
            let copies = self.copies(desk, who);
            self.peers.get_mut(&who).unwrap().offered = Some(copies);
        }
        let offers = self.peers[&who]
            .offered
            .as_ref()
            .context("Refresh shared playlists")?;
        ensure!(
            offset <= offers.len() && offset.is_multiple_of(COPY_PAGE),
            "Invalid copy page"
        );
        // Keep filesystem checks outside the library lock and bounded to a page.
        let rows = offers[offset..]
            .iter()
            .take(COPY_PAGE)
            .filter(|item| catalogue::entry(desk, item.id).is_some())
            .copied()
            .collect();
        let end = offset + COPY_PAGE;
        let next = (end < offers.len()).then_some(end);
        send_to(
            desk,
            self.room,
            who,
            Message::Copies(CopyPage {
                revision,
                offset,
                rows,
                next,
            }),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn test_sharing() -> Sharing {
        Sharing {
            room_share: true,
            ..Default::default()
        }
    }

    #[test]
    fn a_store_number_is_offered_only_for_a_playable_public_edit() -> Result<()> {
        let home = computers::tests::home(3);
        let desk = &home.desk;
        let actor = Actor::Dj(1);
        let mut state = test_sharing();
        let offered = |state: &Sharing| state.copies(desk, actor);
        assert!(offered(&state).is_empty());
        desk.data
            .lock()
            .catalog
            .beatport
            .files
            .insert(home.own, "123".into());
        let matches = offered(&state);
        assert_eq!(matches.len(), 1);
        assert_eq!((matches[0].number, matches[0].id), (123, home.own));
        assert_eq!(json!(matches[0]).as_object().unwrap().len(), 3);
        state.room_share = false;
        assert!(offered(&state).is_empty());
        state.policy.rules.push(Rule {
            scope: "all".into(),
            audience: "room".into(),
            rights: Rights {
                browse: true,
                preview: true,
                ..Default::default()
            },
        });
        assert!(offered(&state).is_empty());
        state.policy.rules.last_mut().unwrap().rights.dj = true;
        assert_eq!(offered(&state), matches);
        assert!(!state.rights(actor, "all").download);
        state.policy.rules.last_mut().unwrap().scope = "mine-1".into();
        assert!(offered(&state).is_empty());
        desk.data
            .lock()
            .catalog
            .playlists
            .push(serde_json::from_value(
                json!({"key":"mine-1","name":"Public","folder":[],"ids":[home.own]}),
            )?);
        assert_eq!(offered(&state), matches);
        desk.library_request("privacy", &json!({"id":home.own,"private":true}))?;
        assert!(offered(&state).is_empty());
        Ok(())
    }

    #[test]
    fn no_ambiguous_unlinked_or_name_only_matches() -> Result<()> {
        let home = computers::tests::home(2);
        let e = home.desk.lib.lookup(home.own)?;
        let other = Entry {
            id: Id([8; 32]),
            ..e.clone()
        };
        let mut bp = Choices::default();
        let matched = |bp: &Choices| {
            bindings(bp, [&e, &other].into_iter())
                .get(&81)
                .copied()
                .flatten()
        };
        bp.files.insert(e.id, "81".into());
        bp.files.insert(other.id, "81".into());
        assert_eq!(matched(&bp), None);
        bp.files.remove(&other.id);
        bp.review.insert("81".into());
        assert_eq!(matched(&bp), None);
        bp.review.clear();
        bp.pinned.insert("81".into(), None);
        assert_eq!(matched(&bp), None);
        bp.pinned.insert("81".into(), Some(other.id));
        assert_eq!(matched(&bp), Some(other.id));
        bp = Choices::default();
        let mut pick = beatport::matching::Pick::original(e.id);
        pick.reason = "details".into();
        bp.automatic.insert("81".into(), pick.clone());
        assert_eq!(matched(&bp), None);
        pick.reason = "audio".into();
        bp.automatic.insert("81".into(), pick);
        assert_eq!(matched(&bp), Some(e.id));
        Ok(())
    }
}
