//! One explicit, available occurrence is the authority for one local copy.
//! A personal playlist, provider reference or room invite grants no bytes.
use super::*;
use selecta_engine::{Entry, scan};
use std::io;
use tempfile::NamedTempFile;

// Compare the occurrence, not just revision or audioSha. Two files can have
// the same musical content while containing different bytes and cue tags.
fn check<'a>(list: &'a Value, v: &Value) -> Result<&'a Value> {
    for k in ["groupId", "crateId", "entryId", "groupEntryId", "fileId"] {
        ensure!(id(text(v, k)?), "Invalid Group selection");
    }
    ensure!(
        list["id"] == v["crateId"]
            && list["groupId"] == v["groupId"]
            && v["revision"].as_u64().is_some()
            && v["revision"] == list["revision"],
        "The playlist changed. Refresh it first."
    );
    let items = list["items"]
        .as_array()
        .context("Group playlist unavailable")?;
    let mut selected = items.iter().filter(|i| i["entryId"] == v["entryId"]);
    let item = selected.next().context("This entry was removed")?;
    ensure!(
        selected.next().is_none()
            && item["available"] == true
            && item["groupEntryId"] == v["groupEntryId"]
            && item["ref"]["kind"] == "file"
            && item["ref"]["fileId"] == v["fileId"]
            && item["fileSha"] == v["fileSha"]
            && item["sizeBytes"] == v["sizeBytes"],
        "Access or file identity changed. Refresh the playlist."
    );
    list["targets"]
        .as_array()
        .and_then(|targets| targets.iter().find(|t| t["ref"] == item["ref"]))
        .context("Missing track details")
}
impl Services {
    pub(crate) fn download_group(
        &self,
        v: &Value,
        dir: &Path,
        commit: impl FnOnce(Entry, NamedTempFile) -> Result<Value>,
    ) -> Result<Value> {
        let pin = vault::digest(text(v, "fileSha")?)?;
        let bytes = usize::try_from(v["sizeBytes"].as_u64().context("Missing track size")?)?;
        ensure!(
            (1..=vault::MAX_TRACK).contains(&bytes),
            "Choose a track up to 1 GiB"
        );
        let (session, rev) = self.selecta.connected()?;
        let current = || self.selecta.state.lock().rev == rev;
        let preview = || {
            self.selecta
                .handle(&self.mode, &json!({"op":"get","crateId":v["crateId"]}))
        };
        let first = preview()?;
        let target = check(&first, v)?;
        ensure!(current(), "Connection changed");
        let grant = match (&self.mode, session.as_ref()) {
            (Mode::Lab(folder), Connection::Fixture) => fixture(folder, "access.json")?,
            (Mode::Online, Connection::Member(client)) => self.selecta.call(
                client,
                rev,
                &self.selecta.site.api.join("api/vault/download")?,
                Some(&json!({"groupEntryId":v["groupEntryId"]})),
            )?,
            _ => bail!("Transfer unavailable"),
        };
        let access: vault::Access = serde_json::from_value(grant)
            .map_err(|_| anyhow::anyhow!("Invalid Selecta file grant"))?;
        let extension = access.check(&pin, bytes)?;
        ensure!(current(), "Transfer stopped");
        fs::create_dir_all(dir)?;
        let mut cipher = tempfile::tempfile_in(dir)?;
        let mut sink = vault::Flow {
            file: &mut cipher,
            step: &|_| current(),
        };
        match (&self.mode, session.as_ref()) {
            (Mode::Lab(folder), Connection::Fixture) => {
                let mut f = fs::File::open(folder.join("ciphertext.bin"))?;
                ensure!(f.metadata()?.len() == bytes as u64, "Incomplete test file");
                io::copy(&mut f, &mut sink)?;
            }
            (Mode::Online, Connection::Member(_)) => {
                let url = access.storage(&self.selecta.site.cloud)?;
                // The storage request carries its own grant. The member key is
                // only ever sent to the explicitly connected service.
                let status = crate::https::request(&url, None, None, bytes, &mut sink)?;
                ensure!(
                    status == 200,
                    "The audio download was interrupted or expired"
                );
            }
            _ => bail!("Transfer unavailable"),
        }
        let file = access.open(&mut cipher, dir, pin, bytes, &current)?;
        drop(cipher);
        let mut song = scan(file.path())?;
        ensure!(song.id.0 == pin, "Wrong audio file");
        for (field, key) in [(&mut song.title, "title"), (&mut song.artist, "artist")] {
            if let Some(name) = target[key]
                .as_str()
                .map(str::trim)
                .filter(|x| !x.is_empty())
            {
                *field = name.chars().take(320).collect()
            }
        }
        if song.title.is_empty()
            || file
                .path()
                .file_stem()
                .is_some_and(|n| n.to_string_lossy() == song.title)
        {
            song.title = "Selecta track".into()
        }
        song.path = dir.join(format!("{}.{extension}", song.id));
        ensure!(current(), "Transfer stopped");
        let after = match &self.mode {
            Mode::Lab(folder) if folder.join("after-download.json").is_file() => {
                fixture(folder, "after-download.json")?
            }
            _ => preview()?,
        };
        check(&after, v)?;
        // Coordinate cancellation with the final local commit. No network
        // or audio work is performed under this guard.
        let state = self.selecta.state.lock();
        ensure!(
            state.rev == rev && state.connection.is_some(),
            "Transfer stopped"
        );
        commit(song, file)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn availability_and_exact_occurrences_can_change_without_a_revision() {
        let request = json!({"crateId":"set","groupId":"group","revision":1,"entryId":"entry","groupEntryId":"slot","fileId":"file","fileSha":"ab".repeat(32),"sizeBytes":28});
        let mut list = json!({"id":"set","groupId":"group","revision":1,"items":[{"entryId":"entry","groupEntryId":"slot","available":true,"ref":{"kind":"file","fileId":"file"},"fileSha":"ab".repeat(32),"sizeBytes":28}],"targets":[{"ref":{"kind":"file","fileId":"file"}}]});
        assert!(check(&list, &request).is_ok());
        for (k, val) in [
            ("groupEntryId", json!("another")),
            ("fileSha", json!("ab".repeat(31))),
            ("sizeBytes", json!(29)),
            ("available", json!(false)),
        ] {
            let mut changed = list.clone();
            changed["items"][0][k] = val;
            assert!(check(&changed, &request).is_err());
        }
        list["groupId"] = Value::Null;
        assert!(check(&list, &request).is_err());
    }
}
