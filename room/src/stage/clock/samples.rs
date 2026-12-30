//! The room owns the shared pad assignments. An edit or a blocked strike
//! is never queued to start later. Sharing a pad never starts a voice.
use super::*;
impl Clock {
    pub(super) fn pinned(&self, k: Key) -> bool {
        self.tracks.contains(&Some(k)) || self.samples.iter().any(|s| s.key == k)
    }
    pub(super) fn room_pads(&self) -> Vec<RoomPad> {
        self.samples
            .iter()
            .cloned()
            .map(|mut pad| {
                pad.ready = self.sample_ready(&pad);
                pad.failed = self.cache.get(&pad.key).is_none_or(|s| s.failed);
                pad
            })
            .collect()
    }
    pub(super) fn assign_sample(
        &mut self,
        who: Actor,
        ticket: u64,
        index: usize,
        previous: Option<Key>,
        sample: Option<(SampleCut, String)>,
    ) -> Result<()> {
        ensure!(index < 16, "Unknown sampler pad");
        ensure!(
            self.may_edit_mixer(who),
            "Take a deck to edit the room sampler"
        );
        ensure!(
            self.board.sampler.mask & (1 << index) == 0,
            "Stop the pad before replacing its sound"
        );
        ensure!(
            self.samples
                .iter()
                .find(|s| s.index == index)
                .map(|s| s.key)
                == previous,
            "That pad changed. Check its sound and try again"
        );
        let next = if let Some((cut, name)) = sample {
            ensure!(cut.valid(), "Invalid sample bounds");
            let name = sample_name(&name);
            ensure!(!name.is_empty(), "Give this pad a name");
            let card = Card {
                id: cut.id(),
                title: name.clone(),
                frames: cut.frames() as usize,
                ..Default::default()
            };
            let key = self.reserve(who, card, Reason::Load, ticket)?;
            Some(RoomPad {
                index,
                key,
                cut,
                name,
                ready: false,
                failed: false,
            })
        } else {
            None
        };
        self.interrupt("A sample changed. Pass the clock again when it’s ready.");
        self.samples.retain(|p| p.index != index);
        self.samples.extend(next);
        self.prune();
        self.load_changed = true;
        self.progress();
        Ok(())
    }
    pub(super) fn check_sample(&mut self, m: Change) -> Result<()> {
        if m.value <= 0. {
            return Ok(());
        }
        ensure!(m.value.fract() == 0. && m.value <= 16., "Unknown pad");
        let pad = self
            .samples
            .iter()
            .find(|s| s.index + 1 == m.value as usize);
        ensure!(
            m.cut == pad.map(|s| s.cut),
            "This pad changed. Check the new sound before playing it"
        );
        if let Some(key) = pad.map(|p| p.key) {
            if !self.sample_ready(pad.unwrap()) {
                let pages = 0..self.cache[&key].used.len();
                self.trouble("refused pad", m.value as usize, None, key, pages);
                bail!("Sending this sample. Press the pad again when ready")
            }
            self.cache.get_mut(&key).unwrap().used.fill(true);
        }
        Ok(())
    }
}
