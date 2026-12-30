//! Feature flags. This table is the only list; docs/Feature-flags.md explains
//! it. The build kind is fixed at compile time: `SELECTA_BUILD=release` makes a
//! release build (Scripts/stable.ps1), anything else is a testing build.
//! Only a testing build reads overrides, from features.json in the profile,
//! and applies them at the next start.
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{collections::BTreeMap, fs, path::Path, sync::OnceLock};

#[derive(Clone, Copy)]
pub enum Flag {
    Flx,
    Asio,
    SteamVr,
    BeatportSignIn,
    Stems,
    Stage,
    Agent,
}

// Same order as Flag: name, menu label, release default, testing default.
const TABLE: [(&str, &str, bool, bool); 7] = [
    ("flx", "Built-in DDJ controller profiles", true, true),
    ("asio", "ASIO output", true, true),
    ("steamvr", "SteamVR headset display", true, true),
    ("beatport_signin", "Beatport sign-in", true, true),
    ("stems", "Studio stems", true, true),
    ("stage", "Stage page for OBS", true, true),
    ("agent", "Agent control (local API)", true, true),
];
const FILE: &str = "features.json";
type Overrides = BTreeMap<String, bool>;
static ON: OnceLock<[bool; 7]> = OnceLock::new();

pub fn release() -> bool {
    option_env!("SELECTA_BUILD") == Some("release")
}
pub fn kind() -> &'static str {
    if release() { "release" } else { "testing" }
}
fn resolve(release: bool, overrides: &Overrides) -> [bool; 7] {
    std::array::from_fn(|i| {
        let (name, _, shipped, testing) = TABLE[i];
        if release {
            shipped
        } else {
            overrides.get(name).copied().unwrap_or(testing)
        }
    })
}
// Unknown names stay in the file so a newer build's choices survive.
fn saved(root: &Path) -> Overrides {
    if release() {
        return Overrides::new();
    }
    fs::read(root.join(FILE))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}
pub fn init(root: &Path) {
    let _ = ON.set(resolve(release(), &saved(root)));
}
fn current() -> [bool; 7] {
    ON.get()
        .copied()
        .unwrap_or_else(|| resolve(release(), &Overrides::new()))
}
pub fn on(flag: Flag) -> bool {
    current()[flag as usize]
}
// Optimized local trials exercise release defaults too. Only the stable
// packaging path can mark a build for distribution.
fn development(release: bool, distribution: Option<&str>, debug: bool, version: &str) -> bool {
    !release || distribution != Some("stable") || debug || version.contains('-')
}

pub fn desktop_report(root: &Path, app_dir: &Path) -> Value {
    let mut info = report(root);
    info["candidate"] = json!(crate::candidate::active());
    info["development"] = json!(development(
        release(),
        option_env!("SELECTA_DISTRIBUTION"),
        cfg!(debug_assertions),
        env!("CARGO_PKG_VERSION"),
    ));
    info["installation"] = if selecta_room::version::installed(app_dir) {
        json!("installed")
    } else {
        json!("portable")
    };
    info
}

pub fn report(root: &Path) -> Value {
    let now = current();
    let next = resolve(release(), &saved(root));
    let list: Vec<Value> = if release() {
        vec![]
    } else {
        (0..TABLE.len())
            .map(|i| json!({"name": TABLE[i].0, "label": TABLE[i].1, "next": next[i]}))
            .collect()
    };
    json!({
        "kind": kind(),
        "on": (0..TABLE.len()).map(|i| (TABLE[i].0, now[i])).collect::<BTreeMap<_, _>>(),
        "list": list,
    })
}
pub fn set(root: &Path, name: &str, value: bool) -> Result<()> {
    ensure!(
        !release(),
        "Feature overrides are only available in testing builds"
    );
    let testing = TABLE
        .iter()
        .find(|t| t.0 == name)
        .context("Unknown feature")?
        .3;
    let mut overrides = saved(root);
    if value == testing {
        overrides.remove(name);
    } else {
        overrides.insert(name.into(), value);
    }
    let path = root.join(FILE);
    fs::write(
        path.with_extension("tmp"),
        serde_json::to_vec_pretty(&overrides)?,
    )?;
    fs::rename(path.with_extension("tmp"), path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn public_packages_distinguish_release_settings_from_local_trials() {
        assert!(!development(true, Some("stable"), false, "1.0.0"));
        assert!(development(true, None, false, "1.0.0"));
        assert!(development(true, Some("trial"), false, "1.0.0"));
        assert!(development(false, Some("stable"), false, "1.0.0"));
        assert!(development(true, Some("stable"), true, "1.0.0"));
        assert!(development(true, Some("stable"), false, "1.0.0-dev"));
    }
    #[test]
    fn release_hides_unconfirmed_features_and_ignores_overrides() {
        let names = [
            "flx",
            "asio",
            "steamvr",
            "beatport_signin",
            "stems",
            "stage",
            "agent",
        ];
        let all_on: Overrides = names.iter().map(|n| (n.to_string(), true)).collect();
        let all_off: Overrides = names.iter().map(|n| (n.to_string(), false)).collect();
        for (flag, name) in [
            Flag::Flx,
            Flag::Asio,
            Flag::SteamVr,
            Flag::BeatportSignIn,
            Flag::Stems,
            Flag::Stage,
            Flag::Agent,
        ]
        .into_iter()
        .zip(names)
        {
            assert_eq!(TABLE[flag as usize].0, name);
            for overrides in [&Overrides::new(), &all_on, &all_off] {
                let release = resolve(true, overrides)[flag as usize];
                assert_eq!(
                    release,
                    matches!(
                        name,
                        "flx"
                            | "stems"
                            | "stage"
                            | "steamvr"
                            | "asio"
                            | "beatport_signin"
                            | "agent"
                    ),
                    "{name} in a release build"
                );
            }
        }
        assert!(resolve(false, &Overrides::new()).iter().all(|v| *v));
        assert!(resolve(false, &all_off).iter().all(|v| !*v));
    }
    #[test]
    fn overrides_keep_unknown_names_and_drop_defaults() {
        if release() {
            return;
        }
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join(FILE), r#"{"future":false}"#).unwrap();
        set(root.path(), "flx", false).unwrap();
        set(root.path(), "asio", true).unwrap();
        assert!(set(root.path(), "nope", true).is_err());
        let saved = saved(root.path());
        assert_eq!(saved.get("future"), Some(&false));
        assert_eq!(saved.get("flx"), Some(&false));
        assert!(!saved.contains_key("asio"));
        assert_eq!(report(root.path())["list"][0]["next"], false);
    }
}
