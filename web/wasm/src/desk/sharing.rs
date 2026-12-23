//! A browser joins as a session-only peer. No file paths or device grants.
use super::*;
use selecta_desk::sharing::Message;

#[derive(Default)]
pub(super) struct BrowserCrates {
    room: u64,
    peers: HashMap<Actor, Peer>,
}
#[derive(Default)]
struct Peer {
    requested: bool,
    revision: u64,
    index: usize,
    keys: HashSet<String>,
    fetching: HashMap<String, usize>,
    preview: Option<Id>,
}
fn clean(text: &str, max: usize) -> bool {
    text.chars().count() <= max && !text.chars().any(char::is_control)
}

impl Peer {
    fn fetch(&mut self, key: &str) -> Result<Message> {
        ensure!(self.keys.contains(key), "Refresh shared playlists");
        self.fetching.insert(key.to_owned(), 0);
        Ok(Message::Fetch {
            revision: self.revision,
            key: key.to_owned(),
            offset: 0,
        })
    }
    fn receive(
        &mut self,
        owner: Actor,
        msg: Message,
        events: &mut Vec<Value>,
    ) -> Result<Option<Message>> {
        match msg {
            Message::Index {
                revision,
                offset,
                mut lists,
                more,
            } => {
                ensure!(
                    lists.len() <= 40
                        && offset < 20000
                        && lists
                            .iter()
                            .all(|i| i.key.len() == 64 && clean(&i.title, 120) && i.rights.browse),
                    "Invalid shared playlist"
                );
                if offset == 0 {
                    *self = Self {
                        revision,
                        ..Default::default()
                    };
                }
                ensure!(
                    revision == self.revision && offset == self.index,
                    "Unexpected playlist index"
                );
                for item in &mut lists {
                    item.rights.download = false;
                    self.keys.insert(item.key.clone());
                }
                self.index += lists.len();
                events.push(json!({"op":"index","owner":owner,"revision":revision,"offset":offset,"lists":lists}));
                if more && !lists.is_empty() {
                    return Ok(Some(Message::More {
                        revision,
                        offset: self.index,
                    }));
                }
            }
            Message::Page {
                revision,
                key,
                offset,
                tracks,
                next,
            } => {
                ensure!(
                    revision == self.revision
                        && self.fetching.get(&key) == Some(&offset)
                        && offset < 200000
                        && tracks.len() <= 24
                        && next.is_none_or(|n| n == offset + 24),
                    "Unexpected track page"
                );
                ensure!(
                    tracks.iter().all(|t| clean(&t.title, 160)
                        && clean(&t.artist, 160)
                        && clean(&t.key, 32)
                        && t.marks.validate(MAX_FRAMES).is_ok()),
                    "Invalid track metadata"
                );
                events.push(json!({"op":"page","owner":owner,"key":key,"tracks":tracks,"more":next.is_some()}));
                if let Some(offset) = next {
                    self.fetching.insert(key.clone(), offset);
                    return Ok(Some(Message::Fetch {
                        revision,
                        key,
                        offset,
                    }));
                }
                self.fetching.remove(&key);
            }
            Message::Sound { id, data } => {
                ensure!(
                    self.preview == Some(id)
                        && data.len() <= 60000
                        && data.len() % 4 != 1
                        && data
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/')),
                    "Unexpected preview"
                );
                self.preview = None;
                events.push(json!({"op":"sound","owner":owner,"data":data}));
            }
            Message::Done => events.push(json!({"op":"added"})),
            Message::Denied => {
                self.preview = None;
                self.fetching.clear();
                events.push(json!({"op":"denied","owner":owner}));
            }
            _ => {}
        }
        Ok(None)
    }
}
impl BrowserCrates {
    pub(super) fn request(&mut self, s: &Session, v: &Value) -> Result<Value> {
        if v["action"] == "voice" {
            return s.voice_request(v);
        }
        let room = s.library_generation();
        if room != self.room {
            self.room = room;
            self.peers.clear();
        }
        let roles = s.library_peers();
        self.peers.retain(|role, _| roles.contains(role));
        let people = s
            .status
            .lock()
            .group
            .iter()
            .flat_map(|g| &g.people)
            .filter(|p| roles.contains(&p.role))
            .map(|p| json!({"role":p.role,"name":p.name}))
            .collect::<Vec<_>>();
        let mut events = vec![];
        let send = |owner, msg| s.send_library(owner, serde_json::to_value(msg)?);
        for (owner, body) in s.drain_library() {
            let Ok(msg) = serde_json::from_value(body) else {
                continue;
            };
            let peer = self.peers.entry(owner).or_default();
            if let Ok(Some(reply)) = peer.receive(owner, msg, &mut events)
                && send(owner, reply).is_err()
            {
                peer.fetching.clear();
                events.push(json!({"op":"denied","owner":owner}));
            }
        }
        // Admission may complete before the other DJ is live. Ask once
        // when they become eligible, including after a local reconnect.
        for owner in roles {
            let peer = self.peers.entry(owner).or_default();
            if !peer.requested || v["refresh"] == true {
                peer.requested = events
                    .iter()
                    .any(|e| e["op"] == "index" && e["owner"] == json!(owner))
                    || send(owner, Message::Refresh).is_ok();
            }
        }
        for (owner, _, _) in s.drain_library_loads() {
            let _ = send(owner, Message::Denied);
        }
        let action = v["action"].as_str().context("Choose a sharing action")?;
        if action != "poll" {
            ensure!(v["room"] == room, "Room changed");
            let owner = field(v, "owner")?;
            let peer = self.peers.get_mut(&owner).context("DJ disconnected")?;
            match action {
                "fetch" => send(
                    owner,
                    peer.fetch(v["key"].as_str().context("Choose a playlist")?)?,
                )?,
                "load" => s.request_library_load(owner, field(v, "side")?, field(v, "id")?)?,
                "preview" => {
                    let id = field(v, "id")?;
                    send(owner, Message::Listen { id })?;
                    peer.preview = Some(id);
                }
                "add" => send(
                    owner,
                    Message::Add {
                        key: field(v, "key")?,
                        ids: field(v, "ids")?,
                    },
                )?,
                _ => bail!("Choose a shared playlist"),
            }
        }
        Ok(json!({"events":events,"room":room,"people":people,"active":!events.is_empty()}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use selecta_desk::sharing::Item;
    fn index(revision: u64) -> Message {
        Message::Index {
            revision,
            offset: 0,
            more: false,
            lists: vec![Item {
                key: "a".repeat(64),
                title: "Set".into(),
                rights: selecta_desk::sharing::Rights {
                    browse: true,
                    download: true,
                    ..Default::default()
                },
            }],
        }
    }
    #[test]
    fn refreshed_index_revokes_pending_pages_and_never_offers_file_downloads() {
        let mut peer = Peer::default();
        let key = "a".repeat(64);
        let mut events = vec![];
        peer.receive(Actor::Host, index(3), &mut events).unwrap();
        assert_eq!(events[0]["lists"][0]["download"], false);
        peer.fetch(&key).unwrap();
        peer.receive(Actor::Host, index(4), &mut events).unwrap();
        assert!(
            peer.receive(
                Actor::Host,
                Message::Page {
                    key,
                    revision: 3,
                    offset: 0,
                    tracks: vec![],
                    next: None
                },
                &mut events
            )
            .is_err()
        );
        assert_eq!(events.len(), 2);
    }
    #[test]
    fn unrequested_pages_and_previews_are_ignored() {
        let mut peer = Peer::default();
        let mut events = vec![];
        assert!(peer.fetch("unknown").is_err());
        assert!(
            peer.receive(
                Actor::Host,
                Message::Sound {
                    id: Id::default(),
                    data: "abc".into()
                },
                &mut events
            )
            .is_err()
        );
        assert!(events.is_empty());
    }
}
