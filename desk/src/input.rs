//! Input provenance belongs to the synchronous command that accepted the gesture.
//! Nothing here runs in an audio callback or keeps raw input, names or positions.
use super::*;
use std::cell::Cell;

thread_local! {
    static ORIGIN: Cell<InputSource> = const { Cell::new(InputSource::Unknown) };
}

/// Commands and MIDI can arrive concurrently. Scope the tag to this thread,
/// restore it even on error, and copy it into the change before queueing.
pub fn from<T>(input: InputSource, f: impl FnOnce() -> T) -> T {
    struct Restore(InputSource);
    impl Drop for Restore {
        fn drop(&mut self) {
            ORIGIN.set(self.0);
        }
    }
    let _restore = Restore(ORIGIN.replace(input));
    f()
}

pub(crate) fn current() -> InputSource {
    ORIGIN.get()
}

pub fn tag(mut change: Change) -> Change {
    if ORIGIN.get() != InputSource::Unknown {
        change.input = ORIGIN.get();
    }
    change
}

pub fn source(request: &Value) -> InputSource {
    match request["via"].as_str() {
        Some("mouse") => InputSource::Mouse,
        Some("pen") => InputSource::Pen,
        Some("touch") => InputSource::Touch,
        Some("keyboard") => InputSource::Keyboard,
        _ => InputSource::Unknown,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn input_tag_is_scoped_and_legacy_changes_still_load() {
        let old: Change = serde_json::from_str(r#"{"op":"play","side":0}"#).unwrap();
        assert_eq!(old.input, InputSource::Unknown);
        assert!(serde_json::to_value(old).unwrap().get("input").is_none());
        let m = from(InputSource::Keyboard, || {
            assert_eq!(
                from(InputSource::Midi, || tag(old)).input,
                InputSource::Midi
            );
            assert_eq!(
                std::thread::spawn(move || tag(old)).join().unwrap().input,
                InputSource::Unknown
            );
            tag(old)
        });
        assert_eq!(tag(old).input, InputSource::Unknown);
        assert_eq!(m.input, InputSource::Keyboard);
        let decoded: Change = serde_json::from_slice(&serde_json::to_vec(&m).unwrap()).unwrap();
        assert_eq!(decoded.input, InputSource::Keyboard);
    }
}
