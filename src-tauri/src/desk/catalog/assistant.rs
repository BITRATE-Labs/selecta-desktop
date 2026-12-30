//! The in-app assistant has no loopback listener, file path or API credential.
//! Only selected local excerpts leave the desk, never a room or borrowed buffer.
use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};

mod levels;
mod schedule;

const CLIP: usize = RATE as usize * 12;

fn pcm(frames: &[Stereo], start: usize, length: usize) -> Result<(String, usize)> {
    ensure!(
        start < frames.len() && (3..=CLIP).contains(&length),
        "Choose a point in this track"
    );
    let selected = &frames[start..frames.len().min(start + length)];
    let mut bytes = Vec::with_capacity(selected.len() / 3 * 2);
    // 48 kHz stereo to 16 kHz mono. Average each group before decimating.
    for part in selected.as_chunks::<3>().0 {
        let sample = part.iter().map(|p| p[0] + p[1]).sum::<f32>() / 6.;
        bytes.extend_from_slice(&((sample.clamp(-1., 1.) * 32767.).round() as i16).to_le_bytes());
    }
    ensure!(!bytes.is_empty(), "The selection is empty");
    Ok((STANDARD.encode(&bytes), bytes.len() / 2 * 3))
}

impl Desk {
    fn assistant_audio(&self, windows: &[Value]) -> Result<Vec<Value>> {
        ensure!(windows.len() <= 4, "Choose up to four short sections");
        let Some(first) = windows.first() else {
            return Ok(vec![]);
        };
        let id: Id = field(first, "id")?;
        let entry = self.lib.lookup(id)?;
        ensure!(
            entry.path.is_file() && !self.data.lock().catalog.protected(id),
            "Choose an unlocked local file"
        );
        ensure!(
            !self.private_sound(&entry)?,
            "Private tracks stay on this computer"
        );
        let clip = self.lib.load(id)?;
        ensure!(clip.id == id && clip.lost == 0, "This edit is incomplete");
        let mut clips = Vec::new();
        for window in windows {
            ensure!(
                field::<Id>(window, "id")? == id,
                "Choose sections of one track at a time"
            );
            let at = field::<usize>(window, "at")?;
            let (pcm, used) = pcm(&clip.data, at, field(window, "length")?)?;
            let label = levels::label(at, &clip.data[at..at + used]);
            clips.push(json!({"label":label, "pcm":pcm}));
        }
        ensure!(
            !self.data.lock().catalog.protected(id),
            "This track is now private"
        );
        Ok(clips)
    }

    fn assistant_step(&self, member: &str, v: &Value) -> Result<Value> {
        let context = v["context"]
            .as_str()
            .filter(|c| c.len() <= 192000)
            .context("Shorten the question")?;
        let windows = v["clips"].as_array().context("Choose audio windows")?;
        if !windows.is_empty() {
            ensure!(
                v["approved"] == true && self.services.assistant(member, None)?["enabled"] == true,
                "Approve this audio selection first"
            );
        }
        let clips = self.assistant_audio(windows)?;
        self.services
            .assistant(member, Some(&json!({"context":context,"clips":clips})))
    }

    fn assistant_history(&self, member: &str, v: &Value) -> Result<Value> {
        ensure!(self.qa.is_empty(), "Test profiles stay offline");
        let epoch = field::<u64>(v, "epoch")?;
        let current = || {
            self.native
                .state
                .lock()
                .clone()
                .filter(|e| e.epoch == epoch)
        };
        let library = current().context("The linked library changed")?;
        let rows = crate::exchange::snapshot::sessions(
            &self.app_dir,
            &self.root,
            &library.file,
            &library.stamp,
        )?;
        ensure!(
            current().is_some() && self.services.selecta_member().as_deref() == Some(member),
            "The account or linked library changed"
        );
        Ok(rows)
    }

    pub(in crate::desk) fn assistant_request(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let member = v["member"].as_str().context("Sign in to Selecta")?;
        let op = v["op"].as_str().context("Choose an assistant action")?;
        if op == "assistant_access" {
            return self.services.assistant(member, None);
        }
        // A local stop must still work with the network down, and advancing
        // the mixer lease should not make an external request every second.
        if op == "assistant_clock" {
            return self.assistant_clock(member, v);
        }
        if op == "assistant_step" {
            return self.assistant_step(member, v);
        }
        ensure!(
            self.services.assistant(member, None)?["enabled"] == true,
            "Assistant access changed"
        );
        ensure!(
            self.services.selecta_member().as_deref() == Some(member),
            "The account changed"
        );
        match op {
            "assistant_history" => self.assistant_history(member, v),
            "assistant_settings" => self.assistant_settings(None),
            "assistant_setting" if v["approved"] == true => self.assistant_settings(Some(v)),
            "assistant_moves" if v["approved"] == true => self.assistant_moves(v),
            "assistant_plan" if v["approved"] == true => self.assistant_plan(v),
            _ => bail!("Choose an available assistant action"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn assistant_excerpts_require_one_unlocked_local_copy_and_approval() -> Result<()> {
        let (_root, desk) = crate::desk::agent::tests::desk("assistant-audio");
        let ids: Vec<_> = desk.lib.entries.read().keys().copied().collect();
        let excerpt = |n: usize| json!({"id":ids[n],"at":0,"length":2400});
        let clip = excerpt(0);
        let result = desk.assistant_audio(std::slice::from_ref(&clip))?;
        assert_eq!(result[0]["label"], "Source seconds 0.0000 to 0.0500");
        assert_eq!(
            STANDARD.decode(result[0]["pcm"].as_str().unwrap())?.len(),
            1600
        );
        assert_eq!(result[0].as_object().unwrap().len(), 2);
        assert!(desk.assistant_audio(&[clip.clone(), excerpt(1)]).is_err());
        assert!(desk.assistant_audio(&vec![clip.clone(); 5]).is_err());
        assert!(
            desk.assistant_request(
                &json!({"op":"assistant_step","member":"unknown","context":"review","clips":[clip]})
            )
            .is_err()
        );
        desk.data
            .lock()
            .catalog
            .lock_file(ids[0].to_string(), LockSource::Track);
        assert!(desk.assistant_audio(&[clip]).is_err());
        Ok(())
    }

    #[test]
    fn excerpts_preserve_source_offsets_and_bound_the_last_group() {
        let mut data = vec![[0., 0.]; 9];
        data.extend([
            [1., 1.],
            [1., 1.],
            [1., 1.],
            [1., -1.],
            [0., 0.],
            [0., 0.],
            [1., 1.],
        ]);
        let (sound, length) = pcm(&data, 9, CLIP).unwrap();
        assert_eq!(length, 6);
        assert_eq!(STANDARD.decode(sound).unwrap(), [255, 127, 0, 0]);
        assert!(pcm(&data, 0, CLIP + 1).is_err());
        assert!(pcm(&data, data.len(), 3).is_err());
        assert!(pcm(&data, data.len() - 1, 3).is_err());
    }
}
