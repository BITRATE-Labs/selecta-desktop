//! A single, authorised play. Neither the decoded clip nor its tags become
//! a local file, a cache hit, a playlist ID or an offer to another DJ.
use super::*;

#[derive(Default)]
pub(super) struct Offers(VecDeque<Offer>);
struct Offer {
    side: usize,
    entry: Entry,
    clip: Arc<Clip>,
    #[cfg(not(target_arch = "wasm32"))]
    created: std::time::Instant,
}
impl Offer {
    fn fresh(&self) -> bool {
        #[cfg(not(target_arch = "wasm32"))]
        return self.created.elapsed().as_secs() < 30;
        // The page discards pending offers on a timer. WASM has no std clock.
        #[cfg(target_arch = "wasm32")]
        true
    }
}
impl Library {
    pub fn borrowed_grid(&self, entry: &Entry, analysis: rhythm::Analysis) -> Option<Marks> {
        self.analysis_bpm.read().measured(analysis)?.grid_on(entry)
    }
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
        entry.id = id;
        entry.path.clear();
        entry.meta.clear();
        let mut offers = self.borrowed.lock();
        offers.0.retain(|o| o.side != side && o.fresh());
        while offers.0.len() >= 2 {
            offers.0.pop_front();
        }
        offers.0.push_back(Offer {
            side,
            entry: entry.clone(),
            clip,
            #[cfg(not(target_arch = "wasm32"))]
            created: std::time::Instant::now(),
        });
        Ok(entry)
    }

    pub fn borrowed_entry(&self, side: usize, id: Id) -> Option<Entry> {
        self.borrowed
            .lock()
            .0
            .iter()
            .find(|o| o.side == side && o.entry.id == id && o.fresh())
            .map(|o| o.entry.clone())
    }
    pub fn discard_borrowed(&self, id: Id) {
        self.borrowed.lock().0.retain(|o| o.entry.id != id);
    }
    pub(crate) fn take_borrowed(&self, side: usize, id: Id) -> Option<Arc<Clip>> {
        let mut offers = self.borrowed.lock();
        let i = offers
            .0
            .iter()
            .position(|o| o.side == side && o.entry.id == id)?;
        let offer = offers.0.remove(i)?;
        offer.fresh().then_some(offer.clip)
    }
}
