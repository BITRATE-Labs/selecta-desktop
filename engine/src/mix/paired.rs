//! A physical deck can drive two independent edits. One change captures
//! *both* selections. A load, offer, or unprepared second layer cannot turn
//! the original press into a partial transport move.
use super::*;

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Partner {
    pub id: Id,
    pub rev: u64,
}
impl Op {
    pub fn linkable(self) -> bool {
        use Op::*;
        matches!(
            self,
            Play | Pause
                | CueOn
                | CueOff
                | ReturnCue
                | Wheel
                | Nudge
                | Touch
                | LetGo
                | Reverse
                | Slip
                | Jump
                | BeatJump
                | LoopIn
                | LoopOut
                | ResizeLoop
                | Loop
                | ToggleLoop
        )
    }
}
impl Change {
    /// Dual layers share a physical side. Shift + Browse prepares a copy
    /// across the mixer, between decks in the same row.
    pub fn partner_side(self) -> usize {
        if self.replaces_partner()
            && let Some(j) = self.destination.filter(|&j| j < DECKS)
        {
            return j;
        }
        self.side ^ if self.op == Op::CopyDeck { 1 } else { 2 }
    }
    pub fn replaces_partner(self) -> bool {
        matches!(self.op, Op::Split | Op::CopyDeck)
    }
    pub fn paired(mut self, other: &Deck) -> Self {
        self.partner = Some(Partner {
            id: other.id,
            rev: other.rev,
        });
        self
    }
    /// What goes on of a start when one of its decks does something else: the
    /// other layer starts alone, at the same moment.
    pub fn without(mut self, side: usize) -> Option<Self> {
        let other = self.partner.take().filter(|_| self.op == Op::Play)?;
        if side == self.side {
            self.side ^= 2;
            (self.id, self.rev) = (other.id, other.rev);
            self.place = self.place.map(|[_, at]| [at; 2]);
        }
        Some(self)
    }
}
impl Board {
    fn check_pair(&self, who: Actor, m: Change, other: Partner) -> Result<()> {
        let j = m.partner_side();
        let from = &self.decks[m.side];
        let to = &self.decks[j];
        ensure!(
            other.id == to.id && other.rev == to.rev,
            "Deck {} changed. Check both layers and press again",
            NAMES[j]
        );
        ensure!(
            from.id == m.id && from.rev == m.rev && from.ready(),
            "Check the selected track and press again"
        );
        // A copy reads the other edit without taking control of it.
        ensure!(
            (m.op == Op::CopyDeck || from.owner.is_none() || from.owner == Some(who))
                && (to.owner.is_none() || to.owner == Some(who)),
            "Your friend owns one of these decks"
        );
        Ok(())
    }

    fn check_replacement(&self, m: Change) -> Result<()> {
        let j = m.partner_side();
        let from = &self.decks[m.side];
        let to = &self.decks[j];
        let transfer = m.op == Op::Split;
        let bit = m.value as u8;
        if transfer {
            ensure!(
                matches!(m.value, 1. | 2. | 4. | 8. | 16.),
                "Pick one part to move"
            );
            ensure!(
                parts::overlaps(from.parts, bit),
                "Turn on that part before moving it"
            );
        } else {
            ensure!(m.value == 0., "Deck copies always open paused");
        }
        ensure!(
            !from.holding && !from.jog.moving() && !from.key_preview && from.key_pad == 0,
            "Release the source deck first"
        );
        ensure!(
            !to.playing && !to.jog.moving(),
            "Deck {} is live. Pause it first",
            NAMES[j]
        );
        ensure!(
            to.ready() || to.id == Id::default(),
            "Deck {} is loading. Check the edit and press again",
            NAMES[j]
        );
        ensure!(
            !self
                .decks
                .iter()
                .enumerate()
                .any(|(k, d)| k != j && d.sync && d.leader == j),
            "Deck {} sets the tempo. Release its followers first",
            NAMES[j]
        );
        Ok(())
    }

    fn replace_partner(&mut self, who: Actor, m: Change) -> Result<()> {
        self.check_replacement(m)?;
        let i = m.side;
        let j = m.partner_side();
        let from = self.decks[i];
        let to = self.decks[j];
        let transfer = m.op == Op::Split;
        let bit = m.value as u8;
        // Copy the transport and edit, keeping the receiving strip.
        let mut voice = from;
        voice.rev = to
            .rev
            .checked_add(1)
            .context("Selection counter exhausted")?;
        if !voice.sync {
            voice.leader = j ^ 1;
        }
        voice.owner = Some(who);
        voice.offered = false;
        voice.recipient = None;
        voice.pass_id = 0;
        voice.fader = to.fader;
        voice.assign = to.assign;
        voice.low = to.low;
        voice.mid = to.mid;
        voice.high = to.high;
        voice.trim = to.trim;
        voice.color = to.color;
        voice.part_eq = to.part_eq;
        voice.pad_fx = 0;
        voice.key_pad = 0;
        if transfer {
            voice.parts = parts::pack(parts::expand(from.parts) & parts::expand(bit));
            self.decks[i].parts = parts::pack(parts::expand(from.parts) & !parts::expand(bit));
            self.decks[i].owner = Some(who);
        } else {
            voice.playing = false;
            voice.starts = 0;
            voice.jog = Jog::default();
            if voice.pos >= voice.length as f64 {
                voice.pos = voice.marks.cue;
                voice.loop_out = 0.;
            }
        }
        if self.tempo_master == Some(j) {
            self.replacing(j);
        }
        self.decks[j] = voice;
        if self.tempo_master.is_none() {
            self.loaded(j);
        }
        Ok(())
    }

    pub(super) fn apply_pair(&mut self, who: Actor, mut m: Change, other: Partner) -> Result<()> {
        ensure!(m.side < DECKS, "Invalid linked deck");
        let i = m.side;
        let j = m.partner_side();
        if m.replaces_partner()
            && let Some([at, _]) = m.place
        {
            self.decks[i].land(at)?;
        }
        self.check_pair(who, m, other)?;
        if m.replaces_partner() {
            return self.replace_partner(who, m);
        }
        let to = self.decks[j];
        ensure!(
            m.op.linkable() && to.ready(),
            "Load both layers before using dual deck control"
        );
        m.partner = None;
        let mut second = m.on(&to);
        second.side = j;
        second.place = m.place.map(|[_, at]| [at; 2]);
        self.apply_one(who, m)?;
        self.apply_one(who, second)?;
        Ok(())
    }
}
