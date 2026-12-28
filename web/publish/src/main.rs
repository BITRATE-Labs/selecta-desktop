mod config;
mod flv;
mod gateway;
mod pairing;
mod rtmp;
mod session;
mod transport;

// Share the desktop app's bounded RTMP parser and chunk writer. This process
// never loads the app, its profile database, or its capture and encoder stack.
#[path = "../../../src-tauri/src/broadcast/wire.rs"]
mod wire;

use std::{env, net::TcpListener, process::ExitCode};

const ADDRESS: &str = "127.0.0.1:39783";
type Error = &'static str;
type Result<T> = std::result::Result<T, Error>;

fn run() -> Result<()> {
    let mut args = env::args_os().skip(1);
    let usage = "Usage: selecta-publisher profiles.json";
    let path = args.next().ok_or(usage)?;
    if args.next().is_some() {
        return Err(usage);
    }
    let config = config::Config::read(path)?;
    let listener = TcpListener::bind(ADDRESS)
        .map_err(|_| "Cannot start Selecta Publisher. Check whether it is already open.")?;
    println!("Selecta Publisher is running. Get a pairing code at http://{ADDRESS}/");
    gateway::serve(listener, config)
}

fn main() -> ExitCode {
    std::panic::set_hook(Box::new(|_| {
        eprintln!("Selecta Publisher encountered an error.")
    }));
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}
