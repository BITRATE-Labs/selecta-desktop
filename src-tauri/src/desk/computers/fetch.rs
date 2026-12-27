//! Resolve a row, inspect its transfer details and choose a local or remote recording.
use super::*;

impl Desk {
    /// The file is here. Remember which row it was, also in playlists.
    pub(super) fn keep_track(&self, id: &str, key: &str, track: Id) {
        let noted = self.note_copy(id, key, track);
        if let Err(e) =
            noted.and_then(|()| self.row_is(&format!("pc:{id}:{key}"), track, &format!("pc:{id}")))
        {
            crate::logs::line(&format!("copied track not noted. {e:#}"));
        }
    }
    /// Without the other computer, an earlier copy is the one to play. The
    /// same file here plays whatever the other computer answered.
    pub(super) fn earlier_copy(&self, id: &str, key: &str, error: &anyhow::Error) -> Option<Id> {
        let linked = || self.copies(id).get(key).copied();
        let track = whole(key).or_else(|| error.is::<Cut>().then(linked)?)?;
        let own = self.lib.lookup(track).ok()?;
        available_file(&own.path).then_some(track)
    }
    pub(super) fn ask_track(
        &self,
        open: &mut Open,
        key: &str,
        current: &dyn Fn() -> bool,
    ) -> Result<Box<Details>> {
        open.link.send(
            &Request::Track {
                key: key.into(),
                playlist: whole(key).is_some(),
            },
            &[],
        )?;
        let (Reply::Track(track), _) = self.reply(open, current)? else {
            bail!("Update Selecta on both computers")
        };
        let extension = track.extension.as_str();
        ensure!(
            track.id != Id::default()
                && whole(key).is_none_or(|id| id == track.id || Some(id) == track.replaced)
                && (1..=MAX_FILE).contains(&track.size)
                && extension.len() <= 5
                && extension.bytes().all(|c| c.is_ascii_alphanumeric())
                && music_file(Path::new(&format!("track.{extension}"))),
            "The other computer sent an unsupported track"
        );
        if track.private {
            ensure!(current() && whole(key).is_some(), "Stopped");
            self.protect_copy(track.id)?;
        }
        Ok(track)
    }
    /// Resolve one linked playlist row without requesting any audio.
    pub(in crate::desk) fn linked_id(self: &Arc<Self>, computer: &str, key: &str) -> Result<Id> {
        let current = || self.paired(computer) && !self.in_a_set();
        ensure!(current(), "Waiting to resolve this track");
        let mut open = self.dial(&self.computer(computer)?, &current)?;
        let id = self.ask_track(&mut open, key, &current)?.id;
        ensure!(current(), "Waiting to resolve this track");
        self.keep_ready(computer, open);
        Ok(id)
    }
    /// A track whose file is here already takes the grid and cues it lacks.
    pub(super) fn place_track(
        self: &Arc<Self>,
        track: Details,
        current: &dyn Fn() -> bool,
    ) -> Result<Asked> {
        let extension = track.extension;
        let mut row = Row {
            id: track.id.to_string(),
            title: sharing::catalogue::label(&track.title, 1000),
            artist: sharing::catalogue::label(&track.artist, 1000),
            key: sharing::catalogue::label(&track.musical_key, 100),
            bpm: None,
            audio: None,
            analysis: None,
        };
        let analysis = Analysis {
            marks: track.marks,
            has_grid: track.has_grid,
            tagged: track.tagged,
            notes: track.notes,
        };
        // The file may be here already, without a grid or cues.
        let own = self.lib.lookup(track.id).ok();
        let own = own.filter(|own| available_file(&own.path));
        if own
            .as_ref()
            .is_some_and(|own| !self.completes(own, &analysis))
        {
            return Ok(Asked::Here(track.id));
        }
        row.analysis = Some(analysis);
        let folder = self.root.join(FOLDER);
        let target = folder.join(format!("{}.{extension}", track.id));
        let found = match own {
            Some(own) => Some(own),
            None => scan(&target).ok().filter(|found| found.id == track.id),
        };
        if let Some(found) = found {
            ensure!(current(), "Stopped");
            return Ok(Asked::Here(self.import_track(&row, found, None)?));
        }
        Ok(Asked::Away(Box::new(Away {
            id: track.id,
            transfer: track.transfer,
            size: track.size,
            row,
            partial: folder.join(format!("partial-{}.{extension}", track.id)),
            target,
        })))
    }
}
