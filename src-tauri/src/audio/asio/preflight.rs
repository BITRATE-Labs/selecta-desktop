//! Exercise a driver in a disposable process before releasing working outputs.
//! The child never opens the library, room, microphone monitor or WebView.
use super::*;
use std::process::{Child, Command, Stdio};

const PATCH: &str = "SELECTA_ASIO_CHECK_PATCH";

pub(crate) fn probe_entry() -> i32 {
    let Ok(raw) = std::env::var(PATCH) else {
        return 2;
    };
    let Ok(patch) = serde_json::from_str::<Patch>(&raw) else {
        return 2;
    };
    if patch.check(&patch.device).is_err() {
        return 2;
    }
    if silent_stream(&patch).is_ok() { 0 } else { 3 }
}

fn silent_stream(patch: &Patch) -> Result<()> {
    let name = &patch.device.driver;
    let guard = maolan_asio::com::initialize()
        .map_err(|e| anyhow::anyhow!("Windows audio initialization failed ({e:?})"))?;
    let mut driver = Driver::open(&driver_info(name)?, &guard)
        .map_err(|e| anyhow::anyhow!("Could not open {name}. {e}"))?;
    patch.check(&inventory(&driver, name)?)?;
    let count = Arc::new(AtomicU64::new(0));
    let sent = count.clone();
    let mut stream = driver.stream(&stream_config(patch), move |mut ctx| {
        for ch in 0..ctx.num_outputs() {
            ctx.output(ch).fill(0.);
        }
        sent.fetch_add(1, Ordering::Release);
    })?;
    stream.start()?;
    let started = Instant::now();
    loop {
        let elapsed = started.elapsed();
        health(stream.take_events(), elapsed)?;
        if count.load(Ordering::Acquire) >= 4 && elapsed >= Duration::from_millis(200) {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    stream.stop()?;
    Ok(())
}

pub(in crate::audio) fn check_driver(patch: &Patch) -> Result<()> {
    let mut cmd = Command::new(std::env::current_exe()?);
    cmd.arg("--check-asio-output")
        .env(PATCH, serde_json::to_string(patch)?)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let child = cmd.spawn().context("Could not run the ASIO sound check")?;
    wait_for_check(child, Duration::from_secs(10))
}

fn wait_for_check(mut child: Child, timeout: Duration) -> Result<()> {
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(status)) => bail!(
                "ASIO sound check failed ({status}). Outputs unchanged. Check that the driver is available or use Windows audio."
            ),
            Ok(None) if start.elapsed() < timeout => thread::sleep(Duration::from_millis(25)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                bail!("ASIO sound check timed out. Outputs unchanged.")
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exit_status_and_deadline_gate_audio_switch() {
        let child = |args: &[&str]| {
            Command::new(std::env::current_exe().unwrap())
                .args(args)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap()
        };
        let limit = Duration::from_secs(5);
        wait_for_check(child(&["--list"]), limit).unwrap();
        assert!(wait_for_check(child(&["--invalid-asio-probe"]), limit).is_err());
        assert!(
            wait_for_check(
                child(&[
                    "--exact",
                    "audio::asio::preflight::tests::stall",
                    "--ignored"
                ]),
                Duration::from_millis(100)
            )
            .is_err()
        );
    }
    #[test]
    #[ignore = "timeout fixture for exit_status_and_deadline_gate_audio_switch"]
    fn stall() {
        thread::sleep(Duration::from_secs(3));
    }
}
