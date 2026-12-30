//! Manage recovery independently for the page, capture and graphics device.
//! Every window and Spout operation stays on this venue's thread.
use super::page::View;
use super::sender::{Capture, Graphics, Sender};
use super::*;

pub(super) fn run(plan: &Plan, data: &Path, shared: &Arc<Shared>) -> Win<()> {
    let _queue: DispatcherQueueController = unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        // Windows draws nothing for a screen that went dark, and a DJ on a
        // controller does not touch the mouse. Ends with this thread.
        SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED);
        CreateDispatcherQueueController(DispatcherQueueOptions {
            dwSize: size_of::<DispatcherQueueOptions>() as u32,
            threadType: DQTYPE_THREAD_CURRENT,
            apartmentType: DQTAT_COM_NONE,
        })?
    };
    let mut output = Renderer::new();
    while !shared.stopped() {
        output.update_sender(plan, shared);
        if let Err(e) = output.prepare(plan, data, shared) {
            shared.fault(told(&e));
            let until = Instant::now() + RETRY;
            while Instant::now() < until && !shared.stopped() {
                turn(Duration::from_millis(20));
            }
            // The failed device or page can stay dead. Let the watch replace it.
        } else {
            turn(Duration::from_millis(20));
        }
        output.present(shared);
    }
    Ok(())
}

// A direct stream encodes its own page. Only ask Windows for a copy when
// the desk is actually showing that page. Allow for a missed monitor poll.
fn needs_capture(shared: &Shared, sharing: bool) -> bool {
    sharing
        || shared.cast.lock().is_none()
        || shared
            .looked
            .lock()
            .is_some_and(|(at, _)| at.elapsed() < RETRY * 2)
}

struct Renderer {
    // Drop the page before its layers, and capture before its graphics device.
    view: Option<View>,
    canvas: Option<Canvas>,
    capture: Option<Capture>,
    sender: Option<Sender>,
    // Releasing the last device reference can block the encoder for seconds.
    // Keep just the device and context while this venue is still broadcasting.
    graphics: Option<Graphics>,
    began: Instant,
    retry_sender: Instant,
    watch: Watch,
    seen: Seen,
    drawn: bool,
}

impl Renderer {
    fn new() -> Self {
        let began = Instant::now();
        Self {
            view: None,
            canvas: None,
            capture: None,
            sender: None,
            graphics: None,
            began,
            retry_sender: began,
            watch: Watch::default(),
            seen: Seen::default(),
            drawn: false,
        }
    }

    fn update_sender(&mut self, plan: &Plan, shared: &Shared) {
        let sharing = shared.share.load(Ordering::Acquire);
        let capture = needs_capture(shared, sharing);
        if self
            .sender
            .as_ref()
            .is_some_and(|s| !capture || s.sharing() != sharing)
        {
            (self.capture, self.sender) = (None, None);
            self.seen = Seen::default();
            self.watch.renewed(self.began.elapsed());
        }
        #[cfg(test)]
        if shared.lose_both.swap(false, Ordering::AcqRel) {
            (self.capture, self.view) = (None, None);
            self.watch.renewed(self.began.elapsed());
            if let Some(sender) = &self.sender {
                sender.lose();
            }
        }
        if capture && self.sender.is_none() && Instant::now() >= self.retry_sender {
            match Sender::open(plan, shared, &mut self.graphics, sharing) {
                Ok(sender) => self.sender = Some(sender),
                Err(e) => {
                    shared.fault(told(&e));
                    self.retry_sender = Instant::now() + RETRY;
                }
            }
        }
    }

    fn prepare(&mut self, plan: &Plan, data: &Path, shared: &Arc<Shared>) -> Win<()> {
        if self.canvas.is_none() {
            self.canvas = Some(Canvas::new(plan.size())?);
        }
        let Some(canvas) = &self.canvas else {
            return Err(E_FAIL.into());
        };
        if self.view.is_none() {
            let url = shared.url.lock().clone();
            self.view = Some(View::open(plan, canvas, &url, data, shared)?);
            self.drawn = false;
        }
        let Some(view) = &self.view else {
            return Err(E_FAIL.into());
        };
        view.route(shared)?;
        // Windows retains memory for each capture even after it is closed.
        // Keep it across page changes. Recreate cannot switch devices.
        if self.capture.is_none()
            && view.drawn.get()
            && let Some(sender) = &self.sender
        {
            match sender.capture(canvas, plan.size()) {
                Ok(capture) => self.capture = Some(capture),
                Err(_) if !sender.sharing() && shared.cast.lock().is_some() => {
                    // A failed local preview cannot stall the encoder's page.
                    self.sender = None;
                    self.retry_sender = Instant::now() + RETRY;
                }
                Err(e) => return Err(e),
            }
        }
        Ok(())
    }

    fn direct_progress(&self, picture: &direct::Picture) -> Option<Duration> {
        picture
            .last_progress()
            .map(|t| t.saturating_duration_since(self.began))
    }

    fn present(&mut self, shared: &Shared) {
        let Some(view) = &self.view else { return };
        let Some(sender) = &mut self.sender else {
            // VRCDN uses the page directly, without a capture or Spout sender.
            self.seen.arrived = shared
                .cast
                .lock()
                .as_ref()
                .and_then(|p| self.direct_progress(p));
            self.seen.gone = view.gone.get();
            if self.watch.step(self.began.elapsed(), self.seen) == Step::Page {
                self.view = None;
                self.watch.renewed(self.began.elapsed());
            }
            return;
        };
        self.seen.lost = sender.lost(shared);
        self.seen.gone = view.gone.get();
        // Drain even a blank frame. The first capture can predate drawing.
        let new = self.capture.as_ref().and_then(Capture::newest);
        let showing = std::mem::replace(&mut self.drawn, view.drawn.get());
        if showing
            && !self.seen.gone
            && !self.seen.lost
            && let Some((_kept, picture)) = new
            && sender.drawn(&picture).unwrap_or(true)
        {
            let now = self.began.elapsed();
            self.seen.arrived = Some(now);
            if sender.send(&picture, shared).unwrap_or(false) {
                self.seen.refused = None;
                shared.frames.fetch_add(1, Ordering::Relaxed);
                shared.state.lock().last = Some(Instant::now());
                shared.fault(String::new());
            } else {
                self.seen.refused.get_or_insert(now);
            }
        }
        // A private capture can stall independently of a healthy stream.
        // Its watchdog must never restart a page still delivering pictures.
        if !sender.sharing()
            && let Some(picture) = shared.cast.lock().as_ref()
        {
            self.seen.arrived = self.direct_progress(picture);
        }
        self.recover(shared);
    }

    fn recover(&mut self, shared: &Shared) {
        match self.watch.step(self.began.elapsed(), self.seen) {
            Step::Wait => {}
            Step::Sender => {
                shared.fault("The graphics device was lost".into());
                (self.capture, self.sender, self.graphics) = (None, None, None);
                self.seen.refused = None;
            }
            Step::Page => {
                // Hold the last picture for receivers while replacing only the page.
                shared.fault("The page stopped".into());
                self.view = None;
                if !self.seen.gone {
                    (self.capture, self.canvas) = (None, None);
                }
            }
        }
    }
}

#[test]
fn direct_capture_only_runs_while_watched_or_shared() {
    let shared = Shared::default();
    let (picture, _audio) = direct::Picture::local("simple", 3000, 1);
    *shared.cast.lock() = Some(picture);
    assert!(!needs_capture(&shared, false));
    *shared.looked.lock() = Some((Instant::now(), 30));
    assert!(needs_capture(&shared, false));
    *shared.looked.lock() = Some((Instant::now() - 3 * RETRY, 30));
    assert!(!needs_capture(&shared, false));
    assert!(needs_capture(&shared, true));
    *shared.cast.lock() = None;
    assert!(needs_capture(&shared, false));
}

#[test]
fn a_direct_stream_waiting_for_its_first_picture_gets_the_full_startup_window() {
    let (picture, _audio) = direct::Picture::local("simple", 3000, 1);
    let mut output = Renderer::new();
    output.seen.arrived = output.direct_progress(&picture);
    for seconds in [10, 12, 29] {
        assert_eq!(
            output.watch.step(Duration::from_secs(seconds), output.seen),
            Step::Wait
        );
    }
    assert_eq!(
        output.watch.step(Duration::from_secs(30), output.seen),
        Step::Page
    );
}
