use super::*;
mod audio;
pub(super) mod catalogue;
mod identity;
mod policy;
#[cfg(test)]
mod tests;
use base64::{Engine, engine::general_purpose::STANDARD_NO_PAD as B64};
use policy::*;
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};

use selecta_desk::sharing::{Item, Message, Rights, first_page};
#[derive(Default)]
struct Peer {
    challenge: String,
    device: Option<String>,
    hello: Option<Instant>,
    sent: Option<u64>,
    index: usize,
    revision: u64,
    fetching: HashMap<String, usize>,
    preview: Option<Id>,
    download: Option<(Id, audio::Download, Instant)>,
}
#[derive(Default)]
pub(super) struct Sharing {
    policy: Policy,
    room_share: bool,
    identity: Option<identity::Identity>,
    room: u64,
    epoch: u64,
    peers: HashMap<Actor, Peer>,
    revision: u64,
    source: Option<u64>,
    last_transfer: Option<Instant>,
    lists: HashMap<String, catalogue::Offered>,
    /// Keys of `lists`, in the order of the DJ's own tree.
    order: Vec<String>,
    tracks: HashMap<String, Vec<Id>>,
}
fn wire_key(key: &str) -> String {
    hex::encode(Sha256::digest(key.as_bytes()))
}
fn send_to(desk: &Desk, room: u64, to: Actor, msg: Message) -> Result<()> {
    let body = serde_json::to_value(msg)?;
    let mode = desk.mode.lock();
    let s = mode.session()?;
    ensure!(s.library_generation() == room, "Room changed");
    s.send_library(to, body)
}
fn clean(s: &str, n: usize) -> bool {
    s.chars().count() <= n && !s.chars().any(char::is_control)
}
impl Sharing {
    fn open(&mut self, desk: &Desk) -> Result<()> {
        if self.identity.is_none() {
            let path = desk.root.join("sharing.json");
            if path.try_exists()? {
                let policy: Policy = serde_json::from_slice(&fs::read(path)?)?;
                policy.validate()?;
                self.policy = policy.persistent();
            }
            self.identity = Some(identity::Identity::open(&desk.root)?);
        }
        Ok(())
    }
    fn enter_room(&mut self, room: u64) {
        if self.room != room {
            self.room = room;
            self.room_share = false;
            self.epoch += 1;
            self.peers.clear();
            self.policy = self.policy.persistent();
        }
    }
    fn invalidate(&mut self) {
        self.revision += 1;
        self.tracks.clear();
    }
    fn refresh(&mut self, desk: &Desk) {
        let rev = catalogue::revision(desk);
        if self.source != Some(rev) {
            self.source = Some(rev);
            self.order.clear();
            self.lists.clear();
            for list in catalogue::lists(desk) {
                let key = wire_key(&list.key);
                if self.lists.insert(key.clone(), list).is_none() {
                    self.order.push(key);
                }
            }
            self.invalidate();
        }
    }
    fn rights(&self, who: Actor, scope: &str) -> Rights {
        self.policy
            .grant(
                scope,
                who,
                self.peers.get(&who).and_then(|p| p.device.as_deref()),
            )
            .unwrap_or_else(|| Rights {
                browse: self.room_share,
                preview: self.room_share,
                dj: self.room_share,
                ..Default::default()
            })
    }
    fn permitted(&self, desk: &Desk, who: Actor, id: Id, allow: fn(&Rights) -> bool) -> bool {
        catalogue::permitted(desk, id, |scope| {
            let r = self.rights(who, scope);
            r.browse && allow(&r)
        })
    }
    /// The lists this DJ may browse, in the order of the sharing DJ's tree.
    fn items(&self, who: Actor) -> Vec<Item> {
        self.order
            .iter()
            .filter_map(|key| {
                let list = self.lists.get(key)?;
                let mut rights = self.rights(who, &list.key);
                rights.contribute &= list.key.starts_with("mine-");
                rights.browse.then(|| Item {
                    key: key.clone(),
                    title: list.title.clone(),
                    folder: list.folder.clone(),
                    rights,
                })
            })
            .collect()
    }
    fn index(&self, desk: &Desk, who: Actor, offset: usize) -> Result<()> {
        let mut lists = self.items(who);
        ensure!(offset <= lists.len(), "Invalid page");
        lists.drain(..offset);
        let more = !first_page(&mut lists)?.is_empty();
        send_to(
            desk,
            self.room,
            who,
            Message::Index {
                revision: self.revision,
                offset,
                lists,
                more,
            },
        )
    }
    fn save(&mut self, desk: &Desk, v: &Value) -> Result<()> {
        ensure!(v["epoch"] == self.epoch, "People changed. Reopen Sharing.");
        let policy: Policy = field(v, "policy")?;
        policy.validate()?;
        for r in &policy.rules {
            if let Some(role) = r.audience.strip_prefix("guest:") {
                ensure!(
                    self.peers.keys().any(|a| String::from(*a) == role),
                    "This DJ left the room"
                );
            }
        }
        let mut temp = tempfile::NamedTempFile::new_in(&desk.root)?;
        serde_json::to_writer(temp.as_file_mut(), &policy.persistent())?;
        temp.as_file().sync_all()?;
        temp.persist(desk.root.join("sharing.json"))?;
        self.policy = policy;
        self.epoch += 1;
        self.invalidate();
        Ok(())
    }
    fn message(
        &mut self,
        desk: &Arc<Desk>,
        me: Actor,
        who: Actor,
        msg: Message,
        events: &mut Vec<Value>,
    ) -> Result<()> {
        let identity = self.identity.as_ref().unwrap();
        let room = self.room;
        let send = |m| send_to(desk, room, who, m);
        let peer = self.peers.get_mut(&who).context("DJ left")?;
        match msg {
            Message::Refresh => peer.sent = None,
            Message::Hello { device, challenge } => {
                let signature = identity.sign(&challenge, &device, me, who)?;
                send(Message::Proof {
                    signature,
                    device: identity.public(),
                })?;
                if peer.device.is_none() && peer.hello.is_none() {
                    send(Message::Hello {
                        device: identity.public(),
                        challenge: peer.challenge.clone(),
                    })?;
                    peer.hello = Some(Instant::now());
                }
            }
            Message::Proof { signature, device } => {
                if peer.device.is_none()
                    && identity::verify(
                        &device,
                        &peer.challenge,
                        &signature,
                        &identity.public(),
                        who,
                        me,
                    )
                {
                    peer.device = Some(device);
                    peer.sent = None;
                    self.epoch += 1;
                }
            }
            Message::More { revision, offset } => {
                ensure!(revision == self.revision && offset > 0, "List changed");
                self.index(desk, who, offset)?
            }
            Message::Index {
                revision,
                offset,
                lists,
                more,
            } => {
                ensure!(
                    lists.len() <= 40 && lists.iter().all(Item::valid),
                    "Invalid library"
                );
                if offset == 0 {
                    peer.index = 0;
                    peer.revision = revision;
                    peer.fetching.clear();
                }
                ensure!(
                    offset == peer.index && revision == peer.revision && offset < 20000,
                    "Unexpected playlist page"
                );
                peer.index += lists.len();
                events.push(json!({"owner":who,"op":"index","offset":offset,"lists":lists,"revision":revision,"more":more}));
                if more && !lists.is_empty() {
                    send(Message::More {
                        revision,
                        offset: peer.index,
                    })?
                }
            }
            Message::Fetch {
                key,
                revision,
                offset,
            } => {
                ensure!(revision == self.revision, "Refresh shared playlists");
                let scope = &self.lists.get(&key).context("Unavailable")?.key;
                ensure!(self.rights(who, scope).browse, "Private");
                let ids = self
                    .tracks
                    .entry(key.clone())
                    .or_insert_with(|| catalogue::tracks(desk, scope));
                ensure!(offset <= ids.len(), "Invalid offset");
                let end = (offset + 24).min(ids.len());
                let tracks = ids[offset..end]
                    .iter()
                    .filter_map(|&id| serde_json::from_value(catalogue::song(desk, id)?).ok())
                    .collect();
                send(Message::Page {
                    key,
                    revision,
                    offset,
                    tracks,
                    next: (end < ids.len()).then_some(end),
                })?;
            }
            Message::Page {
                key,
                revision,
                offset,
                tracks,
                next,
            } => {
                ensure!(
                    revision == peer.revision
                        && peer.fetching.get(&key) == Some(&offset)
                        && tracks.len() <= 24
                        && offset < 200000,
                    "Unexpected page"
                );
                ensure!(
                    tracks.iter().all(|t| clean(&t.title, 160)
                        && clean(&t.artist, 160)
                        && clean(&t.key, 32)
                        && t.marks.validate(MAX_FRAMES).is_ok()),
                    "Invalid tracks"
                );
                if let Some(n) = next {
                    ensure!(n == offset + 24, "Invalid page");
                    send(Message::Fetch {
                        revision,
                        key: key.clone(),
                        offset: n,
                    })?;
                    peer.fetching.insert(key.clone(), n);
                } else {
                    peer.fetching.remove(&key);
                }
                events.push(json!({"owner":who,"op":"page","key":key,"tracks":tracks,"more":next.is_some()}));
            }
            Message::Listen { id } => {
                ensure!(self.permitted(desk, who, id, |r| r.preview), "Private");
                let data = B64.encode(audio::preview(desk, id)?);
                ensure!(self.permitted(desk, who, id, |r| r.preview), "Private");
                send(Message::Sound { id, data })?;
            }
            Message::Sound { id, data } => {
                ensure!(
                    peer.preview == Some(id) && data.len() <= 60000,
                    "Unexpected preview"
                );
                peer.preview = None;
                events.push(json!({"op":"sound","data":data,"owner":who}));
            }
            Message::Download { id, offset } => {
                ensure!(self.permitted(desk, who, id, |r| r.download), "Private");
                let (bytes, ext, total) = audio::read(desk, id, offset)?;
                ensure!(self.permitted(desk, who, id, |r| r.download), "Private");
                send(Message::Bytes {
                    id,
                    offset,
                    ext,
                    total,
                    data: B64.encode(bytes),
                })?;
            }
            Message::Bytes {
                id,
                offset,
                ext,
                total,
                data,
            } => {
                let (expected, mut file, _) = peer.download.take().context("No download")?;
                ensure!(expected == id, "Unexpected track");
                let bytes = B64.decode(data)?;
                if let Some(path) = file.append(offset, &bytes, &ext, total)? {
                    events.push(json!({"op":"saved","path":path}));
                } else {
                    send(Message::Download {
                        id,
                        offset: offset + bytes.len() as u64,
                    })?;
                    peer.download = Some((id, file, Instant::now()));
                }
            }
            Message::Add { key, ids } => {
                let scope = &self.lists.get(&key).context("Unavailable")?.key;
                let rights = self.rights(who, scope);
                ensure!(
                    rights.browse
                        && rights.contribute
                        && scope.starts_with("mine-")
                        && !ids.is_empty()
                        && ids.len() <= 128,
                    "Cannot add tracks"
                );
                catalogue::contribute(desk, scope, ids)?;
                send(Message::Done)?;
            }
            Message::Done => events.push(json!({"op":"added"})),
            Message::Denied => {
                peer.fetching.clear();
                peer.download = None;
                peer.preview = None;
                events.push(json!({"op":"denied","owner":who}));
            }
        }
        Ok(())
    }
}
impl Sharing {
    /// Whether the whole library is shared with this room's DJs. Reads
    /// without draining messages, which belong to the screen's poll.
    /// Rules, friends and the DJs in the room with their verified devices,
    /// without draining messages (agent `GET /sharing`).
    pub(super) fn agent_view(&mut self, desk: &Desk) -> Result<Value> {
        self.open(desk)?;
        let people: Vec<Value> = self
            .peers
            .iter()
            .map(|(role, p)| json!({"role": role, "device": p.device}))
            .collect();
        Ok(json!({
            "epoch": self.epoch, "rules": self.policy.rules, "friends": self.policy.friends,
            "people": people, "room_share": self.room_share,
        }))
    }
    /// The panel's Save with the current epoch, without draining messages.
    pub(super) fn agent_save(&mut self, desk: &Desk, policy: Value) -> Result<()> {
        self.open(desk)?;
        self.save(desk, &json!({"epoch": self.epoch, "policy": policy}))
    }
    pub(super) fn room_share_in(&self, room: u64) -> bool {
        room != 0 && self.room == room && self.room_share
    }
    /// Share the whole library with this room's DJs, like the panel's
    /// switch, but without draining messages: the screen's poll answers.
    pub(super) fn share_room(&mut self, desk: &Desk, room: u64, on: bool) -> Result<()> {
        ensure!(room != 0, "Not in a room");
        self.open(desk)?;
        self.enter_room(room);
        if self.room_share != on {
            self.room_share = on;
            self.invalidate();
        }
        Ok(())
    }
    pub(super) fn request(&mut self, desk: &Arc<Desk>, v: &Value) -> Result<Value> {
        if v["action"] == "voice" {
            return desk.mode.lock().session()?.voice_request(v);
        }
        self.open(desk)?;
        let op = v["action"].as_str().context("Choose a sharing action")?;
        let (room, me, people, messages, loads) = {
            let mode = desk.mode.lock();
            if let Ok(s) = mode.session() {
                let roles = s.library_peers();
                let (me, people) = {
                    let status = s.status.lock();
                    (
                        status.role,
                        status
                            .group
                            .iter()
                            .flat_map(|g| g.people.iter())
                            .filter(|p| roles.contains(&p.role))
                            .map(|p| (p.role, p.name.clone()))
                            .collect::<Vec<_>>(),
                    )
                };
                (
                    s.library_generation(),
                    me,
                    people,
                    s.drain_library(),
                    s.drain_library_loads(),
                )
            } else {
                (0, Actor::Solo, vec![], vec![], vec![])
            }
        };
        self.enter_room(room);
        if op == "room_share" {
            ensure!(
                room != 0 && v["room"] == room && me.shared(),
                "Room changed"
            );
            self.room_share = field(v, "enabled")?;
            self.invalidate();
        }
        let count = self.peers.len();
        self.peers
            .retain(|role, _| people.iter().any(|(r, _)| r == role));
        if count != self.peers.len() {
            self.epoch += 1;
            self.policy.rules.retain(|rule| {
                rule.audience
                    .strip_prefix("guest:")
                    .is_none_or(|g| self.peers.keys().any(|r| String::from(*r) == g))
            });
        }
        for (role, _) in &people {
            self.peers.entry(*role).or_insert_with(|| {
                self.epoch += 1;
                Peer {
                    challenge: identity::challenge(),
                    ..Peer::default()
                }
            });
        }
        self.refresh(desk);
        if op == "save" {
            self.save(desk, v)?;
        }
        let mut events = vec![];
        if !messages.is_empty() {
            self.last_transfer = Some(Instant::now());
        }
        for (who, body) in messages {
            if !self.peers.contains_key(&who) {
                continue;
            }
            if let Ok(msg) = serde_json::from_value::<Message>(body) {
                let answer = matches!(
                    msg,
                    Message::Fetch { .. }
                        | Message::Listen { .. }
                        | Message::Download { .. }
                        | Message::Add { .. }
                );
                if self.message(desk, me, who, msg, &mut events).is_err() && answer {
                    let _ = send_to(desk, room, who, Message::Denied);
                }
            }
        }
        for (who, side, id) in loads {
            if self.peers.contains_key(&who) && self.permitted(desk, who, id, |r| r.dj) {
                let mode = desk.mode.lock();
                if let Ok(s) = mode.session()
                    && s.library_generation() == room
                {
                    let _ = s.approve_library_load(who, side, id);
                }
            } else {
                let _ = send_to(desk, room, who, Message::Denied);
            }
        }
        let public = self.identity.as_ref().unwrap().public();
        let mut participants = vec![];
        for (role, name) in people {
            let peer = self.peers.get_mut(&role).unwrap();
            if peer.device.is_none()
                && peer
                    .hello
                    .is_none_or(|t| t.elapsed() > Duration::from_secs(5))
            {
                let _ = send_to(
                    desk,
                    room,
                    role,
                    Message::Hello {
                        device: public.clone(),
                        challenge: peer.challenge.clone(),
                    },
                );
                peer.hello = Some(Instant::now());
            }
            if peer
                .download
                .as_ref()
                .is_some_and(|(_, _, t)| t.elapsed() > Duration::from_secs(20))
            {
                peer.download = None;
                events.push(json!({"op":"denied","owner":role}));
            }
            participants.push(json!({"role":role,"name":name,"device":peer.device}));
            if peer.sent != Some(self.revision) && self.index(desk, role, 0).is_ok() {
                self.peers.get_mut(&role).unwrap().sent = Some(self.revision);
            }
        }
        if !matches!(op, "poll" | "save" | "settings" | "room_share") {
            ensure!(v["room"] == room, "Room changed");
            let who: Actor = field(v, "owner")?;
            let peer = self.peers.get_mut(&who).context("DJ disconnected")?;
            let msg = match op {
                "fetch" => {
                    let key: String = field(v, "key")?;
                    ensure!(
                        key.len() == 64 && peer.fetching.len() < 16,
                        "Too many open playlists"
                    );
                    peer.fetching.insert(key.clone(), 0);
                    Message::Fetch {
                        revision: peer.revision,
                        key,
                        offset: 0,
                    }
                }
                "preview" => {
                    let id = field(v, "id")?;
                    peer.preview = Some(id);
                    Message::Listen { id }
                }
                "download" => {
                    let id = field(v, "id")?;
                    ensure!(peer.download.is_none(), "A download is already running");
                    peer.download = Some((id, audio::Download::new(desk, id)?, Instant::now()));
                    Message::Download { id, offset: 0 }
                }
                "add" => {
                    let ids: Vec<Id> = field(v, "ids")?;
                    ensure!(
                        !ids.is_empty() && ids.len() <= 128,
                        "Choose up to 128 tracks"
                    );
                    Message::Add {
                        key: field(v, "key")?,
                        ids,
                    }
                }
                "load" => {
                    let mode = desk.mode.lock();
                    let s = mode.session()?;
                    ensure!(s.library_generation() == room, "Room changed");
                    let side = field(v, "side")?;
                    s.request_library_load(who, side, field(v, "id")?)?;
                    // Never `noted`: end an earlier smart load's catch here.
                    desk.midi.catch_at_zero(side, false);
                    return Ok(json!({"events":events,"room":room,"people":participants}));
                }
                _ => bail!("Unknown sharing action"),
            };
            send_to(desk, room, who, msg)?;
        }
        let transferring = self
            .last_transfer
            .is_some_and(|t| t.elapsed() < Duration::from_millis(400));
        let mut result = json!({"events":events,"room":room,"people":participants,"roomShare":self.room_share,"active":transferring});
        if op == "settings" {
            let mut lists = self
                .lists
                .values()
                .filter(|l| l.key != "all")
                .map(|l| json!({"key":l.key,"title":l.title}))
                .collect::<Vec<_>>();
            lists.sort_by(|a, b| a["title"].as_str().cmp(&b["title"].as_str()));
            result["settings"] = json!({"epoch":self.epoch,"rules":self.policy.rules,"friends":self.policy.friends,"people":participants,"lists":lists,"device":public});
        }
        Ok(result)
    }
}
