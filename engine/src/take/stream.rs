//! Recorded stereo playback. A small pool of reusable pages follows the
//! listener. Only the reader owns the WAV files. The audio thread never asks
//! the disk for samples, waits for a seek or advances through a missing page.
use super::*;
use crossbeam_channel::{Receiver, TryRecvError, bounded};
use excerpt::RecordingAudio;
use std::sync::atomic::{AtomicU64, Ordering};

const PAGE: u32 = RATE;
const PAGES: usize = 6;
const READ_ERROR: &str =
    "Couldn’t read the recording. Check the drive and press Listen to try again.";

struct Page {
    request: u64,
    start: u32,
    data: Vec<Stereo>,
    failed: bool,
}

impl Page {
    fn new() -> Self {
        Self {
            request: 0,
            start: 0,
            data: Vec::with_capacity(PAGE as usize),
            failed: false,
        }
    }

    fn contains(&self, at: u32) -> bool {
        self.start <= at && ((at - self.start) as usize) < self.data.len()
    }

    fn read(&mut self, audio: &mut RecordingAudio, request: u64, start: u32) -> Result<u32> {
        self.request = request;
        self.start = start;
        self.data.clear();
        self.failed = false;
        let end = start.saturating_add(PAGE).min(audio.frames());
        if start < end {
            audio.scan(start, end, |_, s| {
                self.data.push(s);
                Ok(())
            })?;
        }
        Ok(end)
    }
}

pub(super) struct Stream {
    // The low word names the first frame. The high word distinguishes
    // a later seek to exactly the same frame, even after a read failure.
    request: Arc<AtomicU64>,
    ready: Receiver<Page>,
    recycle: Sender<Page>,
    current: Option<Page>,
    pub(super) buffering: bool,
    pub(super) issue: Option<&'static str>,
}

impl Stream {
    pub(super) fn open(path: &Path, h: &History, start: u32) -> Result<Self> {
        let mut reader = RecordingAudio::from_path(path, h.info.frames)?;
        reader.check_replay(&h.rows)?;
        Self::start(reader, start)
    }

    fn start(mut audio: RecordingAudio, start: u32) -> Result<Self> {
        let initial = u64::from(start);
        let mut first = Page::new();
        // Prime the first second on the command worker. Listen can start
        // immediately, even if the reader has not had a time slice yet.
        let mut at = first.read(&mut audio, initial, start)?;
        let request = Arc::new(AtomicU64::new(initial));
        let desired = request.clone();
        let (recycle, spare) = bounded(PAGES);
        let (send, ready) = bounded(PAGES);
        for _ in 1..PAGES {
            recycle.try_send(Page::new()).unwrap();
        }
        std::thread::Builder::new()
            .name("recording-reader".into())
            .spawn(move || {
                let mut active = initial;
                while let Ok(mut page) = spare.recv() {
                    let next = desired.load(Ordering::Acquire);
                    if active != next {
                        active = next;
                        at = next as u32;
                    }
                    match page.read(&mut audio, active, at) {
                        Ok(end) => at = end,
                        Err(_) => {
                            page.failed = true;
                            at = audio.frames();
                        }
                    }
                    if send.send(page).is_err() {
                        break;
                    }
                }
            })?;
        Ok(Self {
            request,
            ready,
            recycle,
            current: Some(first),
            buffering: false,
            issue: None,
        })
    }

    pub(super) fn seek(&mut self, at: u32) {
        self.buffering = false;
        if self.issue.take().is_none() && self.current.as_ref().is_some_and(|p| p.contains(at)) {
            return;
        }
        let serial = (self.request.load(Ordering::Relaxed) >> 32).wrapping_add(1);
        self.request
            .store((serial << 32) | u64::from(at), Ordering::Release);
        // Give the worker buffers now, even if the listener stays paused.
        self.discard();
        self.next();
    }

    fn discard(&mut self) {
        if let Some(page) = self.current.take()
            && let Err(e) = self.recycle.try_send(page)
        {
            // Both queues hold the entire pool. Only a dead reader can
            // disconnect. Keep the buffer until the player is dropped.
            self.current = Some(e.into_inner());
            self.issue = Some(READ_ERROR);
        }
    }

    fn next(&mut self) {
        let request = self.request.load(Ordering::Relaxed);
        for _ in 0..PAGES {
            if self.current.is_some() || self.issue.is_some() {
                return;
            }
            match self.ready.try_recv() {
                Ok(page) => {
                    let stale = page.request != request;
                    self.current = Some(page);
                    if stale {
                        self.discard();
                    }
                }
                Err(TryRecvError::Empty) => return,
                Err(TryRecvError::Disconnected) => self.issue = Some(READ_ERROR),
            }
        }
    }

    pub(super) fn render(&mut self, start: u32, out: &mut [Output]) -> usize {
        // A read failure paused the player. An explicit Play retries here.
        if self.issue.is_some() {
            self.seek(start);
        }
        let mut written = 0;
        while written < out.len() && self.issue.is_none() {
            self.next();
            let Some(page) = &self.current else { break };
            let at = start + written as u32;
            if page.failed || !page.contains(at) {
                self.issue = Some(READ_ERROR);
                break;
            }
            let available = &page.data[(at - page.start) as usize..];
            let n = available.len().min(out.len() - written);
            for (row, &s) in out[written..].iter_mut().zip(available) {
                *row = Output {
                    master: s,
                    ..Output::default()
                };
            }
            written += n;
            if n == available.len() {
                self.discard();
            }
        }
        out[written..].fill(Output::default());
        self.buffering = written < out.len() && self.issue.is_none();
        written
    }
}

#[cfg(test)]
mod tests;
