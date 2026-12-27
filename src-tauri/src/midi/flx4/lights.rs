//! Hardware output is deliberately separate from FLX10 color and display data.
use super::super::{Preferences, feedback::Panel};
use selecta_engine::{ColorFx, Id, KEYS, beat};
use std::collections::BTreeMap;

#[derive(Default)]
pub struct Driver {
    pub packets: Vec<[u8; 3]>,
    previous: BTreeMap<(u8, u8), u8>,
    loaded: [Option<(Id, u64)>; 2],
    bank: [Option<u8>; 2],
    flash: [u32; 2],
    lit: [u8; 2],
}

// E1 p2, 3-15. The wire bands are documented, the dBFS thresholds are
// ours. Red indicates a full-scale sample in the pre-fader signal.
fn meter(peak: f32) -> u8 {
    if !peak.is_finite() {
        return 0;
    }
    match peak {
        x if x >= 1. => 0x7f,
        x if x >= 0.501_187_2 => 0x65,
        x if x >= 0.251_188_64 => 0x57,
        x if x >= 0.063_095_73 => 0x41,
        x if x >= 0.015_848_933 => 0x26,
        _ => 0,
    }
}

impl Driver {
    pub fn invalidate(&mut self) {
        self.previous.clear();
        self.loaded = [None; 2];
        self.bank = [None; 2];
        self.flash = [0; 2];
        self.lit = [0; 2];
    }

    fn send(&mut self, status: u8, number: u8, value: u8) {
        if self.previous.insert((status, number), value) != Some(value) {
            self.packets.push([status, number, value]);
        }
    }

    fn lamp(&mut self, status: u8, number: u8, on: bool) {
        self.send(status, number, if on { 127 } else { 0 });
    }

    pub fn draw(&mut self, p: Panel, _pref: Preferences) {
        self.packets.clear();
        // Mirror the planned effect, including Filter. Smart Fader is Learn-only.
        self.lamp(0x96, 0x00, p.board.fx != ColorFx::Off);
        self.lamp(0x96, 0x01, false);
        for i in 0..2 {
            let d = p.board.decks[i];
            let side = i as u8;
            let s = 0x90 | side;
            let playing = d.playing && !d.holding;
            let at_cue = d.ready() && !d.playing && (d.pos - d.marks.cue).abs() < 1.;
            for (n, on) in [
                (0x0b, playing),
                (0x0e, playing),
                (0x0c, d.holding || at_cue),
                (0x48, d.holding || at_cue),
                (0x10, d.jog.pin.is_some() || d.looping()),
                (0x11, d.looping()),
                (0x4c, d.looping()),
                (0x4e, d.looping()),
                (0x54, p.phones.cue[i]),
                (0x68, p.quant[i]),
                (0x58, p.sync(i)),
                (0x60, p.lead == Some(i)),
                (0x17, !p.bend_only[i]),
            ] {
                self.lamp(s, n, on);
            }
            self.send(0xb0 | side, 2, meter(p.level[i]));
            // E1 p5 is a pulse, never an undocumented zero-valued command.
            let identity = d.ready().then_some((d.id, d.rev));
            if identity.is_some() && identity != self.loaded[i] {
                self.packets.push([0x9f, side, 0x7f]);
            }
            self.loaded[i] = identity;

            let mode = p.modes[i].min(7);
            for (bank, n) in [0x1b, 0x1e, 0x20, 0x22, 0x69, 0x6b, 0x6d, 0x6f]
                .into_iter()
                .enumerate()
            {
                self.lamp(s, n, bank == usize::from(mode));
            }
            let refresh = self.bank[i] != Some(mode);
            if self.bank[i].is_some() && p.flash[i] != self.flash[i] {
                self.lit[i] = 4;
            } else if refresh {
                // A brief flash in the old bank must never light an empty
                // cue in the new bank, or replay itself on reconnection.
                self.lit[i] = 0;
            }
            self.flash[i] = p.flash[i];
            self.bank[i] = Some(mode);
            // FLX4 has only eight pads per mode, with independent Shift
            // feedback. Repaint the selected bank even when revisiting it.
            for slot in 0u8..8 {
                let hit = slot + 1;
                let flashed = self.lit[i] != 0 && self.flash[i] % 16 == u32::from(hit);
                let on = flashed
                    || match mode {
                        0 => p.cue_bits[i] & (1u16 << slot) != 0,
                        1 => d.pad_fx == hit,
                        2 => false,
                        3 => p.board.sampler.mask & (1 << slot) != 0,
                        4 => d.key_pad == hit,
                        5 => d.pad_fx == hit + 16,
                        6 => {
                            d.looping()
                                && (d.loop_out
                                    - d.loop_in
                                    - beat(d.marks.bpm) * f64::from(1u32 << slot))
                                .abs()
                                    < 0.5
                        }
                        7 => d.ready() && d.key_shift == KEYS[slot as usize],
                        _ => false,
                    };
                let n = (mode << 4) | slot;
                for status in [0x97 + side * 2, 0x98 + side * 2] {
                    if refresh {
                        self.previous.remove(&(status, n));
                    }
                    self.lamp(status, n, on);
                }
            }
            self.lit[i] = self.lit[i].saturating_sub(1);
        }
    }

    pub fn dark(&mut self) {
        self.packets.clear();
        for &(s, n) in self.previous.keys() {
            // Vinyl is a mode setting. Restore its documented default ON
            // instead of turning it off with the last lamp update.
            let vinyl = matches!(s, 0x90 | 0x91) && n == 0x17;
            self.packets.push([s, n, if vinyl { 127 } else { 0 }]);
        }
        self.invalidate();
    }
}
