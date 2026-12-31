//! Optional desktop-only association between a finalized recording and an
//! upload in the signed-in DJ's own SoundCloud account.
use super::*;
use crate::soundcloud;
use std::path::Path;

mod api;
mod upload;

const LINKS: &str = "soundcloud-set-links.json";
const CHANGED: &str = "The recording changed. Open the saved set again.";
const BUSY: &str = "This recording is already linked. Unlink it before uploading another copy.";

#[derive(Serialize, Deserialize, PartialEq, Clone)]
#[serde(deny_unknown_fields)]
struct Recording {
    key: String,
    frames: u64,
    started: Option<u64>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Link {
    account: String,
    recording: Recording,
    track: String,
}

#[derive(Default, Serialize, Deserialize)]
struct Links(Vec<Link>);

impl Links {
    fn load(root: &Path) -> Result<Self> {
        let error = "Couldn’t read your SoundCloud links. The saved file was left unchanged.";
        let bytes = match fs::read(root.join(LINKS)) {
            Ok(b) => b,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(_) => bail!(error),
        };
        serde_json::from_slice(&bytes).map_err(|_| anyhow!(error))
    }

    fn find(&self, owner: &api::Account, recording: &Recording) -> Option<&str> {
        self.0
            .iter()
            .find(|l| l.account == owner.urn && &l.recording == recording)
            .map(|l| l.track.as_str())
    }

    fn save(
        mut self,
        root: &Path,
        owner: &api::Account,
        recording: Recording,
        track: Option<&api::Track>,
    ) -> Result<()> {
        self.0
            .retain(|l| l.account != owner.urn || l.recording != recording);
        if let Some(track) = track {
            self.0.push(Link {
                account: owner.urn.clone(),
                recording,
                track: track.urn.clone(),
            });
        }
        let mut file = tempfile::NamedTempFile::new_in(root)?;
        serde_json::to_writer(&mut file, &self)?;
        file.as_file().sync_all()?;
        file.persist(root.join(LINKS)).map_err(|e| e.error)?;
        Ok(())
    }
}

impl Recording {
    fn read(&self, directory: &Path) -> Result<Info> {
        let file = directory.join("take.json");
        ensure!(
            directory.symlink_metadata().is_ok_and(|m| m.is_dir())
                && file.symlink_metadata().is_ok_and(|m| m.is_file()),
            "Choose a finished recording."
        );
        let info: Info = serde_json::from_slice(&fs::read(file).map_err(|_| anyhow!(CHANGED))?)
            .map_err(|_| anyhow!(CHANGED))?;
        ensure!(
            self.frames > 0 && self.frames == info.frames && self.started == info.started,
            CHANGED
        );
        Ok(info)
    }

    fn audio(&self, desk: &Desk, directory: &Path, info: &Info) -> Result<excerpt::RecordingAudio> {
        if info.wav {
            let path = directory.join("master.wav");
            ensure!(
                [&path, &path.with_extension("flac")]
                    .iter()
                    .any(|p| p.symlink_metadata().is_ok_and(|m| m.is_file())),
                "The recorded master is missing."
            );
            return excerpt::RecordingAudio::from_path(&path, info.frames).map_err(|_| {
                anyhow!("Couldn’t read the saved master. Check the recording files.")
            });
        }
        let player = match &*desk.mode.lock() {
            Mode::Review(key, player) if key == &self.key && info.replay => player.clone(),
            _ => bail!("Open this replay in Review to recreate its stereo mix."),
        };
        let (history, clips) = player.lock().excerpt_sources();
        ensure!(
            history.info.frames == self.frames && history.info.started == self.started,
            CHANGED
        );
        ensure!(
            self.frames <= (u64::from(u32::MAX) - 60) / 8,
            "This replay exceeds the 4 GiB WAV limit."
        );
        ensure!(
            takes::leaves_room(takes::free_bytes(&desk.root), self.frames * 8 + 68),
            "Free space in the Selecta profile before recreating the stereo mix."
        );
        // Same offline renderer as Clip. Never seek the review or load a source.
        excerpt::RecordingAudio::render(history, clips, tempfile::tempfile_in(&desk.root)?)
    }
}

impl Desk {
    pub(super) fn soundcloud_set(&self, v: &Value) -> Result<Value> {
        ensure!(
            self.qa.is_empty(),
            "Connect to SoundCloud outside the test session."
        );
        let action = v["action"]
            .as_str()
            .context("Choose a SoundCloud action.")?;
        match action {
            "setup" => {
                return done(crate::https::open_in_browser(&url::Url::parse(
                    "https://github.com/BITRATE-Labs/selecta-desktop/blob/main/docs/Library-and-pads.md#soundcloud-sign-in-for-local-development",
                )?));
            }
            "check" => {
                return Ok(json!({
                    "configured": soundcloud::configured(),
                    "connected": soundcloud::token().is_ok(),
                    "external": soundcloud::testing_grant(),
                    "hasLinks": self.root.join(LINKS).is_file(),
                }));
            }
            "progress" | "cancel" => return Ok(upload::progress(action == "cancel")),
            _ => {}
        }
        let _guard = soundcloud::account()?;
        if action == "disconnect" {
            ensure!(v["confirm"] == true, "Confirm disconnecting SoundCloud.");
            let revoked = soundcloud::disconnect();
            if let Err(e) = fs::remove_file(self.root.join(LINKS))
                && e.kind() != std::io::ErrorKind::NotFound
            {
                bail!(
                    "Signed out here. Couldn’t remove the local links. Check the profile folder."
                );
            }
            revoked?;
            return Ok(Value::Null);
        }
        ensure!(
            matches!(action, "browse" | "link" | "unlink" | "upload" | "open"),
            "Unknown SoundCloud action."
        );
        let recording: Recording = field(v, "recording")?;
        let directory = self.take_dir(&recording.key)?;
        let info = recording.read(&directory)?;
        let links = Links::load(&self.root)?;
        let token = soundcloud::token()?;
        let owner = api::Account::read(&token)?;
        let linked = links.find(&owner, &recording);
        if action == "browse" {
            let tracks = api::list(&owner, &token)?;
            return Ok(json!({"account":owner,"tracks":tracks,"linked":linked}));
        }
        owner.check(&v["account"])?;
        ensure!(
            json!(linked) == v["expected"],
            "The link changed. Refresh your uploads first."
        );
        if action == "open" {
            let id = linked.context("This recording has no SoundCloud link.")?;
            let track = api::find(&owner, &token, id)?;
            let page = track
                .page
                .context("This upload has no SoundCloud page yet. Try again later.")?;
            return done(crate::https::open_link(&page));
        }
        if action == "upload" {
            ensure!(linked.is_none(), BUSY);
            let draft: upload::Draft = field(v, "draft")?;
            draft.check(info.frames)?;
            let transfer = upload::Transfer::begin();
            let audio = recording.audio(self, &directory, &info)?;
            let track = transfer.send(&owner, &token, audio, &draft)?;
            // Never turn a successful POST into a retry if only the local write failed.
            let saved = links
                .save(&self.root, &owner, recording, Some(&track))
                .is_ok();
            return Ok(json!({"track":track,"saved":saved}));
        }
        let track = if action == "link" {
            let id = v["track"].as_str().context("Choose an existing upload.")?;
            Some(api::find(&owner, &token, id)?)
        } else {
            ensure!(linked.is_some(), "This set has no SoundCloud link.");
            None
        };
        links
            .save(&self.root, &owner, recording, track.as_ref())
            .map_err(|_| anyhow!("Couldn’t save the SoundCloud link. Check the profile folder."))?;
        Ok(json!(track))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn recording() -> Recording {
        Recording {
            key: "take-1-aaaa".into(),
            frames: 48000,
            started: Some(1234),
        }
    }

    #[test]
    fn local_links_are_specific_to_the_account_and_recording_and_can_be_removed() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let owner = api::Account {
            urn: "soundcloud:users:8".into(),
            name: "Display name".into(),
        };
        let track = api::Track {
            urn: "soundcloud:tracks:9".into(),
            title: "Never cache".into(),
            sharing: None,
            page: None,
            duration: None,
            created: None,
        };
        Links::default().save(root, &owner, recording(), Some(&track))?;
        let contents = fs::read_to_string(root.join(LINKS))?;
        assert!(!contents.contains(&owner.name) && !contents.contains(&track.title));
        let saved = Links::load(root)?;
        assert_eq!(saved.find(&owner, &recording()), Some(track.urn.as_str()));
        let other = api::Account {
            urn: "soundcloud:users:7".into(),
            name: owner.name.clone(),
        };
        assert!(saved.find(&other, &recording()).is_none());
        assert!(
            saved
                .find(
                    &owner,
                    &Recording {
                        frames: 42,
                        ..recording()
                    }
                )
                .is_none()
        );
        assert!(
            saved
                .find(
                    &owner,
                    &Recording {
                        key: "take-2-bbbb".into(),
                        ..recording()
                    }
                )
                .is_none()
        );
        saved.save(root, &owner, recording(), None)?;
        assert!(Links::load(root)?.find(&owner, &recording()).is_none());
        fs::write(root.join(LINKS), b"corrupt")?;
        assert!(Links::load(root).is_err());
        assert_eq!(fs::read(root.join(LINKS))?, b"corrupt");
        Ok(())
    }

    #[test]
    fn only_matching_finalized_recordings_are_eligible() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path();
        let info = Info {
            frames: 48000,
            started: Some(1234),
            wav: true,
            replay: false,
            version: 1,
            actor: Actor::Solo,
            room_frame: None,
        };
        fs::write(path.join("checkpoint.json"), serde_json::to_vec(&info)?)?;
        assert!(recording().read(path).is_err());
        fs::write(path.join("take.json"), serde_json::to_vec(&info)?)?;
        assert!(recording().read(path).is_ok());
        assert!(
            Recording {
                started: None,
                ..recording()
            }
            .read(path)
            .is_err()
        );
        assert!(
            Recording {
                frames: 999,
                ..recording()
            }
            .read(path)
            .is_err()
        );
        Ok(())
    }
}
