//! Library messages are scoped to the sending DJ in the current room.
//! Keep incoming requests separate from replies to our own requests.
use super::*;
use selecta_desk::sharing::{CopyPage, PlaylistChange, PlaylistResult, Track};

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
        let remote = Remote {
            desk,
            room: self.room,
            who,
            events,
        };
        let peer = self.peers.get_mut(&who).context("DJ left")?;
        match msg {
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
            Message::Add { key, ids } => {
                self.add(&remote, &key, ids)?;
                self.refresh(desk);
                Ok(())
            }
            Message::Playlist {
                key,
                request,
                revision,
                change,
            } => self.playlist_reply(&remote, &key, request, revision, change),
            Message::Edited { request, result } => {
                if let Some(ids) = peer.submission(request, &result) {
                    self.contributions.extend(ids);
                }
                remote
                    .events
                    .push(json!({"op":"edited","owner":who,"request":request,"result":result}));
                Ok(())
            }
            Message::Withdraw => {
                self.sources_changed |= peer.withdraw();
                Ok(())
            }
            msg => self.library_message(remote, msg),
        }
    }
    fn library_message(&mut self, mut remote: Remote<'_>, msg: Message) -> Result<()> {
        let desk = remote.desk;
        let who = remote.who;
        match msg {
            Message::More { revision, offset } => {
                ensure!(revision == self.revision && offset > 0, "List changed");
                self.index(desk, who, offset)
            }
            Message::FindCopies {
                revision,
                offset,
                recordings,
            } => self.offer_copies(desk, who, revision, offset, recordings),
            Message::Fetch {
                key,
                revision,
                offset,
            } => self.fetch(&remote, key, revision, offset),
            Message::Listen { id } => self.preview(&remote, id),
            Message::Download { id, offset } => self.download(&remote, id, offset),
            Message::CheckFiles { check, ids } => self.check_files(desk, who, check, ids),
            reply => self
                .peers
                .get_mut(&who)
                .context("DJ left")?
                .receive(&mut remote, reply),
        }
    }

    fn playlist_reply(
        &mut self,
        remote: &Remote<'_>,
        key: &str,
        request: u32,
        revision: u64,
        change: PlaylistChange,
    ) -> Result<()> {
        let Remote { desk, who, .. } = *remote;
        let result = self
            .edit(desk, who, key, request, revision, change)
            .unwrap_or(PlaylistResult::Failed);
        self.refresh(desk);
        if result == PlaylistResult::Stale {
            self.peers.get_mut(&who).unwrap().sent = None;
        }
        remote.send(Message::Edited { request, result })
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
            .or_insert_with(|| collaboration::rows(desk, scope));
        ensure!(offset <= ids.len(), "Invalid offset");
        let (mut end, mut bytes, mut tracks) = (offset, 0, vec![]);
        for row in ids[offset..].iter().take(PAGE_TRACKS) {
            let track = if let Ok(id) = Id::try_from(row.id.clone()) {
                catalogue::song(desk, id).or_else(|| {
                    contributions::reference(desk, &self.suppliers, scope, id, row.row.as_deref()?)
                })
            } else {
                let id = identity.row(&row.id);
                self.unread.entry(id).or_insert_with(|| row.id.clone());
                desk.unread_track(&row.id, id)
            };
            if let Some(mut track) = track {
                track.room_row.clone_from(&row.row);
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
    fn submission(&mut self, request: u32, result: &PlaylistResult) -> Option<Vec<Id>> {
        let (at, ids) = self.submitted.remove(&request)?;
        (result == &PlaylistResult::Saved && at.elapsed() < Duration::from_secs(15)).then_some(ids)
    }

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
        self.offered = None;
        self.sent = None;
        true
    }
    fn withdraw(&mut self) -> bool {
        if self.accepted.is_empty() {
            return false;
        }
        self.accepted.clear();
        self.search.refresh = true;
        true
    }
    fn receive(&mut self, remote: &mut Remote<'_>, reply: Message) -> Result<()> {
        match reply {
            Message::Refresh => self.sent = None,
            Message::AvailableFiles { check, ids } => return self.search.checked(check, ids),
            Message::Index {
                revision,
                offset,
                lists,
                more,
            } => return self.index(remote, revision, offset, lists, more),
            Message::Copies(page) => return self.receive_copies(remote, page),
            Message::Page {
                revision,
                key,
                offset,
                tracks,
                next,
            } => return self.page(remote, key, revision, offset, tracks, next),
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
            } => return self.bytes(remote, id, offset, &ext, total, data),
            Message::Opened { id, file } => return self.opened(remote, id, file),
            Message::Done => remote.events.push(json!({"op":"added"})),
            Message::Denied => {
                self.copies = CopyRequest::default();
                self.fetching.clear();
                remote
                    .events
                    .push(json!({"op":"denied","owner":remote.who}));
            }
            _ => bail!("Unexpected library reply"),
        }
        Ok(())
    }
    fn receive_copies(&mut self, remote: &mut Remote<'_>, page: CopyPage) -> Result<()> {
        if self.copies.accept(&page) {
            remote
                .events
                .push(json!({"op":"copies", "owner":remote.who, "page":page}));
            if let Some(next) = page.following() {
                remote.send(next)?;
            }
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
            self.search.playable = false;
            self.revision = revision;
            self.copies = CopyRequest::default();
            self.fetching.clear();
        }
        ensure!(
            offset == self.index && revision == self.revision && offset < 20000,
            "Unexpected playlist page"
        );
        self.search.playable |= lists.iter().any(|l| l.rights.dj);
        self.search.refresh |= !more;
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
