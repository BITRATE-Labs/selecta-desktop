//! Validate the board and all referenced audio before accepting a prepared event.
use super::*;

impl Board {
    fn validate_tempo(&self) -> Result<()> {
        ensure!(
            self.tempo_master
                .is_none_or(|i| i < DECKS && self.decks[i].ready() && !self.decks[i].follows(i)),
            "Invalid tempo master"
        );
        for (i, d) in self.decks.iter().enumerate() {
            ensure!(
                // A promoted follower keeps the master's effective tempo.
                // At Wide a validated 30..360 BPM edit can run at 0..720.
                d.held_bpm.is_none_or(|bpm| (0.0..=720.).contains(&bpm))
                    && d.returning <= tempo::RETURN
                    && (-2..=2).contains(&d.doubling)
                    && (1.0..=100.).contains(&d.range)
                    && (-100.0..=100.).contains(&d.pitch),
                "Invalid tempo"
            );
            if d.follows(i) {
                ensure!(
                    d.leader < DECKS
                        && self.decks[d.leader].ready()
                        && !self.decks[d.leader].follows(d.leader),
                    "Invalid sync source"
                );
            }
        }
        Ok(())
    }
}
impl Prepared {
    pub fn validate(&self) -> Result<()> {
        ensure!(self.event.board.sampler.valid(), "Invalid sampler state");
        let b = &self.event.board;
        ensure!(b.output.valid(), "Invalid master controls");
        b.validate_tempo()?;
        ensure!(self.event.board.beat_fx.valid(), "Invalid Beat FX settings");
        for (d, c) in self.event.board.decks.iter().zip(self.clips.iter()) {
            ensure!(
                parts::valid(d.parts)
                    && d.key_pad <= 16
                    && d.pad_fx <= 32
                    && (-12..=12).contains(&d.key_shift),
                "Invalid pad state"
            );
            ensure!(
                d.match_gain.is_none_or(|g| (0.0..=2.).contains(&g)),
                "Invalid loudness"
            );
            // In a room, a listener can lack a section the DJs prepared. The
            // mixer plays Instant there, so only the span itself has to fit.
            ensure!(
                d.detail
                    .is_none_or(|s| c.as_ref().is_some_and(|clip| clip.id == d.id
                        && if clip.remote() {
                            s.valid(clip.frames())
                        } else {
                            s.available_for(clip, d.parts, self.event.board.beat_fx.parts)
                        })),
                "This stem region is not ready for the selected recording"
            );
            ensure!(d.jog.validate(d.length), "Invalid wheel state");
            ensure!(
                d.leader < DECKS && (-1..=1).contains(&d.assign) && (-1.0..=1.0).contains(&d.color),
                "Invalid routing"
            );
            if d.ready() {
                ensure!(
                    c.as_ref()
                        .is_some_and(|a| a.id == d.id && a.frames() == d.length),
                    "Missing exact edit or playable range mismatch"
                );
                d.marks.validate(d.length)?;
                ensure!(d.pos >= 0. && d.pos <= d.length as f64, "Invalid playhead");
            } else {
                ensure!(!d.playing, "Unprepared playback")
            }
        }
        Ok(())
    }
}
