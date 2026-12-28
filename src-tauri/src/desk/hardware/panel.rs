//! Read the planned switch positions and the live feedback for the controller.
use super::*;
use crate::midi::feedback::{self, Panel};

impl Desk {
    pub(crate) fn external_channels(&self) -> [bool; DECKS] {
        let local = self.audio.local.lock();
        local.input.map(|input| input == 1)
    }
    pub fn feedback_panel(&self) -> Option<Panel> {
        let mut external = self.external_channels();
        if let Some(panel) = self.midi.test_lights(&mut external) {
            return Some(panel);
        }
        let (b, h, level, blink) = {
            let mode = self.mode.lock();
            let session = mode.session().ok()?;
            let mut live = session.live.lock();
            (
                live.mix.board,
                live.mix.phones,
                std::mem::take(&mut live.mix.pre_fader),
                // Half a second lit, half a second dark.
                live.mix.frame % 48_000 >= 24_000,
            )
        };
        let key = {
            let entries = self.lib.entries.read();
            b.decks.map(|d| {
                entries
                    .get(&d.id)
                    .map(|e| feedback::key(&e.key))
                    .unwrap_or(0)
            })
        };
        let (cue_bits, jumps) = {
            let data = self.data.lock();
            let bits = b.decks.map(|d| {
                if !d.ready() {
                    0
                } else {
                    data.catalog
                        .visible_cues(d.id)
                        .filter_map(|c| c.slot)
                        .filter(|&pad| pad < 16)
                        .fold(0u16, |bits, pad| bits | (1 << pad))
                }
            });
            (bits, data.catalog.jumps())
        };
        let p = self.pads.lock();
        let mut panel = Panel {
            sources: None,
            board: b,
            phones: h,
            level,
            external,
            key,
            cue_bits,
            modes: p.banks.map(Bank::code),
            pages: p.pages,
            flash: p.flash,
            jumps,
            shift: p.shift,
            quant: p.quant,
            lead: b.tempo_master,
            camelot: !p.classic,
            guidance: p.guidance,
            key_step: 0,
            bend_only: p.bend_only,
            time: p.time,
            blink,
        };
        drop(p);
        panel.project(self.midi.channels());
        Some(panel)
    }
    pub(super) fn match_key(&self, board: &Board, i: usize, other: usize) -> Result<f64> {
        ensure!(
            i != other && board.decks[other].ready(),
            "Choose a loaded tempo source first"
        );
        let entries = self.lib.entries.read();
        let code = |side: usize| {
            entries
                .get(&board.decks[side].id)
                .map(|e| feedback::key(&e.key))
                .unwrap_or(0)
        };
        let (from, to) = (code(i), code(other));
        ensure!(from > 0 && to > 0, "Enter keys for both edits first");
        // Major and relative minor share a circle position. Move by the
        // shortest signed interval to the other deck's current position.
        let delta = ((to - 1) / 2) as i8 + board.decks[other].semitones() - ((from - 1) / 2) as i8;
        Ok(((delta + 6).rem_euclid(12) - 6) as f64)
    }
    /// Where the desk has a switch or selector that stays where it is put, in
    /// the controller's own numbers. None if moving it to `x` does nothing.
    pub(crate) fn switch(&self, target: &str, x: f64) -> Option<f64> {
        let (side, name) = target.split_once('.')?;
        let i = midi::deck_side(side).unwrap_or(0);
        let board = self.mode.lock().session().ok()?.planned();
        let local = *self.audio.local.lock();
        Some(match name {
            "mic" if x == 0. || self.audio.mic_enabled() => f64::from(local.mic),
            "input" => f64::from(local.input[i]),
            "line" => f64::from(u8::from(local.line[i])),
            "assign" => f64::from(board.decks[i].assign),
            "beatselect" => f64::from(board.beat_fx.effect),
            // The same place on the selector, whatever the desk calls it.
            "beattarget"
                if self
                    .midi
                    .channels()
                    .get(x as usize)
                    .map_or_else(|| beat_target(x), |&i| i as f64)
                    == board.beat_fx.target as f64 =>
            {
                x
            }
            "beattarget" => f64::NAN,
            _ => return None,
        })
    }
}
