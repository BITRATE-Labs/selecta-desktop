//! A Mac puts a "._name" file next to each file it copies to a shared drive.
//! It holds Finder settings, no audio, but DJ apps can list it as a track.
use super::*;
use std::{collections::HashSet, io::Read};

/// Whether a path has the name of such a file.
pub(crate) fn named(path: &str) -> bool {
    path.rsplit(['/', '\\'])
        .next()
        .is_some_and(|name| name.starts_with("._"))
}

/// Whether a path is such a file. Without the file, its name decides.
pub(crate) fn no_audio(location: &str) -> bool {
    named(location) && read(location).unwrap_or(true)
}

/// A real track can have such a name too, so look inside. None if the file is
/// not here or cannot be read now.
fn read(location: &str) -> Option<bool> {
    let url = location
        .starts_with("file:")
        .then(|| Url::parse(location).ok()?.to_file_path().ok())
        .flatten();
    let path = url.unwrap_or_else(|| PathBuf::from(location));
    // Never wait for a network drive or fetch a file from a cloud.
    if !virtualdj::local_path(&path) || !selecta_engine::available_file(&path) {
        return None;
    }
    let mut start = vec![];
    let file = fs::File::open(&path).ok()?;
    file.take(4).read_to_end(&mut start).ok()?;
    Some(start.len() < 4 || start == [0, 5, 0x16, 7])
}

/// What `drop_from` took out, to keep the DJ's own rows in place.
#[derive(Default)]
pub(crate) struct Dropped {
    pub ids: HashSet<String>,
    /// The playlists that had one, as they were.
    pub lists: Vec<List>,
}

/// Leave these files out of a library that was just read.
pub(crate) fn drop_from(items: &mut HashMap<String, Exported>, lists: &mut [List]) -> Dropped {
    let mut dropped = Dropped::default();
    items.retain(|id, item| {
        let location = get(&item.fields, "Location");
        // A track on a drive that is away has a length or a tempo.
        let track = |field| number(&item.fields, field).is_some_and(|n| n > 0.);
        let gone = || !track("TotalTime") && !track("AverageBpm");
        if named(location) && read(location).unwrap_or_else(gone) {
            dropped.ids.insert(id.clone());
            return false;
        }
        if named(location) && item.issue.is_empty() {
            item.issue = "Rename this file without the ._ at the start to play it".into();
        }
        true
    });
    if !dropped.ids.is_empty() {
        for list in lists {
            if list.ids.iter().any(|id| dropped.ids.contains(id)) {
                dropped.lists.push(list.clone());
                list.ids.retain(|id| !dropped.ids.contains(id));
            }
        }
    }
    dropped
}

#[test]
fn only_files_without_audio_are_left_out() -> Result<()> {
    let dir = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR"))?;
    let at = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
    fs::write(at("._mac.mp3"), b"\0\x05\x16\x07\0\x02")?;
    fs::write(at("._empty.mp3"), b"")?;
    fs::write(at("._song.mp3"), b"ID3\x04 a real one")?;
    fs::write(at("mac.mp3"), b"\0\x05\x16\x07")?;
    let url = Url::from_file_path(at("._mac.mp3")).unwrap().to_string();
    for (name, gone) in [
        (at("._mac.mp3"), true),
        (at("._mac.mp3").replace('\\', "/"), true),
        (url.replace("file:///", "file://localhost/"), true),
        (at("._empty.mp3"), true),
        (at("._not here.mp3"), true),
        (at("._song.mp3"), false),
        (at("mac.mp3"), false),
        (at("a._b.mp3"), false),
        (String::new(), false),
    ] {
        assert_eq!(no_audio(&name), gone, "{name}");
    }
    let mut items = HashMap::new();
    for (id, file, seconds) in [
        ("a", "a.mp3", "0"),
        ("x", "._mac.mp3", "9"),
        ("y", "._song.mp3", "0"),
        ("z", "._away.mp3", "245"),
        ("w", "._gone.mp3", "0"),
    ] {
        let mut item = Exported::default();
        item.fields.insert("TotalTime".into(), seconds.into());
        item.fields.insert("Location".into(), at(file));
        items.insert(id.to_string(), item);
    }
    let list = |ids: &[&str]| List {
        ids: ids.iter().map(|s| s.to_string()).collect(),
        ..List::default()
    };
    let mut lists = [list(&["x", "a", "z", "x", "w", "y", "a"]), list(&["a"])];
    let dropped = drop_from(&mut items, &mut lists);
    // The one on a drive that is away has a length, so it is a track.
    assert_eq!(lists[0].ids, ["a", "z", "y", "a"]);
    assert_eq!((items.len(), dropped.lists.len()), (3, 1));
    // It is a track, but one the player does not open under this name.
    assert!(!items["y"].issue.is_empty() && items["a"].issue.is_empty());
    Ok(())
}
