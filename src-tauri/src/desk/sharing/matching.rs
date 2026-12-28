//! Ask for exact copies only after a DJ has offered deck playback, and
//! only for submitted rows that DJ may already browse. Never send a list
//! of missing tracks from an unshared playlist.
use super::*;
use std::collections::HashSet;

const PAGE: usize = 128;

#[derive(Default)]
pub(super) struct Search {
    pub playable: bool,
    pub refresh: bool,
    next: Vec<Id>,
    request: Option<(u64, Vec<Id>, Instant)>,
    found: HashSet<Id>,
    available: HashSet<Id>,
}
impl Search {
    fn start(&mut self, wanted: Vec<Id>) {
        self.refresh = false;
        self.next = wanted;
        self.request = None;
        self.found.clear();
    }

    fn send(&mut self, desk: &Desk, room: u64, who: Actor) -> Result<()> {
        if self
            .request
            .as_ref()
            .is_some_and(|(_, _, sent)| sent.elapsed() > Duration::from_secs(10))
        {
            self.request = None;
            self.next.clear();
            self.found.clear();
        }
        if self.next.is_empty() || self.request.is_some() {
            return Ok(());
        }
        let check = rand::random::<u64>();
        let ids = self.next.split_off(self.next.len().saturating_sub(PAGE));
        send_to(
            desk,
            room,
            who,
            Message::CheckFiles {
                check,
                ids: ids.clone(),
            },
        )?;
        self.request = Some((check, ids, Instant::now()));
        Ok(())
    }

    pub(super) fn checked(&mut self, check: u64, ids: Vec<Id>) -> Result<()> {
        let (expected, asked, _) = self.request.as_ref().context("Unexpected file check")?;
        ensure!(
            *expected == check
                && ids.len() <= asked.len()
                && ids.iter().all(|id| asked.contains(id)),
            "Unrequested tracks"
        );
        self.found.extend(ids);
        self.request = None;
        Ok(())
    }

    fn settle(&mut self) -> bool {
        if !self.next.is_empty() || self.request.is_some() || self.available == self.found {
            return false;
        }
        self.available.clone_from(&self.found);
        true
    }
}

impl Sharing {
    pub(super) fn check_files(
        &self,
        desk: &Desk,
        who: Actor,
        check: u64,
        ids: Vec<Id>,
    ) -> Result<()> {
        ensure!(ids.len() <= PAGE, "Too many files");
        let ids = ids
            .into_iter()
            .filter(|&id| self.permitted(desk, who, id, |r| r.dj))
            .collect();
        send_to(desk, self.room, who, Message::AvailableFiles { check, ids })
    }

    fn missing_for(&self, desk: &Desk, who: Actor) -> Vec<Id> {
        let data = desk.data.lock();
        let c = &data.catalog;
        if c.playlist_references.is_empty() {
            return vec![];
        }
        let excluded = c.excluded_edits();
        let entries = desk.lib.entries.read();
        let mut missing = HashSet::new();
        for list in c
            .public_lists()
            .filter(|l| l.key.starts_with("mine-") && self.rights(who, &l.key).browse)
        {
            for (id, row) in list.ids.iter().zip(&list.rows) {
                if c.playlist_references.contains_key(id)
                    && !excluded.contains(id)
                    && contributions::submitted(c, &list.key, id, row)
                    && let Ok(id) = Id::try_from(id.clone())
                    && !entries.contains_key(&id)
                {
                    missing.insert(id);
                }
            }
        }
        missing.into_iter().collect()
    }

    pub(super) fn refresh_matches(&mut self, desk: &Desk, events: &mut Vec<Value>, refresh: bool) {
        let peers: Vec<_> = self
            .peers
            .iter()
            .filter_map(|(&who, p)| p.search.refresh.then_some(who))
            .collect();
        for who in peers {
            let wanted = if self.peers[&who].search.playable {
                self.missing_for(desk, who)
            } else {
                vec![]
            };
            self.peers.get_mut(&who).unwrap().search.start(wanted);
        }
        for (&who, peer) in &mut self.peers {
            let _ = peer.search.send(desk, self.room, who);
            self.sources_changed |= peer.search.settle();
        }
        let changed = self.sources_changed && self.update_suppliers();
        if changed || (refresh && !self.suppliers.is_empty()) {
            events.push(json!({"op":"suppliers","files":self.suppliers}));
        }
    }

    fn update_suppliers(&mut self) -> bool {
        self.sources_changed = false;
        let mut sources = HashMap::new();
        for (&who, p) in &self.peers {
            for &id in p.accepted.iter().chain(&p.search.available) {
                let role = sources.entry(id).or_insert(who);
                // Keep an existing source as long as it is still available.
                if self.suppliers.get(&id) == Some(&who) {
                    *role = who;
                }
            }
        }
        if sources == self.suppliers {
            return false;
        }
        self.suppliers = sources;
        self.invalidate();
        true
    }
}
