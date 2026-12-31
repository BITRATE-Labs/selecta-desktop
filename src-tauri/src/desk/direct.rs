//! Native-only controls for sending a Stage picture and master audio to
//! VRCDN, Twitch and other RTMP services.
mod picture;
mod profiles;
use super::*;
pub(super) use picture::Picture;
use profiles::Book;
use std::sync::Weak;

/// Only the mixer thread writes audio. Move the existing partial block on a
/// room transition, independently of the OBS audio socket.
pub(super) struct Active {
    picture: Arc<Picture>,
    live: Weak<LiveMutex>,
}
impl Active {
    pub(super) fn failed(&self) -> bool {
        self.picture.report()["transport"]["state"] == "failed"
    }

    pub(super) fn follow(&mut self, next: &Arc<LiveMutex>) {
        if let Some(old) = self.live.upgrade() {
            let tap = old.lock().stream_send.take();
            next.lock().stream_send = tap;
        }
        self.live = Arc::downgrade(next);
    }
}
impl Drop for Active {
    fn drop(&mut self) {
        self.picture.stop();
        if let Some(live) = self.live.upgrade() {
            live.lock().stream_send = None;
        }
    }
}

impl Desk {
    pub(super) fn check_stream(&self) {
        self.expire_preview();
        if let Some(slot) = self.direct.try_lock()
            && let Some(active) = &*slot
        {
            active.picture.check();
        }
    }

    /// There is no persistent "on" state. An explicit start is required every
    /// time the app opens, even if there is only one saved profile.
    pub(crate) fn broadcast(&self, request: Value) -> Result<Value> {
        ensure!(
            request.get("agentRequest").is_none(),
            "Open Visuals to manage streams."
        );
        let action = request["action"]
            .as_str()
            .context("Choose a streaming action.")?;
        // Any window can reattach or stop safely, even if Visuals is disabled.
        match action {
            "status" => return self.stream_status(),
            #[cfg(test)]
            "rehearse" if self.qa == "look" => return self.rehearse_stream(),
            "stop" => {
                self.end_stream(&mut self.direct.lock());
                return Ok(Value::Null);
            }
            _ => {}
        }
        ensure!(
            crate::flags::on(crate::flags::Flag::Stage),
            "Visuals is unavailable."
        );
        if action == "start" {
            self.start_stream(&request)
        } else {
            self.stream_profiles(request)
        }
    }

    fn stream_status(&self) -> Result<Value> {
        let mut slot = self.direct.lock();
        let Some(active) = slot.as_ref() else {
            return Ok(Value::Null);
        };
        let report = active.picture.report();
        if report["transport"]["state"] == "failed" {
            self.end_stream(&mut slot);
        }
        Ok(report)
    }

    fn stream_profiles(&self, mut request: Value) -> Result<Value> {
        let slot = self.direct.lock();
        let action = request["action"].as_str();
        ensure!(
            matches!(action, Some("list" | "performance")) || slot.is_none(),
            "Stop the stream before changing profiles."
        );
        let mut book = Book::open(&self.root)?;
        match action {
            Some("list") => Ok(book.list()),
            Some("performance") => Ok(book.performance()),
            Some("choose") => book.choose(&self.root, &request),
            Some("save") => {
                let id = book.save(&self.root, request["profile"].take())?;
                Ok(json!({"id":id, "profiles":book.list()}))
            }
            Some("forget") => {
                book.forget(&self.root, field(&request, "id")?)?;
                Ok(book.list())
            }
            _ => bail!("Unknown streaming action."),
        }
    }

    /// Use the desktop's real Stage page and Master tap, but the test-only
    /// loopback destination. Never read a saved account or stream key.
    #[cfg(test)]
    fn rehearse_stream(&self) -> Result<Value> {
        let port = std::env::var("SELECTA_DESK_STREAM_PORT")?.parse::<u16>()?;
        ensure!(port > 0, "Missing receiver");
        let mode = self.mode.lock();
        let mut slot = self.direct.lock();
        ensure!(slot.is_none(), "Test stream already active");
        let session = mode.session()?;
        let mut stage = self.stage.lock();
        let link = stage.as_mut().context("Start Visuals first.")?;
        let (picture, tap) = Picture::local("simple", 3000, port);
        link.broadcast(&self.root, Some(picture.clone()))?;
        session.live.lock().stream_send = Some(tap);
        *slot = Some(Active {
            picture: picture.clone(),
            live: Arc::downgrade(&session.live),
        });
        Ok(picture.report())
    }

    fn start_stream(&self, request: &Value) -> Result<Value> {
        ensure!(
            request["confirm"] == true && self.qa.is_empty(),
            "Confirm Go live in Visuals."
        );
        // Session changes and restarts take these locks in the same order.
        let mode = self.mode.lock();
        ensure!(!self.updates.restarting(), "Selecta is restarting.");
        let mut slot = self.direct.lock();
        ensure!(slot.is_none(), "Stop the stream before changing profiles.");
        let session = mode.session()?;
        let book = Book::open(&self.root)?;
        let mut stage = self.stage.lock();
        let link = stage.as_mut().context("Start Visuals first.")?;
        let id = field(request, "id")?;
        if request.get("revision").is_some() || request["automatic"] == true {
            book.reviewed(request)?;
        }
        if request["automatic"] == true {
            ensure!(book.automatic(id), "Review the selected stream again.");
        }
        let (profile, targets) = book.take(id)?;
        let (picture, tap) = Picture::new(profile, targets);
        link.broadcast(&self.root, Some(picture.clone()))?;
        session.live.lock().stream_send = Some(tap);
        *slot = Some(Active {
            picture: picture.clone(),
            live: Arc::downgrade(&session.live),
        });
        Ok(picture.report())
    }
    fn end_stream(&self, slot: &mut Option<Active>) {
        if slot.take().is_some()
            && let Some(stage) = self.stage.lock().as_mut()
        {
            let _ = stage.broadcast(&self.root, None);
        }
    }
}

#[test]
fn even_an_explicit_restart_waits_for_a_stream_to_stop() {
    let (_root, desk) = super::agent::tests::desk("stream-restart");
    let (picture, _tap) = Picture::local("simple", 2500, 1);
    *desk.direct.lock() = Some(Active {
        picture,
        live: Weak::new(),
    });
    for when_idle in [false, true] {
        let error = desk
            .command(json!({"cmd":"updates", "action":"restart", "whenIdle":when_idle}))
            .unwrap_err();
        assert!(error.to_string().contains("Stop the stream"), "{error}");
        assert!(!desk.updates.restarting());
    }
    desk.broadcast(json!({"action":"stop"})).unwrap();
    assert!(
        desk.broadcast(json!({"action":"status"}))
            .unwrap()
            .is_null()
    );
}
