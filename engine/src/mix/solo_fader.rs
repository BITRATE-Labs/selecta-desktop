//! A software load can bring up a closed strip, or leave one chance for
//! its first Play. The decision belongs to the same event as the transport:
//! no later UI command races a fade, and a recording reproduces the move.
use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SoloFader {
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

    pub(super) fn fader_at_load(&self, who: Actor, m: &Change) -> (f32, Option<SoloFader>) {
        let d = &self.decks[m.side];
        let ordinary = if m.mute_on_load { 0. } else { d.fader };
        if !enabled(who, m) || m.replace_before.is_some() || d.playing {
            return (ordinary, None);
        }
        if self.alone(m.side) {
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
    pub(super) fn fader_on_start(&mut self, who: Actor, m: &Change) {
        let d = &self.decks[m.side];
        if d.solo_fader != Some(SoloFader::Waiting) || !d.playing {
            return;
        }
        let lift = m.op == Op::Play
            && d.starts == 1
            && d.fader == 0.
            && enabled(who, m)
            && self.alone(m.side);
        let d = &mut self.decks[m.side];
        d.solo_fader = lift.then_some(SoloFader::Raised);
        if lift {
            d.fader = 1.;
        }
    }
}

fn enabled(who: Actor, m: &Change) -> bool {
    m.solo_fader && who == Actor::Solo && m.partner.is_none() && m.input != InputSource::Midi
}
