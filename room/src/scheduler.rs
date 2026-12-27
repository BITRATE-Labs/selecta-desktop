//! Ask Windows to schedule only the time-sensitive multimedia threads.
//! Each registration lives on the thread that obtained it. No system policy,
//! registry values, process settings or other applications are changed.
use parking_lot::{RawMutex, lock_api};
use std::sync::atomic::{AtomicI32, Ordering};

/// The mixer of a session. Sound waits while anyone holds it, so whoever
/// takes it runs ahead of ordinary threads until they let go. Otherwise a busy
/// computer can pause them, and the sound with them, for tens of milliseconds.
pub type LiveMutex = lock_api::Mutex<Urgent, selecta_engine::take::Live>;
pub struct Urgent {
    raw: RawMutex,
    /// The holder's own priority.
    before: AtomicI32,
}
// SAFETY: exclusion is left to the inner mutex, and a guard stays on its thread.
unsafe impl lock_api::RawMutex for Urgent {
    #[allow(
        clippy::declare_interior_mutable_const,
        reason = "Required by the trait"
    )]
    const INIT: Self = Self {
        raw: <RawMutex as lock_api::RawMutex>::INIT,
        before: AtomicI32::new(0),
    };
    type GuardMarker = lock_api::GuardNoSend;
    fn lock(&self) {
        let before = raise();
        self.raw.lock();
        self.before.store(before, Ordering::Relaxed);
    }
    fn try_lock(&self) -> bool {
        let before = raise();
        let taken = self.raw.try_lock();
        if taken {
            self.before.store(before, Ordering::Relaxed);
        } else {
            lower(before);
        }
        taken
    }
    unsafe fn unlock(&self) {
        let before = self.before.load(Ordering::Relaxed);
        // SAFETY: the caller holds it.
        unsafe { self.raw.unlock() };
        lower(before);
    }
}
// SAFETY: as above.
unsafe impl lock_api::RawMutexFair for Urgent {
    unsafe fn unlock_fair(&self) {
        let before = self.before.load(Ordering::Relaxed);
        // SAFETY: the caller holds it.
        unsafe { lock_api::RawMutexFair::unlock_fair(&self.raw) };
        lower(before);
    }
}
#[cfg(not(windows))]
fn raise() -> i32 {
    0
}
#[cfg(not(windows))]
fn lower(_: i32) {}

#[cfg(windows)]
mod win {
    use std::cell::Cell;
    use windows_sys::{
        Win32::{
            Foundation::HANDLE,
            System::Threading::{
                AvRevertMmThreadCharacteristics, AvSetMmThreadCharacteristicsW, GetCurrentThread,
                GetThreadPriority, SetThreadPriority, THREAD_PRIORITY_TIME_CRITICAL,
            },
        },
        core::{PCWSTR, w},
    };
    thread_local! {static REGISTERED: Cell<bool> = const { Cell::new(false) };}
    /// Returns what `lower` needs. Registered threads keep what Windows gave them.
    pub(super) fn raise() -> i32 {
        if REGISTERED.get() {
            return THREAD_PRIORITY_TIME_CRITICAL;
        }
        // SAFETY: the pseudo handle refers only to the calling thread.
        unsafe {
            let before = GetThreadPriority(GetCurrentThread());
            SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL);
            before
        }
    }
    pub(super) fn lower(before: i32) {
        if before != THREAD_PRIORITY_TIME_CRITICAL {
            // SAFETY: as above.
            unsafe { SetThreadPriority(GetCurrentThread(), before) };
        }
    }
    struct Task(HANDLE);
    impl Task {
        fn new(name: PCWSTR) -> Self {
            let mut index = 0;
            // SAFETY: name is a static UTF-16 literal and index is writable.
            let task = Self(unsafe { AvSetMmThreadCharacteristicsW(name, &mut index) });
            REGISTERED.set(!task.0.is_null());
            task
        }
    }
    impl Drop for Task {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: thread-local, registered and released on this thread.
                unsafe {
                    AvRevertMmThreadCharacteristics(self.0);
                }
            }
        }
    }
    pub fn audio() -> bool {
        thread_local! {static TASK:Task=Task::new(w!("Pro Audio"));}
        TASK.with(|task| !task.0.is_null())
    }
    pub fn playback() -> bool {
        thread_local! {static TASK:Task=Task::new(w!("Playback"));}
        TASK.with(|task| !task.0.is_null())
    }
}
#[cfg(windows)]
pub use win::{audio, playback};
#[cfg(windows)]
use win::{lower, raise};

/// Let controls and audio run first. Windows background mode can also
/// starve metadata reads or evict the decoded buffers under sustained load.
/// Limit CPU priority here and let each worker decide when to pause.
pub fn background() {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Threading::{
            GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL,
        };
        // SAFETY: the pseudo handle refers only to the calling thread.
        unsafe {
            SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
        }
    }
}
/// Work nobody waits for: the lowest processor and disk priority Windows has.
/// Never lock anything shared inside. Its memory may be paged out first, so
/// touch only what the work itself reads.
pub fn behind<T>(work: impl FnOnce() -> T) -> T {
    #[cfg(windows)]
    let set = |mode| {
        use windows_sys::Win32::System::Threading::{GetCurrentThread, SetThreadPriority};
        // SAFETY: the pseudo handle refers only to the calling thread.
        unsafe { SetThreadPriority(GetCurrentThread(), mode) };
    };
    #[cfg(windows)]
    set(windows_sys::Win32::System::Threading::THREAD_MODE_BACKGROUND_BEGIN);
    let done = work();
    #[cfg(windows)]
    set(windows_sys::Win32::System::Threading::THREAD_MODE_BACKGROUND_END);
    done
}
#[cfg(not(windows))]
pub fn playback() -> bool {
    false
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use windows_sys::Win32::System::Threading::{
        GetCurrentThread, GetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL,
        THREAD_PRIORITY_TIME_CRITICAL,
    };
    #[test]
    fn whoever_holds_the_mixer_is_urgent_only_until_they_let_go() {
        // SAFETY: the pseudo handle refers only to the calling thread.
        let mine = || unsafe { GetThreadPriority(GetCurrentThread()) };
        let live = LiveMutex::new(Default::default());
        std::thread::scope(|s| {
            s.spawn(|| {
                background();
                let mut held = live.lock();
                assert_eq!(mine(), THREAD_PRIORITY_TIME_CRITICAL);
                lock_api::MutexGuard::bump(&mut held);
                assert_eq!(mine(), THREAD_PRIORITY_TIME_CRITICAL);
                s.spawn(|| {
                    let before = mine();
                    assert!(live.try_lock().is_none());
                    assert_eq!(mine(), before);
                })
                .join()
                .unwrap();
                drop(held);
                assert_eq!(mine(), THREAD_PRIORITY_BELOW_NORMAL);
                drop(live.try_lock().unwrap());
                assert_eq!(mine(), THREAD_PRIORITY_BELOW_NORMAL);
            })
            .join()
            .unwrap();
            // The sound thread keeps what Windows gave it.
            s.spawn(|| {
                if audio() {
                    let before = mine();
                    let held = live.lock();
                    assert_eq!(mine(), before);
                    drop(held);
                    assert_eq!(mine(), before);
                }
            });
        });
    }
}
