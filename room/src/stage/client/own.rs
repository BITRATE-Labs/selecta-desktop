//! Play this computer's own copy of a track another DJ supplies. The supplier
//! hashes its whole decode, this computer decodes the same file and compares,
//! and only a match tells the clock to stop sending pages. The download goes
//! on until then, so no deck waits for a decode, and any doubt changes nothing.
use super::*;

pub(super) struct Own {
    _interest: Interest,
    /// Proved for this key, and whether the present clock has been told.
    audio: Option<Id>,
    told: bool,
}
pub(super) struct Job {
    key: Key,
    load: LoadJob,
    want: Want,
}
enum Want {
    /// This desk supplies the track: hash it.
    Hash(Arc<Clip>),
    /// Someone else does: decode the file here and compare.
    Match(usize, Id),
}
pub(super) struct Match {
    audio: Id,
    own: Option<Arc<Clip>>,
}
fn work(lib: &Library, job: &Job) -> Result<Match> {
    let current = || job.load.current();
    match &job.want {
        Want::Hash(clip) => Ok(Match {
            audio: clip.fingerprint(&current)?,
            own: None,
        }),
        &Want::Match(frames, audio) => {
            let clip = lib.own_copy(job.load.id, &current)?;
            ensure!(
                clip.data.len() == frames && clip.fingerprint(&current)? == audio,
                "This computer decodes the track differently"
            );
            Ok(Match {
                audio,
                own: Some(clip),
            })
        }
    }
}
/// One track at a time, below every loader and the mixer.
pub(super) fn worker(lib: Library, done: Sender<Done>) -> Result<Sender<Job>> {
    let (jobs, queue) = bounded::<Job>(DECKS);
    thread::Builder::new()
        .name("room-own-copy".into())
        .spawn(move || {
            scheduler::background();
            for job in queue {
                let result = work(&lib, &job);
                if job.load.current() && done.send(Done::Own(job.key, job.load, result)).is_err() {
                    break;
                }
            }
        })?;
    Ok(jobs)
}
impl Client {
    /// Look at the tracks on the decks: start what is missing and tell the
    /// clock what is proved. Previews send only a few pages, so they never
    /// cost a decode. Called for each progress report, which a new clock
    /// sends only once it listens.
    pub(super) fn own_copies(&mut self, link: &SessionLink) -> Result<()> {
        let Some(jobs) = &self.own_jobs else {
            return Ok(());
        };
        if link.control.peer.network.minor < OWN_COPY_MINOR || self.transfer.barrier {
            return Ok(());
        }
        let (loaded, company) = {
            let status = self.status.lock();
            let g = status.group.as_ref().unwrap();
            let loaded = g.decks.each_ref().map(|d| d.as_ref().map(|d| d.card.id));
            let company = g.people.iter().any(|p| {
                p.role != self.role && p.connected && p.build.network.minor >= OWN_COPY_MINOR
            });
            (loaded, company)
        };
        for (&key, spec) in &self.specs {
            if !loaded.contains(&Some(spec.id)) {
                continue;
            }
            if let Some(own) = self.own.get_mut(&key) {
                if let Some(audio) = own.audio.filter(|_| !own.told) {
                    link.control.send(&Msg::Decoded(key, audio))?;
                    own.told = true;
                }
                continue;
            }
            let want = match (self.sources.get(&key), spec.audio) {
                (Some(clip), None) if company => Want::Hash(clip.clone()),
                (None, Some(audio)) => Want::Match(spec.frames, audio),
                _ => continue,
            };
            let interest = Interest::default();
            let load = interest.job(spec.id);
            // A full queue gets another chance at the next report.
            if jobs.try_send(Job { key, load, want }).is_ok() {
                self.own.insert(
                    key,
                    Own {
                        _interest: interest,
                        audio: None,
                        told: false,
                    },
                );
            }
        }
        Ok(())
    }
    pub(super) fn matched(
        &mut self,
        link: &SessionLink,
        key: Key,
        result: Result<Match>,
    ) -> Result<()> {
        // No file here, a private one or another decode: keep downloading,
        // and don't try again. The reason can name a path, so don't log it.
        let Ok(found) = result else { return Ok(()) };
        if let Some(own) = found.own
            && !self.clips.get(&key).is_some_and(|c| c.adopt(own).is_ok())
        {
            return Ok(());
        }
        if let Some(state) = self.own.get_mut(&key) {
            state.audio = Some(found.audio);
        }
        // The clock never sends the supplier its own hash. If this desk takes
        // over the clock, its copy of the description starts the new one.
        if let Some(spec) = self.specs.get_mut(&key) {
            spec.audio = Some(found.audio);
        }
        self.own_copies(link)
    }
    /// A different clock, or a new connection to it.
    pub(super) fn resend_own(&mut self) {
        self.own.values_mut().for_each(|own| own.told = false);
    }
}
#[cfg(test)]
mod tests;
