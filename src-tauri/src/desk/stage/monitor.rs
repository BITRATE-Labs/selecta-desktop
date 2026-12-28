//! A local look at the actual Program while the DJ decides. A preview has
//! no stream key, audio tap, encoder or public sender. The same page can
//! then serve the stream, Spout, or both.
use super::*;

static NEXT: AtomicU64 = AtomicU64::new(1);
const GRACE: Duration = Duration::from_secs(12);

pub(super) struct Warm {
    pub(super) venue: usize,
    id: u64,
    seen: Instant,
}

impl Link {
    // An open server or a private Program preview has no outside viewer.
    pub(in crate::desk) fn sending_output(&self) -> bool {
        self.clients() != 0
            || self.shared.clips.load(Ordering::Acquire) != 0
            || self
                .outputs
                .iter()
                .any(|o| o.shares() && o.report()["sending"] == true)
    }

    pub(super) fn warm(&mut self, root: &Path, venue: usize) -> Result<u64> {
        ensure!(self.direct.is_none(), "A stream is already running.");
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        self.preview = Some(Warm {
            id,
            venue,
            seen: Instant::now(),
        });
        self.refresh(root);
        if !self.outputs.iter().any(|o| o.plan.index() == venue) {
            self.preview = None;
            bail!("Cannot open the Program monitor.");
        }
        Ok(id)
    }

    fn refresh(&mut self, root: &Path) {
        let (needs, rate, clear) = self.requested;
        self.send(root, needs, rate, clear);
    }

    pub(super) fn watching(&mut self, id: u64, index: usize) -> Result<()> {
        let preview = self
            .preview
            .as_mut()
            .filter(|p| p.venue == index && p.id == id);
        preview.context("Preview closed.")?.seen = Instant::now();
        Ok(())
    }

    // A late unmount must not close a newer dialog or an output that
    // another consumer has picked up in the meantime.
    pub(super) fn release(&mut self, root: &Path, id: u64) -> bool {
        if !self.preview.as_ref().is_some_and(|p| p.id == id) {
            return false;
        }
        self.preview = None;
        self.refresh(root);
        self.temporary && self.direct.is_none()
    }

    fn expired(&self) -> Option<u64> {
        self.preview
            .as_ref()
            .filter(|p| p.seen.elapsed() >= GRACE)
            .map(|p| p.id)
    }
}

impl Desk {
    pub(super) fn preview_request(
        self: &Arc<Self>,
        slot: &mut Option<Link>,
        v: &Value,
        assets: Assets,
        app: tauri::AppHandle,
    ) -> Result<Value> {
        ensure!(
            v.get("agentRequest").is_none(),
            "Open the preview in Selecta."
        );
        if let Some(id) = v["dismiss"].as_u64() {
            if slot.as_mut().is_some_and(|s| s.release(&self.root, id)) {
                slot.take();
            }
            return Ok(Value::Null);
        }
        let venue = VENUES
            .iter()
            .position(|name| v["preview"] == *name)
            .context("Unknown venue")?;
        let shows = self.visuals.shows().context("Program is unavailable.")?;
        if shows[VENUES[venue]].is_null() {
            return Ok(json!({"empty": true}));
        }
        let id = if let Some(link) = slot {
            link.warm(&self.root, venue)?
        } else {
            let mut link = Link::start(
                &self.root,
                Arc::downgrade(self),
                assets,
                window::Feed::new(app),
            )?;
            link.temporary = true;
            let id = link.warm(&self.root, venue)?;
            *slot = Some(link);
            id
        };
        Ok(json!({"lease": id}))
    }

    // A reloaded or crashed window cannot leave an unobserved renderer behind.
    pub(in crate::desk) fn expire_preview(&self) {
        if let Some(mut slot) = self.stage.try_lock()
            && let Some(link) = slot.as_mut()
            && let Some(id) = link.expired()
            && link.release(&self.root, id)
        {
            slot.take();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_private_preview_never_claims_a_sender_and_survives_monitor_refresh() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let (_desk, mut link) = super::super::tests::start_stage(root);
        link.temporary = true;
        let first = link.warm(root, 0)?;
        link.send(root, [Need::Used; 2], 60, false);
        assert!(link.direct.is_none());
        assert_eq!(link.sent(), [None, None]);
        assert_eq!(link.outputs.len(), 1);
        assert!(!link.outputs[0].shares());
        let next = link.warm(root, 1)?;
        assert!(!link.release(root, first));
        assert!(link.watching(first, 1).is_err());
        assert!(link.watching(next, 0).is_err());
        assert_eq!(link.outputs.len(), 1);
        link.preview.as_mut().unwrap().seen -= GRACE;
        assert_eq!(link.expired(), Some(next));
        link.watching(next, 1)?;
        assert_eq!(link.expired(), None);
        assert!(link.release(root, next));
        assert!(link.outputs.is_empty());
        Ok(())
    }

    #[test]
    fn preview_release_cannot_stop_spout_or_an_approved_stream() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let (_desk, mut link) = super::super::tests::start_stage(root);
        let needs = [Need::Used, Need::Nobody];
        link.send(root, needs, 60, false);
        let id = link.warm(root, 0)?;
        assert!(link.sent()[0].is_some());
        assert_eq!(link.outputs.len(), 1);
        let (picture, _tap) = direct::Picture::local("simple", 3000, 1);
        link.broadcast(root, Some(picture))?;
        assert!(!link.release(root, id));
        assert_eq!(link.outputs.len(), 1);
        assert!(link.outputs[0].shares());
        assert!(link.direct.is_some());
        link.send(root, [Need::Nobody; 2], 30, false);
        assert!(link.direct.is_some());
        assert_eq!(link.outputs.len(), 1);
        assert!(!link.outputs[0].shares());
        link.broadcast(root, None)?;
        assert!(link.outputs.is_empty());
        Ok(())
    }

    #[test]
    fn preview_failure_cannot_displace_an_existing_sender() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let (_desk, mut link) = super::super::tests::start_stage(root);
        link.send(root, [Need::Nobody, Need::Used], 30, false);
        link.full = true;
        assert!(link.warm(root, 0).is_err());
        assert_eq!(link.outputs.len(), 1);
        let [first, second] = link.sent();
        assert!(first.is_none());
        assert!(second.is_some());
        Ok(())
    }
}
