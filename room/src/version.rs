//! A release may update the desktop without changing room behavior.
//! A room's minimum must be supported by every participant, including
//! after an agreed switch to a clock with a different minor version.
use serde::{Deserialize, Serialize};
use std::fmt;

pub const APP: &str = env!("CARGO_PKG_VERSION");
pub const ROOM: Network = Network {
    major: 2,
    // Raise the minor for a change both sides can do without. Raise the
    // minimum too when the change alters the mix, because every computer in
    // the room mixes for itself.
    // 2.18: Sync holds at any distance between two tempos and counts 87 under
    // 174 as half, a DJ's own copy is found before the track is sent, and
    // shared tracks tell their length.
    // 2.19: a jump waits for its audio and keeps its beat, a track without a
    // grid brings the supplier's measurement, and pointers name everything
    // they are in.
    // 2.20: shared playlists hold tracks that their owner reads only when a DJ
    // asks, and a browser DJ asks for the room's older moves to have its exact
    // mix. A hand on one deck can move it off the beat without moving others.
    // The audience mic is part of every mix, including in the browser.
    // 2.22 combines the shared room controls and pad gestures with the
    // updated Sync, master selection and output rules. Builds that used
    // 2.21 independently cannot replay the same moves.
    // 2.23 renders pointer targets, their gain and optional reverse coast
    // on the sample clock. An older engine would seek instead.
    // 2.24 groups transport presses and checks replacements before stopping
    // the previous track, including after a library approval.
    // 2.25 sends the finished waveform ahead of most of the sound.
    // 2.26 carries the gain that matches each track's loudness, lets DJs keep
    // Studio stems while someone listens, numbers chat messages so one can be
    // deleted, sends pings, and takes strokes of 384 points
    // with the time from each point to the next. A load or a
    // start can raise a closed fader while nobody else plays.
    // The clock asks a listener's app for a handle before a request to play
    // waits, and refuses for good whom the owner chose. Tempo reset glides
    // back, takes the deck off Sync and holds it there.
    // A wheel move says how long it lasts, and a record held by hand fades.
    minor: 26,
    min_minor: 26,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Network {
    pub major: u16,
    pub minor: u16,
    pub min_minor: u16,
}
impl Default for Network {
    fn default() -> Self {
        ROOM
    }
}
impl fmt::Display for Network {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}", self.major, self.minor)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mismatch {
    Invalid,
    GuestTooOld,
    RoomTooOld,
}
impl fmt::Display for Mismatch {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Invalid => "The room version could not be read. Ask for a new invite.",
            Self::GuestTooOld if cfg!(target_arch = "wasm32") => {
                "This page is out of date. Reload to update."
            }
            Self::GuestTooOld => "This room needs a newer Selecta. Update yours to join.",
            Self::RoomTooOld => "This room runs an older Selecta. The host needs to update.",
        })
    }
}
impl std::error::Error for Mismatch {}

impl Network {
    pub fn valid(self) -> bool {
        self.major > 0 && self.min_minor <= self.minor
    }
    pub fn negotiate(self, room: Self) -> Result<u16, Mismatch> {
        if !self.valid() || !room.valid() {
            return Err(Mismatch::Invalid);
        }
        if self.major < room.major || (self.major == room.major && self.minor < room.min_minor) {
            return Err(Mismatch::GuestTooOld);
        }
        // A new clock cannot promise a future participant that it will
        // understand old actions the existing room still permits.
        if self.major > room.major || self.min_minor > room.min_minor {
            return Err(Mismatch::RoomTooOld);
        }
        Ok(self.minor.min(room.minor))
    }
    pub(crate) fn stamp(self) -> String {
        format!("{}-{}", self, self.min_minor)
    }
    pub(crate) fn read(token: &str) -> Result<Self, Mismatch> {
        let (v, floor) = token.split_once('-').ok_or(Mismatch::Invalid)?;
        let (a, b) = v.split_once('.').ok_or(Mismatch::Invalid)?;
        let n = |s: &str| s.parse::<u16>().map_err(|_| Mismatch::Invalid);
        let net = Self {
            major: n(a)?,
            minor: n(b)?,
            min_minor: n(floor)?,
        };
        if !net.valid() || net.stamp() != token {
            return Err(Mismatch::Invalid);
        }
        Ok(net)
    }
    pub(crate) fn invitation(token: &str) -> Result<(&str, Self), Mismatch> {
        let (ticket, stamp) = token.split_once('/').ok_or(Mismatch::Invalid)?;
        let room = Self::read(stamp)?;
        ROOM.negotiate(room)?;
        Ok((ticket, room))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Build {
    pub app: String,
    pub network: Network,
}
impl Default for Build {
    fn default() -> Self {
        Self {
            app: APP.into(),
            network: ROOM,
        }
    }
}
impl Build {
    pub(crate) fn check(&self, other: &Self, host: bool) -> Result<u16, Mismatch> {
        if other.app.len() > 48 || semver::Version::parse(&other.app).is_err() {
            return Err(Mismatch::Invalid);
        }
        if host {
            other.network.negotiate(self.network)
        } else {
            self.network.negotiate(other.network)
        }
    }
}
/// Keep one data folder when the portable launcher starts a signed update.
pub fn portable_base(dir: &std::path::Path) -> &std::path::Path {
    if let Some(hash) = dir.file_name().and_then(|n| n.to_str())
        && hash.len() == 64
        && hash
            .bytes()
            .all(|v| v.is_ascii_hexdigit() && !v.is_ascii_uppercase())
        && let Some(versions) = dir.parent()
        && versions.file_name().is_some_and(|n| n == "Versions")
        && let Some(base) = versions.parent()
        && base.join("Selecta.exe").is_file()
    {
        return base;
    }
    dir
}
pub fn bundled(app: &std::path::Path, path: &std::path::Path) -> bool {
    let base = portable_base(app);
    path.parent().is_some_and(|dir| {
        dir == app.join("Crate")
            || dir == base.join("Crate")
            || dir.parent().is_some_and(|version| {
                dir == version.join("Crate") && portable_base(version) == base
            })
    })
}
/// Only the per-user launcher (or a verified update beside it) opens a
/// personal library. A copied folder with the marker remains portable.
pub fn installed(dir: &std::path::Path) -> bool {
    let base = portable_base(dir);
    std::env::var_os("LOCALAPPDATA")
        .is_some_and(|local| profile_at(base, std::path::Path::new(&local)) != base.join("Data"))
}
/// The installed launcher and CLI share a profile outside the program folder.
/// A copied or extracted build always has its own portable profile.
pub fn data_dir(dir: &std::path::Path) -> std::path::PathBuf {
    let base = portable_base(dir);
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        return profile_at(base, std::path::Path::new(&local));
    }
    base.join("Data")
}

fn profile_at(base: &std::path::Path, local: &std::path::Path) -> std::path::PathBuf {
    let installed = local.join("Programs").join("Selecta");
    if base.join("Selecta.install").is_file()
        && matches!((installed.canonicalize(),base.canonicalize()), (Ok(a),Ok(b)) if a==b)
    {
        local.join("Selecta").join("Data")
    } else {
        base.join("Data")
    }
}
#[cfg(test)]
mod tests;
