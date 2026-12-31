//! Listeners from the public room list. `listen` runs on loopback in one
//! process. `public` needs SELECTA_ROOMS_LOCAL pointing at a local
//! `wrangler dev` relay and starts a second process that joins from the list.
use super::*;
use selecta_room::stage::{
    Access, Manage, Reaction, local_listener, lookup_listener, public_id, public_rooms,
};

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
        never: false,
    })?;
    Ok(())
}

pub(super) fn local() -> Result<()> {
    let relay = Relay::bind(std::net::Ipv4Addr::LOCALHOST, 0)?.with_playout(playout());
    let invite = relay.invite();
    let clock = thread::spawn(move || relay.run(Duration::from_secs(1)));
    let epoch = Instant::now();
    let owner = Desk::open(&invite, 0, None, epoch)?;
    owner.wait("owner online", |d| d.room.status.lock().online)?;
    let me = Desk::open(&local_listener(&invite)?, 1, None, epoch)?;
    thread::scope(|s| {
        let other = s.spawn(|| answer(&owner));
        listen(Some(&owner), &me)?;
        other.join().unwrap()
    })?;
    owner.room.manage(Manage::OpenControl { enabled: false })?;
    me.wait("assigned decks only", |d| {
        !d.room.status.lock().shared_control()
    })?;
    let guest = Desk::open(&local_listener(&invite)?, 2, None, epoch)?;
    guest.wait("second listener", |d| {
        d.who() != Actor::Dj(0) && d.room.status.lock().online
    })?;
    let target = guest.who();
    owner.wait("named listener", |d| {
        access(d, target) == Some(Access::Listener)
    })?;
    owner.room.manage(Manage::DeckAccess {
        target,
        enabled: true,
    })?;
    guest.wait("direct DJ grant", |d| d.room.status.lock().shared_control())?;
    ensure!(
        !me.room.status.lock().shared_control(),
        "Grant reached another DJ"
    );
    owner.room.manage(Manage::DeckAccess {
        target,
        enabled: false,
    })?;
    guest.wait("revoked all-deck access", |d| {
        !d.room.status.lock().shared_control()
    })?;
    ensure!(
        access(&guest, target) == Some(Access::Member),
        "Revoking deck access removed DJ status"
    );
    let radio = Desk::open(&local_listener(&invite)?, 3, None, epoch)?;
    radio.wait("listener online", |d| d.room.status.lock().online)?;
    owner.room.manage(Manage::CloseRoom { generation: 0 })?;
    for client in [&owner, &me, &guest, &radio] {
        client.wait("room closed", |d| {
            d.metrics().ended == Some(selecta_room::stage::Exit::Expired)
        })?;
        ensure!(
            client.room.status.lock().invite.is_empty(),
            "Invite retained"
        );
    }
    clock.join().unwrap()?;
    Ok(())
}

pub(super) fn host() -> Result<()> {
    ensure!(
        std::env::var("SELECTA_ROOMS_LOCAL")
            .ok()
            .and_then(|s| s.parse::<std::net::SocketAddrV4>().ok())
            .is_some_and(|addr| addr.ip().is_loopback()),
        "Run the directory check against a local relay"
    );
    let name = format!("Check {}", std::process::id());
    let relay = Relay::coded()?.with_playout(playout());
    let id = public_id(&relay.invite()).context("Missing public room ID")?;
    let mut prefix = u64::from_str_radix(&id[..10], 16)?;
    let mut code = String::new();
    for _ in 0..6 {
        code.insert(
            0,
            char::from_digit((prefix % 36) as u32, 36)
                .unwrap()
                .to_ascii_uppercase(),
        );
        prefix /= 36;
    }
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
    owner.wait("public code removed", |_| {
        lookup_listener(&code).is_ok_and(|rooms| rooms.is_empty())
    })?;
    owner.room.manage(Manage::ListenerCode {
        name: Some(name.clone()),
    })?;
    owner.wait("listener code registration", |d| {
        d.metrics().settings.listed == "Listener code active"
    })?;
    ensure!(
        public_rooms()?.iter().all(|room| room.room != id),
        "Unlisted room was published"
    );
    let rooms = lookup_listener(&code)?;
    ensure!(
        rooms.len() == 1 && rooms[0].room == id && rooms[0].name == name,
        "Wrong unlisted room"
    );
    owner.room.manage(Manage::AutoApprove { enabled: true })?;
    owner.wait("automatic approval enabled", |d| {
        d.metrics().settings.auto_approve
    })?;
    let guest = Desk::open(&rooms[0].invite(), 2, None, Instant::now())?;
    listen(None, &guest)?;
    owner.room.manage(Manage::ListenerCode { name: None })?;
    owner.wait("listener code removed", |_| {
        lookup_listener(&code).is_ok_and(|rooms| rooms.is_empty())
    })?;
    eprintln!("Unlisted listener joined, requested play, was promoted, and sharing stopped");
    owner.room.manage(Manage::Listing {
        name: Some(name.clone()),
    })?;
    owner.wait("listed again", |d| d.metrics().settings.listed == "Listed")?;
    owner.room.manage(Manage::CloseRoom { generation: 0 })?;
    guest.wait("remote end of room", |d| {
        d.metrics().ended == Some(selecta_room::stage::Exit::Expired)
    })?;
    owner.wait("closed room removed from directory", |_| {
        public_rooms().is_ok_and(|list| list.iter().all(|r| r.room != id))
            && lookup_listener(&code).is_ok_and(|rooms| rooms.is_empty())
    })?;
    eprintln!("Closing the room retired its listing and code");
    drop(guest);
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
