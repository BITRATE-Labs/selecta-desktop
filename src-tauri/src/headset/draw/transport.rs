//! Fixed positions keep the same readouts aligned across the four decks.
use super::*;

pub(super) fn beat_number(d: &Deck) -> Option<i64> {
    if d.no_tempo || d.has_grid == Some(false) {
        return None;
    }
    Some(((d.pos - d.marks.grid) / beat(d.marks.bpm)).floor() as i64)
}

/// The controller parser returns the relative major pitch and a minor bit.
/// Apply the same key shift (including held pads) as the desktop deck.
pub(super) fn deck_key(raw: &str, shift: i8, camelot: bool) -> &str {
    let Some(key) = crate::midi::feedback::key(raw).checked_sub(1) else {
        return if raw.trim().is_empty() {
            "–"
        } else {
            raw.trim()
        };
    };
    let index = (i16::from(key / 2) + i16::from(shift)).rem_euclid(12) as usize;
    match (camelot, key % 2 == 1) {
        (true, false) => [
            "8B", "3B", "10B", "5B", "12B", "7B", "2B", "9B", "4B", "11B", "6B", "1B",
        ][index],
        (true, true) => [
            "8A", "3A", "10A", "5A", "12A", "7A", "2A", "9A", "4A", "11A", "6A", "1A",
        ][index],
        (false, false) => [
            "C", "D♭", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B",
        ][index],
        (false, true) => [
            "Am", "B♭m", "Bm", "Cm", "C♯m", "Dm", "E♭m", "Em", "Fm", "F♯m", "Gm", "G♯m",
        ][index],
    }
}

pub(super) fn on_air(f: &Frame, i: usize, channel: f32) -> bool {
    let d = &f.board.decks[i];
    // Peaks decay after a cut. A closed fader must lose its LIVE label now.
    (d.playing || d.jog.moving())
        && f.board.master > 0.
        && f.board.channel_gain(i) > 0.
        && d.trim > 0.
        && d.parts != 0
        && channel > 0.00001
}

impl Canvas {
    pub(super) fn sync_badge(&mut self, f: &Frame, i: usize, x: i32, y: i32) {
        let d = &f.board.decks[i];
        let (name, color, inset) = if f.board.tempo_master == Some(i) {
            ("MASTER", GOLD, 8)
        } else if d.loose {
            ("TEMPO", GOLD, 16)
        } else if d.sync {
            ("SYNC", MINT, 23)
        } else {
            return;
        };
        self.rect(x, y, 112, 36, color);
        self.label(x + inset, y + 1, 108 - inset, 24, BG, name);
    }

    /// A whole-track strip below the zoomed waveform. Cue and drop keep the
    /// same colours as their flags, even when those flags are off screen.
    pub(super) fn progress(&mut self, d: &Deck, y: i32, color: u32) {
        const LEFT: i32 = 136;
        const WIDTH: i32 = 1348;
        let x = |at: f64| {
            LEFT + ((at / d.length as f64).clamp(0., 1.) * (WIDTH - 1) as f64).round() as i32
        };
        let now = x(d.pos);
        self.rect(LEFT, y, WIDTH, 8, 0x354b5f);
        self.rect(LEFT, y, now - LEFT, 8, color);
        for (mark, ink) in [(d.marks.cue, MINT), (d.marks.drop, GOLD)] {
            if mark > 0. && mark < d.length as f64 {
                self.rect(x(mark) - 2, y - 3, 5, 14, ink);
            }
        }
        if d.looping() {
            let start = x(d.loop_in);
            self.rect(start, y - 2, (x(d.loop_out) - start).max(3), 12, GOLD);
        }
        self.rect(now - 3, y - 4, 7, 16, WHITE);
    }

    /// Four groups of four beats. No timer or synthetic metronome, so the
    /// indicator follows half-time, seeks and the actual master deck.
    pub(super) fn clock(&mut self, f: &Frame) {
        let Some(i) = f.board.clock_deck() else {
            return;
        };
        let Some(position) = beat_number(&f.board.decks[i]) else {
            return;
        };
        let Some(&color) = COLOR.get(i) else { return };
        let step = position.rem_euclid(16) as i32;
        self.label(498, 23, 56, 30, color, format!("D{}", i + 1));
        for n in 0..16 {
            let x = 552 + n * 12 + n / 4 * 7;
            if n == step {
                self.rect(x, 28, 9, 32, WHITE);
            } else {
                self.rect(x, 34, 9, 20, if n < step { color } else { 0x354b5f });
            }
        }
    }

    /// A two-deck view should never hide an open channel on the other pair.
    pub(super) fn other_decks(&mut self, f: &Frame, visible: &[usize]) {
        let mut x = 628;
        if f.board.sampler.mask != 0 {
            self.label(x, 805, 112, 26, MINT, "Sampler");
            x += 116;
        }
        for (i, peak) in f
            .levels
            .channels()
            .into_iter()
            .take(COLOR.len())
            .enumerate()
        {
            if visible.contains(&i) {
                continue;
            }
            let (name, color) = if on_air(f, i, peak) {
                ("LIVE", MINT)
            } else if f.separate && f.phones.cue[i] {
                ("CUE", GOLD)
            } else {
                continue;
            };
            self.rect(x, 803, 100, 36, color);
            self.label(x + 9, 805, 91, 23, BG, format!("{} {name}", i + 1));
            x += 108;
        }
    }
}
