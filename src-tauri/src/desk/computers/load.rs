//! Reserve a deck only while the other computer opens the track. The room
//! and offline practice both play from pages while the file arrives.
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
    session: Weak<LiveMutex>,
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
            d.playing == (v["replace"] == true),
            "The deck changed. Choose the track again."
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
        let (id, key) = (field::<String>(v, "id")?, field::<String>(v, "key")?);
        self.load_copy(v, reservation, |current| {
            if id == "*" {
                // A synced row names the exact recording. Its most recent
                // sender may be offline or still be waiting for the file.
                ensure!(whole(&key).is_some(), "This row is waiting for a recording");
                let mut peers: Vec<_> = self
                    .computers
                    .names
                    .lock()
                    .iter()
                    .map(|(id, _)| id.clone())
                    .collect();
                peers.sort_by_key(|id| !self.online(id));
                let mut error = None;
                for peer in peers {
                    ensure!(current(), "The deck changed");
                    match self.stream(&peer, &key, current) {
                        Ok(track) => return Ok(track),
                        Err(e) => error = Some(e),
                    }
                }
                return Err(error.unwrap_or_else(|| {
                    anyhow::anyhow!("No linked computer has this recording online")
                }));
            }
            self.stream(&id, &key, current).or_else(|e| {
                if e.is::<Cut>() && self.gone(&id) {
                    bail!("{} is offline", self.computer(&id)?.name);
                }
                Err(e)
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
                bail!("Copy stopped. Load it again")
            }
            Err(e) => return Err(e),
        };
        let s = ready.context("The deck changed")?;
        let d = s.planned().decks[side];
        ensure!(
            d.playing == (v["replace"] == true) && !d.holding && !d.jog.moving(),
            "The deck changed"
        );
        let mut change = Change::new(side, Op::Select, 0.);
        change.id = id;
        change.marks = Some(self.lib.lookup(id)?.marks);
        change.empty_only = v["emptyOnly"] == true;
        change.smart_before = (v["smart"] == true).then_some(r.before);
        change.replace_before = (v["replace"] == true).then_some(r.before);
        change.off_master_only = v["offMasterOnly"] == true;
        change.mute_on_load = v["muteOnLoad"] == true;
        change.solo_fader = v["soloFader"] == true;
        // The DJ agreed to this row before its exact file was known.
        let approval = ShareOnce::for_edit(v, id);
        self.smart_load(v, || self.submit_control(s, change, approval))?;
        Ok(json!(id))
    }
}
