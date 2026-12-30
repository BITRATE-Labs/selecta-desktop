//! Send the supplier's finished waveform between the first sound of a track
//! and the rest of it, starting at the playhead. It is a few pages in size and
//! uses the same credits, so a jump still finds some free.
use super::*;

impl Peer {
    fn draws_waves(&self) -> bool {
        let port = self.ports.control.as_ref();
        self.person.connected
            && port.is_some_and(|p| p.peer.network.minor >= crate::version::WAVEFORMS)
    }
    /// They miss some of its sound, and so this part of its waveform.
    fn wants_wave(&self, key: Key, part: usize) -> bool {
        self.draws_waves()
            && self.has.get(&key).is_some_and(|has| has.contains(&false))
            && self
                .waves
                .get(&key)
                .is_none_or(|had| had & (1 << part) == 0)
    }
}

impl Clock {
    pub(super) fn send_waves(&mut self, period: u64) {
        for i in 0..DECKS {
            let side = (self.rotation + i) % DECKS;
            let Some(key) = self.tracks[side] else {
                continue;
            };
            let slot = &self.cache[&key];
            // Everyone can start the track by then.
            if slot.ready_since.is_none() || slot.failed || slot.no_wave {
                continue;
            }
            let frames = slot.card.frames;
            let near = Clip::wave_part_at(frames, self.focus(side));
            let mut parts: Vec<_> = (0..Clip::wave_parts(frames)).collect();
            parts.sort_by_key(|part| part.abs_diff(near));
            for part in parts {
                self.pull_wave(key, part);
                self.send_wave(key, part, period);
            }
        }
    }

    fn pull_wave(&mut self, key: Key, part: usize) {
        let slot = &self.cache[&key];
        let from = slot.source;
        let page = media::WAVE + part;
        if slot.wave.contains_key(&part)
            || !self
                .participants
                .iter()
                .any(|(&who, p)| who != from && p.wants_wave(key, part))
        {
            return;
        }
        let outstanding = self
            .participants
            .contains_key(&from)
            .then(|| self.outstanding(from, key));
        if let Some(p) = self.participants.get_mut(&from)
            && p.draws_waves()
            && outstanding.is_some_and(|n| n < p.window(true, self.now))
            && p.issued.insert((key, page), self.now)
        {
            p.send(&Msg::Pull(key, page));
        }
    }

    fn send_wave(&mut self, key: Key, part: usize, period: u64) {
        let slot = &self.cache[&key];
        let Some((bytes, _)) = slot.wave.get(&part) else {
            return;
        };
        for (&who, peer) in &mut self.participants {
            if who == slot.source
                || !peer.wants_wave(key, part)
                || self.now < peer.next_spare
                || peer.receiving.len() >= peer.window(true, self.now)
            {
                continue;
            }
            let page = (key, media::WAVE + part);
            if let Some(port) = &peer.ports.bulk
                && peer.receiving.insert(page, self.now)
            {
                peer.receiving.size(page, bytes.len());
                let _ = port.bytes(Packet::page(key, bytes.clone()));
                peer.next_spare = self.now + period;
            }
        }
    }
}
