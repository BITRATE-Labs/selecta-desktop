use super::*;
use crate::headset::Frame;

impl Desk {
    /// A busy engine may skip a monitor frame. Audio never waits for
    /// drawing, reading titles, a GPU upload or a webview render.
    pub(crate) fn headset_frame(&self) -> Option<Frame> {
        // Reuse the desktop's key preference even after the preview closes.
        let mut frame = Frame {
            classic: self.pads.try_lock()?.classic,
            ..Default::default()
        };
        let mode = self.mode.try_lock()?;
        match &*mode {
            Mode::Active(s) => read_session(&mut frame, s)?,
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
                        frame.keys[i] = t.key.clone();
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
                frame.songs[i] = (song.title.clone(), song.artist.clone());
                frame.keys[i] = song.key.clone();
            }
        }
        Some(frame)
    }
}

fn read_session(frame: &mut Frame, session: &Session) -> Option<()> {
    {
        let mut live = session.live.try_lock()?;
        frame.levels = live.monitor_levels.take();
        let mix = &live.mix;
        frame.board = mix.board;
        frame.phones = mix.phones;
        frame.clips = mix.clips.clone();
        frame.recording = live
            .recorder
            .as_ref()
            .map(|r| mix.frame.saturating_sub(r.origin) / u64::from(RATE));
    }
    let status = session.status.try_lock()?;
    frame.waiting = status.role != Actor::Solo && !status.online;
    frame.state = room_state(frame, &status);
    Some(())
}

fn room_state(frame: &mut Frame, status: &selecta_room::Status) -> String {
    if frame.waiting {
        return "Reconnecting".into();
    }
    let Some(group) = &status.group else {
        return if status.role == Actor::Solo {
            "Practice"
        } else {
            "B2B"
        }
        .into();
    };
    for (i, row) in group.decks.iter().enumerate() {
        if let Some(row) = row
            && row.card.id == frame.board.decks[i].id
        {
            frame.songs[i] = (row.card.title.clone(), row.card.artist.clone());
            frame.keys[i] = row.card.key.clone();
        }
    }
    format!(
        "In sync  ·  {} DJs",
        group.people.iter().filter(|p| p.live).count()
    )
}
