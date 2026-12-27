//! Library messages are scoped to the sending DJ in the current room.
//! Keep incoming requests separate from replies to our own requests.
use super::*;
use selecta_desk::sharing::Track;

struct Remote<'a> {
    desk: &'a Arc<Desk>,
    room: u64,
    who: Actor,
    events: &'a mut Vec<Value>,
}
impl Remote<'_> {
    fn send(&self, msg: Message) -> Result<()> {
        send_to(self.desk, self.room, self.who, msg)
    }
}
impl Sharing {
    pub(super) fn message(
        &mut self,
        desk: &Arc<Desk>,
        me: Actor,
        who: Actor,
        msg: Message,
        events: &mut Vec<Value>,
    ) -> Result<()> {
        let mut remote = Remote {
            desk,
            room: self.room,
            who,
            events,
        };
        let peer = self.peers.get_mut(&who).context("DJ left")?;
        match msg {
            Message::Refresh => {
                peer.sent = None;
                Ok(())
            }
            Message::Hello { device, challenge } => peer.greet(
                &remote,
                self.identity.as_ref().unwrap(),
                me,
                &device,
                &challenge,
            ),
            Message::Proof { signature, device } => {
                if peer.authenticate(
                    &remote,
                    self.identity.as_ref().unwrap(),
                    me,
                    device,
                    &signature,
                ) {
                    self.epoch += 1;
                }
                Ok(())
            }
            Message::More { revision, offset } => {
                ensure!(revision == self.revision && offset > 0, "List changed");
                self.index(desk, who, offset)
            }
            Message::Fetch {
                key,
                revision,
                offset,
            } => self.fetch(&remote, key, revision, offset),
            Message::Listen { id } => self.preview(&remote, id),
            Message::Download { id, offset } => self.download(&remote, id, offset),
            Message::Add { key, ids } => self.add(&remote, &key, ids),
            reply => peer.receive(&mut remote, reply),
        }
    }
    fn fetch(
        &mut self,
        remote: &Remote<'_>,
        key: String,
        revision: u64,
        offset: usize,
    ) -> Result<()> {
        let desk = remote.desk;
        let identity = self.identity.as_ref().unwrap();

        // The library changed since. The new index is on its way.
        if revision != self.revision {
            return Ok(());
        }
        let scope = &self.lists.get(&key).context("Unavailable")?.key;
        ensure!(self.rights(remote.who, scope).browse, "Private");
        let ids = self
            .tracks
            .entry(key.clone())
            .or_insert_with(|| desk.shared_tracks(scope));
        ensure!(offset <= ids.len(), "Invalid offset");
        let (mut end, mut bytes, mut tracks) = (offset, 0, vec![]);
        for row in ids[offset..].iter().take(PAGE_TRACKS) {
            let track = if let Ok(id) = Id::try_from(row.clone()) {
                catalogue::song(desk, id)
            } else {
                let id = identity.row(row);
                self.unread.entry(id).or_insert_with(|| row.clone());
                desk.unread_track(row, id)
            };
            if let Some(track) = track {
                bytes += serde_json::to_vec(&track)?.len() + 1;
                if bytes > PAGE_BYTES {
                    break;
                }
                tracks.push(track);
            }
            end += 1;
        }
        remote.send(Message::Page {
            key,
            revision,
            offset,
            tracks,
            next: (end < ids.len()).then_some(end),
        })
    }
    fn preview(&mut self, remote: &Remote<'_>, id: Id) -> Result<()> {
        let (desk, who) = (remote.desk, remote.who);

        self.recall(desk, id);
        ensure!(self.permitted(desk, who, id, |r| r.preview), "Private");
        if self.read_first(who, id) {
            return Ok(());
        }
        let data = B64.encode(audio::preview(desk, id)?);
        ensure!(self.permitted(desk, who, id, |r| r.preview), "Private");
        remote.send(Message::Sound { id, data })
    }
    fn download(&mut self, remote: &Remote<'_>, id: Id, offset: u64) -> Result<()> {
        let (desk, who) = (remote.desk, remote.who);

        self.recall(desk, id);
        ensure!(self.permitted(desk, who, id, |r| r.download), "Private");
        if self.read_first(who, id) {
            return Ok(());
        }
        let (bytes, ext, total) = audio::read(desk, id, offset)?;
        ensure!(self.permitted(desk, who, id, |r| r.download), "Private");
        remote.send(Message::Bytes {
            id,
            offset,
            ext,
            total,
            data: B64.encode(bytes),
        })
    }
    fn add(&self, remote: &Remote<'_>, key: &str, ids: Vec<Id>) -> Result<()> {
        let scope = &self.lists.get(key).context("Unavailable")?.key;
        let rights = self.rights(remote.who, scope);
        ensure!(
            rights.browse
                && rights.contribute
                && scope.starts_with("mine-")
                && !ids.is_empty()
                && ids.len() <= 128,
            "Cannot add tracks"
        );
        catalogue::contribute(remote.desk, scope, ids)?;
        remote.send(Message::Done)
    }
}

impl Peer {
    fn greet(
        &mut self,
        remote: &Remote<'_>,
        identity: &identity::Identity,
        me: Actor,
        device: &str,
        challenge: &str,
    ) -> Result<()> {
        let signature = identity.sign(challenge, device, me, remote.who)?;
        remote.send(Message::Proof {
            signature,
            device: identity.public(),
        })?;
        if self.device.is_none() && self.hello.is_none() {
            remote.send(Message::Hello {
                device: identity.public(),
                challenge: self.challenge.clone(),
            })?;
            self.hello = Some(Instant::now());
        }
        Ok(())
    }
    fn authenticate(
        &mut self,
        remote: &Remote<'_>,
        identity: &identity::Identity,
        me: Actor,
        device: String,
        signature: &str,
    ) -> bool {
        if self.device.is_some()
            || !identity::verify(
                &device,
                &self.challenge,
                signature,
                &identity.public(),
                remote.who,
                me,
            )
        {
            return false;
        }
        self.device = Some(device);
        self.sent = None;
        true
    }
    fn receive(&mut self, remote: &mut Remote<'_>, reply: Message) -> Result<()> {
        match reply {
            Message::Index {
                revision,
                offset,
                lists,
                more,
            } => self.index(remote, revision, offset, lists, more)?,
            Message::Page {
                revision,
                key,
                offset,
                tracks,
                next,
            } => self.page(remote, key, revision, offset, tracks, next)?,
            Message::Sound { id, data } => {
                ensure!(
                    self.preview == Some(id) && data.len() <= 60000,
                    "Unexpected preview"
                );
                self.preview = None;
                remote
                    .events
                    .push(json!({"op":"sound","data":data,"owner":remote.who}));
            }
            Message::Bytes {
                id,
                offset,
                ext,
                total,
                data,
            } => self.bytes(remote, id, offset, &ext, total, data)?,
            Message::Opened { id, file } => self.opened(remote, id, file)?,
            Message::Done => remote.events.push(json!({"op":"added"})),
            Message::Denied => {
                self.fetching.clear();
                remote
                    .events
                    .push(json!({"op":"denied","owner":remote.who}));
            }
            _ => bail!("Unexpected library reply"),
        }
        Ok(())
    }
    fn index(
        &mut self,
        remote: &mut Remote<'_>,
        revision: u64,
        offset: usize,
        lists: Vec<Item>,
        more: bool,
    ) -> Result<()> {
        ensure!(
            lists.len() <= 40 && lists.iter().all(Item::valid),
            "Invalid library"
        );
        if offset == 0 {
            self.index = 0;
            self.revision = revision;
            self.fetching.clear();
        }
        ensure!(
            offset == self.index && revision == self.revision && offset < 20000,
            "Unexpected playlist page"
        );
        self.index += lists.len();
        remote.events.push(json!({"owner":remote.who,"op":"index","offset":offset,"lists":lists,"revision":revision,"more":more}));
        if more && !lists.is_empty() {
            remote.send(Message::More {
                revision,
                offset: self.index,
            })?
        }
        Ok(())
    }
    fn page(
        &mut self,
        remote: &mut Remote<'_>,
        key: String,
        revision: u64,
        offset: usize,
        tracks: Vec<Track>,
        next: Option<usize>,
    ) -> Result<()> {
        ensure!(
            revision == self.revision
                && self.fetching.get(&key) == Some(&offset)
                && valid_page(offset, &tracks, next),
            "Unexpected page"
        );
        if let Some(n) = next {
            remote.send(Message::Fetch {
                revision,
                key: key.clone(),
                offset: n,
            })?;
            self.fetching.insert(key.clone(), n);
        } else {
            self.fetching.remove(&key);
        }
        remote.events.push(
            json!({"owner":remote.who,"op":"page","key":key,"tracks":tracks,"more":next.is_some()}),
        );
        Ok(())
    }
    fn bytes(
        &mut self,
        remote: &mut Remote<'_>,
        id: Id,
        offset: u64,
        ext: &str,
        total: u64,
        data: String,
    ) -> Result<()> {
        let (expected, mut file, _) = self.download.take().context("No download")?;
        ensure!(expected == id, "Unexpected track");
        let bytes = B64.decode(data)?;
        if let Some(path) = file.append(offset, &bytes, ext, total)? {
            remote.events.push(json!({"op":"saved","path":path}));
        } else {
            remote.send(Message::Download {
                id,
                offset: offset + bytes.len() as u64,
            })?;
            self.download = Some((id, file, Instant::now()));
        }
        Ok(())
    }
    fn opened(&mut self, remote: &mut Remote<'_>, id: Id, file: Option<Id>) -> Result<()> {
        let listen = self.preview.take_if(|now| *now == id).is_some();
        let download = self.download.take_if(|(now, ..)| *now == id).is_some();
        remote
            .desk
            .mode
            .lock()
            .session()?
            .library_opened(remote.who, id, file)?;
        let Some(file) = file else {
            remote.events.push(json!({"op":"refused"}));
            return Ok(());
        };
        if let Some(device) = &self.device {
            remote.desk.row_is(&id.to_string(), file, device)?;
        }
        if listen {
            self.preview = Some(file);
            remote.send(Message::Listen { id: file })?;
        }
        if download {
            let to = audio::Download::new(remote.desk, file)?;
            self.download = Some((file, to, Instant::now()));
            remote.send(Message::Download {
                id: file,
                offset: 0,
            })?;
        }
        remote
            .events
            .push(json!({"op":"opened","id":id,"file":file}));
        Ok(())
    }
}
