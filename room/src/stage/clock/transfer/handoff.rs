use super::*;
use crate::stage::bridge::{Edit, Ranges, expand, ranges};
use std::sync::OnceLock;

// The next leader is already playing these samples. Keep the immutable
// pages in place. Pack a page only if a new DJ needs it, avoiding a
// second full-length copy and a full-track resend during a handoff.
#[derive(Clone)]
pub(super) enum Page {
    Packed(Bytes, Id),
    Local(OnceLock<Id>),
}
impl Page {
    pub(super) fn digest(&self) -> Option<Id> {
        match self {
            Self::Packed(_, d) => Some(*d),
            Self::Local(d) => d.get().copied(),
        }
    }
}

impl Slot {
    pub(super) fn bytes(&self, key: Key, index: usize) -> Bytes {
        match self.pages[index].as_ref().expect("verified page") {
            Page::Packed(bytes, _) => bytes.clone(),
            Page::Local(digest) => {
                let page = self
                    .backing
                    .as_ref()
                    .and_then(|clip| clip.page(index))
                    .expect("retained shared audio");
                let bytes = media::pack(key, index, page);
                digest.get_or_init(|| media::digest(&bytes));
                bytes
            }
        }
    }
}

impl Clock {
    pub(in crate::stage::clock) fn describe_audio(&self) -> Result<Vec<Edit>> {
        ensure!(
            self.waits.iter().all(|w| self.now >= w.until),
            "Wait for your seek to finish"
        );
        let mut out = Vec::new();
        for (&key, s) in self.cache.iter().filter(|(key, _)| self.pinned(**key)) {
            // A deck becomes playable around the seek point. A sampler
            // pad uses a different barrier and must have its whole range.
            if let Some(pad) = self.samples.iter().find(|p| p.key == key) {
                ensure!(
                    self.sample_ready(pad),
                    "Wait for the sample to finish sending"
                );
            } else {
                ensure!(
                    !s.failed && s.spec.is_some() && s.ready_since.is_some(),
                    "Wait for each deck to be ready"
                );
            }
            let covered = ranges((0..s.pages.len()).map(|j| self.all_have(key, j, false)));
            ensure!(
                self.live(s.source) || (covered.len() == 1 && covered[0] == [0, s.pages.len()]),
                "Wait for the DJ sharing the track to reconnect"
            );
            out.push(Edit {
                key,
                source: s.source,
                streaming: s.streaming,
                card: s.card.clone(),
                opened: s.opened,
                covered,
            });
        }
        Ok(out)
    }
    pub(in crate::stage::clock) fn inherit_audio(
        &mut self,
        edits: Vec<Edit>,
        clips: &rejoin::Clips,
        specs: &HashMap<Key, Spec>,
    ) -> Result<()> {
        ensure!(edits.len() <= DECKS + 16, "Too many edits in the handoff");
        for edit in edits {
            let k = edit.key;
            let clip = clips.get(&k).context("Track not ready here")?;
            let spec = specs.get(&k).context("No audio description")?;
            ensure!(
                self.pinned(k)
                    && spec.id == edit.card.id
                    && clip.id == spec.id
                    && clip.frames() == spec.frames
                    && edit.card.frames == spec.frames,
                "The selected edit changed"
            );
            let mut slot = Slot::new(edit.card, edit.source, edit.opened, true);
            slot.streaming = edit.streaming;
            slot.spec = Some(spec.clone());
            slot.ready_since = Some(edit.opened);
            slot.backing = Some(clip.clone());
            let has = expand(&edit.covered, spec.frames.div_ceil(PAGE))?;
            for (i, &ok) in has.iter().enumerate() {
                ensure!(
                    !ok || clip.page(i).is_some(),
                    "Waiting on audio near the playhead"
                );
                slot.pages.push(ok.then(|| Page::Local(OnceLock::new())));
            }
            for (&id, peer) in &mut self.participants {
                peer.has.insert(
                    k,
                    if id == edit.source && !edit.streaming {
                        vec![]
                    } else {
                        has.clone()
                    },
                );
            }
            slot.used = vec![false; has.len()];
            slot.last_played = vec![0; has.len()];
            self.cache.insert(k, slot);
        }
        ensure!(
            self.tracks
                .iter()
                .flatten()
                .all(|k| self.cache.contains_key(k))
                && self.samples.iter().all(|s| self.cache.contains_key(&s.key)),
            "A deck changed during the handoff"
        );
        Ok(())
    }
    pub(in crate::stage::clock) fn used_at_cut(
        &self,
        edits: &[Edit],
    ) -> Result<Vec<(Key, Ranges)>> {
        let mut out = vec![];
        for edit in edits {
            let slot = self.cache.get(&edit.key).context("Track changed")?;
            let has = expand(&edit.covered, slot.pages.len())?;
            // A seek or a loop can send a deck outside the original window.
            // Abort while the first clock is still serving everyone.
            ensure!(
                slot.used.iter().zip(&has).all(|(used, got)| !*used || *got),
                "New audio is playing. Try the handoff again."
            );
            for (i, key) in self.tracks.iter().enumerate() {
                if *key != Some(edit.key) {
                    continue;
                }
                let d = self.board.decks[i];
                ensure!(
                    slot.range(self.focus(i)).all(|j| has[j])
                        && (!d.looping() || slot.range(d.loop_in as usize).all(|j| has[j])),
                    "Wait for audio around the new position"
                );
            }
            out.push((edit.key, ranges(slot.used.iter().copied())));
        }
        Ok(out)
    }
    pub(in crate::stage::clock) fn retain_used(&mut self, used: Vec<(Key, Ranges)>) -> Result<()> {
        for (key, played) in used {
            let slot = self
                .cache
                .get_mut(&key)
                .context("Missing edit in the clock change")?;
            slot.used = expand(&played, slot.pages.len())?;
            // The old clock sent coverage, not times. Keep those pages in
            // the preroll until it lies entirely after the handoff.
            slot.last_played.fill(self.now);
        }
        Ok(())
    }
}
