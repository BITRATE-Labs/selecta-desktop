//! Listeners from the public room list. `listen` runs on loopback in one
//! process. `public` needs SELECTA_ROOMS_LOCAL pointing at a local
//! `wrangler dev` relay and starts a second process that joins from the list.
use super::*;
use selecta_room::stage::{Access, Manage, Reaction, local_listener, public_rooms};

fn access(d: &Desk, who: Actor) -> Option<Access> {
    d.metrics()
        .people
        .iter()
        .find(|p| p.role == who)
        .map(|p| p.access)
}

/// The listener half, shared by both modes. Returns once promoted.
fn listen(owner: Option<&Desk>, me: &Desk) -> Result<()> {
    me.wait("listener welcome", |d| {
        d.who() != Actor::Dj(0) && access(d, d.who()) == Some(Access::Listener)
    })?;
    me.wait("listener in sync", |d| d.room.status.lock().online)?;
    ensure!(
        owner.is_some() || me.room.status.lock().invite.is_empty(),
        "A relay listener must not see a room code"
    );
    let claim = me.room.change(0, Op::Claim, 1.);
    me.room.request(claim)?;
    me.wait("refused deck", |d| {
        d.room.status.lock().message.contains("Listeners")
    })?;
    ensure!(
        me.board().decks[0].owner.is_none(),
        "A listener took a deck"
    );
    me.room.react(Reaction::Fire)?;
    me.room.manage(Manage::Request)?;
    me.wait("promotion", |d| access(d, d.who()) == Some(Access::Member))?;
    eprintln!("Listener promoted");
    Ok(())
}

fn answer(owner: &Desk) -> Result<()> {
    owner.wait("request to play", |d| !d.metrics().requests.is_empty())?;
    owner.wait("reaction", |d| !d.metrics().reactions.is_empty())?;
    let target = owner.metrics().requests[0];
    owner.room.manage(Manage::Answer {
        target,
        accept: true,
    })?;
    Ok(())
}

pub(super) fn local() -> Result<()> {
    let relay = Relay::bind(std::net::Ipv4Addr::LOCALHOST, 0)?.with_playout(playout());
    let invite = relay.invite();
    thread::spawn(move || relay.run(Duration::from_secs(1)));
    let epoch = Instant::now();
    let owner = Desk::open(&invite, 0, None, epoch)?;
    owner.wait("owner online", |d| d.room.status.lock().online)?;
    let me = Desk::open(&local_listener(&invite)?, 1, None, epoch)?;
    thread::scope(|s| {
        let other = s.spawn(|| answer(&owner));
        listen(Some(&owner), &me)?;
        other.join().unwrap()
    })
}

pub(super) fn host() -> Result<()> {
    let name = format!("Check {}", std::process::id());
    let relay = Relay::coded()?.with_playout(playout());
    let home = relay.bootstrap();
    let clock = thread::spawn(move || relay.run(Duration::from_secs(2)));
    let epoch = Instant::now();
    let owner = Desk::open(&home, 0, None, epoch)?;
    owner.wait("owner online", |d| d.room.status.lock().online)?;
    owner.room.manage(Manage::Listing {
        name: Some(name.clone()),
    })?;
    owner.wait("listed", |d| d.metrics().settings.listed == "Listed")?;
    eprintln!("Listed {name}");
    let mut child = std::process::Command::new(std::env::current_exe()?)
        .args([".", "listen-public", &name])
        .spawn()?;
    answer(&owner)?;
    ensure!(child.wait()?.success(), "The listener process failed");
    owner.room.manage(Manage::Listing { name: None })?;
    owner.wait("unlisted", |_| {
        public_rooms().is_ok_and(|list| list.iter().all(|r| r.name != name))
    })?;
    eprintln!("Unlisted");
    drop(owner);
    let _ = clock.join();
    Ok(())
}

pub(super) fn guest(name: &str) -> Result<()> {
    let room = public_rooms()?
        .into_iter()
        .find(|r| r.name == name)
        .context("The room is not in the public list")?;
    ensure!(room.requests && room.listeners == 0, "Unexpected listing");
    let me = Desk::open(&room.invite(), 1, None, Instant::now())?;
    listen(None, &me)
}

#[test]
fn a_listener_joins_with_the_listener_key_and_cannot_take_a_deck() -> Result<()> {
    local()
}
