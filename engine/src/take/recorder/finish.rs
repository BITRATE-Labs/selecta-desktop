//! Close runs after detaching the recorder. Publish the take only once the
//! writer has drained and every required sidecar is in place.
use super::*;

impl Recorder {
    /// Finish the files. An automatic recording without a sound or a flag is
    /// not kept, and reports no frames.
    pub fn close(mut self) -> Result<Info> {
        let end = self.end();
        // The last partial batch may wait only on close, after detaching
        // the recorder from the mixer. Always drain before finalizing.
        if self.batch.frames > 0 {
            let _ = self.tx.send(Note::Audio(self.batch));
        }
        if end != self.written {
            let _ = self.tx.send(Note::End(end));
        }
        drop(self.tx);
        let result = self
            .worker
            .join()
            .map_err(|_| anyhow!("Writer stopped unexpectedly"))
            .and_then(|v| v);
        let stats = WriterStats {
            drained: self.drained.load(Ordering::Relaxed),
            peak_backlog: self.peak_backlog,
            peak_notes: self.peak_notes,
        };
        let mut info = stats.check(&self.root, result, self.fault, end)?;
        if self.automatic && info.frames == 0 {
            return Ok(info);
        }
        self.notes.phrases.retain(|p| p.at <= end);
        self.notes.leaders.retain(|l| l.0 <= end);
        if matches!(info.actor, Actor::Dj(_)) {
            info.room_frame = Some(self.origin);
        }
        if self.replay {
            stats.save(&self.root, info.frames)?;
        }
        ensure!(info.frames > 0, "No audio clock was running");
        if self.replay {
            save_room(&self.root, &self.notes, &self.previews)?;
        } else if let Some(mut tracks) = self.tracks
            && !tracks.overflow
        {
            tracks.rows.retain_mut(|row| {
                if row.start >= end {
                    return false;
                }
                if row.end > end {
                    row.bars *= (end - row.start) as f64 / (row.end - row.start) as f64;
                    row.end = end;
                }
                true
            });
            // Optional metadata must never prevent publication of a playable WAV.
            if !tracks.rows.is_empty()
                && let Ok(bytes) = serde_json::to_vec(&tracks.rows)
            {
                let tmp = self.root.join("master-tracks.tmp");
                if fs::write(&tmp, bytes).is_ok() {
                    let _ = fs::rename(tmp, self.root.join("master-tracks.json"));
                }
            }
        }
        save_gaps(&self.root, "output-holds.json", &self.holds)?;
        save_gaps(&self.root, "output-recovery.json", &self.recovered)?;
        publish(&self.root, info)
    }
}

struct WriterStats {
    drained: u64,
    peak_backlog: u64,
    peak_notes: usize,
}
impl WriterStats {
    fn check(
        &self,
        root: &Path,
        result: Result<Info>,
        fault: Option<(&'static str, u64)>,
        end: u64,
    ) -> Result<Info> {
        let drained = self.drained;
        let fault = match &result {
            Err(e) => Some((e.to_string(), drained)),
            _ if fault.is_some() => fault.map(|(reason, at)| (reason.to_string(), at)),
            Ok(info) if info.frames != end => {
                Some(("Audio frame count mismatch".to_owned(), drained))
            }
            _ => None,
        };
        if let Some((why, at)) = fault {
            let detail = serde_json::json!({
              "reason":why, "at":at, "written_frames":drained,
              "peak_pending_frames":self.peak_backlog, "peak_notes":self.peak_notes
            });
            // Disk-full failures can prevent even the diagnostic write.
            // Never publish take.json if there was a gap.
            let _ = fs::write(root.join("incomplete.json"), detail.to_string());
            return Err(anyhow!(
                "Recording incomplete at {:.1} seconds. {why}",
                at as f64 / HZ
            ));
        }
        result
    }

    fn save(&self, root: &Path, frames: u64) -> Result<()> {
        fs::write(
            root.join("writer.json"),
            serde_json::to_vec_pretty(&serde_json::json!({
                "frames": frames, "peak_pending_frames": self.peak_backlog,
                "peak_notes":self.peak_notes, "batch_frames":FRAMES, "batches":BATCHES, "row_limit":ROWS,
                "note_limit":NOTES
            }))?,
        )?;
        Ok(())
    }
}

fn save_room(root: &Path, notes: &RoomNotes, previews: &HashMap<Id, Vec<[u8; 4]>>) -> Result<()> {
    if !notes.people.is_empty() || !notes.phrases.is_empty() {
        fs::write(root.join("room.json"), serde_json::to_vec_pretty(notes)?)?;
        let mut file = create_log(&root.join("overviews.json.gz"))?;
        serde_json::to_writer(&mut file, previews)?;
        end_log(file)?;
    }
    Ok(())
}

fn save_gaps(root: &Path, file: &str, gaps: &[(u64, u64)]) -> Result<()> {
    if !gaps.is_empty() {
        fs::write(root.join(file), serde_json::to_vec(gaps)?)?;
    }
    Ok(())
}

fn publish(root: &Path, info: Info) -> Result<Info> {
    let tmp = root.join("take.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(&info)?)?;
    fs::rename(tmp, root.join("take.json"))?;
    let _ = fs::remove_file(root.join("checkpoint.json"));
    let _ = fs::remove_file(root.join("phrases.jsonl"));
    Ok(info)
}
