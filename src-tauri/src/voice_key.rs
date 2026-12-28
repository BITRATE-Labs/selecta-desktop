//! What the DJ presses to talk to the other DJs. Windows is asked about one
//! chosen key or mouse button, only while they are in voice chat. No key is
//! logged or sent anywhere, and no sound passes through here.
use anyhow::{Context, Result};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
    time::Duration,
};

/// The same list the window offers. Typing and deck keys are not in it.
fn code(name: &str) -> Option<i32> {
    static KEYS: OnceLock<HashMap<String, (String, i32)>> = OnceLock::new();
    KEYS.get_or_init(|| {
        serde_json::from_str(include_str!("../../src/voice-keys.json")).expect("voice keys")
    })
    .get(name)
    .map(|k| k.1)
}

/// The window compares press counts, so a tap between two snapshots counts.
#[derive(Default)]
struct Press {
    held: AtomicBool,
    count: AtomicU32,
}
impl Press {
    fn set(&self, down: bool) {
        if !self.held.swap(down, Ordering::AcqRel) && down {
            self.count.fetch_add(1, Ordering::AcqRel);
        }
    }
    fn view(&self) -> Value {
        json!([
            self.held.load(Ordering::Acquire),
            self.count.load(Ordering::Acquire)
        ])
    }
}

#[derive(Default)]
struct State {
    key: Press,
    /// The controller's Talk button.
    pad: Press,
    mute: AtomicU32,
    /// Counts up whenever the key changes, which ends the last watch.
    watch: AtomicU32,
}
#[derive(Default)]
pub struct VoiceKeys(Arc<State>);

/// A modified key belongs to its chord until it comes up. A held key
/// cannot open chat when the app regains focus or the watcher restarts.
struct PlainKey {
    waiting: bool,
}
impl PlainKey {
    fn sample(&mut self, held: bool, enabled: bool) -> bool {
        self.waiting = held && (self.waiting || !enabled);
        held && !self.waiting
    }
}

impl VoiceKeys {
    /// Watch one key, or none. `anywhere` also counts it in other windows.
    pub fn set(&self, name: Option<&str>, anywhere: bool) -> Result<()> {
        let key = name
            .map(|n| code(n).context("That key is used for typing or decks. Pick another"))
            .transpose()?;
        self.watch(key.map(|k| {
            move || {
                use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
                    VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
                };
                let held = down(k);
                let enabled = held
                    && (anywhere || in_front())
                    && ![VK_CONTROL, VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN]
                        .into_iter()
                        .any(|key| down(i32::from(key)));
                (held, enabled)
            }
        }))
    }
    fn watch(&self, pressed: Option<impl Fn() -> (bool, bool) + Send + 'static>) -> Result<()> {
        let mine = self.0.watch.fetch_add(1, Ordering::AcqRel) + 1;
        self.0.key.set(false);
        let Some(pressed) = pressed else {
            return Ok(());
        };
        let state = self.0.clone();
        std::thread::Builder::new()
            .name("voice-key".into())
            .spawn(move || {
                // One already down when voice starts waits for its release.
                let mut key = PlainKey { waiting: true };
                while state.watch.load(Ordering::Acquire) == mine {
                    let (held, enabled) = pressed();
                    if state.watch.load(Ordering::Acquire) != mine {
                        break;
                    }
                    state.key.set(key.sample(held, enabled));
                    std::thread::sleep(Duration::from_millis(10));
                }
            })?;
        Ok(())
    }
    /// The controller's Talk button.
    pub fn talk(&self, down: bool) {
        self.0.pad.set(down);
    }
    pub fn mute(&self) {
        self.0.mute.fetch_add(1, Ordering::AcqRel);
    }
    pub fn view(&self) -> Value {
        json!({
            "key": self.0.key.view(),
            "pad": self.0.pad.view(),
            "mute": self.0.mute.load(Ordering::Acquire),
        })
    }
}
impl Drop for VoiceKeys {
    fn drop(&mut self) {
        self.0.watch.fetch_add(1, Ordering::AcqRel);
    }
}

fn down(key: i32) -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    // SAFETY: takes a virtual key code and touches no memory of ours.
    unsafe { GetAsyncKeyState(key) < 0 }
}
fn in_front() -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowThreadProcessId,
    };
    let mut process = 0;
    // SAFETY: `process` outlives the call. A null window leaves it zero.
    unsafe { GetWindowThreadProcessId(GetForegroundWindow(), &mut process) };
    process == std::process::id()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    fn until(what: &str, done: impl Fn() -> bool) {
        let end = Instant::now() + Duration::from_secs(5);
        while !done() {
            assert!(Instant::now() < end, "{what}");
            std::thread::sleep(Duration::from_millis(2));
        }
    }
    #[test]
    fn chords_never_turn_into_talk_when_a_modifier_goes_up_first() {
        let mut key = PlainKey { waiting: true };
        assert!(!key.sample(true, true));
        assert!(!key.sample(false, true));
        assert!(!key.sample(true, false));
        assert!(!key.sample(true, true));
        assert!(!key.sample(false, true));
        assert!(key.sample(true, true));
        assert!(!key.sample(true, false));
        assert!(!key.sample(true, true));
        assert!(!key.sample(false, false));
        assert!(key.sample(true, true));
    }

    #[test]
    fn typing_and_deck_keys_are_refused() {
        let keys = VoiceKeys::default();
        for name in [
            "KeyA",
            "Digit1",
            "Numpad5",
            "Space",
            "Enter",
            "Escape",
            "Tab",
            "ArrowUp",
            "Mouse0",
            "Mouse2",
            "",
            // Held, these change what the deck keys do.
            "ControlRight",
            "ControlLeft",
            "ShiftRight",
            "AltRight",
        ] {
            assert!(keys.set(Some(name), true).is_err(), "{name}");
        }
        assert_eq!(code("F8"), Some(0x77));
        assert_eq!(code("Mouse4"), Some(6));
        assert_eq!(code("F24"), Some(0x87));
    }
    #[test]
    fn a_key_already_down_waits_and_every_press_counts() {
        let keys = VoiceKeys::default();
        let finger = Arc::new(AtomicBool::new(true));
        let observed = finger.clone();
        keys.watch(Some(move || (observed.load(Ordering::Acquire), true)))
            .unwrap();
        std::thread::sleep(Duration::from_millis(60));
        assert_eq!(keys.view()["key"], json!([false, 0]));
        finger.store(false, Ordering::Release);
        std::thread::sleep(Duration::from_millis(60));
        for n in 1..=3 {
            finger.store(true, Ordering::Release);
            until("held", || keys.view()["key"] == json!([true, n]));
            finger.store(false, Ordering::Release);
            until("let go", || keys.view()["key"] == json!([false, n]));
        }
        // Leaving voice while holding it lets go and stops looking.
        finger.store(true, Ordering::Release);
        until("held", || keys.view()["key"] == json!([true, 4]));
        keys.set(None, true).unwrap();
        until("one owner", || Arc::strong_count(&finger) == 1);
        assert_eq!(keys.view()["key"], json!([false, 4]));
    }
    #[test]
    fn the_controller_holds_talk_and_taps_mute() {
        let keys = VoiceKeys::default();
        keys.talk(true);
        keys.talk(true);
        keys.mute();
        assert_eq!(
            keys.view(),
            json!({"key": [false, 0], "pad": [true, 1], "mute": 1})
        );
        keys.talk(false);
        assert_eq!(keys.view()["pad"], json!([false, 1]));
    }
}
