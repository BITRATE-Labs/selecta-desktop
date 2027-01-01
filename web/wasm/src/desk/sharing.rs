//! A browser joins as a session-only peer. No file paths or device grants.
use super::*;
use selecta_desk::sharing::{CopyRequest, Item, Message, Track, valid_page};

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
    copies: CopyRequest,
    preview: Option<Id>,
}

struct Delivery<'a> {
    owner: Actor,
    events: &'a mut Vec<Value>,
}

fn playlist_command(v: &Value) -> Result<Message> {
    Ok(Message::Playlist {
        key: field(v, "key")?,
        request: field(v, "request")?,
        revision: field(v, "revision")?,
        change: field(v, "change")?,
    })
}

fn valid_preview(data: &str) -> bool {
    data.len() <= 60000
        && data.len() % 4 != 1
        && data
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/'))
}

impl Peer {
    fn command(
        &mut self,
        s: &Session,
        owner: Actor,
        action: &str,
        v: &Value,
        match_loudness: bool,
    ) -> Result<()> {
        match action {
            "copies" => send(s, owner, self.copies.start(self.revision)),
            "fetch" => send(
                s,
                owner,
                self.fetch(v["key"].as_str().context("Choose a playlist")?)?,
            ),
            "load" => selecta_desk::request_shared_track(s, owner, v, match_loudness).map(|_| ()),
            "preview" => {
                let id = field(v, "id")?;
                send(s, owner, Message::Listen { id })?;
                self.preview = Some(id);
                Ok(())
            }
            "edit" => send(s, owner, playlist_command(v)?),
            "add" => send(s, owner, Message::add_request(v)?),
            _ => bail!("Choose a shared playlist"),
        }
    }

    fn fetch(&mut self, key: &str) -> Result<Message> {
        ensure!(self.keys.contains(key), "Refresh shared playlists");
        self.fetching.insert(key.to_owned(), 0);
        Ok(Message::Fetch {
            revision: self.revision,
            key: key.to_owned(),
            offset: 0,
        })
    }
    fn index(
        &mut self,
        delivery: Delivery<'_>,
        revision: u64,
        offset: usize,
        mut lists: Vec<Item>,
        more: bool,
    ) -> Result<Option<Message>> {
        let Delivery { owner, events } = delivery;
        ensure!(
            lists.len() <= 40 && offset < 20000 && lists.iter().all(Item::valid),
            "Invalid shared playlist"
        );
        if offset == 0 {
            *self = Self {
                revision,
                preview: self.preview,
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
        events.push(json!({"op":"index","owner":owner,"revision":revision,"offset":offset,"lists":lists,"more":more}));
        if more && !lists.is_empty() {
            return Ok(Some(Message::More {
                revision,
                offset: self.index,
            }));
        }
        Ok(None)
    }
    fn page(
        &mut self,
        delivery: Delivery<'_>,
        revision: u64,
        key: String,
        offset: usize,
        tracks: Vec<Track>,
        next: Option<usize>,
    ) -> Result<Option<Message>> {
        let Delivery { owner, events } = delivery;
        ensure!(
            revision == self.revision
                && self.fetching.get(&key) == Some(&offset)
                && valid_page(offset, &tracks, next),
            "Unexpected track page"
        );
        events.push(
            json!({"op":"page","owner":owner,"key":key,"tracks":tracks,"more":next.is_some()}),
        );
        if let Some(offset) = next {
            self.fetching.insert(key.clone(), offset);
            return Ok(Some(Message::Fetch {
                revision,
                key,
                offset,
            }));
        }
        self.fetching.remove(&key);
        Ok(None)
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
                lists,
                more,
            } => return self.index(Delivery { owner, events }, revision, offset, lists, more),
            Message::Copies(page) => {
                if self.copies.accept(&page) {
                    events.push(json!({"op":"copies","owner":owner,"page":page}));
                    return Ok(page.following());
                }
            }
            Message::Page {
                revision,
                key,
                offset,
                tracks,
                next,
            } => {
                return self.page(
                    Delivery { owner, events },
                    revision,
                    key,
                    offset,
                    tracks,
                    next,
                );
            }
            Message::Sound { id, data } => {
                ensure!(
                    self.preview == Some(id) && valid_preview(&data),
                    "Unexpected preview"
                );
                self.preview = None;
                events.push(json!({"op":"sound","owner":owner,"data":data}));
            }
            Message::Edited { request, result } => {
                events.push(json!({"op":"edited","owner":owner,"request":request,"result":result}))
            }
            Message::Done => events.push(json!({"op":"added"})),
            Message::Opened { id, file } => {
                let listen = self.preview.take_if(|now| *now == id).is_some();
                events.push(match file {
                    Some(file) => json!({"op":"opened","id":id,"file":file}),
                    None => json!({"op":"refused"}),
                });
                if listen && let Some(id) = file {
                    self.preview = Some(id);
                    return Ok(Some(Message::Listen { id }));
                }
            }
            Message::Denied => {
                self.copies = CopyRequest::default();
                self.fetching.clear();
                events.push(json!({"op":"denied","owner":owner}));
            }
            _ => {}
        }
        Ok(None)
    }
}
fn send(s: &Session, owner: Actor, msg: Message) -> Result<()> {
    s.send_library(owner, serde_json::to_value(msg)?)
}
impl BrowserCrates {
    fn membership(&mut self, s: &Session, room: u64) -> (Vec<Actor>, Vec<Value>) {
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
        (roles, people)
    }
    fn drain(&mut self, s: &Session) -> Vec<Value> {
        let mut events = vec![];
        for (owner, body) in s.drain_library() {
            let Ok(msg) = serde_json::from_value(body) else {
                continue;
            };
            if let Message::Opened { id, file } = msg {
                let _ = s.library_opened(owner, id, file);
            }
            let peer = self.peers.entry(owner).or_default();
            if let Ok(Some(reply)) = peer.receive(owner, msg, &mut events)
                && send(s, owner, reply).is_err()
            {
                peer.fetching.clear();
                events.push(json!({"op":"denied","owner":owner}));
            }
        }
        events
    }
    fn refresh(&mut self, s: &Session, roles: Vec<Actor>, events: &[Value], refresh: bool) {
        // Admission may complete before the other DJ is live. Ask once
        // when they become eligible, including after a local reconnect.
        for owner in roles {
            let peer = self.peers.entry(owner).or_default();
            if !peer.requested || refresh {
                peer.requested = events
                    .iter()
                    .any(|e| e["op"] == "index" && e["owner"] == json!(owner))
                    || send(s, owner, Message::Refresh).is_ok();
            }
        }
    }
    pub(super) fn request(
        &mut self,
        s: &Session,
        v: &Value,
        match_loudness: bool,
    ) -> Result<Value> {
        if v["action"] == "voice" {
            return s.voice_request(v);
        }
        let room = s.library_generation();
        let (roles, people) = self.membership(s, room);
        let action = v["action"].as_str().context("Choose a sharing action")?;
        if action != "poll" {
            ensure!(v["room"] == self.room, "Room changed");
            let owner = field(v, "owner")?;
            let peer = self.peers.get_mut(&owner).context("DJ disconnected")?;
            peer.command(s, owner, action, v, match_loudness)?;
        }
        // A failed command must leave unrelated replies for the next poll.
        let events = self.drain(s);
        self.refresh(s, roles, &events, v["refresh"] == true);
        for (owner, _, id) in s.drain_library_loads() {
            let _ = send(s, owner, Message::Opened { id, file: None });
        }
        Ok(json!({"events":events,"room":room,"people":people,"active":!events.is_empty()}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn index(revision: u64) -> Message {
        Message::Index {
            revision,
            offset: 0,
            more: false,
            lists: vec![Item {
                key: "a".repeat(64),
                title: "Set".into(),
                folder: vec!["Rekordbox".into()],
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
        assert_eq!(events[0]["more"], false);
        assert_eq!(events[0]["lists"][0]["folder"], json!(["Rekordbox"]));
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
    fn a_preview_waits_until_its_owner_has_read_the_file() {
        let (row, file) = (Id([1; 32]), Id([2; 32]));
        let mut peer = Peer {
            preview: Some(row),
            ..Default::default()
        };
        let mut events = vec![];
        let mut get = |msg| peer.receive(Actor::Host, msg, &mut events).unwrap();
        let opened = |file| Message::Opened { id: row, file };
        let again = get(opened(Some(file)));
        assert!(matches!(again, Some(Message::Listen { id }) if id == file));
        // The owner's library has one more track now, so a new index follows.
        get(index(5));
        let data = "abcd".into();
        get(Message::Sound { id: file, data });
        get(opened(None));
        let ops: Vec<_> = events.iter().map(|e| &e["op"]).collect();
        assert_eq!(ops, ["opened", "index", "sound", "refused"]);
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
