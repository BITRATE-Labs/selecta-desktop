//! Only a database song can supply an audio location.
use super::*;

pub(super) fn export(raw: vdj::Raw, checked: &mut HashSet<PathBuf>) -> Exported {
    let path = PathBuf::from(get(&raw.attrs, "FilePath"));
    let track = raw.track(local_day);
    let mut row = Exported {
        fields: track.fields,
        tempos: track.tempos,
        cues: track.cues,
        markers: track.markers,
        ..Default::default()
    };
    locate(&mut row, &path, checked);
    row
}

fn locate(row: &mut Exported, path: &Path, checked: &mut HashSet<PathBuf>) {
    let fields = &mut row.fields;
    if !snapshot::safe_audio(path) || !local_path(path) {
        if streaming(&path.to_string_lossy()) {
            fields.insert("Kind".into(), "Streaming".into());
        }
        row.issue = "VirtualDJ entry needs a supported local audio file".into();
        return;
    }
    fields.insert("Location".into(), path.to_string_lossy().into_owned());
    fields.insert("Kind".into(), extension(path).to_ascii_uppercase());
    if !fields.contains_key("Name")
        && let Some(name) = path.file_stem()
    {
        fields.insert("Name".into(), name.to_string_lossy().trim().into());
    }
    match plain_file(path, checked) {
        Err(_) => row.issue = "Original file is unavailable. Check the drive and refresh.".into(),
        Ok(m)
            if fields
                .get("Size")
                .is_some_and(|s| s != &m.len().to_string()) =>
        {
            row.issue = "File size differs from the VirtualDJ database. Check the edit.".into();
        }
        Ok(m) => {
            fields
                .entry("Size".into())
                .or_insert_with(|| m.len().to_string());
        }
    }
}
