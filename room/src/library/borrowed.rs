//! A friend's track, for one load. It has an ID of its own that no file or
//! playlist can name, so it is never listed, saved or offered as a copy. While
//! a deck or a room holds it, it loads like any other track of this desk.
use super::*;

#[derive(Default)]
pub(super) struct Offers(VecDeque<Offer>);
struct Offer {
    side: usize,
    entry: Entry,
    clip: Arc<Clip>,
    dropped: bool,
    #[cfg(not(target_arch = "wasm32"))]
    created: std::time::Instant,
}
impl Offer {
    fn fresh(&self) -> bool {
        // The desk may ask before it replaces a playing deck. A page drops
        // what it doesn't use on a timer, as WASM has no std clock.
        #[cfg(not(target_arch = "wasm32"))]
        let waits = self.created.elapsed().as_secs() < 600;
        #[cfg(target_arch = "wasm32")]
        let waits = true;
        waits && !self.dropped
    }
    fn used(&self) -> bool {
        Arc::strong_count(&self.clip) > 1
    }
}
impl Offers {
    fn tidy(&mut self) {
        self.0.retain(|o| o.used() || o.fresh());
    }
}
impl Library {
    pub fn borrowed_grid(&self, entry: &Entry, analysis: rhythm::Analysis) -> Option<Marks> {
        self.analysis_bpm.read().measured(analysis)?.grid_on(entry)
    }
    /// `entry` carries the names of the playlist row, never those of a file.
    pub fn offer_borrowed(
        &self,
        side: usize,
        mut entry: Entry,
        mut clip: Arc<Clip>,
        id: Id,
    ) -> Result<Entry> {
        ensure!(
            side < DECKS && id != Id::default() && !self.entries.read().contains_key(&id),
            "Choose a deck again"
        );
        ensure!(
            entry.id == clip.id && entry.id != id,
            "Choose this recording again"
        );
        Arc::get_mut(&mut clip)
            .context("This clip is already in use")?
            .id = id;
        let seconds = clip.frames() as f64 / HZ;
        entry.id = id;
        entry.path.clear();
        entry.meta = [("TotalTime".into(), seconds.to_string())].into();
        let mut offers = self.borrowed.lock();
        offers.tidy();
        // One unused load for each deck.
        offers.0.retain(|o| o.used() || o.side != side);
        offers.0.push_back(Offer {
            side,
            entry: entry.clone(),
            clip,
            dropped: false,
            #[cfg(not(target_arch = "wasm32"))]
            created: std::time::Instant::now(),
        });
        Ok(entry)
    }

    pub fn borrowed_entry(&self, id: Id) -> Option<Entry> {
        let offers = self.borrowed.lock();
        let offer = offers.0.iter().find(|o| o.entry.id == id)?;
        (offer.used() || offer.fresh()).then(|| offer.entry.clone())
    }
    pub(super) fn borrowed_clip(&self, id: Id) -> Option<Arc<Clip>> {
        let mut offers = self.borrowed.lock();
        offers.tidy();
        offers
            .0
            .iter()
            .find(|o| o.entry.id == id)
            .map(|o| o.clip.clone())
    }
    /// The load is over. A deck that plays it keeps it.
    pub fn discard_borrowed(&self, id: Id) {
        let mut offers = self.borrowed.lock();
        for offer in offers.0.iter_mut().filter(|o| o.entry.id == id) {
            offer.dropped = true;
        }
        offers.tidy();
    }
    /// What this desk can put on a deck: a track of the library, or a friend's
    /// for this load.
    pub fn loadable(&self, id: Id) -> Result<Entry> {
        self.borrowed_entry(id).map_or_else(|| self.lookup(id), Ok)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn offer(lib: &Library, side: usize, own: u8, id: Id) -> Result<Entry> {
        let clip = Clip::new(Id([own; 32]), vec![[0.; 2]; RATE as usize * 2]);
        let entry = Entry {
            id: clip.id,
            path: "secret.wav".into(),
            title: "Row".into(),
            artist: "Artist".into(),
            key: String::new(),
            marks: Marks::default(),
            tagged: false,
            has_grid: false,
            meta: [("Comment".into(), "secret".into())].into(),
        };
        lib.offer_borrowed(side, entry, Arc::new(clip), id)
    }

    #[test]
    fn a_borrowed_track_loads_but_is_never_in_the_library() -> Result<()> {
        let lib = Library::default();
        let id = Id([9; 32]);
        let row = offer(&lib, 1, 1, id)?;
        assert_eq!(row.path, Path::new(""));
        assert_eq!(row.meta["TotalTime"], "2");
        assert!(!row.meta.contains_key("Comment"));
        assert!(lib.lookup(id).is_err() && lib.list().is_empty());
        assert_eq!(lib.loadable(id)?.title, "Row");
        let deck = lib.load(id)?;
        // A deck holds it: neither the end of the load nor another one for the
        // same deck takes it away from a room that asks again.
        lib.discard_borrowed(id);
        offer(&lib, 1, 2, Id([8; 32]))?;
        assert!(Arc::ptr_eq(&lib.load(id)?, &deck));
        drop(deck);
        lib.discard_borrowed(id);
        assert!(lib.load(id).is_err() && lib.loadable(id).is_err());
        // An unused one gives way to the next for its deck, and only that one.
        offer(&lib, 1, 3, Id([7; 32]))?;
        offer(&lib, 2, 4, Id([6; 32]))?;
        assert!(lib.loadable(Id([8; 32])).is_err());
        assert!(lib.loadable(Id([7; 32])).is_ok());
        Ok(())
    }
}
