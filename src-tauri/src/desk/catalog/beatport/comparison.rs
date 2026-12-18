//! Audition the exact proposed edit without adding it to a deck, the sampler,
//! a playlist or a shared room. A proposal holds up to 12 seconds of audio.
use super::*;

impl Desk {
    pub(super) fn close_comparison(&self, ticket: u64, discard: bool) {
        if discard {
            let mut held = self.beatport.preview.lock();
            if held.as_ref().is_some_and(|p| p.ticket == ticket) {
                held.take();
            }
        }
        let mode = self.mode.lock();
        if let Ok(s) = mode.session() {
            let mut live = s.live.lock();
            if live.audition.as_ref().and_then(Audition::file_ticket) == Some(ticket) {
                let old = live.audition.take();
                drop(live);
                drop(old);
            }
        }
    }

    pub(super) fn compare_position(&self, ticket: u64) -> Result<Value> {
        let mode = self.mode.lock();
        let live = mode.session()?.live.lock();
        Ok(json!(
            live.audition
                .as_ref()
                .filter(|a| a.file_ticket() == Some(ticket))
                .and_then(Audition::position)
        ))
    }

    pub(super) fn compare_recording(&self, v: &Value) -> Result<Value> {
        let ticket = field::<u64>(v, "ticket")?;
        let track = track_id(v)?;
        let at = field::<u32>(v, "at")?;
        let separate = field::<bool>(v, "separate")?;
        let original = self.preview_destination(separate)?;
        let (entry, prior) = {
            let held = self.beatport.preview.lock();
            let p = held
                .as_ref()
                .filter(|p| p.ticket == ticket && p.source == track)
                .context("The selection changed. Choose the file again.")?;
            (p.entry.clone(), p.excerpt.clone())
        };
        // Decode on this blocking worker. Closing or changing the proposal
        // cancels the decode. Test the output again before publishing audio.
        let excerpt = match prior {
            Some(c) if c.start() == at => c,
            _ => FileExcerpt::decode(&entry, at, &|| {
                self.beatport
                    .preview
                    .lock()
                    .as_ref()
                    .is_some_and(|p| p.ticket == ticket)
            })?,
        };
        let duration = excerpt.frames();
        let audio = Audition::excerpt(&excerpt, ticket, separate)?;
        let target = self.preview_destination(separate)?;
        ensure!(
            Arc::ptr_eq(&original, &target),
            "The session changed. Start the preview again."
        );
        let mut held = self.beatport.preview.lock();
        let p = held
            .as_mut()
            .filter(|p| p.ticket == ticket && p.source == track)
            .context("The selection changed. Choose the file again.")?;
        p.excerpt = Some(excerpt);
        let mut live = target.lock();
        ensure!(
            separate || live.idle_for_preview(),
            "Use separate headphones to preview during a mix."
        );
        let old = live.audition.replace(audio);
        drop(live);
        drop(held);
        drop(old);
        Ok(json!(duration))
    }
}
