use anyhow::{Result, ensure};
use selecta_room::stage::Relay;
use std::{
    env,
    io::{self, Read, Write},
    net::SocketAddrV4,
    time::Duration,
};

fn main() -> Result<()> {
    ensure!(
        env::var("SELECTA_HOSTED_PILOT").as_deref() == Ok("1"),
        "Start via the hosted room broker"
    );
    if let Ok(local) = env::var("SELECTA_ROOMS_LOCAL") {
        ensure!(
            local.parse::<SocketAddrV4>()?.ip().is_loopback(),
            "Expected loopback relay"
        );
    } else {
        ensure!(
            env::var("SELECTA_HOSTED_PUBLIC_RELAY").as_deref() == Ok("1"),
            "Choose a relay"
        );
    }
    // The broker keeps this pipe open for the entire lease. If it crashes
    // or restarts, no orphan clock can keep serving or retaining media.
    std::thread::spawn(|| {
        let _ = io::stdin().read_exact(&mut [0u8]);
        std::process::exit(0);
    });
    let (room, invite) = Relay::hosted()?;
    writeln!(io::stdout(), "{}", serde_json::json!({"invite":invite}))?;
    io::stdout().flush()?;
    room.run(Duration::from_secs(30))
}
