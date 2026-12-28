//! Start only the paused edits the DJ saw at the time of the click.
use super::*;

impl Core {
    pub fn play_all(&self, host: &dyn Platform, v: &Value) -> Result<()> {
        let edits: Vec<(usize, Id, u64)> = field(v, "decks")?;
        ensure!(edits.len() <= DECKS, "Invalid deck list");
        ensure!(host.running(), "Open a working audio output first");
        let mode = self.mode.lock();
        let s = mode.session()?;
        let who = {
            let status = s.status.lock();
            ensure!(
                !status.group.as_ref().is_some_and(|g| g
                    .people
                    .iter()
                    .any(|p| p.role == status.role && p.access == Access::Listener)),
                "Only DJs can start decks"
            );
            status.role
        };
        let (live, planned) = {
            let state = s.live.lock();
            (state.mix.board, state.mix.forecast().2)
        };
        let mut starts = Vec::with_capacity(edits.len());
        let mut seen = [false; DECKS];
        for (i, id, rev) in edits {
            ensure!(i < DECKS && !seen[i], "Invalid deck list");
            seen[i] = true;
            if host.checking(i) || host.line(i) {
                continue;
            }
            if [live.decks[i], planned.decks[i]]
                .iter()
                .all(|d| ready(d, who, id, rev))
            {
                // This gesture addresses every eligible deck once. No paired
                // gesture, fader lift, or change to a DJ's quantize preference.
                starts.push(input::tag(Change::new(i, Op::Play, 0.).on(&live.decks[i])));
            }
        }
        ensure!(!starts.is_empty(), "No paused decks ready to play");
        host.pressed();
        s.play_all(&starts)?;
        for m in &starts {
            host.noted(m);
        }
        Ok(())
    }
}

fn ready(d: &Deck, who: Actor, id: Id, rev: u64) -> bool {
    (d.id, d.rev) == (id, rev)
        && d.owner == Some(who)
        && d.ready()
        && !d.offered
        && !d.playing
        && !d.holding
        && !d.jog.moving()
}
