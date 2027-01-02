//! The signature covers the release identity, compressed archive hash and
//! full installed-file index. No URL or commands come from a room.
use super::*;
use ed25519_dalek::{Signature, VerifyingKey};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{Read, Write},
};
const PRODUCT: &str = "net.basicbit.selecta.desktop";
const TARGET: &str = "windows-x86_64";
const MAX_INDEX: usize = 128 * 1024;
pub(super) const MAX_BUNDLE: usize = 512 * 1024 * 1024;
pub(super) const MAX_ENVELOPE: usize = 16 * 1024;
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    payload: String,
    signature: String,
}
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Release {
    pub product: String,
    pub target: String,
    pub release: Build,
    pub bytes: usize,
    pub archive: String,
    pub index: String,
    pub notes: String,
}
fn sha(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}
pub(super) fn digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
impl Release {
    pub fn read(key: &[u8; 32], data: &[u8]) -> Result<Self> {
        ensure!(data.len() <= MAX_ENVELOPE, "The update notice is too large");
        let env: Envelope = serde_json::from_slice(data).context("Invalid update notice")?;
        let signature = Signature::from_slice(&hex::decode(&env.signature)?)?;
        VerifyingKey::from_bytes(key)?
            .verify_strict(env.payload.as_bytes(), &signature)
            .context("This update has no valid signature")?;
        let r: Release = serde_json::from_str(&env.payload)?;
        ensure!(
            r.product == PRODUCT && r.target == TARGET,
            "Wrong app or platform"
        );
        let v = Version::parse(&r.release.app)?;
        ensure!(
            v.pre.is_empty()
                && v.build.is_empty()
                && r.release.network.valid()
                && v.to_string() == r.release.app,
            "Unknown version"
        );
        ensure!(
            digest(&r.archive) && digest(&r.index) && (1..=MAX_BUNDLE).contains(&r.bytes),
            "Invalid update sizes or hashes"
        );
        ensure!(
            r.notes.chars().count() <= 500 && !r.notes.chars().any(char::is_control),
            "Invalid release notes"
        );
        Ok(r)
    }
    pub fn selection(&self) -> String {
        sha(&serde_json::to_vec(self).expect("release is JSON"))
    }
    pub fn version(&self) -> Version {
        Version::parse(&self.release.app).expect("verified release")
    }
    pub fn compatible(&self, current: &Build) -> bool {
        current.network.negotiate(self.release.network).is_ok()
            && self.release.network.negotiate(current.network).is_ok()
    }
    /// `installing` is told once the archive is known to be the signed one.
    pub fn unpack(&self, file: &Path, to: &Path, installing: impl FnOnce()) -> Result<()> {
        ensure!(
            file.metadata()?.len() == self.bytes as u64,
            "The update was incomplete"
        );
        verify_file(file, &self.archive)?;
        installing();
        let mut bundle = zip::ZipArchive::new(fs::File::open(file)?)?;
        ensure!((1..=256).contains(&bundle.len()), "Unexpected package size");
        let mut index = vec![];
        bundle
            .by_name("Selecta/SHA256SUMS.txt")?
            .take((MAX_INDEX + 1) as u64)
            .read_to_end(&mut index)?;
        let mut entries = self.entries(&index)?;
        entries.insert("SHA256SUMS.txt".into(), self.index.clone());
        ensure!(entries.len() == bundle.len(), "Unexpected package contents");
        let mut remaining = 1024_u64 * 1024 * 1024;
        fs::create_dir(to)?;
        for i in 0..bundle.len() {
            let item = bundle.by_index(i)?;
            let name = item
                .name()
                .strip_prefix("Selecta/")
                .context("Wrong update folder")?;
            let digest = entries.remove(name).context("Unlisted update file")?;
            ensure!(
                item.enclosed_name().is_some() && item.is_file() && !item.is_symlink(),
                "Unexpected package entry"
            );
            let dest = to.join(name);
            let size = item.size();
            remaining = remaining
                .checked_sub(size)
                .context("Unpacked update is too large")?;
            fs::create_dir_all(dest.parent().context("Invalid destination")?)?;
            let mut f = fs::File::create_new(&dest)?;
            let written = std::io::copy(&mut item.take(size + 1), &mut f)?;
            ensure!(written == size, "Incomplete update");
            f.flush()?;
            f.sync_all()?;
            drop(f);
            verify_file(&dest, &digest)?;
        }
        ensure!(entries.is_empty(), "Missing update file");
        Ok(())
    }
    pub fn verify(&self, dir: &Path) -> Result<()> {
        // The DJ waits for this at every start. Most of it is one large file.
        std::thread::scope(|threads| {
            self.complete(dir)?
                .into_iter()
                .map(|(file, digest)| threads.spawn(move || verify_file(&file, &digest)))
                .collect::<Vec<_>>()
                .into_iter()
                .try_for_each(|check| check.join().expect("release check"))
        })
    }
    /// Every listed file is here and nothing else. Says nothing of its content.
    pub fn complete(&self, dir: &Path) -> Result<Vec<(PathBuf, String)>> {
        regular_directory(dir)?;
        let index = read_small(&dir.join("SHA256SUMS.txt"), MAX_INDEX)?;
        let entries = self.entries(&index)?;
        let mut allowed = BTreeSet::from([dir.join("SHA256SUMS.txt")]);
        let mut folders = BTreeSet::from([dir.to_owned()]);
        let mut files = vec![];
        for (name, digest) in entries {
            let file = dir.join(name);
            let parent = file.parent().context("Invalid package folder")?;
            regular_directory(parent)?;
            folders.insert(parent.to_owned());
            regular_file(&file)?;
            allowed.insert(file.clone());
            files.push((file, digest));
        }
        for folder in &folders {
            for entry in fs::read_dir(folder)? {
                let path = entry?.path();
                ensure!(
                    allowed.contains(&path) || folders.contains(&path),
                    "Unexpected file in the update folder"
                )
            }
        }
        Ok(files)
    }
    fn entries(&self, index: &[u8]) -> Result<BTreeMap<String, String>> {
        ensure!(
            index.len() <= MAX_INDEX && sha(index) == self.index,
            "The file list does not match the signed release"
        );
        let mut entries = BTreeMap::new();
        let mut names = BTreeSet::new();
        for line in std::str::from_utf8(index)?.lines() {
            let (hash, name) = line.split_once("  ").context("Invalid package list")?;
            let hash = hash.to_ascii_lowercase();
            ensure!(
                permitted(name) && digest(&hash) && names.insert(name.to_ascii_lowercase()),
                "Unexpected file in the package list"
            );
            entries.insert(name.to_string(), hash);
        }
        for key in [
            "Selecta.exe",
            "SelectaClock.exe",
            "SelectaTool.exe",
            "LICENSE",
            "OpenVR/openvr_api.dll",
            "OpenVR/LICENSE",
        ] {
            ensure!(entries.contains_key(key), "Incomplete release package");
        }
        ensure!(
            entries.contains_key("LibraryReader.exe")
                == entries.contains_key("Notices/Reader licenses.txt"),
            "The library reader and its notices must ship together"
        );
        let stems = STEM_ENGINE
            .iter()
            .filter(|key| entries.contains_key(&format!("StemEngine/{key}")))
            .count();
        ensure!(
            stems == 0 || stems == STEM_ENGINE.len(),
            "Incomplete stem runtime"
        );
        Ok(entries)
    }
}
const STEM_ENGINE: [&str; 6] = [
    "SelectaParts.exe",
    "htdemucs_fixed.onnx",
    "HTDemucs-LICENSE.txt",
    "onnxruntime.dll",
    "LICENSE",
    "ThirdPartyNotices.txt",
];
fn permitted(name: &str) -> bool {
    if name.len() > 170
        || name.contains("..")
        || !name
            .bytes()
            .all(|v| v.is_ascii_alphanumeric() || b" ._-/".contains(&v))
    {
        return false;
    }
    if let Some((parent, child)) = name.split_once('/') {
        if child.contains('/') || child.starts_with(['.', ' ']) || child.ends_with(['.', ' ']) {
            return false;
        }
        match parent {
            "docs" => matches!(
                child,
                "Installation.md"
                    | "Rekordbox.md"
                    | "MIDI Learn.md"
                    | "Performance.md"
                    | "Rooms.md"
                    | "Local tool.md"
                    | "manual.md"
                    | "DDJ-FLX10.md"
                    | "Library-and-pads.md"
                    | "Display.md"
                    | "ORIGINS.md"
                    | "Connections.md"
                    | "Versions.md"
            ),
            "Notices" => matches!(
                child,
                "License texts.txt" | "Reader licenses.txt" | "Libraries.json"
            ),
            "StemEngine" => STEM_ENGINE.contains(&child),
            "OpenVR" => matches!(child, "LICENSE" | "openvr_api.dll"),
            _ => false,
        }
    } else {
        matches!(
            name,
            "Selecta.exe"
                | "SelectaTool.exe"
                | "SelectaClock.exe"
                | "LibraryReader.exe"
                | "LICENSE"
                | "Verify.ps1"
        )
    }
}
pub(super) fn linked(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        meta.is_symlink()
    }
}
pub(super) fn regular_directory(path: &Path) -> Result<()> {
    let meta = fs::symlink_metadata(path)?;
    ensure!(
        meta.is_dir() && !linked(&meta),
        "Expected a local release folder"
    );
    Ok(())
}
pub(super) fn read_small(path: &Path, limit: usize) -> Result<Vec<u8>> {
    let meta = fs::symlink_metadata(path)?;
    ensure!(
        meta.is_file() && !linked(&meta) && meta.len() <= limit as u64,
        "Invalid local update file"
    );
    let mut data = vec![];
    fs::File::open(path)?
        .take(limit as u64 + 1)
        .read_to_end(&mut data)?;
    ensure!(data.len() <= limit, "Invalid local update size");
    Ok(data)
}
fn regular_file(path: &Path) -> Result<()> {
    let meta = fs::symlink_metadata(path)?;
    ensure!(
        meta.is_file() && !linked(&meta) && meta.len() <= MAX_BUNDLE as u64,
        "Invalid local release file"
    );
    Ok(())
}
fn verify_file(path: &Path, want: &str) -> Result<()> {
    regular_file(path)?;
    let mut hash = Sha256::new();
    let mut file = fs::File::open(path)?;
    let mut block = vec![0; 1 << 20];
    loop {
        match file.read(&mut block)? {
            0 => break,
            n => hash.update(&block[..n]),
        }
    }
    ensure!(hex::encode(hash.finalize()) == want, "A file is damaged");
    Ok(())
}

// Check the real release inventory before building a ZIP. A new file must
// also be permitted by the version doing the installation.
#[cfg(all(test, windows))]
#[test]
fn portable_inventory_is_accepted_by_the_desktop_updater() {
    let inventory = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-File"])
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("../Scripts/Verify.ps1"))
        .arg("-Inventory")
        .output()
        .expect("Windows PowerShell");
    assert!(
        inventory.status.success(),
        "{}",
        String::from_utf8_lossy(&inventory.stderr)
    );
    let paths = std::str::from_utf8(&inventory.stdout).unwrap();
    let mut seen = BTreeSet::new();
    for path in paths.lines() {
        assert!(permitted(path), "The updater refuses {path}");
        assert!(seen.insert(path.to_ascii_lowercase()), "Duplicate {path}");
    }
    for name in [
        "Selecta.exe",
        "SelectaTool.exe",
        "SelectaClock.exe",
        "docs/MIDI Learn.md",
        "LICENSE",
        "Verify.ps1",
    ] {
        assert!(seen.contains(&name.to_ascii_lowercase()), "Missing {name}");
    }
}
