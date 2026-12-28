//! Play this computer's own copy of a track another DJ supplies. As soon as
//! the track is on a deck, look for a file that may hold it, decode that and
//! compare every sample with the supplier's hash. Meanwhile the clock sends
//! only what is near the playhead, so no deck waits for a decode, and any
//! doubt brings the whole download back.
use super::*;

pub(super) struct Own {
    _interest: Interest,
    state: State,
    /// What the present clock has been told.
    told: HashMap<Key, Answer>,
}
enum State {
    Looking,
    Checking,
    /// The hash of the whole track, and this computer's decode of it unless
    /// this DJ is the supplier.
    Decoded(Id, Option<Arc<Clip>>),
    Nothing,
}
#[derive(Clone, Copy, PartialEq)]
enum Answer {
    Maybe,
    Yes(Id),
    No,
}
pub(super) struct Job {
    load: LoadJob,
    want: Want,
}
enum Want {
    /// This desk supplies the track: hash it.
    Hash(Arc<Clip>),
    /// Someone else does: decode a file here.
    Find(Box<Card>),
}
pub(super) enum Step {
    /// There is a file to check.
    Found,
    Decoded(Id, Option<Arc<Clip>>),
}
fn work(lib: &Library, job: &Job, found: impl FnOnce()) -> Result<Step> {
    let current = || job.load.current();
    let own = match &job.want {
        Want::Hash(clip) => return Ok(Step::Decoded(clip.fingerprint(&current)?, None)),
        Want::Find(card) => lib.own_copy(card, &current, found)?,
    };
    Ok(Step::Decoded(own.fingerprint(&current)?, Some(own)))
}
/// One worker for each deck, so no track waits for another. They run like
/// the loaders: below the mixer, and never starved by a busy computer.
pub(super) fn workers(lib: &Library, done: &Sender<Done>) -> Result<Sender<Job>> {
    let (jobs, queue) = bounded::<Job>(DECKS);
    for _ in 0..DECKS {
        let (lib, done, queue) = (lib.clone(), done.clone(), queue.clone());
        thread::Builder::new()
            .name("room-own-copy".into())
            .spawn(move || {
                for job in queue {
                    let tell = |step| {
                        if job.load.current() {
                            let _ = done.send(Done::Own(job.load.clone(), step));
                        }
                    };
                    tell(work(&lib, &job, || tell(Ok(Step::Found))));
                }
            })?;
    }
    Ok(jobs)
}
impl Own {
    fn answer(
        &self,
        key: Key,
        spec: &Spec,
        clips: &Clips,
        fetched: &HashMap<Key, (usize, u64)>,
    ) -> Option<Answer> {
        Some(match &self.state {
            State::Decoded(audio, None) => Answer::Yes(*audio),
            State::Decoded(audio, Some(clip)) if spec.audio == Some(*audio) => {
                // Refused if it is in use since an earlier connection.
                if clips[&key].adopt(clip.clone()).is_ok() {
                    obtained(fetched, key, "own copy");
                }
                Answer::Yes(*audio)
            }
            State::Decoded(..) if spec.audio.is_some() => Answer::No,
            State::Checking | State::Decoded(..) => Answer::Maybe,
            State::Looking => return None,
            State::Nothing => Answer::No,
        })
    }
    fn report(&mut self, link: &SessionLink, key: Key, answer: Answer) -> Result<()> {
        // No answer yet means no.
        if self.told.get(&key).copied().unwrap_or(Answer::No) == answer {
            return Ok(());
        }
        match answer {
            Answer::Yes(audio) => link.control.send(&Msg::Decoded(key, audio))?,
            _ => link
                .control
                .send(&Msg::Checking(key, answer == Answer::Maybe))?,
        }
        self.told.insert(key, answer);
        Ok(())
    }
}

impl Client {
    /// Look at the tracks on the decks: start what is missing and tell the
    /// clock what is known. Previews send only a few pages, so they never
    /// cost a decode.
    pub(super) fn own_copies(&mut self, link: &SessionLink) -> Result<()> {
        let Some(jobs) = &self.own_jobs else {
            return Ok(());
        };
        if self.transfer.barrier {
            return Ok(());
        }
        let (active, decks, company) = {
            let status = self.status.lock();
            let g = status.group.as_ref().unwrap();
            // A regular report about an existing selection needs only its id.
            // Clone the card only when a new lookup may be needed.
            let mut active = [None; DECKS];
            let mut decks = Vec::new();
            for (i, d) in g
                .decks
                .iter()
                .flatten()
                .filter(|d| !d.failed && !d.card.masked)
                .enumerate()
            {
                active[i] = Some(d.card.id);
                if !self.own.contains_key(&d.card.id) {
                    decks.push((d.source, d.card.clone()));
                }
            }
            let company = g.people.iter().any(|p| p.role != self.role && p.connected);
            (active, decks, company)
        };
        self.own.retain(|id, _| active.contains(&Some(*id)));
        for (source, card) in decks {
            let id = card.id;
            let Some(want) = self.copy_job(source, card, company) else {
                continue;
            };
            let interest = Interest::default();
            let load = interest.job(id);
            // A full queue gets another chance at the next report.
            if jobs.try_send(Job { load, want }).is_ok() {
                self.own.insert(
                    id,
                    Own {
                        _interest: interest,
                        state: State::Looking,
                        told: HashMap::new(),
                    },
                );
            }
        }
        for (&key, spec) in &self.specs {
            let Some(own) = self.own.get_mut(&spec.id) else {
                continue;
            };
            if let Some(answer) = own.answer(key, spec, &self.clips, &self.fetched) {
                own.report(link, key, answer)?;
            }
        }
        Ok(())
    }

    fn copy_job(&self, source: Actor, card: Card, company: bool) -> Option<Want> {
        // Two decks can select the same track in one report.
        if self.own.contains_key(&card.id) {
            return None;
        }
        if source != self.role {
            return Some(Want::Find(Box::new(card)));
        }
        if !company {
            return None;
        }
        let clip = self.sources.values().find(|c| c.id == card.id)?;
        if !clip.remote() {
            return Some(Want::Hash(clip.clone()));
        }
        // A supplier can be playing from pages. Only after an
        // exact local decode took over can we name its hash.
        if clip.arriving() {
            return None;
        }
        self.lib.cached(card.id).map(Want::Hash)
    }
    pub(super) fn matched(&mut self, link: &SessionLink, id: Id, step: Result<Step>) -> Result<()> {
        // No file here, a private one or one that can't be read: download, and
        // don't try again. The reason can name a path, so don't log it.
        let state = match step {
            Ok(Step::Found) => State::Checking,
            Ok(Step::Decoded(audio, own)) => State::Decoded(audio, own),
            Err(_) => State::Nothing,
        };
        // The clock never sends the supplier its own hash. If this desk takes
        // over the clock, its copy of the description starts the new one.
        if let State::Decoded(audio, None) = state {
            for spec in self.specs.values_mut().filter(|s| s.id == id) {
                spec.audio = Some(audio);
            }
        }
        if let Some(own) = self.own.get_mut(&id) {
            own.state = state;
        }
        self.own_copies(link)
    }
    /// A different clock, or a new connection to it.
    pub(super) fn resend_own(&mut self) {
        self.own.values_mut().for_each(|own| own.told.clear());
    }
}
#[cfg(test)]
mod tests;
