//! How long a start took, as one line in the log. Each step is counted from
//! the moment Windows created this process.
use crate::logs;
use parking_lot::Mutex;
use serde_json::Value;
use std::time::{SystemTime, UNIX_EPOCH};

static STEPS: Mutex<Vec<(&'static str, u64)>> = Mutex::new(Vec::new());

/// Milliseconds since 1970, the clock that the page uses too.
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

#[cfg(windows)]
fn begun() -> Option<u64> {
    use windows_sys::Win32::{
        Foundation::FILETIME,
        System::Threading::{GetCurrentProcess, GetProcessTimes},
    };
    let mut times = [FILETIME::default(); 4];
    let [made, ended, kernel, user] = &mut times;
    // SAFETY: the handle names this process and all four results are writable.
    let ok = unsafe { GetProcessTimes(GetCurrentProcess(), made, ended, kernel, user) } != 0;
    let ticks = (u64::from(made.dwHighDateTime) << 32) | u64::from(made.dwLowDateTime);
    // FILETIME counts 100 ns from 1601.
    ok.then(|| (ticks / 10_000).saturating_sub(11_644_473_600_000))
}
#[cfg(not(windows))]
fn begun() -> Option<u64> {
    None
}

pub fn mark(step: &'static str) {
    STEPS.lock().push((step, now()));
}

/// Write what is known so far and start over.
pub fn report(what: &str) {
    let steps = std::mem::take(&mut *STEPS.lock());
    if let Some(begun) = begun() {
        logs::line(&line(what, begun, &steps));
    }
}

/// The page adds its own steps when the desk can be used. Once per start.
pub fn page(v: &Value) {
    {
        let mut steps = STEPS.lock();
        if steps.is_empty() {
            return;
        }
        for step in ["page", "decks", "tracks", "linked"] {
            steps.extend(v[step].as_f64().map(|at| (step, at as u64)));
        }
    }
    report("startup");
}

fn line(what: &str, begun: u64, steps: &[(&str, u64)]) -> String {
    let steps: Vec<_> = steps
        .iter()
        .map(|(name, at)| format!("{name} {}", at.saturating_sub(begun)))
        .collect();
    format!("{what}: {} ms", steps.join(", "))
}

#[test]
fn a_start_is_one_line_counted_from_the_process() {
    assert_eq!(
        line("startup", 1000, &[("library", 1450), ("decks", 2100)]),
        "startup: library 450, decks 1100 ms"
    );
    assert!(begun().is_none_or(|at| at <= now() && now() - at < 86_400_000));
}
