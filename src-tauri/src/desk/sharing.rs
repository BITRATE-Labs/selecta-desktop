use super::*;
mod audio;
pub(super) mod catalogue;
mod collaboration;
mod contributions;
mod copies;
mod identity;
mod matching;
mod messages;
mod policy;
mod poll;
#[cfg(test)]
pub(super) mod tests;
use base64::{Engine, engine::general_purpose::STANDARD_NO_PAD as B64};
use policy::*;
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};

use crossbeam_channel::{Receiver, TryRecvError, bounded};
use selecta_desk::sharing::{
    CopyRequest, Item, Message, PAGE_BYTES, PAGE_TRACKS, Rights, first_page, valid_page,
};
#[derive(Default)]
struct Peer {
    undo: Option<collaboration::Removal>,
    search: matching::Search,
    accepted: std::collections::HashSet<Id>,
    submitted: HashMap<u32, (Instant, Vec<Id>)>,
    challenge: String,
    device: Option<String>,
    hello: Option<Instant>,
    sent: Option<u64>,
    index: usize,
    revision: u64,
    fetching: HashMap<String, usize>,
    copies: CopyRequest,
    offered: Option<copies::Offers>,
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
    /// Track ids and keys of linked rows nobody has loaded.
    tracks: HashMap<String, Vec<collaboration::SharedRow>>,
    contributions: std::collections::HashSet<Id>,
    suppliers: HashMap<Id, Actor>,
    sources_changed: bool,
    /// Those rows by the id the other DJs know them by.
    unread: HashMap<Id, String>,
    /// The revision whose rows are all in there.
    all_unread: Option<u64>,
    /// Rows a DJ asked for, to be read one at a time.
    asked: VecDeque<(Actor, Id)>,
    reading: Option<(Actor, Id, Receiver<Result<Id>>)>,
}
/// A room's owner knows this computer again when it asks to play.
pub(super) fn ask_as_device(root: &std::path::Path) {
    match identity::Identity::open(root) {
        Ok(device) => selecta_room::stage::ask_as(device.asker()),
        Err(e) => selecta_room::logs::line(&format!("room device key: {e:#}")),
    }
}
pub(super) fn wire_key(key: &str) -> String {
    hex::encode(Sha256::digest(key.as_bytes()))
}
fn send_to(desk: &Desk, room: u64, to: Actor, msg: Message) -> Result<()> {
    let body = serde_json::to_value(msg)?;
    let mode = desk.mode.lock();
    let s = mode.session()?;
    ensure!(s.library_generation() == room, "Room changed");
    s.send_library(to, body)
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
            self.contributions.clear();
            self.suppliers.clear();
            self.invalidate();
            self.epoch += 1;
            self.peers.clear();
            self.asked.clear();
            self.reading = None;
            self.policy = self.policy.persistent();
        }
    }
    fn invalidate(&mut self) {
        self.revision += 1;
        self.tracks.clear();
        for peer in self.peers.values_mut() {
            peer.offered = None;
        }
    }
    fn refresh(&mut self, desk: &Desk) {
        let rev = catalogue::revision(desk);
        if self.source != Some(rev) {
            self.source = Some(rev);
            for peer in self.peers.values_mut() {
                peer.search.refresh = true;
            }
            self.order.clear();
            self.lists.clear();
            for list in catalogue::lists(&desk.data.lock().catalog) {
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
        if self.contributions.contains(&id)
            && allow(&Rights {
                browse: true,
                preview: true,
                dj: true,
                ..Default::default()
            })
        {
            return catalogue::entry(desk, id).is_some();
        }
        let allow = |scope: &str| {
            let r = self.rights(who, scope);
            r.browse && allow(&r)
        };
        match self.unread.get(&id) {
            Some(row) => desk.may_ask(row, allow),
            None => catalogue::permitted(desk, id, allow),
        }
    }
    /// Read the next row a DJ asked for, away from this thread, and tell them
    /// which file it is. They ask again for that, so every later check is the
    /// one any track gets.
    fn read_asked(&mut self, desk: &Arc<Desk>) {
        if let Some((who, id, file)) = &self.reading {
            let file = match file.try_recv() {
                Err(TryRecvError::Empty) => return,
                Ok(Ok(file)) => Some(file),
                _ => None,
            };
            let _ = send_to(desk, self.room, *who, Message::Opened { id: *id, file });
            self.reading = None;
        }
        while let Some((who, id)) = self.asked.pop_front() {
            if let Some(row) = self.unread.get(&id).cloned()
                && self.peers.contains_key(&who)
            {
                let (tx, rx) = bounded(1);
                let desk = desk.clone();
                std::thread::spawn(move || tx.send(desk.read_for_room(&row)));
                self.reading = Some((who, id, rx));
                return;
            }
        }
    }
    /// A DJ can ask for a row they kept from an earlier room.
    fn recall(&mut self, desk: &Desk, id: Id) {
        if self.all_unread == Some(self.revision)
            || self.unread.contains_key(&id)
            || desk.lib.lookup(id).is_ok()
        {
            return;
        }
        self.all_unread = Some(self.revision);
        if let Some(identity) = &self.identity {
            let rows = desk.linked_rows().into_iter();
            self.unread
                .extend(rows.map(|row| (identity.row(&row), row)));
        }
    }
    /// Queue a row that must be read first. False for any other track.
    fn read_first(&mut self, who: Actor, id: Id) -> bool {
        let unread = self.unread.contains_key(&id);
        if unread && !self.asked.contains(&(who, id)) {
            self.asked.push_back((who, id));
        }
        unread
    }
    /// The lists this DJ may browse, in the order of the sharing DJ's tree.
    fn items(&self, who: Actor) -> Vec<Item> {
        self.order
            .iter()
            .filter_map(|key| {
                let list = self.lists.get(key)?;
                let mut rights = self.rights(who, &list.key);
                rights.contribute &= list.key.starts_with("mine-");
                rights.organize &= list.key.starts_with("mine-");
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
    /// False asks the caller to review original file downloads. Nothing
    /// changes on disk or in the room until that choice is confirmed.
    fn save(&mut self, desk: &Desk, v: &Value) -> Result<bool> {
        ensure!(v["epoch"] == self.epoch, "People changed. Reopen Sharing.");
        let policy: Policy = field(v, "policy")?;
        policy.validate()?;
        for r in &policy.rules {
            ensure!(r.audience != "here" || self.room != 0, "The room ended");
            if let Some(role) = r.audience.strip_prefix("guest:") {
                ensure!(
                    self.peers.keys().any(|a| String::from(*a) == role),
                    "This DJ left the room"
                );
            }
        }
        if v["confirmDownloads"] != true && policy.review_downloads(&self.policy) {
            return Ok(false);
        }
        let mut temp = tempfile::NamedTempFile::new_in(&desk.root)?;
        serde_json::to_writer(temp.as_file_mut(), &policy.persistent())?;
        temp.as_file().sync_all()?;
        temp.persist(desk.root.join("sharing.json"))?;
        if json!(self.policy.persistent()) != json!(policy.persistent()) {
            desk.preferences.touched("sharing.rules");
        }
        self.policy = policy;
        for peer in self.peers.values_mut() {
            peer.search.refresh = true;
            peer.undo = None;
        }
        self.epoch += 1;
        self.invalidate();
        Ok(true)
    }
}
impl Sharing {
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
    pub(super) fn agent_save(&mut self, desk: &Desk, policy: Value, downloads: bool) -> Result<()> {
        self.open(desk)?;
        ensure!(
            self.save(
                desk,
                &json!({"epoch": self.epoch, "policy": policy, "confirmDownloads": downloads})
            )?,
            "This can allow original file downloads. Confirm the DJ approved downloads for these audiences and send confirm_downloads."
        );
        Ok(())
    }
    /// Read the room switch without draining messages meant for the window.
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
}
