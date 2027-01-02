//! A transport button addresses the edits visible at the click, once each.
use super::*;
use selecta_room::{DeckPress, Transport};

fn check_pair(
    host: &dyn Platform,
    press: &DeckPress,
    who: Actor,
    shared: bool,
    live: &Board,
    planned: &Board,
) -> Result<()> {
    let available = |d: &Deck| shared || d.owner.is_none() || d.owner == Some(who);
    for &(side, ..) in &press.decks {
        ensure!(
            available(&live.decks[side]) && available(&planned.decks[side]),
            "Check both decks before changing the mix"
        );
        if matches!(press.action, Transport::Fade { .. }) {
            ensure!(
                who == Actor::Solo && !host.line(side) && !host.checking(side),
                "Auto Mix needs two available solo decks"
            );
        }
    }
    Ok(())
}

fn available_input(host: &dyn Platform, action: Transport, side: usize) -> bool {
    match action {
        Transport::Play => !host.checking(side) && !host.line(side),
        Transport::Unload => !host.checking(side),
        _ => true,
    }
}

fn performer(status: &Status) -> Result<(Actor, bool)> {
    ensure!(
        !status.group.as_ref().is_some_and(|g| g
            .people
            .iter()
            .any(|p| p.role == status.role && p.access == Access::Listener)),
        "Only DJs can control the decks"
    );
    Ok((status.role, status.shared_control()))
}

impl Core {
    pub fn play_all(&self, host: &dyn Platform, v: &Value) -> Result<()> {
        self.transport(host, v, Transport::Play)
    }

    pub fn stop_all(&self, host: &dyn Platform, v: &Value) -> Result<()> {
        let action = if v["unload"] == true {
            Transport::Unload
        } else {
            Transport::Stop {
                sampler: v["sampler"] == true,
            }
        };
        self.transport(host, v, action)
    }

    pub fn mix_pair(&self, host: &dyn Platform, v: &Value) -> Result<()> {
        let action = match v["action"].as_str() {
            Some("bass") => Transport::SwapBass {
                on: field(v, "on")?,
                next_beat: v["next_beat"] == true,
            },
            Some("fade") => Transport::Fade {
                before: field(v, "before")?,
                levels: field(v, "levels")?,
            },
            _ => bail!("Choose a mixer action"),
        };
        self.transport(host, v, action)
    }

    fn transport(&self, host: &dyn Platform, v: &Value, action: Transport) -> Result<()> {
        let mut press = DeckPress {
            decks: field(v, "decks")?,
            input: input::current(),
            action,
        };
        press.validate()?;
        if action == Transport::Play {
            ensure!(host.running(), "Open a working audio output first");
        }
        let mode = self.mode.lock();
        let s = mode.session()?;
        let (who, shared) = performer(&s.status.lock())?;
        let (live, planned) = {
            let state = s.live.lock();
            (state.mix.board, state.mix.forecast().2)
        };
        if action.paired() {
            check_pair(host, &press, who, shared, &live, &planned)?;
        }
        press.decks.retain(|&edit| {
            available_input(host, action, edit.0)
                // A room plans a load a moment before it is here.
                && (matches!(action, Transport::Stop { .. }) || action.eligible(&live, who, edit))
                && action.eligible(&planned, who, edit)
        });
        let moves = press.changes(&planned, who)?;
        if action == Transport::Play {
            ensure!(!moves.is_empty(), "No paused decks ready to play");
            host.pressed();
        } else if moves.is_empty() && press.decks.is_empty() {
            return Ok(());
        }
        if !action.paired() {
            // A deck that still loads has no move, only a start to take back.
            for &(side, ..) in &press.decks {
                self.plays.lock()[side] = Default::default();
            }
        }
        s.transport(press)?;
        for m in &moves {
            self.remember_start(s, m);
            host.noted(m);
        }
        Ok(())
    }
}
