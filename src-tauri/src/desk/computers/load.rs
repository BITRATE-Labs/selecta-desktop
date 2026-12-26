//! A deck load that first copies the track from the owner's other computer.
//! A copy can take minutes, so only an empty deck waits for it. A deck with a
//! track stays playable, and the load gives way if that deck changes.
use super::*;
use std::sync::Weak;

#[derive(Clone, Copy)]
pub(super) struct Coming {
    ticket: u64,
    empty: bool,
}
pub(crate) struct Reservation {
    pub(super) side: usize,
    before: u64,
    ticket: u64,
    session: Weak<Mutex<Live>>,
}

impl Desk {
    /// An empty deck that waits for a copy is taken for other automatic picks.
    pub(in crate::desk) fn awaits_copy(&self, side: usize) -> bool {
        self.computers.coming.lock()[side].is_some_and(|c| c.empty)
    }
    /// A newer load of this deck. The copy for it stops.
    pub(in crate::desk) fn drop_copy(&self, side: usize) {
        self.computers.coming.lock()[side] = None;
    }
    /// Choose the deck at the click, before any network work.
    pub(crate) fn reserve_computer(&self, v: &Value) -> Result<Reservation> {
        let side = field::<usize>(v, "side")?;
        ensure!(side < DECKS, "Unknown deck");
        let mode = self.mode.lock();
        let s = mode.session()?;
        let (side, before) = if v["emptyOnly"] == true && v["allowRoom"].is_null() {
            self.first_free_deck(s)?
        } else {
            (side, field::<u64>(v, "before")?)
        };
        let d = s.planned().decks[side];
        ensure!(
            !d.playing,
            "Pause this deck before loading a track from another computer"
        );
        ensure!(
            !d.holding && !d.jog.moving() && d.rev == before,
            "The deck changed. Choose the track again."
        );
        let empty = d.id == Id::default();
        // A newer choice for one deck replaces the copy it waited for.
        let taken = if v["emptyOnly"] == true {
            !empty || self.checking(side)
        } else {
            self.native.pending.lock()[side].is_some()
        };
        ensure!(!taken && !self.line(side), "This deck is occupied");
        let ticket = self.serial.fetch_add(1, Ordering::Relaxed);
        self.computers.coming.lock()[side] = Some(Coming { ticket, empty });
        Ok(Reservation {
            side,
            before,
            ticket,
            session: Arc::downgrade(&s.live),
        })
    }
    pub(crate) fn pick_computer(
        self: &Arc<Self>,
        v: &Value,
        reservation: Reservation,
    ) -> Result<Value> {
        let text = |name: &str| field::<String>(v, name);
        self.load_copy(v, reservation, |current| {
            self.job(&text("job")?, |step| {
                let id = self.copy_from_computer(&text("id")?, &text("key")?, &|done, total| {
                    step(done, total) && current()
                })?;
                // Cancel also counts while the copy is checked and saved.
                ensure!(step(0, 0), "Stopped. The track is in your library now");
                Ok(id)
            })
        })
    }
    /// Run `copy`, then load what it returns if the deck still wants it. Null
    /// means a newer load took the deck. `copy` asks its argument often.
    pub(super) fn load_copy(
        &self,
        v: &Value,
        r: Reservation,
        copy: impl FnOnce(&dyn Fn() -> bool) -> Result<Id>,
    ) -> Result<Value> {
        let side = r.side;
        let mine = || self.computers.coming.lock()[side].is_some_and(|c| c.ticket == r.ticket);
        let same = |s: &Session| {
            r.session.ptr_eq(&Arc::downgrade(&s.live)) && s.planned().decks[side].rev == r.before
        };
        let copied = copy(&|| {
            // A join can hold the mode for a while. Ask again next time.
            mine()
                && self
                    .mode
                    .try_lock()
                    .is_none_or(|mode| mode.session().is_ok_and(&same))
        });
        let mode = self.mode.lock();
        {
            let mut coming = self.computers.coming.lock();
            if coming[side].is_none_or(|c| c.ticket != r.ticket) {
                return Ok(Value::Null);
            }
            coming[side] = None;
        }
        let ready = mode.session().ok().filter(|s| same(s));
        let id = match copied {
            Ok(id) => id,
            Err(_) if ready.is_none() => {
                bail!("The deck changed, so the copy stopped. Load the track again to finish it")
            }
            Err(e) => return Err(e),
        };
        (|| -> Result<()> {
            let s = ready.context("The deck changed")?;
            let d = s.planned().decks[side];
            ensure!(
                !d.playing && !d.holding && !d.jog.moving(),
                "The deck changed"
            );
            let mut change = Change::new(side, Op::Select, 0.);
            change.id = id;
            change.marks = Some(self.lib.lookup(id)?.marks);
            change.empty_only = v["emptyOnly"] == true;
            change.smart_before = (v["smart"] == true).then_some(r.before);
            change.mute_on_load = v["muteOnLoad"] == true;
            // The DJ agreed to this row before its exact file was known.
            let approval = v["allowRoom"].as_str().map(|room| (room, id));
            self.smart_load(v, || self.submit_control(s, change, approval))
        })()
        .map_err(|e| {
            let why = e.to_string();
            anyhow!(
                "{}. The track is in your library now",
                why.trim_end_matches('.')
            )
        })?;
        Ok(json!(id))
    }
}
