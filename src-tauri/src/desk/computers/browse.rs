//! Read and store the list of tracks and playlists offered by one computer.
use super::*;

/// Another computer's text is limited like the text this one sends.
fn clean(row: Listed) -> Listed {
    use sharing::catalogue::label;
    let positive = |n: &f64| n.is_finite() && *n > 0.;
    Listed {
        key: label(&row.key, 200),
        id: row.id,
        title: label(&row.title, 160),
        artist: label(&row.artist, 160),
        musical_key: label(&row.musical_key, 24),
        bpm: row.bpm.filter(positive),
        seconds: row.seconds.filter(positive),
        unavailable: label(&row.unavailable, 200),
    }
}
/// Add one page, or refuse a list no real library would send.
pub(super) fn add_page(
    rows: &mut Vec<Listed>,
    size: &mut usize,
    page: Vec<Listed>,
    total: usize,
) -> Result<()> {
    ensure!(
        total <= MAX_ROWS && page.len() <= PAGE && rows.len() + page.len() <= total,
        "The other computer sent an invalid list"
    );
    for row in page.into_iter().map(clean) {
        *size += [
            &row.key,
            &row.title,
            &row.artist,
            &row.musical_key,
            &row.unavailable,
        ]
        .iter()
        .map(|s| s.len())
        .sum::<usize>();
        rows.push(row);
    }
    ensure!(*size <= MAX_LIST, "The other computer’s list is too long");
    Ok(())
}
/// The same for its playlists. `rows` is how many tracks they can name.
pub(super) fn add_lists(
    lists: &mut Vec<SharedList>,
    size: &mut usize,
    page: Vec<SharedList>,
    total: usize,
    rows: usize,
) -> Result<()> {
    use sharing::catalogue::label;
    ensure!(
        total <= MAX_LISTS && lists.len() + page.len() <= total,
        "The other computer sent invalid playlists"
    );
    for list in page {
        let list = SharedList {
            key: label(&list.key, 64),
            title: label(&list.title, 120),
            folder: list
                .folder
                .iter()
                .take(selecta_desk::sharing::FOLDERS)
                .map(|f| label(f, 120))
                .collect(),
            tracks: list.tracks,
        };
        ensure!(
            list.tracks.iter().all(|n| (*n as usize) < rows),
            "The other computer sent invalid playlists"
        );
        *size += list_size(&list);
        lists.push(list);
    }
    ensure!(*size <= MAX_LIST, "The other computer’s list is too long");
    Ok(())
}

impl Desk {
    /// The last answer of a paired computer, for when it is offline. The
    /// caller has checked the id.
    pub(super) fn saved_listing(&self, id: &str) -> Option<Listing> {
        let bytes = fs::read(self.root.join(LISTS).join(listing_file(id))).ok()?;
        let mut listing: Listing = serde_json::from_slice(&bytes).ok()?;
        self.know_copies(id, &mut listing);
        lists::omit_local(self, &mut listing);
        Some(listing)
    }
    pub(super) fn copies(&self, id: &str) -> HashMap<String, Id> {
        fs::read(self.root.join(LISTS).join(copies_file(id)))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }
    /// A linked row has no identity there until it is read. Fill in the ones
    /// this computer learned by copying.
    fn know_copies(&self, id: &str, listing: &mut Listing) {
        let copies = self.copies(id);
        for row in &mut listing.rows {
            row.id = row.id.or_else(|| copies.get(&row.key).copied());
        }
    }
    /// Rows of another computer that were copied before, by their file here.
    pub(in crate::desk) fn name_copies<L>(&self, rows: &mut [(String, L)]) {
        let mut known = HashMap::new();
        for (row, _) in rows {
            let far = row.strip_prefix("pc:").and_then(|r| r.split_once(':'));
            let Some((id, key)) = far else { continue };
            let copies = known.entry(id.to_owned()).or_insert_with(|| {
                let linked = self.computer(id);
                linked.map(|c| self.copies(&c.id)).unwrap_or_default()
            });
            if let Some(track) = copies.get(key) {
                *row = track.to_string();
            }
        }
    }
    /// Save under the book's lock, so a removal can't leave a list behind.
    pub(super) fn keep_listing(&self, id: &str, listing: &mut Listing) -> Result<()> {
        let _book = self.computers.book.lock();
        self.computer(id)?;
        let folder = self.root.join(LISTS);
        fs::create_dir_all(&folder)?;
        store(&folder, &listing_file(id), &serde_json::to_vec(listing)?)?;
        self.know_copies(id, listing);
        Ok(())
    }
    pub(super) fn note_copy(&self, id: &str, key: &str, track: Id) -> Result<()> {
        if Id::try_from(key.to_owned()).is_ok() {
            return Ok(());
        }
        let _book = self.computers.book.lock();
        self.computer(id)?;
        let mut copies = self.copies(id);
        if copies.insert(key.into(), track) == Some(track) {
            return Ok(());
        }
        let folder = self.root.join(LISTS);
        fs::create_dir_all(&folder)?;
        store(&folder, &copies_file(id), &serde_json::to_vec(&copies)?)
    }
    /// The whole list of the other computer.
    pub(in crate::desk) fn browse_computer(
        self: &Arc<Self>,
        id: &str,
        current: &dyn Fn() -> bool,
    ) -> Result<Listing> {
        let computer = self.computer(id)?;
        let _watch = self.watch(id);
        let mut open = self.dial(&computer, current)?;
        let mut listing = Listing::default();
        let mut size = 0;
        let current = &|| self.paired(id) && current();
        self.read_rows(&mut open, current, &mut listing, &mut size)?;
        loop {
            let offset = listing.lists.len();
            open.link.send(&Request::Lists { offset }, &[])?;
            let (Reply::Lists { lists, total }, _) = self.reply(&mut open, current)? else {
                bail!("Update Selecta on both computers")
            };
            let end = lists.is_empty();
            add_lists(
                &mut listing.lists,
                &mut size,
                lists,
                total,
                listing.rows.len(),
            )?;
            if end || listing.lists.len() >= total {
                let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
                listing.saved = now.unwrap_or_default().as_millis() as u64;
                self.keep_listing(id, &mut listing)?;
                lists::omit_local(self, &mut listing);
                return Ok(listing);
            }
        }
    }

    fn read_rows(
        &self,
        open: &mut Open,
        current: &dyn Fn() -> bool,
        listing: &mut Listing,
        size: &mut usize,
    ) -> Result<()> {
        loop {
            let offset = listing.rows.len();
            open.link.send(&Request::List { offset }, &[])?;
            let (
                Reply::List {
                    rows,
                    total,
                    withheld,
                },
                _,
            ) = self.reply(open, current)?
            else {
                bail!("Update Selecta on both computers")
            };
            let end = rows.is_empty();
            add_page(&mut listing.rows, size, rows, total)?;
            listing.withheld = withheld;
            if end || listing.rows.len() >= total {
                break;
            }
        }
        Ok(())
    }
}
