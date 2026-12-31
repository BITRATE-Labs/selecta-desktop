//! Compiled a second time for the main page. The controller profiles use the
//! Web MIDI event timestamp instead of std::time::Instant (unsupported in WASM).
use std::{cell::RefCell, time::Duration};
#[path = "../../../src-tauri/src/midi/browser.rs"]
mod browser;
#[path = "../../../src-tauri/src/midi/ddj.rs"]
mod ddj;
#[path = "../../../src-tauri/src/midi/denon.rs"]
mod denon;
#[expect(dead_code, reason = "The desktop jog screens also parse musical keys")]
#[path = "../../../src-tauri/src/midi/feedback.rs"]
mod feedback;
#[expect(
    dead_code,
    reason = "Desktop MIDI learn also uses the bipolar conversion"
)]
#[path = "../../../src-tauri/src/midi/flx10.rs"]
mod flx10;
#[path = "../../../src-tauri/src/midi/flx4.rs"]
mod flx4;
#[path = "../../../src-tauri/src/midi/flx6.rs"]
mod flx6;
#[expect(dead_code, reason = "Only the desktop reads the HID reports")]
#[path = "../../../src-tauri/src/midi/kontrol.rs"]
mod kontrol;
#[path = "../../../src-tauri/src/midi/numark.rs"]
mod numark;
#[path = "../../../src-tauri/src/midi/packet.rs"]
mod packet;
#[expect(
    dead_code,
    reason = "Desktop ports expose additional light and calibration controls"
)]
#[path = "../../../src-tauri/src/midi/profile.rs"]
mod profile;
#[expect(
    dead_code,
    reason = "Only desktop MIDI Learn translates named control targets"
)]
#[path = "../../../src-tauri/src/midi/routing.rs"]
mod routing;
#[path = "../../../src-tauri/src/midi/xdj_az.rs"]
mod xdj_az;
use packet::{Gesture, Key};
use profile::Model;
#[derive(Clone, Copy, Default)]
struct Preferences {
    remaining: bool,
}
#[derive(Clone, Copy)]
struct Instant(Duration);
impl Instant {
    fn checked_duration_since(self, at: Self) -> Option<Duration> {
        self.0.checked_sub(at.0)
    }
}
thread_local! {
    static CONTROLLER:RefCell<Option<browser::Controller>>=const {RefCell::new(None)};
}
/// # Safety
/// The UTF-8 JSON request must occupy an allocation made by alloc.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn midi(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: same allocation contract as desk_request.
    let input = unsafe { super::slice(ptr, len) };
    let result = CONTROLLER.with_borrow_mut(|state| {
        browser::request(state, input, |ms| {
            Instant(Duration::from_secs_f64(ms / 1000.))
        })
    });
    super::with(|s| match result {
        Ok(reply) => {
            s.out = serde_json::to_vec(&reply).unwrap_or_default();
            super::OK
        }
        Err(e) => {
            super::text(s, e.to_string());
            super::RETRY
        }
    })
}
