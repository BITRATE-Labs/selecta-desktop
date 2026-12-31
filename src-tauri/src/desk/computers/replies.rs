//! Requests from an already paired computer. Recheck access before every reply.
use super::*;

// Peers request one block or page at a time without a final receipt. Cover
// the gaps between reads without waiting for the transfer ID to expire.
const BETWEEN_READS: Duration = Duration::from_secs(3);

#[derive(Default)]
pub(super) struct Sending {
    reading: parking_lot::RwLock<()>,
    sent: Mutex<Option<Instant>>,
}

impl Sending {
    fn reply<T>(&self, request: Request, send: impl FnOnce(Request) -> Result<T>) -> Result<T> {
        let reading = matches!(
            request,
            Request::Track { .. }
                | Request::Open { .. }
                | Request::Block { .. }
                | Request::Page { .. }
        )
        .then(|| self.reading.read());
        let reply = send(request)?;
        if reading.is_some() {
            *self.sent.lock() = Some(Instant::now());
        }
        Ok(reply)
    }

    pub(super) fn busy(&self, now: Instant) -> bool {
        self.reading.is_locked()
            || self
                .sent
                .lock()
                .is_some_and(|last| now.saturating_duration_since(last) < BETWEEN_READS)
    }
}

impl Reader {
    pub(super) fn new(desk: std::sync::Weak<Desk>, computer: &str) -> Self {
        // It is there, so dial it too.
        if let Some(desk) = desk.upgrade() {
            desk.wake_link(computer);
        }
        Self {
            computer: computer.into(),
            notes: notes::Exchange::default(),
            desk,
            offered: Offered::default(),
            transfers: HashMap::new(),
            pace: Pace(Instant::now()),
        }
    }
    pub(super) fn reply(&mut self, request: Value) -> (Reply, Vec<u8>) {
        let answer = self.handle(request).and_then(|answer| {
            // Reading a file takes a while. Nothing leaves after a removal.
            let paired = |desk: Arc<Desk>| desk.paired(&self.computer);
            ensure!(
                matches!(answer.0, Reply::Link { .. }) || self.desk.upgrade().is_some_and(paired),
                REMOVED
            );
            Ok(answer)
        });
        answer.unwrap_or_else(|e| {
            // A system error can name a file. Only plain sentences leave.
            let text = sharing::catalogue::label(&e.to_string(), 200);
            let message = if text.is_empty() {
                "That computer couldn’t read the track".into()
            } else {
                text
            };
            (Reply::Error { message }, vec![])
        })
    }
    /// A transfer that may still leave this computer.
    fn transfer(&mut self, desk: &Desk, id: &str) -> Result<&mut Transfer> {
        let t = self
            .transfers
            .get_mut(id)
            .context("The copy waited too long. Load the track again")?;
        t.check(desk)?;
        t.used = Instant::now();
        Ok(t)
    }
    fn tracks(&mut self, desk: &Desk, offset: usize) -> Result<(Reply, Vec<u8>)> {
        if offset == 0 {
            self.offered = desk.offered();
        }
        let Offered { rows, withheld, .. } = &self.offered;
        ensure!(offset <= rows.len(), "Refresh the list");
        let end = (offset + PAGE).min(rows.len());
        Ok((
            Reply::List {
                rows: rows[offset..end].to_vec(),
                total: rows.len(),
                withheld: *withheld,
            },
            vec![],
        ))
    }
    fn playlists(&self, offset: usize) -> Result<(Reply, Vec<u8>)> {
        let all = &self.offered.lists;
        ensure!(offset <= all.len(), "Refresh the list");
        let mut bytes = 0;
        let page = all[offset..].iter().take_while(|list| {
            let first = bytes == 0;
            bytes += list_size(list);
            first || bytes <= PAGE_BYTES
        });
        Ok((
            Reply::Lists {
                lists: page.cloned().collect(),
                total: all.len(),
            },
            vec![],
        ))
    }
    fn begin_copy(&mut self, desk: &Desk, key: String, playlist: bool) -> Result<(Reply, Vec<u8>)> {
        ensure!(key.len() <= 200, "Unknown track");
        let playlist = playlist && desk.playlist_file(&key).is_some();
        let Original {
            entry,
            analysis,
            stamp,
        } = if playlist {
            desk.playlist_original(&key)?
        } else {
            desk.original(&key)?
        };
        let private = playlist && !desk.may_send(&key, &entry.path, entry.id);
        let size = entry.path.metadata()?.len();
        ensure!(
            (1..=MAX_FILE).contains(&size),
            "Files over 4 GB can’t be copied"
        );
        let extension = entry
            .path
            .extension()
            .and_then(|s| s.to_str())
            .context("Unsupported audio type")?
            .to_ascii_lowercase();
        while self.transfers.len() >= WINDOW {
            let oldest = self.transfers.iter().min_by_key(|(_, t)| t.used);
            let oldest = oldest.map(|(k, _)| k.clone()).unwrap_or_default();
            self.transfers.remove(&oldest);
        }
        let transfer = format!("{:032x}", rand::random::<u128>());
        let details = Details {
            id: entry.id,
            replaced: whole(&key).filter(|&old| old != entry.id),
            private,
            transfer: transfer.clone(),
            size,
            extension,
            title: entry.title.clone(),
            artist: entry.artist.clone(),
            musical_key: entry.key.clone(),
            marks: analysis.marks,
            has_grid: analysis.has_grid,
            tagged: analysis.tagged,
            notes: analysis.notes,
        };
        self.transfers.insert(
            transfer,
            Transfer {
                key,
                playlist,
                private,
                // Marks past the end don't refuse the file.
                entry: Entry {
                    marks: Marks::default(),
                    ..entry
                },
                stamp,
                size,
                used: Instant::now(),
                clip: None,
            },
        );
        Ok((Reply::Track(Box::new(details)), vec![]))
    }
    fn read_block(&mut self, desk: &Desk, transfer: &str, offset: u64) -> Result<(Reply, Vec<u8>)> {
        let t = self.transfer(desk, transfer)?;
        let bytes = t.read_block(desk, offset)?;
        self.pace.wait(desk.in_a_set(), bytes.len() as u64);
        Ok((Reply::Block { offset }, bytes))
    }
    fn open_clip(&mut self, desk: &Desk, transfer: &str) -> Result<(Reply, Vec<u8>)> {
        let clip = self.transfer(desk, transfer)?.clip(desk)?;
        let mut bytes = clip.peaks.as_flattened().to_vec();
        bytes.extend(clip.swings.as_flattened());
        let (frames, bins) = (clip.frames(), clip.peaks.len());
        let loudness = clip.find_loudness(None);
        let reply = Reply::Open {
            frames,
            bins,
            loudness,
        };
        Ok((reply, bytes))
    }
    fn read_page(&mut self, desk: &Desk, transfer: &str, page: usize) -> Result<(Reply, Vec<u8>)> {
        let clip = self.transfer(desk, transfer)?.clip(desk)?;
        Ok((Reply::Page, selecta_room::stage::page(clip, page)?))
    }

    fn handle(&mut self, request: Value) -> Result<(Reply, Vec<u8>)> {
        let desk = self.desk.upgrade().context("Selecta is closing")?;
        let request = serde_json::from_value(request).context("Unknown request")?;
        self.transfers.retain(|_, t| t.used.elapsed() < TRANSFER);
        desk.computers
            .sending
            .reply(request, |request| match request {
                Request::Notes(page) => Ok((
                    Reply::Notes(desk.answer_notes(
                        &self.computer,
                        page,
                        &mut self.pace,
                        &mut self.notes,
                    )?),
                    vec![],
                )),
                Request::Link { removed } => {
                    #[cfg(test)]
                    desk.computers.asked.fetch_add(1, Ordering::Relaxed);
                    if removed {
                        desk.drop_computer(|c| c.id == self.computer, true)?;
                    }
                    let removed = !desk.paired(&self.computer);
                    Ok((Reply::Link { removed }, vec![]))
                }
                Request::List { offset } => self.tracks(&desk, offset),
                Request::Lists { offset } => self.playlists(offset),
                Request::Track { key, playlist } => self.begin_copy(&desk, key, playlist),
                Request::Block { transfer, offset } => self.read_block(&desk, &transfer, offset),
                Request::Open { transfer } => self.open_clip(&desk, &transfer),
                Request::Page { transfer, page } => self.read_page(&desk, &transfer, page),
                Request::Unknown => bail!("Update Selecta on that computer to use this"),
            })
    }
}

#[test]
fn setup_guard_allows_idle_links_but_protects_each_peer_read() -> Result<()> {
    let sending = Sending::default();
    for request in [
        Request::Link { removed: false },
        Request::List { offset: 0 },
        Request::Lists { offset: 0 },
    ] {
        sending.reply(request, |_| {
            assert!(!sending.busy(Instant::now()));
            Ok(())
        })?;
    }
    let open = || Request::Open {
        transfer: String::new(),
    };
    let failed = sending.reply(open(), |_| {
        assert!(sending.busy(Instant::now()));
        Err::<(), _>(anyhow!("Transfer ended"))
    });
    assert!(failed.is_err());
    assert!(!sending.busy(Instant::now()));
    for request in [
        Request::Track {
            key: String::new(),
            playlist: false,
        },
        open(),
        Request::Block {
            transfer: String::new(),
            offset: 0,
        },
        Request::Page {
            transfer: String::new(),
            page: 0,
        },
    ] {
        let sending = Sending::default();
        sending.reply(request, |_| {
            assert!(sending.busy(Instant::now()));
            Ok(())
        })?;
        let sent = sending.sent.lock().unwrap();
        assert!(sending.busy(sent + BETWEEN_READS / 2));
        assert!(!sending.busy(sent + BETWEEN_READS));
    }
    Ok(())
}
