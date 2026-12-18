use super::*;
use crate::headset::Frame;

impl Desk {
    /// A busy engine may skip a monitor frame. Audio never waits for
    /// drawing, reading titles, a GPU upload or a webview render.
    pub(crate) fn headset_frame(&self) -> Option<Frame> {
        let mut frame = Frame::default();
        let mode = self.mode.try_lock()?;
        match &*mode {
            Mode::Active(s) => {
                {
                    let mut live = s.live.try_lock()?;
                    frame.levels = std::mem::take(&mut live.monitor_levels);
                    let mix = &live.mix;
                    frame.board = mix.board;
                    frame.phones = mix.phones;
                    frame.clips = mix.clips.clone();
                    frame.recording = live
                        .recorder
                        .as_ref()
                        .map(|r| mix.frame.saturating_sub(r.origin) / u64::from(RATE));
                }
                let status = s.status.try_lock()?;
                frame.waiting = status.role != Actor::Solo && !status.online;
                frame.state = if frame.waiting {
                    "Reconnecting".into()
                } else if let Some(g) = &status.group {
                    for (i, d) in g.decks.iter().enumerate() {
                        if let Some(row) = d
                            && row.card.id == frame.board.decks[i].id
                        {
                            frame.songs[i] = (row.card.title.clone(), row.card.artist.clone());
                        }
                    }
                    format!(
                        "In sync  ·  {} DJs",
                        g.people.iter().filter(|p| p.live).count()
                    )
                } else if status.role == Actor::Solo {
                    "Practice".into()
                } else {
                    "B2B".into()
                };
            }
            Mode::Review(_, p) => {
                let player = p.try_lock()?;
                let current = player.history.inspect(player.cursor);
                frame.board = current.sound;
                frame.phones = current.row.phones;
                frame.levels = current.row.levels;
                frame.review = Some(player.history.clone());
                frame.state = "Review".into();
                for (i, d) in frame.board.decks.iter().enumerate() {
                    if let Some(t) = player
                        .history
                        .notes
                        .as_ref()
                        .and_then(|notes| notes.tracks.iter().find(|t| t.id == d.id))
                    {
                        frame.songs[i] = (t.title.clone(), t.artist.clone());
                    }
                    frame.clips[i] = self.lib.cached(d.id)
                }
            }
        }
        drop(mode);
        frame.separate = self.audio.status.try_lock()?.separate;
        let titles = self.lib.entries.try_read()?;
        for (i, d) in frame.board.decks.iter().enumerate() {
            if frame.songs[i].0.is_empty()
                && let Some(song) = titles.get(&d.id)
            {
                frame.songs[i] = (song.title.clone(), song.artist.clone())
            }
        }
        Some(frame)
    }
}
