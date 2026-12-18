use anyhow::{Context, Result};
use selecta_room::stage::{Playout, Relay};
use std::{
    io::{self, Write},
    net::Ipv4Addr,
    time::Duration,
};
fn main() -> Result<()> {
    let address = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "127.0.0.1".into());
    let detached = std::env::args().nth(2).as_deref() == Some("--from-desktop");
    let playout = if address == "--code" {
        Playout::Internet
    } else if std::env::args().skip(2).any(|a| a == "--short-buffer") {
        Playout::Short
    } else if std::env::args().skip(2).any(|a| a == "--extra-buffer") {
        Playout::Extra
    } else {
        Playout::Standard
    };
    let room = if address == "--code" {
        Relay::coded()?
    } else {
        Relay::bind(
            address
                .parse::<Ipv4Addr>()
                .context("Invalid test address")?,
            0,
        )?
    }
    .with_playout(playout);
    println!(
        "{}",
        if detached {
            room.bootstrap()
        } else {
            room.invite()
        }
    );
    io::stdout().flush()?;
    room.run(if detached {
        Duration::from_secs(12)
    } else {
        Duration::from_secs(300)
    })
}
