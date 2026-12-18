use super::*;
use std::time::{Duration, Instant};

const TOKEN: &str = "phc_exampleForOfflineTesting";
static CALLS: Mutex<Vec<(String, Value)>> = Mutex::new(Vec::new());
fn mock(host: &'static str, body: &[u8]) -> bool {
    CALLS
        .lock()
        .push((host.into(), serde_json::from_slice(body).unwrap()));
    true
}
fn choice(enabled: bool, project: Option<&str>) -> Choice {
    Choice {
        enabled,
        region: Region::Eu,
        project_token: project.map(str::to_owned),
    }
}
struct Files(PathBuf);
impl Drop for Files {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn wait_for(n: usize) {
    let t = Instant::now();
    while CALLS.lock().len() < n {
        assert!(t.elapsed() < Duration::from_secs(3), "Usage test timed out");
        thread::yield_now();
    }
}
#[test]
fn analytics_requires_consent_has_fixed_fields_and_no_durable_visitor() -> Result<()> {
    let root =
        Files(std::env::temp_dir().join(format!("selecta-usage-{:016x}", rand::random::<u64>())));
    fs::create_dir(&root.0)?;
    let home = &root.0;
    fs::write(
        home.join("PostHog.json"),
        json!({"enabled":true,"project_token":TOKEN,"region":"us"}).to_string(),
    )?;
    let usage = Usage::open(home, home, Some(mock));
    assert_eq!(usage.settings()["status"], "off");
    assert_eq!(usage.settings()["configured"], true);
    assert!(!usage.settings().to_string().contains(TOKEN));
    usage.capture(Metric::TakeSaved);
    assert!(
        usage
            .configure(choice(true, Some("phx_privateExampleKey")))
            .is_err()
    );
    assert!(usage.configure(choice(true, Some(""))).is_err());
    assert!(
        usage
            .configure(choice(true, Some("phc_example&malformed")))
            .is_err()
    );
    assert!(!home.join("usage.json").exists());
    assert!(CALLS.lock().is_empty());
    usage.configure(choice(true, None))?;
    usage.enter(true);
    usage.live(0, true);
    usage.live(0, true);
    usage.enter(false);
    usage.live(4, false);
    usage.live(4, false);
    usage.live(5, false);
    usage.live(6, true);
    usage.live(6, true);
    usage.capture(Metric::TakeSaved);
    usage.capture(Metric::ReviewOpened);
    wait_for(6);
    drop(usage);
    let usage = Usage::open(home, home, Some(mock));
    wait_for(7);
    let messages = CALLS.lock().clone();
    assert_eq!(messages.len(), 7);
    let names = [
        "usage_enabled",
        "room_created",
        "room_joined",
        "clock_received",
        "take_saved",
        "review_opened",
        "app_opened",
    ];
    for ((host, v), name) in messages.iter().zip(names) {
        assert_eq!(host, "eu.i.posthog.com");
        assert_eq!(v["event"], name);
        assert_eq!(v["api_key"], TOKEN);
        assert_eq!(v.as_object().unwrap().len(), 4);
        assert_eq!(
            v["properties"],
            json!({"$process_person_profile":false,"$geoip_disable":true,"$lib":"selecta-desktop","app_version":env!("CARGO_PKG_VERSION")})
        );
        assert_eq!(v["distinct_id"].as_str().unwrap().len(), 32);
        assert_eq!(
            v["distinct_id"] == messages[0].1["distinct_id"],
            name != "app_opened"
        );
    }
    let saved = fs::read_to_string(home.join("usage.json"))?;
    assert!(!saved.contains("distinct_id"));
    assert!(!saved.contains(messages[0].1["distinct_id"].as_str().unwrap()));
    // Even an enabled profile cannot use a network transport in an isolated rehearsal.
    let lab = Usage::new(home, home, true);
    assert_eq!(lab.settings()["status"], "isolated");
    assert!(lab.state.lock().stream.is_none());
    usage.configure(choice(false, Some("")))?;
    usage.capture(Metric::ReviewOpened);
    assert!(usage.state.lock().stream.is_none());
    let fresh = Usage::open(home, home, Some(mock));
    assert_eq!(fresh.settings()["enabled"], false);
    assert_eq!(fresh.settings()["configured"], false);
    assert_eq!(CALLS.lock().len(), 7);
    Ok(())
}
