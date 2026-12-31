//! A load or a start can bring up a closed strip while nothing else plays.
//! The desk allows it with `Change::solo_fader`. The decision belongs to the
//! same event as the transport: no later UI command races a fade, every
//! computer in a room agrees, and a recording reproduces the move.
use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SoloFader {
    /// Closed since the load, and not by hand.
    Waiting,
    Raised,
}

impl Board {
    fn alone(&self, side: usize) -> bool {
        self.sampler.mask == 0
            && self.mic.is_none()
            && !self
                .decks
                .iter()
                .enumerate()
                .any(|(i, d)| i != side && (d.playing || d.holding || d.jog.moving()))
    }

    pub(super) fn practice_start(&self, who: Actor, m: &Change) -> bool {
        who == Actor::Solo
            && m.op == Op::Play
            && m.partner.is_none()
            && self.alone(m.side)
            && self.decks.get(m.side).is_some_and(|d| {
                d.owner == Some(who)
                    && d.starts == 0
                    && !d.offered
                    && !d.holding
                    && !d.playing
                    && !d.jog.moving()
                    && d.ready()
                    && (d.rev, d.id) == (m.rev, m.id)
            })
    }

    pub(super) fn fader_at_load(&self, m: &Change) -> (f32, Option<SoloFader>) {
        let d = &self.decks[m.side];
        let ordinary = if m.mute_on_load { 0. } else { d.fader };
        if m.solo_fader && m.replace_before.is_none() && !d.playing && self.alone(m.side) {
            // A partial mix level is deliberate. On a smart double-click
            // there is no reason to close it just to bring it back up.
            return if d.fader == 0. {
                (1., Some(SoloFader::Raised))
            } else {
                (d.fader, None)
            };
        }
        (ordinary, (ordinary == 0.).then_some(SoloFader::Waiting))
    }
    /// `playing` holds the decks that ran before this move.
    pub(super) fn fader_on_start(&mut self, m: &Change, playing: u8) {
        let d = &self.decks[m.side];
        let starts = m.op == Op::Play || (m.hot_cue && playing & (1 << m.side) == 0);
        if starts
            && m.solo_fader
            && m.partner.is_none()
            && d.playing
            && d.fader == 0.
            && d.solo_fader == Some(SoloFader::Waiting)
            && self.alone(m.side)
        {
            let d = &mut self.decks[m.side];
            d.solo_fader = Some(SoloFader::Raised);
            d.fader = 1.;
        }
    }
}
