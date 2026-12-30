//! Name the Spotify tracks of a Rekordbox library in the background. A named
//! row can match a track a friend shares.
use super::*;
use crate::exchange::spotify::{self, Credit, Names};
use std::{
    collections::HashSet,
    io::Write,
    sync::Weak,
    thread,
    time::{Duration, Instant},
};

const FILE: &str = "Spotify.names";
const PACE: Duration = Duration::from_millis(500);
const RETRY: Duration = Duration::from_secs(60);
/// Each batch shows its names by opening the library again, so take twice as
/// long over the next one.
const FIRST_BATCH: Duration = Duration::from_secs(10);

impl Desk {
    pub(super) fn spotify_names(&self) -> Names {
        fs::read(self.root.join(FILE))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn save_spotify_names(&self, names: &Names) -> Result<()> {
        let mut temp = tempfile::NamedTempFile::new_in(&self.root)?;
        temp.write_all(&serde_json::to_vec(names)?)?;
        temp.persist(self.root.join(FILE))?;
        Ok(())
    }

    fn unnamed_spotify(&self) -> HashSet<String> {
        let edition = self.native.state.lock().clone();
        edition.map_or_else(HashSet::new, |e| spotify::unnamed(&e.index.items))
    }

    pub(super) fn find_spotify_names(&self) {
        if !self.qa.is_empty() || self.unnamed_spotify().is_empty() {
            return;
        }
        let Some(me) = self.me.get().cloned() else {
            return;
        };
        if self.native.naming.swap(true, Ordering::AcqRel) {
            return;
        }
        let started = thread::Builder::new()
            .name("spotify-names".into())
            .spawn(move || name_tracks(&me, spotify::look_up, PACE, RETRY));
        if started.is_err() {
            self.native.naming.store(false, Ordering::Release);
        }
    }
}

pub(super) fn name_tracks(
    desk: &Weak<Desk>,
    mut look_up: impl FnMut(&str) -> Result<Option<Credit>>,
    pace: Duration,
    retry: Duration,
) {
    let mut unlisted = HashSet::new();
    let mut batch = FIRST_BATCH;
    while let Some(now) = desk.upgrade() {
        let mut left = now.unnamed_spotify();
        left.retain(|id| !unlisted.contains(id));
        if left.is_empty() {
            now.native.naming.store(false, Ordering::Release);
            return;
        }
        let mut names = now.spotify_names();
        drop(now);
        let started = Instant::now();
        let mut offline = false;
        for id in left {
            if names.contains_key(&id) {
                continue;
            }
            if desk.strong_count() == 0 {
                return;
            }
            match look_up(&id) {
                Ok(Some(credit)) => {
                    names.insert(id, credit);
                }
                Ok(None) => {
                    unlisted.insert(id);
                }
                Err(_) => {
                    offline = true;
                    break;
                }
            }
            thread::sleep(pace);
            if started.elapsed() >= batch {
                break;
            }
        }
        batch *= 2;
        let Some(now) = desk.upgrade() else {
            return;
        };
        let shown = now.save_spotify_names(&names).and_then(|()| {
            if now
                .unnamed_spotify()
                .iter()
                .any(|id| names.contains_key(id))
            {
                now.import_source(&json!({"method":"rebind"}))?;
            }
            Ok(())
        });
        drop(now);
        if offline || shown.is_err() {
            thread::sleep(retry);
        }
    }
}
