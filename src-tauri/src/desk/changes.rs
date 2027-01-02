//! Counts changes to the library, and among them those the DJ asked for. The
//! window follows this count. A step with a name costs it only what changed.
//! After any other it reads the whole library again. While music plays it lets
//! those nobody asked for wait and reads them together.
use super::{Data, Desk, Id};
use parking_lot::Mutex;
use std::{cell::Cell, collections::VecDeque, sync::atomic::Ordering};

thread_local! {
    static ASKED: Cell<bool> = const { Cell::new(false) };
}

/// Runs a command or a controller press on this thread.
pub(super) fn asked<T>(f: impl FnOnce() -> T) -> T {
    struct Restore(bool);
    impl Drop for Restore {
        fn drop(&mut self) {
            ASKED.set(self.0);
        }
    }
    let _restore = Restore(ASKED.replace(true));
    f()
}

/// What a single step changed. Naming too little would leave the window with an
/// old row, so only name a step that changed nothing else.
#[derive(Clone, Debug, PartialEq)]
pub(super) enum Named {
    /// The marks, tempo, key or grid of these files.
    Tracks(Vec<Id>),
    /// The DJ's own cues and notes on one track. No other DJ sees those.
    Own(String),
    /// The name or rows of one of the DJ's playlists.
    List { key: String, created: bool },
}
/// The window asks many times a second, so it is rarely more than one behind.
const REMEMBERED: usize = 64;

#[derive(Default)]
struct State {
    all: u64,
    asked: u64,
    named: VecDeque<(u64, Named)>,
}
impl State {
    fn raise(&mut self, n: u64) {
        self.all += n;
        self.asked += if ASKED.get() { n } else { 0 };
    }
}
#[derive(Default)]
pub(super) struct Changes(Mutex<State>);
impl Changes {
    pub fn fetch_add(&self, n: u64, _: Ordering) -> u64 {
        let mut state = self.0.lock();
        let before = state.all;
        state.raise(n);
        before
    }
    pub fn load(&self, _: Ordering) -> u64 {
        self.0.lock().all
    }
    pub fn asked(&self) -> u64 {
        self.0.lock().asked
    }
    pub fn name(&self, what: Named) {
        let mut state = self.0.lock();
        state.raise(1);
        let at = state.all;
        state.named.push_back((at, what));
        if state.named.len() > REMEMBERED {
            state.named.pop_front();
        }
    }
    /// Every step after this one, or None if any of them has no name.
    pub fn since(&self, since: u64) -> Option<(u64, Vec<Named>)> {
        let state = self.0.lock();
        let steps: Vec<_> = (state.named.iter())
            .filter(|(at, _)| *at > since)
            .map(|(_, what)| what.clone())
            .collect();
        let behind = state.all.checked_sub(since)?;
        (behind > 0 && steps.len() as u64 == behind).then_some((state.all, steps))
    }
}

impl Desk {
    /// Name a change while its data is still locked. Whoever looks up what the
    /// other DJs must hear of holds the same lock.
    pub(super) fn named(&self, _held: &Data, what: Named) {
        let own = matches!(what, Named::Own(_));
        self.generation.name(what);
        if own {
            self.opened.fetch_add(1, Ordering::Release);
        }
    }
}

#[test]
fn only_changes_made_by_a_command_count_as_asked() {
    let changes = Changes::default();
    changes.fetch_add(1, Ordering::Relaxed);
    asked(|| {
        changes.fetch_add(1, Ordering::Relaxed);
        std::thread::scope(|s| {
            s.spawn(|| changes.fetch_add(1, Ordering::Relaxed));
        });
    });
    changes.fetch_add(1, Ordering::Relaxed);
    assert_eq!((changes.load(Ordering::Relaxed), changes.asked()), (4, 1));
}

#[test]
fn a_step_without_a_name_hides_the_ones_around_it() {
    let changes = Changes::default();
    let own = |n: u8| Named::Own(n.to_string());
    changes.fetch_add(1, Ordering::Relaxed);
    assert_eq!(changes.since(1), None, "nothing to add");
    for n in 0..3 {
        changes.name(own(n));
    }
    assert_eq!(changes.since(1), Some((4, vec![own(0), own(1), own(2)])));
    assert_eq!(changes.since(3), Some((4, vec![own(2)])));
    assert_eq!(changes.since(0), None);
    assert_eq!(changes.since(9), None, "from another desk");
    changes.fetch_add(1, Ordering::Relaxed);
    changes.name(own(3));
    assert_eq!(changes.since(3), None);
    assert_eq!(changes.since(5), Some((6, vec![own(3)])));
    for _ in 0..REMEMBERED {
        changes.name(own(4));
    }
    assert_eq!(changes.since(5), None, "too long ago");
    assert_eq!(changes.since(6).unwrap().1.len(), REMEMBERED);
}
