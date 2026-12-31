//! Optional reads. A lab profile can use only its own generated fixtures.
mod selecta;
#[cfg(test)]
pub(crate) use selecta::fake;
pub(crate) use selecta::{Listing, Partial, Refusal, STAYS, Stored, Transit, Usage};
mod vrdex;
use anyhow::{Context, Result, bail, ensure};
use selecta_room::stage::Profile;
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};
use url::Url;
pub(crate) use vrdex::Picture;
pub(crate) struct Services {
    mode: Mode,
    selecta: selecta::Session,
    logos: vrdex::Logos,
}
enum Mode {
    Online,
    Offline,
    Lab(PathBuf),
}
#[cfg(test)]
thread_local! {
    /// The connection a desk made next on this thread uses.
    pub(crate) static NEXT: std::cell::RefCell<Option<Services>> = const { std::cell::RefCell::new(None) };
}
impl Services {
    /// The sign-in is kept beside the library, in a portable copy too. Windows
    /// seals it for this account, so the folder signs nobody in elsewhere.
    /// Rehearsal copies never leave one behind.
    pub fn new(root: &Path, scenario: &str) -> Self {
        #[cfg(test)]
        if let Some(prepared) = NEXT.take() {
            return prepared;
        }
        let mode = match scenario {
            "" => Mode::Online,
            "group-one" | "group-review" | "group-damaged" | "group-revoked"
            | "connections-one" | "connections-review" => Mode::Lab(root.join("Fixtures")),
            _ => Mode::Offline,
        };
        let keep = matches!(mode, Mode::Online) && !root.join(".isolated").exists();
        Self {
            selecta: selecta::Session::new(
                matches!(mode, Mode::Lab(_)),
                keep.then(|| root.join("Selecta.signin")),
            ),
            mode,
            logos: Default::default(),
        }
    }
    /// The logo or picture on a public profile. Read once, then kept until
    /// the app closes. Waits for VRDex, so never call it from the desk.
    pub fn dj_logo(&self, who: &Profile) -> Option<Picture> {
        self.logos.get(&self.mode, who)
    }
    pub fn handle(&self, cmd: &str, v: &Value) -> Result<Value> {
        match cmd {
            "selecta" => self.selecta.handle(&self.mode, v),
            "vrdex_sets" => vrdex::sets::handle(&self.mode, v),
            "vrdex" => vrdex::get(&self.mode, text(v, "kind")?, text(v, "slug")?),
            "vrdex_picture" => {
                let who = Profile {
                    slug: text(v, "slug")?.into(),
                    id: text(v, "id")?.into(),
                };
                ensure!(who.valid(), "Invalid VRDex selection");
                if v["logo"] == true {
                    return Ok(json!(self.dj_logo(&who).map(|p| p.data_url())));
                }
                Ok(json!(vrdex::picture(&self.mode, &who)?))
            }
            _ => bail!("Unknown connection"),
        }
    }
    /// The account this app is signed in to, as the service names it.
    pub fn assistant(&self, member: &str, input: Option<&Value>) -> Result<Value> {
        ensure!(
            matches!(self.mode, Mode::Online),
            "Assistant needs an online profile"
        );
        self.selecta.assistant(member, input)
    }
    pub fn selecta_member(&self) -> Option<String> {
        self.selecta.member()
    }
    pub fn selecta_fixture(&self) -> bool {
        matches!(self.mode, Mode::Lab(_)) && self.selecta.active()
    }
    pub fn selecta_ready(&self) -> bool {
        self.selecta.active()
    }
    pub fn friend_audio(&self, target: &Value) -> Result<selecta::borrowed::Borrowed> {
        ensure!(
            matches!(self.mode, Mode::Online),
            "Test profiles stay offline"
        );
        self.selecta.friend_audio(target)
    }
    /// A member request for the rest of the desk. A refusal downcasts to
    /// `Refusal`.
    pub fn selecta_post(&self, path: &str, body: &Value) -> Result<Value> {
        self.selecta.post(path, body)
    }
    /// Quit without a saved sign-in: give its key back.
    pub fn close(&self) {
        self.selecta.close();
    }
}
fn text<'a>(v: &'a Value, key: &str) -> Result<&'a str> {
    v[key].as_str().context("Missing selection")
}
fn id(s: &str) -> bool {
    (1..=128).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}
fn fixture(folder: &Path, name: &str) -> Result<Value> {
    // File names are fixed by the lab scenario, never taken from a response.
    Ok(serde_json::from_slice(&fs::read(folder.join(name))?)?)
}
