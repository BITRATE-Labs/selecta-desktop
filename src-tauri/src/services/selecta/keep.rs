//! The member's vault: list it, keep one exact edit in it and get one back.
//! Nothing here starts by itself or chooses a track.
use super::*;
use selecta_engine::{Entry, Id, audio_id::AudioFacts, scan};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    io::{Seek, SeekFrom},
};
use tempfile::NamedTempFile;

/// The desktop keeps files in two folders of the member's vault. The website
/// lets only their owner see them, even if the folder is shared afterwards, and
/// refuses a file for a folder that already is. Two folders, so sharing the
/// first one for something else doesn't stop private tracks.
const FOLDER: &str = "Selecta";
const PRIVATE_FOLDER: &str = "Selecta private";
// With library access a page includes display metadata and fits 50 rows.
const PAGES: usize = 2_000;
const MAX_ROWS: usize = 100_000;
/// Only the private upload. The website's other one publishes the title.
const PRIVATE: &str = "api/vault/private";

#[derive(Clone, Serialize)]
pub(crate) struct Stored {
    pub entry: String,
    pub name: String,
    pub size: u64,
    /// The exact edit, and the website's file for it.
    pub id: Id,
    pub file: String,
    /// Shared with this member on its own, who can take it off their list.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub share: Option<String>,
    /// Kept as a private track, or somebody else's.
    #[serde(skip)]
    pub private: bool,
    #[serde(skip)]
    purchase: Option<Purchase>,
    #[serde(skip_serializing_if = "Option::is_none")]
    credit: Option<Box<Credit>>,
}

/// Only the display fields of a library copy. Never apply a cloud tempo
/// to the audio grid when the file arrives.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Credit {
    artist: String,
    title: String,
    musical_key: String,
    duration_ms: Option<f64>,
    bpm: Option<f64>,
}
impl Credit {
    fn read(row: &Value) -> Self {
        Self {
            artist: named(&row["artist"]),
            title: named(&row["title"]),
            musical_key: named(&row["musicalKey"]),
            duration_ms: row["durationMs"].as_f64(),
            bpm: row["bpm"].as_f64(),
        }
    }
}

/// The store path identifies a purchase even when an older listing has no
/// catalogue data. Only use the credit for display or missing file tags.
#[derive(Clone)]
struct Purchase {
    number: String,
    extension: String,
    title: String,
    artist: String,
}
impl Purchase {
    fn read(filename: &str, credit: &Value) -> Option<Self> {
        let (store, rest) = filename.split_once(['/', '\\'])?;
        let (number, formats) = rest.split_once('.')?;
        let extension = formats.rsplit('.').next()?;
        if !store.eq_ignore_ascii_case("beatport")
            || number.parse::<u64>().ok()? == 0
            || !number.bytes().all(|n| n.is_ascii_digit())
            || formats.contains(['/', '\\'])
            || extension.is_empty()
            || extension.len() > 8
            || !extension.bytes().all(|c| c.is_ascii_alphanumeric())
        {
            return None;
        }
        Some(Self {
            number: number.to_owned(),
            extension: extension.to_ascii_lowercase(),
            artist: named(&credit["artist"]).trim().to_owned(),
            title: named(&credit["title"]).trim().to_owned(),
        })
    }
    fn title(&self) -> String {
        if self.title.is_empty() {
            format!("Beatport track {}", self.number)
        } else {
            self.title.clone()
        }
    }
    fn label(&self) -> String {
        let title = self.title();
        let ext = &self.extension;
        if self.artist.is_empty() {
            format!("{title}.{ext}")
        } else {
            format!("{} - {title}.{ext}", self.artist)
        }
    }
}

impl Stored {
    pub(crate) fn use_local_credit(&mut self, lookup: impl FnOnce(Id) -> Option<Entry>) {
        if let Some(credit) = &mut self.purchase
            && credit.title.is_empty()
            && let Some(entry) = lookup(self.id)
            && !entry.title.trim().is_empty()
            && entry.title.split('.').next() != Some(&credit.number)
        {
            credit.title = entry.title;
            credit.artist = entry.artist;
            self.name = credit.label();
        }
    }
}
#[derive(Clone, Serialize)]
pub(crate) struct Folder {
    pub name: String,
    /// Who shared it. None for the member's own.
    pub owner: Option<String>,
    pub entries: Vec<Stored>,
}
#[derive(Clone, Serialize)]
pub(crate) struct Listing {
    pub folders: Vec<Folder>,
    pub complete: bool,
    pub usage: Option<Usage>,
}
/// What the member stores and may store. The website counts uploads under way.
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Usage {
    pub used_bytes: u64,
    pub limit_bytes: u64,
}
/// An interrupted download. It continues only for the same stored object.
#[derive(Default)]
pub(crate) struct Partial(Option<(String, fs::File)>);
impl Partial {
    pub(super) fn download(
        &mut self,
        site: &Site,
        access: &vault::Access,
        dir: &Path,
        step: &dyn Fn(usize) -> bool,
    ) -> Result<&mut fs::File> {
        let size = access.size_bytes;
        fs::create_dir_all(dir)?;
        if self
            .0
            .as_ref()
            .is_none_or(|(object, _)| *object != access.ciphertext_sha)
        {
            self.0 = Some((access.ciphertext_sha.clone(), tempfile::tempfile_in(dir)?));
        }
        let (_, file) = self.0.as_mut().expect("just set");
        let mut have = usize::try_from(file.seek(SeekFrom::End(0))?)?;
        while have < size {
            let (url, piece) = access.piece(&site.cloud, have)?;
            let fetch = site.fetch;
            let read = |at: usize, file: &mut fs::File| {
                let from = (at - piece.start) as u64;
                fetch(&url, from, piece.end - at, &mut vault::Flow { file, step })
            };
            let mut status = read(have, file)?;
            if have > piece.start && status != 206 {
                // This storage won't continue an object. Start it again.
                file.set_len(piece.start as u64)?;
                file.seek(SeekFrom::End(0))?;
                status = read(piece.start, file)?;
            }
            ensure!(
                matches!(status, 200 | 206),
                "The download was interrupted or expired"
            );
            ensure!(
                file.metadata()?.len() == piece.end as u64,
                crate::https::CONNECTION_ERROR
            );
            have = piece.end;
        }
        Ok(file)
    }
    pub fn bytes(&self) -> u64 {
        self.0
            .as_ref()
            .and_then(|(_, f)| f.metadata().ok())
            .map_or(0, |m| m.len())
    }
}

/// What an upload asks the queue it belongs to.
pub(crate) trait Transit {
    /// Count bytes on their way. False ends the transfer.
    fn step(&self, bytes: usize) -> bool;
    /// False when this track may no longer leave this computer.
    fn allowed(&self) -> bool {
        true
    }
    /// So much of the file is stored and stays there if this try fails.
    fn stored(&self, _bytes: u64) {}
    /// Seal it when this computer has time for that.
    fn prepare(&self, work: &mut dyn FnMut() -> Result<()>) -> Result<()> {
        work()
    }
    /// Post this much when the line has room for it.
    fn send(&self, _bytes: u64, post: &mut dyn FnMut() -> Result<String>) -> Result<String> {
        post()
    }
}
impl<F: Fn(usize) -> bool> Transit for F {
    fn step(&self, bytes: usize) -> bool {
        self(bytes)
    }
}
/// The note on a track that was marked private.
pub(crate) const STAYS: &str = "Private tracks stay on this computer";

/// Every step may be repeated with the same arguments, so an answer lost on
/// the way back costs one more request and not the whole file.
fn again<T>(mut ask: impl FnMut() -> Result<T>) -> Result<T> {
    match ask() {
        Err(e)
            if e.downcast_ref::<Refusal>()
                .is_none_or(|r| r.status == 429 || r.status >= 500) =>
        {
            thread::sleep(Duration::from_secs(1));
            ask()
        }
        other => other,
    }
}
fn given(v: &Value) -> Option<String> {
    v.as_str().filter(|s| id(s)).map(str::to_owned)
}
fn named(v: &Value) -> String {
    v.as_str()
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
        .take(255)
        .collect()
}
/// The encrypted copy of one edit, which goes when the transfer ends.
fn seal_copy(
    path: &Path,
    dir: &Path,
    pin: [u8; 32],
    recipe: &vault::Recipe,
    way: &dyn Transit,
) -> Result<(fs::File, vault::Sealed)> {
    fs::create_dir_all(dir)?;
    let mut copy = tempfile::tempfile_in(dir)?;
    let mut made = None;
    way.prepare(&mut || {
        let mut plain = fs::File::open(path)?;
        let sealed = vault::seal(&mut plain, &mut copy, pin, recipe, &|| way.step(0))?;
        made = Some(sealed);
        Ok(())
    })?;
    Ok((copy, made.context("Couldn’t encrypt this file")?))
}
impl Site {
    fn upload_sealed(
        &self,
        url: &Url,
        sealed: &mut dyn Read,
        size: usize,
        step: &dyn Fn(usize) -> bool,
    ) -> Result<String> {
        let incomplete = "Selecta returned an incomplete upload";
        let mut body = vault::Flow { file: sealed, step };
        let (status, reply) = (self.upload)(url, &mut body, u32::try_from(size)?)?;
        ensure!(
            status == 200,
            "Selecta’s storage didn’t take this file ({status})."
        );
        let reply: Value = serde_json::from_slice(&reply).context(incomplete)?;
        let stored = given(&reply["storageId"]).context(incomplete)?;
        Ok(stored)
    }
}
type PendingFolder = (Option<String>, String, Option<String>);

// Files received from other members and descendants of the private folder
// keep their privacy even after a download.
fn private_folder(name: &str, owner: Option<&str>) -> bool {
    owner.is_some() || name.split(" / ").any(|part| part == PRIVATE_FOLDER)
}

fn find_folders(
    rows: &[Value],
    name: Option<&str>,
    seen: &mut HashSet<String>,
    waiting: &mut Vec<PendingFolder>,
) -> Result<()> {
    for row in rows {
        let key = given(&row["folderId"]).context("Invalid vault folder")?;
        if seen.insert(key.clone()) {
            let mut path = named(&row["name"]);
            if let Some(name) = name {
                path = format!("{name} / {path}");
            }
            let owner = row["owner"].as_str().map(|_| named(&row["owner"]));
            waiting.push((Some(key), path, owner));
        }
    }
    Ok(())
}

fn find_files(
    rows: &[Value],
    private: bool,
    seen: &mut HashSet<String>,
    entries: &mut Vec<Stored>,
) -> Result<()> {
    for row in rows {
        let entry = given(&row["entryId"]).context("Invalid vault entry")?;
        // An entry without its file has been taken down.
        let id = row["fileSha"].as_str();
        let id = id.and_then(|s| Id::try_from(s.to_owned()).ok());
        let (Some(id), Some(file)) = (id, given(&row["fileId"])) else {
            continue;
        };
        if seen.insert(entry.clone()) {
            let filename = named(&row["filename"]);
            let purchase = Purchase::read(&filename, &row["purchase"]);
            entries.push(Stored {
                entry,
                name: purchase.as_ref().map_or(filename, Purchase::label),
                credit: if private {
                    None
                } else if row["credit"].is_object() {
                    Some(Box::new(Credit::read(&row["credit"])))
                } else if purchase.as_ref().is_some_and(|p| !p.title.is_empty()) {
                    Some(Box::new(Credit::read(&row["purchase"])))
                } else {
                    None
                },
                purchase,
                size: row["sizeBytes"].as_u64().unwrap_or(0),
                share: given(&row["shareId"]),
                id,
                file,
                private,
            });
        }
    }
    Ok(())
}

fn direct_entries(
    shared: &Value,
    received: &mut std::collections::BTreeMap<String, Vec<Stored>>,
    seen: &mut HashSet<String>,
) -> Result<()> {
    let page = shared["page"]
        .as_array()
        .context("Refresh the shared tracks.")?;
    ensure!(page.len() <= 50, "Refresh the shared tracks.");
    for row in page {
        let owner = named(&row["owner"]);
        find_files(
            std::slice::from_ref(row),
            true,
            seen,
            received.entry(owner).or_default(),
        )?;
    }
    Ok(())
}

// One half can finish before the other. Restarting it is safe because
// the listing tracks seen entries and folders across both cursors.
fn next_cursors(page: &Value, folders: &Value, entries: &Value) -> Option<(Value, Value)> {
    let next = (&page["nextFolderCursor"], &page["nextEntryCursor"]);
    if (next.0.is_null() && next.1.is_null()) || next == (folders, entries) {
        return None;
    }
    Some((next.0.clone(), next.1.clone()))
}

impl Services {
    fn vault_page(
        &self,
        folder: Option<&str>,
        more_folders: &Value,
        more_entries: &Value,
    ) -> Result<Value> {
        let mut body = json!({});
        if folder.is_none() && more_folders.is_null() && more_entries.is_null() {
            body["sharedTracks"] = json!(true);
        }
        for (key, value) in [
            ("folderId", &json!(folder)),
            ("folderCursor", more_folders),
            ("entryCursor", more_entries),
        ] {
            if !value.is_null() {
                body[key] = value.clone();
            }
        }
        again(|| self.selecta_post("api/vault/list", &body))
    }
    fn append_shared_tracks(
        &self,
        mut shared: Value,
        mut pages: usize,
        seen: &mut HashSet<String>,
        out: &mut Listing,
    ) -> Result<()> {
        // A direct share never grants the rest of its folder. Show these
        // files separately and keep downloaded copies marked private.
        let mut received = std::collections::BTreeMap::new();
        while !shared.is_null() {
            if pages >= PAGES || seen.len() >= MAX_ROWS {
                out.complete = false;
                break;
            }
            direct_entries(&shared, &mut received, seen)?;
            let Some(cursor) = shared["cursor"].as_str() else {
                break;
            };
            pages += 1;
            let next = again(|| {
                self.selecta_post("api/friends/tracks/received", &json!({"cursor":cursor}))
            })?;
            ensure!(next["cursor"] != cursor, "Refresh the shared tracks.");
            shared = next;
        }
        for (owner, entries) in received {
            if !entries.is_empty() {
                out.folders.push(Folder {
                    name: "Shared tracks".into(),
                    owner: Some(owner),
                    entries,
                });
            }
        }
        Ok(())
    }

    pub fn vault_list(&self) -> Result<Listing> {
        let mut out = Listing {
            folders: vec![],
            complete: true,
            usage: None,
        };
        // The root lists folders only, so it stays out of the result.
        let mut waiting = vec![(None, String::new(), None)];
        let mut seen = HashSet::new();
        let mut pages = 0;
        let mut shared = Value::Null;
        while let Some((folder, name, owner)) = waiting.pop() {
            let private = private_folder(&name, owner.as_deref());
            let mut entries = vec![];
            let (mut more_folders, mut more_entries) = (Value::Null, Value::Null);
            loop {
                if pages == PAGES || seen.len() >= MAX_ROWS {
                    out.complete = false;
                    break;
                }
                pages += 1;
                let mut page = self.vault_page(folder.as_deref(), &more_folders, &more_entries)?;
                if pages == 1 {
                    shared = page
                        .get_mut("sharedTracks")
                        .map(Value::take)
                        .unwrap_or_default();
                    // Missing while the website counts an older Vault.
                    out.usage = Usage::deserialize(&page["usage"]).ok();
                }
                let rows = |key: &str| {
                    page[key]
                        .as_array()
                        .context("Selecta returned an incomplete vault")
                };
                out.complete &= page["incomplete"] != true;
                find_folders(
                    rows("folders")?,
                    folder.as_ref().map(|_| name.as_str()),
                    &mut seen,
                    &mut waiting,
                )?;
                find_files(rows("entries")?, private, &mut seen, &mut entries)?;
                let Some(next) = next_cursors(&page, &more_folders, &more_entries) else {
                    break;
                };
                (more_folders, more_entries) = next;
            }
            if folder.is_some() {
                out.folders.push(Folder {
                    name,
                    owner,
                    entries,
                });
            }
        }
        self.append_shared_tracks(shared, pages, &mut seen, &mut out)?;
        out.folders
            .sort_by_key(|f| (f.owner.clone(), f.name.to_lowercase()));
        Ok(out)
    }

    /// Encrypt one edit here, then send it. The service takes a large file in
    /// parts and keeps the finished ones for the next try. Answers with the
    /// website's file for it.
    pub fn vault_put(
        &self,
        path: &Path,
        facts: &AudioFacts,
        name: &str,
        private: bool,
        dir: &Path,
        way: &dyn Transit,
    ) -> Result<Option<String>> {
        let post = |body: &Value| again(|| self.selecta_post(PRIVATE, body));
        let incomplete = "Selecta returned an incomplete upload";
        let pin = vault::digest(&facts.file_sha)?;
        let size = usize::try_from(path.metadata()?.len())?;
        let shelf = if private { PRIVATE_FOLDER } else { FOLDER };
        let folder = post(&json!({"operation":"ensureFolder","name":shelf}))?;
        let folder = given(&folder).context(incomplete)?;
        // Say which folder is shared.
        let named = |e: anyhow::Error| match e.downcast_ref::<Refusal>() {
            Some(r) if r.folder_shared() => e.context(format!(
                "Can’t upload to your shared Vault folder “{shelf}”"
            )),
            _ => e,
        };
        let session =
            post(&json!({"operation":"start","folderId":folder,"track":facts,"sizeBytes":size}))
                .map_err(named)?;
        let key = given(&session["sessionId"]).context(incomplete)?;
        let count =
            |v: &Value| usize::try_from(v.as_u64().context(incomplete)?).context(incomplete);
        let part = match &session["partSizeBytes"] {
            Value::Null => None,
            bytes => Some(vault::part_size(count(bytes)?)?),
        };
        // A lock can change at any time, even while the last bytes travel.
        let allowed = || {
            ensure!(way.allowed(), STAYS);
            ensure!(way.step(0), "Transfer stopped");
            Ok(())
        };
        let send = || -> Result<Option<String>> {
            ensure!(
                session["fileSha"] == facts.file_sha.as_str()
                    && session["chunkSizeBytes"] == vault::CHUNK,
                "Selecta stores files in a newer way. Update this app."
            );
            let secret = text(&session, "blobSecret")?;
            let version = u32::try_from(session["keyVersion"].as_u64().context(incomplete)?)?;
            let recipe = vault::Recipe {
                size,
                part,
                secret,
                version,
            };
            let (mut sealed, made) = seal_copy(path, dir, pin, &recipe, way)?;
            let accept = |body: &Value| {
                let answer = post(body)?;
                ensure!(
                    answer["ok"] == true,
                    "The upload was damaged on the way. Try again."
                );
                Ok(answer)
            };
            // A file that isn't stored in parts is a single one.
            let piece = part.unwrap_or(size);
            let bytes = |n: usize| (size - n * piece).min(piece);
            let mut missing: Vec<_> = (0..size.div_ceil(piece)).collect();
            let mut next = session["uploadUrl"].clone();
            let mut done = 0;
            if part.is_some() {
                for n in session["partsDone"].as_array().context(incomplete)? {
                    let n = count(n)?;
                    missing.retain(|m| *m != n);
                }
                done = size - missing.iter().map(|n| bytes(*n)).sum::<usize>();
                way.stored(done as u64);
            }
            for n in missing {
                let site = &self.selecta.site;
                let url = vault::storage(next.as_str(), &site.cloud)?;
                sealed.seek(SeekFrom::Start((n * piece) as u64))?;
                let mut slice = Read::by_ref(&mut sealed).take(bytes(n) as u64);
                let object = way.send(bytes(n) as u64, &mut || {
                    allowed()?;
                    site.upload_sealed(&url, &mut slice, bytes(n), &|b| way.step(b))
                })?;
                // Attach the object first so discard can clean it up if
                // cancellation or privacy now prevents the commit.
                let mut body = json!({"operation":"attach","sessionId":key,"stored":object});
                if part.is_some() {
                    body["index"] = json!(n);
                    body["sha"] = json!(made.parts[n]);
                }
                next = accept(&body)?["uploadUrl"].take();
                if part.is_some() {
                    done += bytes(n);
                    way.stored(done as u64);
                }
            }
            allowed()?;
            let entry = accept(&json!({
                "operation":"commit","sessionId":key,"filename":name,
                "ciphertextSha":made.ciphertext_sha,"chunkSizeBytes":vault::CHUNK,
                "chunkTags":made.chunk_tags,
            }))?;
            Ok(given(&entry["fileId"]))
        };
        send().or_else(|failed| {
            // The next try goes on from the parts that arrived, unless the
            // track became private meanwhile.
            if part.is_some() && way.allowed() {
                return Err(named(failed));
            }
            // Leave no stored bytes behind.
            match self.selecta_post(PRIVATE, &json!({"operation":"discard","sessionId":key})) {
                // It had landed after all, and only the answer was lost.
                Err(e)
                    if e.downcast_ref::<Refusal>()
                        .is_some_and(|r| r.code.as_deref() == Some("alreadyCommitted")) =>
                {
                    Ok(None)
                }
                _ => Err(named(failed)),
            }
        })
    }

    /// Fetch, decrypt and check one entry. Nothing is in the library yet.
    pub fn vault_get(
        &self,
        item: &Stored,
        dir: &Path,
        partial: &mut Partial,
        step: &dyn Fn(usize) -> bool,
    ) -> Result<(Entry, NamedTempFile)> {
        let grant =
            again(|| self.selecta_post("api/vault/download", &json!({"entryId":item.entry})))?;
        let access: vault::Access = serde_json::from_value(grant)
            .map_err(|_| anyhow::anyhow!("Invalid Selecta file grant"))?;
        let pin = item.id.0;
        let size = access.size_bytes;
        let extension = access.check(&pin, size)?;
        let file = partial.download(&self.selecta.site, &access, dir, step)?;
        let opened = access.open(file, dir, pin, size, &|| step(0));
        if opened.is_ok() || step(0) {
            // Finished, or damaged and not worth continuing.
            partial.0 = None;
        }
        let file = opened?;
        let mut song = scan(file.path())?;
        ensure!(song.id.0 == pin, "Wrong audio file");
        // An untagged file was named after its owner's title.
        let untitled = file
            .path()
            .file_stem()
            .is_some_and(|n| n.to_string_lossy() == song.title);
        if let Some(credit) = &item.purchase {
            if untitled || song.title.trim().is_empty() {
                song.title = credit.title();
            }
            if song.artist.trim().is_empty() {
                song.artist = credit.artist.clone();
            }
        } else if untitled {
            let stem = Path::new(&access.filename)
                .file_stem()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            let (artist, title) = stem.split_once(" - ").unwrap_or(("", &stem));
            song.title = title.chars().take(320).collect();
            if song.artist.is_empty() {
                song.artist = artist.chars().take(320).collect();
            }
        }
        song.path = dir.join(format!("{}.{extension}", song.id));
        Ok((song, file))
    }

    /// Read with the member's key. A 404 answers null.
    fn read(&self, path: &str, key: &str, value: &str) -> Result<Value> {
        let (connection, rev) = self.selecta.connected()?;
        let Connection::Member(client) = connection.as_ref() else {
            bail!("Test profiles stay offline")
        };
        let mut target = self.selecta.site.api.join(path)?;
        target.query_pairs_mut().append_pair(key, value);
        match again(|| self.selecta.call(client, rev, &target, None)) {
            Err(e) if e.downcast_ref::<Refusal>().is_some_and(|r| r.status == 404) => {
                Ok(Value::Null)
            }
            other => other,
        }
    }
    /// The beat grid the website shows this member for a file, and their own
    /// cues. Only a track also in their Selecta library has any.
    pub fn vault_marks(&self, file: &str) -> Result<Value> {
        let (connection, _) = self.selecta.connected()?;
        let Connection::Member(client) = connection.as_ref() else {
            return Ok(Value::Null);
        };
        if !client.allows("library:read") {
            return Ok(Value::Null);
        }
        let detail = self.read("api/track", "fileId", file)?;
        // Another member's cues are their choices, not this one's.
        let cues = &detail["cueSets"][0];
        let own = client
            .member
            .as_deref()
            .is_some_and(|m| cues["contributorId"] == m);
        Ok(json!({
            "grid":detail["grids"][0]["markers"],
            "cues":if own { cues["items"].clone() } else { Value::Null },
        }))
    }
}
#[cfg(test)]
pub(crate) mod fake;
#[cfg(test)]
mod tests;
