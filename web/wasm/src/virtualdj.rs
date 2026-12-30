//! The browser has no right to open an absolute path from a database.
//! Only a one-way lookup key and a local file name leave the worker.
use anyhow::{Result, ensure};
use selecta_desk::virtualdj as vdj;
use serde::{Serialize, Serializer, ser::SerializeSeq};
use sha2::{Digest, Sha256};
use std::io::Write;

fn get<'a>(row: &'a vdj::Fields, key: &str) -> &'a str {
    row.get(key).map_or("", String::as_str)
}

fn reference(path: &str) -> (String, Option<&str>) {
    let key = path.replace('\\', "/").to_lowercase();
    let name = vdj::local_reference(path)
        .then(|| path.rsplit(['/', '\\']).next())
        .flatten()
        .filter(|s| !s.is_empty());
    (format!("vdj:{:x}", Sha256::digest(key.as_bytes())), name)
}

#[derive(Serialize)]
struct Row<'a> {
    id: String,
    name: Option<&'a str>,
    fields: vdj::Fields,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    tempos: Vec<vdj::Fields>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    cues: Vec<selecta_desk::catalog::Cue>,
}

// Stream the XML into the worker reply. Holding all tags as a second JSON
// tree costs several times the database size on large libraries.
pub fn parse(kind: u32, data: &[u8]) -> Result<Vec<u8>> {
    let mut out = br#"{"rows":"#.to_vec();
    let mut writer = serde_json::Serializer::new(&mut out);
    let mut rows = writer.serialize_seq(None)?;
    let mut skipped = 0_u64;
    if kind == 0 {
        vdj::xml(data, vdj::DATABASE, |raw| {
            let path = get(&raw.attrs, "FilePath");
            if path.trim().is_empty() {
                skipped += 1;
                return Ok(());
            }
            let (id, name) = reference(path);
            let name = name.map(str::to_owned);
            // Convert dates in the worker using the browser's local timezone.
            let mut row = raw.track(|epoch| (epoch > 0).then(|| epoch.to_string()));
            if let Some(name) = &name
                && !row.fields.contains_key("Name")
            {
                let title = name.rsplit_once('.').map_or(&**name, |p| p.0);
                row.fields.insert("Name".into(), title.into());
            }
            rows.serialize_element(&Row {
                id,
                name: name.as_deref(),
                fields: row.fields,
                tempos: row.tempos,
                cues: row.cues,
            })?;
            Ok(())
        })?;
    } else {
        ensure!(kind == 1 || kind == 2, "Choose a VirtualDJ list");
        let Some(list) = vdj::list(data, kind == 2)? else {
            return Ok(br#"{"dynamic":true}"#.to_vec());
        };
        for row in list {
            let path = get(&row, "path");
            if path.trim().is_empty() {
                skipped += 1;
                continue;
            }
            let (id, name) = reference(path);
            let mut fields = vdj::Fields::new();
            for (key, field) in [
                ("title", "Name"),
                ("artist", "Artist"),
                ("remix", "Mix"),
                ("key", "Tonality"),
                ("size", "Size"),
                ("bpm", "AverageBpm"),
                ("songlength", "TotalTime"),
            ] {
                let value = get(&row, key);
                if !value.is_empty() {
                    fields.insert(field.into(), value.into());
                }
            }
            rows.serialize_element(&Row {
                id,
                name,
                fields,
                tempos: vec![],
                cues: vec![],
            })?;
        }
    }
    rows.end()?;
    write!(out, ",\"skipped\":{skipped}}}")?;
    Ok(out)
}
