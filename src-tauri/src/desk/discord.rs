//! Discord shows that Selecta is open, and the public room this DJ plays in.
//! The desktop supplies its own room and deck state. No webview-supplied URL, title, credential or private invite is sent.
use super::*;
use crossbeam_channel::{Receiver, Sender, bounded};
use selecta_room::stage::{Access, View};
use std::{
    path::Path,
    sync::Weak,
    thread,
    time::{Duration, Instant},
};

mod ipc;
#[cfg(test)]
mod tests;

const FILE: &str = "discord-activity.json";
const INTERVAL: Duration = Duration::from_secs(1);

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
struct Preferences {
    enabled: bool,
    tracks: bool,
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            enabled: true,
            tracks: false,
        }
    }
}

struct Control {
    prefs: Preferences,
    wake: Option<Sender<()>>,
}

pub(super) struct Presence {
    app: Option<String>,
    control: Mutex<Control>,
    status: Mutex<&'static str>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct Activity {
    room: Option<Room>,
    track: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Eq)]
struct Room {
    name: String,
    public_id: String,
}

// Only take the identifier from a registered build or the launcher, never a
// room, playlist, browser page or imported profile.
fn application_id() -> Option<String> {
    let id = std::env::var("SELECTA_DISCORD_APPLICATION_ID")
        .ok()
        .or_else(|| option_env!("SELECTA_DISCORD_APPLICATION_ID").map(str::to_owned))?;
    (cfg!(windows) && valid_id(&id)).then_some(id)
}
fn valid_id(id: &str) -> bool {
    (17..=20).contains(&id.len())
        && !id.starts_with('0')
        && id.bytes().all(|b| b.is_ascii_digit())
        && id.parse::<u64>().is_ok()
}

impl Presence {
    pub(super) fn open(root: &Path, qa: &str) -> Self {
        let app = if qa.is_empty() && !crate::candidate::active() && !cfg!(test) {
            application_id()
        } else {
            None
        };
        let prefs = fs::read(root.join(FILE))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Self {
            app,
            control: Mutex::new(Control { prefs, wake: None }),
            status: Mutex::new("idle"),
        }
    }

    pub(super) fn close(&self) {
        let mut control = self.control.lock();
        control.prefs.enabled = false;
        control.wake.take();
    }
}

impl Desk {
    pub(super) fn start_presence(self: &Arc<Self>) {
        let mut control = self.discord.control.lock();
        if control.prefs.enabled
            && self.discord.app.is_some()
            && self.launch_presence(&mut control).is_err()
        {
            *self.discord.status.lock() = "offline";
        }
    }

    fn launch_presence(self: &Arc<Self>, control: &mut Control) -> Result<()> {
        if control.wake.is_none() {
            let (tx, rx) = bounded(1);
            let weak = Arc::downgrade(self);
            thread::Builder::new()
                .name("discord-activity".into())
                .spawn(move || run(weak, rx))?;
            control.wake = Some(tx);
        }
        Ok(())
    }
    pub(super) fn discord_activity(self: &Arc<Self>, request: &Value) -> Result<Value> {
        let mut control = self.discord.control.lock();
        if let Some(value) = request.get("preferences") {
            ensure!(
                self.discord.app.is_some(),
                "Discord activity isn't configured"
            );
            let next: Preferences = serde_json::from_value(value.clone())?;
            if next.enabled {
                self.launch_presence(&mut control)?;
            }
            let mut file = tempfile::NamedTempFile::new_in(&self.root)?;
            serde_json::to_writer(&mut file, &next)?;
            file.as_file().sync_all()?;
            file.persist(self.root.join(FILE))?;
            control.prefs = next;
            if let Some(wake) = &control.wake {
                let _ = wake.try_send(());
            }
        }
        Ok(
            json!({"available":self.discord.app.is_some(), "preferences":control.prefs,
            "status":*self.discord.status.lock()}),
        )
    }

    /// None while the desk is busy. What Discord shows then stays.
    fn activity(&self, tracks: bool) -> Option<Activity> {
        let mode = self.mode.try_lock_for(Duration::from_millis(3))?;
        let Mode::Active(session) = &*mode else {
            return Some(Activity::default());
        };
        // Copy only the board under the mixer lock. The pipe never touches the audio thread.
        let board = session.live.lock().mix.board;
        let status = session.status.try_lock_for(Duration::from_millis(3))?;
        Some(
            self.public_activity(&board, &status, tracks)
                .unwrap_or_default(),
        )
    }

    fn public_activity(
        &self,
        board: &Board,
        status: &selecta_room::Status,
        tracks: bool,
    ) -> Option<Activity> {
        let group = listed_room(status)?;
        let public_id = selecta_room::stage::public_id(&status.invite)?;
        let index = heard(board, group, status.role)?;
        let card = &group.decks[index].as_ref()?.card;
        let name = group.settings.listing.as_ref()?.trim().to_owned();
        let mut activity = Activity {
            room: Some(Room { name, public_id }),
            track: None,
        };
        let id = card.id;
        if !tracks || card.masked || card.title.trim().is_empty() {
            return Some(activity);
        }
        // The current library lock always wins, even if the card was public
        // when it was loaded. Avoid falling back to file names or private edits.
        let tagged = self
            .lib
            .entries
            .try_read()
            .is_some_and(|entries| entries.get(&id).is_some_and(|e| e.tagged));
        if tagged
            && self
                .data
                .try_lock()
                .is_some_and(|d| !d.catalog.protected(id))
        {
            activity.track = track_line(&card.title, &card.artist);
        }
        Some(activity)
    }
}

fn heard(board: &Board, room: &View, me: Actor) -> Option<usize> {
    room.people
        .iter()
        .find(|p| p.role == me && p.live && p.connected && p.access != Access::Listener)?;
    board
        .decks
        .iter()
        .enumerate()
        .filter(|(i, d)| {
            d.length > 0
                && board.on_master(*i)
                && d.owner.is_none_or(|owner| owner == me)
                && room.decks[*i].as_ref().is_some_and(|row| {
                    row.source == me && !row.failed && !row.waiting && row.card.id == d.id
                })
        })
        .max_by(|(a, _), (b, _)| board.channel_gain(*a).total_cmp(&board.channel_gain(*b)))
        .map(|(i, _)| i)
}

fn track_line(title: &str, artist: &str) -> Option<String> {
    let (title, artist) = (title.trim(), artist.trim());
    if title.is_empty()
        || [title, artist]
            .iter()
            .any(|s| s.contains('\\') || s.starts_with('/') || s.contains("://"))
    {
        return None;
    }
    Some(if artist.is_empty() {
        title.to_owned()
    } else {
        format!("{artist} · {title}")
    })
}

fn run(weak: Weak<Desk>, wake: Receiver<()>) {
    let mut client = ipc::Client::default();
    while let Some(desk) = weak.upgrade() {
        let prefs = desk.discord.control.lock().prefs;
        if !prefs.enabled {
            client.clear();
            *desk.discord.status.lock() = "idle";
            drop(desk);
            if wake.recv().is_err() {
                break;
            }
            continue;
        }
        let Some(id) = desk.discord.app.as_ref() else {
            break;
        };
        if let Some(activity) = desk.activity(prefs.tracks) {
            let status = client.update(id, activity, Instant::now());
            *desk.discord.status.lock() = status;
        }
        drop(desk);
        if matches!(
            wake.recv_timeout(INTERVAL),
            Err(crossbeam_channel::RecvTimeoutError::Disconnected)
        ) {
            break;
        }
    }
    client.clear();
}
