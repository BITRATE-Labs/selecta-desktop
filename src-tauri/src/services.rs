//! Optional reads. A lab profile can use only its own generated fixtures.
mod selecta;
mod vrdex;
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};
use url::Url;
pub(crate) struct Services {
    mode: Mode,
    selecta: selecta::Session,
}
enum Mode {
    Online,
    Offline,
    Lab(PathBuf),
}
impl Services {
    pub fn new(root: &Path, scenario: &str) -> Self {
        let mode = match scenario {
            "" => Mode::Online,
            "group-one" | "group-review" | "group-damaged" | "group-revoked"
            | "connections-one" | "connections-review" => Mode::Lab(root.join("Fixtures")),
            _ => Mode::Offline,
        };
        Self {
            selecta: selecta::Session::new(matches!(mode, Mode::Lab(_))),
            mode,
        }
    }
    pub fn handle(&self, cmd: &str, v: &Value) -> Result<Value> {
        match cmd {
            "selecta" => self.selecta.handle(&self.mode, v),
            "vrdex_sets" => vrdex::sets::handle(&self.mode, v),
            "vrdex" => vrdex::get(&self.mode, text(v, "kind")?, text(v, "slug")?),
            "vrdex_picture" => Ok(json!(vrdex::picture(
                &self.mode,
                text(v, "slug")?,
                text(v, "id")?
            )?)),
            _ => bail!("Unknown connection"),
        }
    }
    pub fn selecta_ready(&self) -> bool {
        self.selecta.active()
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
