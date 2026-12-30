//! Serve a room directly from the pages a linked computer sends. A pull
//! never waits on a socket here: control and timing keep flowing.
use super::*;

pub(super) struct Stream {
    track: Arc<Arriving>,
    waiting: Vec<usize>,
    checked: bool,
}
impl Stream {
    pub(super) fn new(track: Arc<Arriving>) -> Self {
        Self {
            track,
            waiting: Vec::new(),
            checked: false,
        }
    }
    pub(super) fn reset(&mut self) {
        self.waiting.clear();
        self.track.room_wants(&[]);
    }
    fn hold(&mut self, page: usize) -> Result<()> {
        ensure!(
            self.waiting.len() < media::DEPTH,
            "Too many outstanding audio pages"
        );
        self.waiting.push(page);
        self.track.room_wants(&self.waiting);
        Ok(())
    }

    fn needs_check(&self) -> bool {
        !self.checked && self.track.done()
    }

    fn send_ready(
        &mut self,
        link: &SessionLink,
        status: &Mutex<Status>,
        key: Key,
        target: &Clip,
    ) -> Result<()> {
        let clip = &self.track.clip;
        let mut i = 0;
        while i < self.waiting.len() {
            let page = self.waiting[i];
            if let Some(data) = clip.page(page) {
                // When taking over from another supplier, the mixer
                // still holds its earlier clip. Fill that clip too.
                if target.page(page).is_none() {
                    target.publish(page, data.into())?;
                    target.measure(page);
                }
                let data = target.page(page).context("Missing audio page")?;
                send(link, status, key, page, data)?;
                self.waiting.remove(i);
            } else {
                i += 1;
            }
        }
        Ok(())
    }

    fn complete(&self) -> bool {
        let clip = &self.track.clip;
        !clip.arriving() || (0..clip.frames().div_ceil(PAGE)).all(|i| clip.page(i).is_some())
    }
}
impl Drop for Stream {
    fn drop(&mut self) {
        self.reset();
    }
}

fn send(
    link: &SessionLink,
    status: &Mutex<Status>,
    key: Key,
    page: usize,
    data: &[Stereo],
) -> Result<()> {
    let bytes = media::pack(key, page, data);
    status.lock().group.as_mut().unwrap().sent += bytes.len() as u64;
    link.bulk.bytes(socket::Packet::page(key, bytes))
}

impl Client {
    pub(super) fn pull(&mut self, link: &SessionLink, key: Key, page: usize) -> Result<()> {
        // Without its supplier, a track can also come from a DJ who has it.
        let Some(clip) = self.clips.get(&key) else {
            return Ok(());
        };
        if let Some(part) = page.checked_sub(media::WAVE) {
            ensure!(
                part < Clip::wave_parts(clip.frames()),
                "Waveform part outside track"
            );
            let bytes = media::pack_wave(key, page, clip.wave_part(part));
            self.status.lock().group.as_mut().unwrap().sent += bytes.len() as u64;
            return link.bulk.bytes(socket::Packet::page(key, bytes));
        }
        if self
            .streams
            .get(&key)
            .is_some_and(|s| s.waiting.contains(&page))
        {
            return Ok(());
        }
        if let Some(data) = clip.page(page) {
            return send(link, &self.status, key, page, data);
        }
        ensure!(
            page < clip.frames().div_ceil(PAGE),
            "Audio page outside track"
        );
        // A failure and the last pull can cross on the control connection.
        let Some(stream) = self.streams.get_mut(&key) else {
            ensure!(!self.sources.contains_key(&key), "Missing audio page");
            return Ok(());
        };
        stream.hold(page)
    }

    pub(super) fn serve_waiting(&mut self, link: &SessionLink) -> Result<()> {
        if self.streams.is_empty() || !self.welcomed || self.transfer.barrier {
            return Ok(());
        }
        let mut finished = vec![];
        for (&key, stream) in &mut self.streams {
            if !self.specs.contains_key(&key) {
                continue;
            }
            // Read the completion flag *before* testing the pages, so the
            // last publish cannot race past an outstanding pull.
            let done = stream.needs_check();
            let target = self.sources.get(&key).context("Selected edit changed")?;
            stream.send_ready(link, &self.status, key, target)?;
            if !done {
                continue;
            }
            let clip = &stream.track.clip;
            if stream.complete() {
                if !Arc::ptr_eq(clip, target) {
                    // A mixed edit may differ from the file. Keep
                    // copying the wanted pages into its original clip.
                    stream.checked = true;
                    continue;
                }
                link.control.bytes(have_all(key, true, clip.id)?.into())?;
            } else {
                link.control.send(&Msg::Failed(key, String::new()))?;
                self.sources.remove(&key);
            }
            finished.push(key);
        }
        for key in finished {
            self.streams.remove(&key);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Guest {
        client: Client,
        link: SessionLink,
        sent: Arc<socket::Outbox>,
        pages: Arc<socket::Outbox>,
    }

    fn guest() -> Result<Guest> {
        let (mut client, mut link, sent) = super::super::tests::guest()?;
        let (bulk, pages) = Port::queued(true, Build::default(), 0)?;
        link.bulk = bulk;
        client.welcomed = true;
        Ok(Guest {
            client,
            link,
            sent,
            pages,
        })
    }

    fn reconnect(
        client: &mut Client,
        link: &SessionLink,
        track: &Arriving,
        key: Key,
    ) -> Result<()> {
        // A new connection gets a new window of requests.
        client.linked();
        assert!(track.urgent().is_empty());
        client.welcomed = true;
        for page in 0..media::DEPTH {
            client.message(link, Msg::Pull(key, page))?;
        }
        assert!(client.message(link, Msg::Pull(key, media::DEPTH)).is_err());
        client.message(link, Msg::Forget(key))?;
        assert!(track.urgent().is_empty());
        client.message(link, Msg::Pull(key, 19))?;
        client.serve_waiting(link)?;
        Ok(())
    }
    #[test]
    fn only_an_approved_selection_can_request_pages_from_a_link() -> Result<()> {
        let Guest {
            mut client,
            link,
            sent,
            pages,
        } = guest()?;
        let (id, key, ticket) = (Id([91; 32]), 7, 4);
        let clip = Clip::paged(id, 40 * PAGE, vec![])?;
        let track = client.lib.expect(Arriving::new(clip, 0)).unwrap();
        let produce = || Msg::Produce { ticket, key, id };
        assert!(client.message(&link, produce()).is_err());
        client.approved.insert(ticket, (Id([92; 32]), false));
        assert!(client.message(&link, produce()).is_err());
        assert!(client.streams.is_empty());
        client.approved.insert(ticket, (id, false));
        client.message(&link, produce())?;
        assert!(client.message(&link, produce()).is_err());
        let Msg::Publish(spec) = serde_json::from_slice(&sent.try_iter().next().unwrap())? else {
            panic!("No description")
        };
        client.message(&link, Msg::Prepare(spec))?;
        assert_eq!(sent.try_iter().next().unwrap(), have_all(key, false, id)?);
        for page in [20, 20, 12] {
            client.message(&link, Msg::Pull(key, page))?;
        }
        assert!(client.message(&link, Msg::Pull(key, 40)).is_err());
        assert_eq!(track.urgent(), [20, 12]);
        client.serve_waiting(&link)?;
        assert!(pages.try_iter().next().is_none());
        // A slow page cannot hold up another one. A reply for a different
        // page cannot fill either request.
        let samples = vec![[0.125, -0.5]; PAGE];
        let bytes = media::pack(0, 12, &samples);
        assert!(track.receive_page(20, &bytes).is_err());
        track.receive_page(12, &bytes)?;
        client.serve_waiting(&link)?;
        assert_eq!(track.urgent(), [20]);
        assert_eq!(
            pages.try_iter().collect::<Vec<_>>(),
            [media::pack(key, 12, &samples)]
        );
        reconnect(&mut client, &link, &track, key)?;
        assert!(pages.try_iter().next().is_none());
        Ok(())
    }

    #[test]
    fn a_new_supplier_keeps_the_existing_edit_in_the_mixer() -> Result<()> {
        let Guest {
            client: mut c,
            link,
            sent,
            pages,
        } = guest()?;
        let (id, key, ticket) = (Id([5; 32]), 3, 1);
        let old = Arc::new(Clip::paged(id, 2 * PAGE, vec![])?);
        old.publish(0, vec![[0.25; 2]; PAGE].into())?;
        c.clips.insert(key, old.clone());
        let track = c
            .lib
            .expect(Arriving::new(Clip::paged(id, 2 * PAGE, vec![])?, 0))
            .unwrap();
        c.approved.insert(ticket, (id, false));
        c.message(&link, Msg::Produce { ticket, key, id })?;
        c.message(&link, Msg::Prepare(c.spec(key, &track.clip)))?;
        assert_eq!(sent.try_iter().count(), 2);
        for i in 0..2 {
            track.receive_page(i, &media::pack(0, i, &vec![[0.5; 2]; PAGE]))?;
        }
        track.finished();
        c.serve_waiting(&link)?;
        assert!(sent.try_iter().next().is_none());
        c.message(&link, Msg::Pull(key, 1))?;
        c.serve_waiting(&link)?;
        assert!(Arc::ptr_eq(&old, &c.clips[&key]));
        assert_eq!(old.page(0).unwrap()[0], [0.25; 2]);
        assert_eq!(old.page(1).unwrap()[0], [0.5; 2]);
        assert_eq!(pages.try_iter().count(), 1);
        Ok(())
    }

    #[test]
    fn the_last_page_completes_or_fails_just_its_selection() -> Result<()> {
        for complete in [false, true] {
            let Guest {
                client: mut c,
                link,
                sent,
                pages,
            } = guest()?;
            let (id, key, ticket) = (Id([4; 32]), 1, 1);
            let track = c
                .lib
                .expect(Arriving::new(Clip::paged(id, PAGE, vec![])?, 0))
                .unwrap();
            c.approved.insert(ticket, (id, false));
            c.message(&link, Msg::Produce { ticket, key, id })?;
            c.message(&link, Msg::Prepare(c.spec(key, &track.clip)))?;
            assert_eq!(sent.try_iter().count(), 2);
            c.message(&link, Msg::Pull(key, 0))?;
            if complete {
                track.receive_page(0, &media::pack(0, 0, &vec![[0.5; 2]; PAGE]))?;
            }
            track.finished();
            c.serve_waiting(&link)?;
            assert_eq!(pages.try_iter().count(), usize::from(complete));
            let reply = sent.try_iter().next().unwrap();
            if complete {
                assert_eq!(reply, have_all(key, true, id)?);
            } else {
                assert!(matches!(serde_json::from_slice(&reply)?, Msg::Failed(1, _)));
                c.message(&link, Msg::Pull(key, 0))?;
            }
            assert!(c.streams.is_empty() && track.urgent().is_empty());
        }
        Ok(())
    }
}
