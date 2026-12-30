//! One poll drains the room once. Validate its membership and any changed
//! grants before responding or publishing the events to the window.
use super::*;

struct Membership {
    room: u64,
    me: Actor,
    people: Vec<(Actor, String)>,
}
impl Membership {
    fn current(desk: &Desk) -> Self {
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
            Self {
                room: s.library_generation(),
                me,
                people,
            }
        } else {
            Self {
                room: 0,
                me: Actor::Solo,
                people: vec![],
            }
        }
    }
}
impl Peer {
    fn playlist_command(&self, desk: &Desk, v: &Value) -> Result<Message> {
        let key = field(v, "key")?;
        let revision = field(v, "revision")?;
        let request = field(v, "request")?;
        let mut change: selecta_desk::sharing::PlaylistChange = field(v, "change")?;
        if let selecta_desk::sharing::PlaylistChange::Append { ids, tracks } = &mut change {
            ensure!(
                tracks.is_empty() && (1..=128).contains(&ids.len()),
                "Choose up to 128 tracks"
            );
            if v["sharePlayback"] == true {
                ensure!(self.device.is_some(), "Wait for the DJ to connect");
                ensure!(
                    self.submitted.len() < 8,
                    "Wait for earlier changes to finish"
                );
                *tracks = ids
                    .iter()
                    .map(|id| contributions::offer(desk, *id))
                    .collect::<Result<_>>()?;
                ensure!(
                    serde_json::to_vec(tracks)?.len() + ids.len() * 70 <= PAGE_BYTES,
                    "Choose fewer tracks"
                );
            }
        }
        Ok(Message::Playlist {
            key,
            request,
            revision,
            change,
        })
    }

    fn command(&mut self, desk: &Desk, op: &str, v: &Value) -> Result<Message> {
        let msg = match op {
            "copies" => self.copies.start(self.revision),
            "fetch" => {
                let key: String = field(v, "key")?;
                ensure!(
                    key.len() == 64 && self.fetching.len() < 16,
                    "Too many open playlists"
                );
                self.fetching.insert(key.clone(), 0);
                Message::Fetch {
                    revision: self.revision,
                    key,
                    offset: 0,
                }
            }
            "preview" => {
                let id = field(v, "id")?;
                self.preview = Some(id);
                Message::Listen { id }
            }
            "download" => {
                let id = field(v, "id")?;
                ensure!(self.download.is_none(), "A download is already running");
                self.download = Some((id, audio::Download::new(desk, id)?, Instant::now()));
                Message::Download { id, offset: 0 }
            }
            "edit" => self.playlist_command(desk, v)?,
            "add" => Message::add_request(v)?,
            _ => bail!("Unknown sharing action"),
        };
        Ok(msg)
    }
}

impl Sharing {
    fn membership(&mut self, people: &[(Actor, String)]) {
        let count = self.peers.len();
        self.peers
            .retain(|role, _| people.iter().any(|(r, _)| r == role));
        if count != self.peers.len() {
            self.epoch += 1;
            self.sources_changed = true;
            self.invalidate();
            self.policy.rules.retain(|rule| {
                rule.audience
                    .strip_prefix("guest:")
                    .is_none_or(|g| self.peers.keys().any(|r| String::from(*r) == g))
            });
        }
        for (role, _) in people {
            self.peers.entry(*role).or_insert_with(|| {
                self.epoch += 1;
                Peer {
                    challenge: identity::challenge(),
                    ..Peer::default()
                }
            });
        }
    }
    fn incoming(
        &mut self,
        desk: &Arc<Desk>,
        me: Actor,
        messages: Vec<(Actor, Value)>,
        events: &mut Vec<Value>,
    ) {
        if !messages.is_empty() {
            self.last_transfer = Some(Instant::now());
        }
        for (who, body) in messages {
            if !self.peers.contains_key(&who) {
                continue;
            }
            if let Ok(msg) = serde_json::from_value::<Message>(body) {
                let refusal = match msg {
                    Message::Fetch { .. } | Message::Add { .. } => Some(Message::Denied),
                    Message::Listen { id } | Message::Download { id, .. } => {
                        Some(Message::Opened { id, file: None })
                    }
                    _ => None,
                };
                if self.message(desk, me, who, msg, events).is_err()
                    && let Some(refusal) = refusal
                {
                    let _ = send_to(desk, self.room, who, refusal);
                }
            }
        }
    }
    fn approve_loads(&mut self, desk: &Desk, loads: Vec<(Actor, usize, Id)>) {
        let room = self.room;
        for (who, side, id) in loads {
            self.recall(desk, id);
            if self.peers.contains_key(&who) && self.permitted(desk, who, id, |r| r.dj) {
                if self.read_first(who, id) {
                    continue;
                }
                let mode = desk.mode.lock();
                if let Ok(s) = mode.session()
                    && s.library_generation() == room
                {
                    let _ = s.approve_library_load(who, side, id);
                }
            } else {
                let _ = send_to(desk, room, who, Message::Opened { id, file: None });
            }
        }
    }
    fn participants(
        &mut self,
        desk: &Desk,
        people: Vec<(Actor, String)>,
        public: &str,
        events: &mut Vec<Value>,
    ) -> Vec<Value> {
        let room = self.room;
        let mut participants = vec![];
        for (role, name) in people {
            let peer = self.peers.get_mut(&role).unwrap();
            if peer
                .undo
                .as_ref()
                .is_some_and(collaboration::Removal::expired)
            {
                peer.undo = None;
            }
            peer.submitted
                .retain(|_, (at, _)| at.elapsed() < Duration::from_secs(15));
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
                        device: public.to_owned(),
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
                events.push(json!({"op":"refused"}));
            }
            participants.push(json!({"role":role,"name":name,"device":peer.device}));
            if peer.sent != Some(self.revision) && self.index(desk, role, 0).is_ok() {
                self.peers.get_mut(&role).unwrap().sent = Some(self.revision);
            }
        }

        participants
    }
    fn send_command(&mut self, desk: &Desk, op: &str, v: &Value) -> Result<()> {
        let room = self.room;
        ensure!(v["room"] == room, "Room changed");
        let who: Actor = field(v, "owner")?;
        let peer = self.peers.get_mut(&who).context("DJ disconnected")?;
        if op == "load" {
            let mode = desk.mode.lock();
            let s = mode.session()?;
            ensure!(s.library_generation() == room, "Room changed");
            let side = field(v, "side")?;
            s.request_library_track(
                who,
                side,
                field(v, "id")?,
                serde_json::from_value(v["replace"].clone())?,
            )?;
            // Never `noted`: end an earlier smart load's catch here.
            desk.midi.catch_at_zero(side, false);
            return Ok(());
        }
        let msg = peer.command(desk, op, v)?;
        let submitted = match &msg {
            Message::Playlist {
                request,
                change: selecta_desk::sharing::PlaylistChange::Append { ids, tracks },
                ..
            } if !tracks.is_empty() => Some((*request, ids.clone())),
            _ => None,
        };
        send_to(desk, room, who, msg)?;
        if let Some((request, ids)) = submitted {
            peer.submitted.insert(request, (Instant::now(), ids));
        }
        Ok(())
    }
    fn snapshot(
        &self,
        op: &str,
        participants: Vec<Value>,
        events: Vec<Value>,
        public: String,
    ) -> Value {
        let room = self.room;
        let transferring = self
            .last_transfer
            .is_some_and(|t| t.elapsed() < Duration::from_millis(400))
            || self.reading.is_some();
        let mut result = json!({"events":events,"room":room,"people":participants,"roomShare":self.room_share,"active":transferring});
        if op == "settings" {
            let mut lists = self
                .lists
                .values()
                .filter(|l| l.key != "all")
                .map(|l| json!({"key":l.key,"title":l.title,"folder":l.folder,"entries":l.entries}))
                .collect::<Vec<_>>();
            lists.sort_by(|a, b| a["title"].as_str().cmp(&b["title"].as_str()));
            result["settings"] = json!({"contributions":self.contributions.len(),"inRoom":self.room != 0,"epoch":self.epoch,"rules":self.policy.rules,"friends":self.policy.friends,"people":participants,"lists":lists,"device":public});
        }
        result
    }
    fn update_grants(&mut self, desk: &Desk, op: &str, v: &Value, me: Actor) -> Result<()> {
        let room = self.room;
        if op == "stop_contributions" {
            ensure!(room != 0 && v["room"] == room, "Room changed");
            self.contributions.clear();
            for (who, p) in &mut self.peers {
                p.submitted.clear();
                let _ = send_to(desk, room, *who, Message::Withdraw);
            }
        }
        if op == "room_share" {
            ensure!(
                room != 0 && v["room"] == room && me.shared(),
                "Room changed"
            );
            self.room_share = field(v, "enabled")?;
            self.invalidate();
        }
        Ok(())
    }

    // Read the inbox only once the request can return the resulting events to the window.
    fn collect_events(&mut self, desk: &Arc<Desk>, me: Actor, refresh: bool) -> Vec<Value> {
        let (messages, loads) = {
            let mode = desk.mode.lock();
            let Ok(s) = mode.session() else { return vec![] };
            if s.library_generation() != self.room {
                return vec![];
            }
            (s.drain_library(), s.drain_library_loads())
        };
        let mut events = vec![];
        self.incoming(desk, me, messages, &mut events);
        self.refresh_matches(desk, &mut events, refresh);
        self.approve_loads(desk, loads);
        self.read_asked(desk);
        if refresh {
            for &who in self.peers.keys() {
                if !events
                    .iter()
                    .any(|e| e["op"] == "index" && e["owner"] == json!(who))
                {
                    let _ = send_to(desk, self.room, who, Message::Refresh);
                }
            }
        }
        events
    }

    pub(in crate::desk) fn request(&mut self, desk: &Arc<Desk>, v: &Value) -> Result<Value> {
        if v["action"] == "voice" {
            return desk.mode.lock().session()?.voice_request(v);
        }
        self.open(desk)?;
        let op = v["action"].as_str().context("Choose a sharing action")?;

        let Membership { room, me, people } = Membership::current(desk);
        self.enter_room(room);
        self.update_grants(desk, op, v, me)?;
        self.membership(&people);
        self.refresh(desk);
        let review_downloads = op == "save" && !self.save(desk, v)?;
        if !matches!(
            op,
            "poll" | "save" | "settings" | "room_share" | "stop_contributions"
        ) {
            self.send_command(desk, op, v)?;
        }
        let mut events = self.collect_events(desk, me, op == "poll" && v["refresh"] == true);
        let public = self.identity.as_ref().unwrap().public();
        let participants = self.participants(desk, people, &public, &mut events);
        if op == "load" {
            return Ok(json!({"events":events,"room":room,"people":participants}));
        }
        let mut response = self.snapshot(op, participants, events, public);
        if review_downloads {
            response["reviewDownloads"] = json!(true);
        }
        Ok(response)
    }
}
