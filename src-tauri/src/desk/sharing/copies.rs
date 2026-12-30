//! A DJ can fill gaps in a playlist without giving the playlist to the room.
//! Advertise only known recordings the other DJ may both browse and load.
//! A hint is not a grant. A deck load still checks the file and current policy.
use super::*;
use crate::exchange::beatport::{self, Choices, links::number_id};
use selecta_desk::sharing::{COPY_LIMIT, COPY_PAGE, CopyPage, Recording, RoomCopy};
use std::collections::{BTreeMap, HashSet};

pub(super) struct Offers {
    recordings: bool,
    items: Vec<(u64, String)>,
}

fn recording(title: &str, artist: &str, meta: &crate::exchange::Fields, ms: u32) -> Recording {
    let code = |field: &str, limit: usize| {
        meta.get(field)
            .filter(|s| s.len() <= limit && s.bytes().all(|b| b.is_ascii_alphanumeric()))
            .cloned()
            .unwrap_or_default()
    };
    let mut r = Recording {
        ms,
        ..Default::default()
    };
    if let Some(raw) = meta.get("ISRC").filter(|s| s.len() <= 16) {
        let id = raw.replace('-', "").to_ascii_uppercase();
        if id.len() == 12
            && id.bytes().enumerate().all(|(i, b)| match i {
                0..=1 => b.is_ascii_uppercase(),
                2..=4 => b.is_ascii_alphanumeric(),
                _ => b.is_ascii_digit(),
            })
        {
            r.isrc = id;
        }
    }
    let spotify = code("SpotifyID", 22);
    if spotify.len() == 22 {
        r.spotify = spotify;
    }
    let tidal = code("TIDALID", 19);
    if !tidal.starts_with('0') && tidal.bytes().all(|b| b.is_ascii_digit()) {
        r.tidal = tidal;
    }
    let mix = meta.get("Mix").map_or("", String::as_str);
    if [title, artist, mix]
        .iter()
        .all(|s| catalogue::label(s, 160) == s.trim())
    {
        r.title = title.trim().into();
        r.artist = artist.trim().into();
        r.mix = mix.trim().into();
        if r.fits() {
            return r;
        }
    }
    // Keep exact file matches. Without the full version, don't offer
    // partial recording credits or provider IDs for a different edit.
    Recording {
        ms,
        ..Default::default()
    }
}

fn offer(
    id: Id,
    title: &str,
    artist: &str,
    meta: &crate::exchange::Fields,
    number: u64,
    recordings: bool,
) -> RoomCopy {
    let duration = meta
        .get("TotalTime")
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|d| d.is_finite() && (0.0..86400.0).contains(d))
        .unwrap_or_default();
    RoomCopy {
        number,
        id,
        seconds: duration.round() as u32,
        recording: recordings
            .then(|| recording(title, artist, meta, (duration * 1000.).round() as u32)),
    }
}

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

    fn copies(&self, desk: &Desk, who: Actor, recordings: bool) -> Vec<(u64, String)> {
        let (scopes, selected) = {
            let data = desk.data.lock();
            let c = &data.catalog;
            let scopes = (!self.allowed_copies(who, "all")).then(|| {
                c.public_lists()
                    .filter(|list| self.allowed_copies(who, &list.key))
                    .flat_map(|list| c.shared_rows(&list.key, &desk.native))
                    .collect::<HashSet<_>>()
            });
            if scopes.as_ref().is_some_and(HashSet::is_empty) {
                return vec![];
            }
            let entries = desk.lib.entries.read();
            (scopes, bindings(&c.beatport, entries.values()))
        };
        // Apply the same exclusions and linked file privacy as browsing.
        // Sending the index never opens audio or imports a linked file.
        let mut available: HashSet<_> = desk
            .shared_tracks("all")
            .into_iter()
            .filter(|key| scopes.as_ref().is_none_or(|allowed| allowed.contains(key)))
            .collect();
        let mut items: Vec<_> = selected
            .into_iter()
            .filter_map(|(n, id)| Some((n, id?.to_string())))
            .filter(|(_, key)| available.contains(key))
            .take(COPY_LIMIT)
            .collect();
        if recordings && items.len() < COPY_LIMIT {
            for (_, key) in &items {
                available.remove(key);
            }
            items.extend(
                available
                    .into_iter()
                    .take(COPY_LIMIT - items.len())
                    .map(|key| (0, key)),
            );
        }
        items
    }

    pub(super) fn offer_copies(
        &mut self,
        desk: &Desk,
        who: Actor,
        revision: u64,
        offset: usize,
        recordings: bool,
    ) -> Result<()> {
        if revision != self.revision {
            return Ok(());
        }
        if offset == 0 && self.peers[&who].offered.is_none() {
            let items = self.copies(desk, who, recordings);
            self.peers.get_mut(&who).unwrap().offered = Some(Offers { recordings, items });
        }
        let offers = self.peers[&who]
            .offered
            .as_ref()
            .context("Refresh shared playlists")?;
        ensure!(recordings == offers.recordings, "Refresh shared playlists");
        let offers = &offers.items;
        ensure!(
            offset <= offers.len() && offset.is_multiple_of(COPY_PAGE),
            "Invalid copy page"
        );
        // Keep filesystem checks outside the library lock and bounded to a page.
        let mut rows = Vec::with_capacity(COPY_PAGE);
        for (n, key) in offers[offset..].iter().take(COPY_PAGE) {
            if let Ok(id) = Id::try_from(key.clone()) {
                if let Some(e) = catalogue::entry(desk, id) {
                    rows.push(offer(id, &e.title, &e.artist, &e.meta, *n, recordings));
                }
            } else if recordings && let Some(identity) = &self.identity {
                let id = identity.row(key);
                if let Some(copy) = desk.with_unread_fields(key, |meta| {
                    let text = |k: &str| meta.get(k).map_or("", String::as_str);
                    offer(id, text("Name"), text("Artist"), meta, 0, true)
                }) {
                    self.unread.entry(id).or_insert_with(|| key.clone());
                    rows.push(copy);
                }
            }
        }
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
        let offered = |state: &Sharing| {
            state
                .copies(desk, actor, false)
                .into_iter()
                .filter_map(|(n, key)| {
                    let id = Id::try_from(key).ok()?;
                    catalogue::entry(desk, id)
                        .map(|e| offer(id, &e.title, &e.artist, &e.meta, n, false))
                })
                .collect::<Vec<_>>()
        };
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
    fn recordings_follow_the_library_or_specific_playlist_grant_and_exclude_private_files()
    -> Result<()> {
        let home = computers::tests::home(2);
        let desk = &home.desk;
        let who = Actor::Dj(1);
        let mut state = test_sharing();
        let own = (0, home.own.to_string());
        assert!(state.copies(desk, who, false).is_empty());
        assert_eq!(
            state
                .copies(desk, who, true)
                .into_iter()
                .collect::<HashSet<_>>(),
            HashSet::from([own.clone(), (0, "rb:1".into())])
        );
        state.room_share = false;
        state.policy.rules.push(Rule {
            scope: "mine-1".into(),
            audience: "room".into(),
            rights: Rights {
                browse: true,
                ..Default::default()
            },
        });
        desk.data
            .lock()
            .catalog
            .playlists
            .push(serde_json::from_value(
                json!({"key":"mine-1","name":"Shared","folder":[],"ids":[home.own,home.own]}),
            )?);
        assert!(state.copies(desk, who, true).is_empty());
        state.policy.rules.last_mut().unwrap().rights.dj = true;
        assert_eq!(state.copies(desk, who, true), [own]);
        desk.library_request("privacy", &json!({"id":home.own,"private":true}))?;
        assert!(state.copies(desk, who, true).is_empty());
        Ok(())
    }

    #[test]
    fn credits_keep_the_mix_but_never_publish_the_file_path_or_freeform_metadata() {
        let mut fields = crate::exchange::Fields::new();
        fields.insert("Note".into(), "private".into());
        fields.insert("Mix".into(), "Radio".into());
        fields.insert("ISRC".into(), "AA-ABC-22-12345".into());
        fields.insert("TIDALID".into(), "123".into());
        fields.insert("SpotifyID".into(), "not a track id".into());
        let record = recording("Track", "Artist", &fields, 210100);
        assert_eq!(
            json!(record),
            json!({"title":"Track","artist":"Artist","isrc":"AAABC2212345","mix":"Radio","tidal":"123","ms":210100})
        );
        assert_eq!(
            recording("/private/song", "Artist", &fields, 0),
            Recording::default()
        );
        assert_eq!(
            recording(&"X".repeat(180), "Artist", &fields, 0),
            Recording::default()
        );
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
