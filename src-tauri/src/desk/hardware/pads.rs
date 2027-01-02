//! Select and play a pad against the bank, page and deck revision at the gesture.
use super::*;

const BOUNCE: Duration = Duration::from_millis(50);

impl Desk {
    pub(super) fn midi_bank(&self, i: usize, kind: &str) -> Result<()> {
        let bank = match kind {
            "jump" => Bank::Jump,
            "loop" => Bank::Loop,
            "hot" => Bank::Hot,
            "fx" => Bank::Fx,
            "fx2" => Bank::Fx2,
            "keyboard" => Bank::Keyboard,
            "key" => Bank::Key,
            "sampler" => Bank::Sampler,
            _ => bail!("Unknown pad bank"),
        };
        self.bank(i, bank, 0)
    }

    fn pad_bank(&self, i: usize, g: &Gesture) -> Result<(Bank, u8)> {
        let now = {
            let p = self.pads.lock();
            (p.banks[i], p.pages[i])
        };
        let Some((mode, page)) = g.bank else {
            return Ok(now);
        };
        let pad = (Bank::from_mode(mode)?, page);
        if g.down && pad != now {
            self.bank(i, pad.0, page)?
        }
        Ok(pad)
    }

    pub(super) fn midi_pad(
        &self,
        i: usize,
        d: &Deck,
        g: &Gesture,
        name: &str,
        num: &str,
    ) -> Result<()> {
        let slot = num.parse::<usize>()?;
        ensure!((1..=8).contains(&slot), "Unknown pad");
        let (bank, page) = self.pad_bank(i, g)?;
        let held = matches!(bank, Bank::Fx | Bank::Fx2 | Bank::Keyboard);
        if !g.down && !held {
            return Ok(());
        }
        if g.bank.is_none() && held && !name.starts_with("padhold") {
            bail!("Learn a held pad for this mode")
        }
        if bank == Bank::Sampler && g.down {
            let code = f64::from(page) * 8. + slot as f64;
            return self.control(
                Change::new(
                    i,
                    Op::Sample,
                    if name.starts_with("shift") {
                        -code
                    } else {
                        code
                    },
                )
                .on(d),
            );
        }
        if g.down && !held && self.bounced(i, slot) {
            return Ok(());
        }
        self.pad(
            i,
            slot - 1,
            Some((d.id, d.rev, bank, page)),
            g.down,
            name.starts_with("shift"),
        )?;
        if g.down {
            match bank {
                Bank::Keyboard => self.owned_hold(i, PIANO, true),
                Bank::Fx | Bank::Fx2 => self.owned_hold(i, PAD_FX, true),
                _ => (),
            }
        }
        Ok(())
    }
    /// A worn pad can report one press twice, 25 to 45 ms apart. No finger
    /// presses the same pad again that fast.
    fn bounced(&self, i: usize, slot: usize) -> bool {
        let now = Instant::now();
        let before = self.pads.lock().pressed[i].replace((slot, now));
        before.is_some_and(|(s, at)| s == slot && now.duration_since(at) < BOUNCE)
    }
    pub fn jump_pages(&self) -> [[i16; 8]; 2] {
        self.data.lock().catalog.jumps()
    }
}
