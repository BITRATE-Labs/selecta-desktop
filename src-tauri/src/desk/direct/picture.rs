//! The renderer and the transport share only this bounded, one-way media
//! path. A page receives its format, acknowledgements and keyframe requests.
use super::*;
use crate::broadcast::{Block, Broadcast, Status, Target, overall};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use profiles::Profile;
use std::time::Instant;

static GENERATION: AtomicU64 = AtomicU64::new(1);
const NO_ENCODER: &str =
    "No working hardware H.264 encoder. Close other encoders or use Spout with OBS.";
const LOST: &str = "The picture stopped. Check Visuals and start the stream again.";
const MAX_MESSAGE: usize = 4 * 1024 * 1024;

struct Waiting {
    targets: Vec<Target>,
    audio: crossbeam_channel::Receiver<Block>,
}
impl Waiting {
    fn publish(self, format: &Profile) -> Result<Broadcast> {
        let (w, h) = crate::broadcast::video_size(format.kbps)
            .context("Choose a supported stream format.")?;
        // Never send audio that accumulated while the page was loading.
        for _ in 0..self.audio.len() {
            let _ = self.audio.try_recv();
        }
        Broadcast::start(self.targets, self.audio, w, h, format.fps, format.kbps)
    }
}
struct Pipeline {
    waiting: Option<Waiting>,
    sender: Option<Broadcast>,
    last: Instant,
    skipped: u64,
    /// The page reported an encoder that failed.
    broken: bool,
    fault: Option<String>,
}
impl Pipeline {
    // Startup may have to load a cold driver. Once connected, the sound goes
    // on without the page: the sender repeats the last picture until another
    // page draws. This runs even if the UI has stopped polling.
    fn expire(&mut self, now: Instant) {
        let quiet = now.saturating_duration_since(self.last).as_secs();
        if self.waiting.is_some() && quiet >= 30 {
            let reason = if self.broken { NO_ENCODER } else { LOST };
            selecta_room::logs::line(&format!("stream: not started. {reason}"));
            self.stop(Some(reason.into()));
        } else if let Some(sender) = &self.sender
            && quiet >= 12
        {
            let status = overall(&sender.status());
            if status.state == "failed" {
                self.stop(status.error);
            }
        }
    }
    fn stop(&mut self, fault: Option<String>) {
        self.waiting.take();
        if let Some(sender) = self.sender.take() {
            sender.stop();
        }
        self.fault = fault;
    }
    fn begin(&mut self, format: &Profile, description: &[u8]) {
        let first = self.waiting.take();
        let starting = first.is_some();
        if let Some(waiting) = first {
            self.sender = waiting.publish(format).ok();
            self.last = Instant::now();
        }
        let ready = self
            .sender
            .as_ref()
            .is_some_and(|s| s.video_config(description));
        if starting && !ready {
            self.stop(Some(
                "Can't start the video stream. Check your encoding settings.".into(),
            ));
        }
    }
}

/// Parse and decode outside the pipeline lock. Only the matching page may
/// report skips or a failed encoder.
struct Message<'a> {
    kind: &'a str,
    at: u64,
    skipped: u32,
    bytes: Vec<u8>,
}
impl<'a> Message<'a> {
    fn read(text: &'a str, current: u64) -> Option<Self> {
        if text.len() > MAX_MESSAGE {
            return None;
        }
        let mut fields = text.strip_prefix("video ")?.splitn(5, ' ');
        if fields.next()?.parse::<u64>().ok()? != current {
            return None;
        }
        let kind = fields.next()?;
        let at = fields.next()?.parse().ok()?;
        let skipped = fields.next()?.parse().ok()?;
        let bytes = match kind {
            "error" => Vec::new(),
            "config" | "key" | "delta" => STANDARD.decode(fields.next()?).ok()?,
            _ => return None,
        };
        Some(Self {
            kind,
            at,
            skipped,
            bytes,
        })
    }
}

pub(in crate::desk) struct Picture {
    format: Profile,
    pub id: u64,
    pub venue: usize,
    missed: Arc<AtomicU64>,
    pipeline: Mutex<Pipeline>,
}
impl Picture {
    pub(super) fn new(format: Profile, targets: Vec<Target>) -> (Arc<Self>, Box<MasterSend>) {
        let (tx, audio) = crossbeam_channel::bounded(crate::broadcast::TAP_BLOCKS);
        let missed = Arc::new(AtomicU64::default());
        let tap = Box::new(MasterSend::new(tx, missed.clone()));
        let picture = Self {
            id: GENERATION.fetch_add(1, Ordering::Relaxed),
            venue: usize::from(format.venue == "orbit"),
            format,
            missed,
            pipeline: Mutex::new(Pipeline {
                waiting: Some(Waiting { targets, audio }),
                sender: None,
                last: Instant::now(),
                skipped: 0,
                broken: false,
                fault: None,
            }),
        };
        (Arc::new(picture), tap)
    }
    #[cfg(test)]
    pub(in crate::desk) fn local(
        venue: &str,
        kbps: u32,
        port: u16,
    ) -> (Arc<Self>, Box<MasterSend>) {
        use crate::broadcast::Service;
        let server = format!("rtmp://127.0.0.1:{port}/live");
        let format = serde_json::from_value(json!({"id":1,"name":"Rehearsal","venue":venue,
            "kbps":kbps,"outputs":[{"service":"custom","server":server}]}))
        .unwrap();
        let target = Target {
            service: Service::Custom,
            address: Service::Custom.address(Some(&server)).unwrap(),
            key: String::from("probe").into(),
        };
        Self::new(format, vec![target])
    }
    pub(super) fn stop(&self) {
        self.pipeline.lock().stop(None);
    }
    pub(super) fn check(&self) {
        if let Some(mut pipe) = self.pipeline.try_lock() {
            pipe.expire(Instant::now());
        }
    }
    pub fn fps(&self) -> u32 {
        self.format.fps
    }
    pub fn command(&self) -> String {
        format!(
            "cast {} {} {} {}",
            self.id,
            self.format.kbps,
            self.fps(),
            self.format.keyframe_ms()
        )
    }
    /// Only accept messages from the current encoder. Never echo codec errors
    /// or any user data. AVC and its configuration are validated by the sender.
    pub fn receive(&self, text: &str) -> Option<String> {
        let Message {
            kind,
            at,
            skipped,
            bytes,
        } = Message::read(text, self.id)?;
        let mut pipe = self.pipeline.lock();
        pipe.expire(Instant::now());
        if pipe.waiting.is_none() && pipe.sender.is_none() {
            return None;
        }
        if kind == "error" {
            // The page tries again by itself, and the sound does not wait.
            pipe.broken = true;
            return None;
        }
        pipe.skipped = pipe.skipped.saturating_add(skipped.into());
        if kind == "config" {
            if pipe.waiting.is_some() {
                self.missed.store(0, Ordering::Relaxed);
            }
            pipe.begin(&self.format, &bytes);
            return None;
        }
        let sender = pipe.sender.as_ref()?;
        let accepted = sender.video(at as f64 / 1000., kind == "key", bytes);
        let key = sender.need_keyframe();
        if accepted {
            pipe.last = Instant::now();
        }
        Some(format!("ack {} {} {}", self.id, at, u8::from(key)))
    }
    /// Before the encoder supplies its configuration, last is just the
    /// startup deadline's anchor. It is not evidence the page drew a frame.
    pub fn last_progress(&self) -> Option<Instant> {
        let pipe = self.pipeline.lock();
        pipe.sender.as_ref().map(|_| pipe.last)
    }
    pub(in crate::desk) fn report(&self) -> Value {
        let mut pipe = self.pipeline.lock();
        pipe.expire(Instant::now());
        // Every destination waits for the same first picture.
        let outputs = pipe.sender.as_ref().map(Broadcast::status);
        let mut status = overall(outputs.as_deref().unwrap_or(&[Status {
            state: "starting",
            ..Status::default()
        }]));
        if let Some(reason) = &pipe.fault {
            status.state = "failed";
            status.error = Some(reason.clone());
        }
        json!({"profile": self.format,"transport":status,"outputs":outputs.unwrap_or_default(),"missed":self.missed.load(Ordering::Relaxed),
            "skipped":pipe.skipped,"age":pipe.last.elapsed().as_millis() as u64})
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn the_native_check_disarms_a_stalled_start_without_a_status_request() {
        let (picture, _tap) = Picture::local("simple", 2500, 1);
        picture.pipeline.lock().last -= Duration::from_secs(23);
        picture.check();
        assert!(picture.pipeline.lock().waiting.is_some());
        assert_eq!(picture.last_progress(), None);
        picture.pipeline.lock().last -= Duration::from_secs(10);
        picture.check();
        assert!(picture.pipeline.lock().waiting.is_none());
        assert_eq!(picture.pipeline.lock().fault.as_deref(), Some(LOST));
    }

    #[test]
    fn a_running_stream_outlives_its_encoder_and_its_page() {
        let (picture, _tap) = Picture::local("simple", 2500, 1);
        let say = |body: &str| picture.receive(&format!("video {} {body}", picture.id));
        let config = STANDARD.encode([
            1, 100, 0, 31, 255, 225, 0, 4, 0x67, 100, 0, 31, 1, 0, 2, 0x68, 1,
        ]);
        let _ = say("error 0 0 -");
        assert!(picture.pipeline.lock().waiting.is_some());
        let _ = say(&format!("config 0 0 {config}"));
        assert!(say("key 5000 0 AAAAAmUB").is_some());
        let _ = say("error 0 0 -");
        let _ = say("config 0 0 AQID");
        picture.pipeline.lock().last -= Duration::from_secs(600);
        picture.check();
        assert_eq!(picture.report()["transport"]["error"], Value::Null);
        // Another encoder goes on in the same stream.
        let _ = say(&format!("config 0 0 {config}"));
        assert!(say("key 9000 0 AAAAAmUB").is_some());
        assert!(picture.last_progress().unwrap().elapsed() < Duration::from_secs(5));
        picture.stop();
    }

    #[test]
    fn a_start_without_any_encoder_says_so() {
        let (picture, _tap) = Picture::local("simple", 2500, 1);
        let _ = picture.receive(&format!("video {} error 0 0 -", picture.id));
        picture.pipeline.lock().last -= Duration::from_secs(31);
        picture.check();
        assert_eq!(picture.pipeline.lock().fault.as_deref(), Some(NO_ENCODER));
    }

    #[test]
    fn a_late_encoder_cannot_put_the_dj_on_air_after_startup_expired() {
        let (picture, _tap) = Picture::local("simple", 3500, 1);
        picture.pipeline.lock().last -= Duration::from_secs(32);
        let _ = picture.receive(&format!("video {} config 0 0 ZmFrZQ==", picture.id));
        let pipe = picture.pipeline.lock();
        assert_eq!(pipe.fault.as_deref(), Some(LOST));
        assert!(pipe.waiting.is_none() && pipe.sender.is_none());
    }

    #[test]
    fn unknown_messages_do_not_count_as_dropped_frames_or_start_a_stream() {
        let (picture, _tap) = Picture::local("simple", 2500, 1);
        for body in [
            "unknown 12 5 AQ==",
            "delta 12 5 @",
            "config 0 1",
            "key -1 3 AQ==",
        ] {
            let text = format!("video {} {body}", picture.id);
            assert!(picture.receive(&text).is_none());
        }
        let pipe = picture.pipeline.lock();
        assert!(pipe.waiting.is_some() && pipe.sender.is_none());
        assert_eq!(pipe.skipped, 0);
    }

    #[test]
    fn an_old_page_cannot_kill_a_new_stream_or_change_its_counters() {
        let (old, _prior) = Picture::local("simple", 3500, 1);
        let (now, _current) = Picture::local("orbit", 5000, 1);
        let _ = now.receive(&format!("video {} error 0 123 -", old.id));
        let status = now.report();
        assert_eq!(status["transport"]["state"], "starting");
        assert_eq!(status["skipped"], 0);
        assert!(now.pipeline.lock().waiting.is_some());
    }
}
