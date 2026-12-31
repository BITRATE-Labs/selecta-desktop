//! Ephemeral, directed metadata. Neither messages nor approvals enter the room journal.
use super::*;
use serde_json::Value;
mod voice;

pub(super) const MAX_BYTES: usize = 64 * 1024;
const MAX_MESSAGES: usize = 64;

impl Person {
    pub(super) fn can_share(&self) -> bool {
        self.connected && self.live && self.access != Access::Listener
    }
}

/// The requester's decision applies to one revision, never to the next track.
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryReplacement {
    pub before: u64,
    pub mute: bool,
    #[serde(default)]
    pub off_master_only: bool,
}

#[derive(Clone, Copy)]
struct Asked {
    owner: Actor,
    id: Id,
    rev: u64,
    replace: Option<LibraryReplacement>,
    match_loudness: bool,
}

#[derive(Default)]
pub(crate) struct LibraryMail {
    voice: VecDeque<(Actor, String)>,
    messages: VecDeque<(Actor, String)>,
    requests: VecDeque<(Actor, usize, Id)>,
    /// The last load asked for on each deck, and the deck's revision then.
    asked: [Option<Asked>; DECKS],
}

impl LibraryMail {
    pub(super) fn receive(&mut self, from: Actor, body: String) {
        if body.starts_with("{\"voice_v1\":") {
            self.receive_voice(from, body);
            return;
        }
        if body.len() <= MAX_BYTES {
            if self.messages.len() >= MAX_MESSAGES {
                self.messages.pop_front();
            }
            self.messages.push_back((from, body));
        }
    }

    pub(super) fn request(&mut self, from: Actor, side: usize, id: Id) {
        self.requests.retain(|&(a, i, _)| (a, i) != (from, side));
        if self.requests.len() >= MAX_MESSAGES {
            self.requests.pop_front();
        }
        self.requests.push_back((from, side, id));
    }
}

impl Session {
    /// Process-local identity. Zero outside shared rooms. Never use an invite as a cache key.
    pub fn library_generation(&self) -> u64 {
        self.library_generation
    }

    pub fn library_peers(&self) -> Vec<Actor> {
        let s = self.status.lock();
        let Some(g) = &s.group else { return vec![] };
        if !s.online || !g.people.iter().any(|p| p.role == s.role && p.can_share()) {
            return vec![];
        }
        g.people
            .iter()
            .filter(|p| p.role != s.role && p.can_share())
            .map(|p| p.role)
            .collect()
    }

    fn library_action(&self, to: Actor, action: Local) -> Result<()> {
        ensure!(
            self.library_peers().contains(&to),
            "Choose a connected DJ with library sharing"
        );
        self.stage_action(action)
    }

    pub fn send_library(&self, to: Actor, body: Value) -> Result<()> {
        let body = serde_json::to_string(&body)?;
        ensure!(body.len() <= MAX_BYTES, "Library page exceeds 64 KiB");
        self.library_action(to, Local::Library(to, body))
    }

    pub fn drain_library(&self) -> Vec<(Actor, Value)> {
        let peers = self.library_peers();
        let messages = std::mem::take(&mut self.library_mail.lock().messages);
        messages
            .into_iter()
            .filter(|(a, _)| peers.contains(a))
            .filter_map(|(a, body)| Some((a, serde_json::from_str(&body).ok()?)))
            .collect()
    }

    pub fn request_library_load(&self, owner: Actor, side: usize, id: Id) -> Result<()> {
        self.request_library_track(owner, side, id, None, false)
    }

    pub fn request_library_track(
        &self,
        owner: Actor,
        side: usize,
        id: Id,
        replace: Option<LibraryReplacement>,
        match_loudness: bool,
    ) -> Result<()> {
        ensure!(
            side < DECKS && id != Id::default(),
            "Choose a track and deck"
        );
        let plan = self.planned();
        let rev = plan.decks[side].rev;
        if let Some(r) = replace {
            ensure!(r.before == rev && plan.decks[side].playing, "Deck changed");
            if r.off_master_only {
                let live = self.live.lock();
                ensure!(
                    !plan.on_master(side) && !live.mix.board.on_master(side),
                    "Deck is on Master"
                );
            }
        }
        self.library_mail.lock().asked[side] = Some(Asked {
            owner,
            id,
            rev,
            replace,
            match_loudness,
        });
        self.library_action(
            owner,
            Local::LibraryRequest(owner, side, id, rev, replace, match_loudness),
        )
    }

    /// The owner had to read this track first. Ask again for the file it is,
    /// on each deck that still waits for it. None of them waits for a refusal.
    pub fn library_opened(&self, owner: Actor, id: Id, file: Option<Id>) -> Result<()> {
        let asked = self
            .library_mail
            .lock()
            .asked
            .each_mut()
            .map(|load| load.take_if(|item| (item.owner, item.id) == (owner, id)));
        for (side, item) in asked.into_iter().enumerate() {
            if let Some(file) = file
                && let Some(item) = item.filter(|a| self.planned().decks[side].rev == a.rev)
            {
                self.library_action(
                    owner,
                    Local::LibraryRequest(
                        owner,
                        side,
                        file,
                        item.rev,
                        item.replace,
                        item.match_loudness,
                    ),
                )?;
            }
        }
        Ok(())
    }

    pub fn drain_library_loads(&self) -> Vec<(Actor, usize, Id)> {
        let peers = self.library_peers();
        self.library_mail
            .lock()
            .requests
            .drain(..)
            .filter(|(a, _, _)| peers.contains(a))
            .collect()
    }

    /// Call only after checking this DJ's current grant for this exact track.
    pub fn approve_library_load(&self, requester: Actor, side: usize, id: Id) -> Result<()> {
        ensure!(
            side < DECKS && id != Id::default(),
            "Choose a track and deck"
        );
        self.library_action(requester, Local::LibraryApproval(requester, side, id))
    }
}
