//! A release may update the desktop without changing room behavior.
//! A room's minimum must be supported by every participant, including
//! after an agreed switch to a clock with a different minor version.
use serde::{Deserialize, Serialize};
use std::fmt;

pub const APP: &str = env!("CARGO_PKG_VERSION");
pub const ROOM: Network = Network {
    major: 2,
    // 2.9 adds listeners from the public room list. Their access role,
    // requests and reactions would fail to parse in a 2.8 roster.
    // 2.10 adds master headroom and soft clip. Every DJ must run the same
    // master chain, including after a handoff.
    // 2.11 adds Studio readiness and clock activation messages. Even
    // browsers playing in Instant mode must understand the new protocol.
    // 2.12 optionally routes private library messages between capable DJs.
    // 2.13 expands deck arrays and moves the master and sampler FX targets.
    // Four-deck peers cannot decode these snapshots or replay their edits.
    // 2.14 carries resolved phrase markers. 2.13 peers receive legacy cues.
    // 2.15 can select Studio bass and other instruments separately.
    // 2.16 lets a DJ play their own copy of a track instead of downloading it.
    minor: 16,
    min_minor: 13,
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
    Unversioned,
    Invalid,
    GuestTooOld,
    RoomTooOld,
}
impl fmt::Display for Mismatch {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Unversioned => {
                "This invite predates room versions. Ask for a fresh invite from an updated app."
            }
            Self::Invalid => "The room version could not be read. Ask for a new invite.",
            Self::GuestTooOld if cfg!(target_arch = "wasm32") => {
                "This page is out of date. Reload to update."
            }
            Self::GuestTooOld => "This room needs a newer app. Check for updates before joining.",
            Self::RoomTooOld => {
                "This room uses an older format. Ask the leader to update and create a new room."
            }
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
        let (ticket, stamp) = token.split_once('/').ok_or(Mismatch::Unversioned)?;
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
