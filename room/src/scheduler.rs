//! Ask Windows to schedule only the time-sensitive multimedia threads.
//! Each registration lives on the thread that obtained it. No system policy,
//! registry values, process settings or other applications are changed.
#[cfg(windows)]
mod win {
    use windows_sys::{
        Win32::{
            Foundation::HANDLE,
            System::Threading::{AvRevertMmThreadCharacteristics, AvSetMmThreadCharacteristicsW},
        },
        core::{PCWSTR, w},
    };
    struct Task(HANDLE);
    impl Task {
        fn new(name: PCWSTR) -> Self {
            let mut index = 0;
            // SAFETY: name is a static UTF-16 literal and index is writable.
            Self(unsafe { AvSetMmThreadCharacteristicsW(name, &mut index) })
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
#[cfg(not(windows))]
pub fn playback() -> bool {
    false
}
