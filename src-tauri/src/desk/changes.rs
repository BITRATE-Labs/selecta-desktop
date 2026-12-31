//! Counts changes to the library, and among them those the DJ asked for. The
//! window reads the whole library again for each. While music plays it lets
//! the others wait and reads them together.
use std::{
    cell::Cell,
    sync::atomic::{AtomicU64, Ordering},
};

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

#[derive(Default)]
pub(super) struct Changes {
    all: AtomicU64,
    asked: AtomicU64,
}
impl Changes {
    pub fn fetch_add(&self, n: u64, order: Ordering) -> u64 {
        if ASKED.get() {
            self.asked.fetch_add(n, order);
        }
        self.all.fetch_add(n, order)
    }
    pub fn load(&self, order: Ordering) -> u64 {
        self.all.load(order)
    }
    pub fn asked(&self) -> u64 {
        self.asked.load(Ordering::Relaxed)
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
