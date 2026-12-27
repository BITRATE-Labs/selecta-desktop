//! Exercise the transfer protocol with real private sockets, separate
//! libraries and independent render threads. Never log invitations.
use super::*;
use selecta_room::stage::{Access, Exit, Lead, Manage};
fn invite(d: &Desk) -> String {
    d.room.status.lock().invite.clone()
}
fn access(d: &Desk, role: Actor) -> Option<Access> {
    d.metrics()
        .people
        .iter()
        .find(|p| p.role == role)
        .map(|p| p.access)
}
fn offer(source: &Desk, next: &Desk) -> Result<u64> {
    source.room.lead(Lead::Offer { target: next.who() })?;
    next.wait("leader offer", |s| s.metrics().timing.proposal.is_some())?;
    let p = next.metrics().timing.proposal.unwrap();
    ensure!(
        p.target == next.who() && p.from == source.who(),
        "Wrong leader selected"
    );
    Ok(p.id)
}
pub(super) fn transfer(source: &Desk, next: &Desk, peers: &[&Desk]) -> Result<u64> {
    let original = source.metrics();
    let original_code = invite(source);
    let id = offer(source, next)?;
    next.room.lead(Lead::Accept { id })?;
    let mut at = None;
    for p in peers {
        p.wait("move to new clock", |s| {
            let t = s.metrics().timing;
            t.generation > original.timing.generation
        })?;
        let v = p.metrics();
        ensure!(
            v.timing.leader == Some(next.who())
                && v.timing.generation == original.timing.generation + 1
                && (v.clock != original.clock
                    || (v.clock.is_empty() && invite(p) != original_code))
                && invite(p) == invite(next)
                && p.room.status.lock().lead_ms == playout().frames() as f64 / 48.
                && v.network.min_minor == selecta_room::version::ROOM.min_minor,
            "Clock didn’t move for every participant"
        );
        let frame = v.timing.switched_at.context("No transition frame")?;
        ensure!(
            frame == *at.get_or_insert(frame),
            "Different clock cut frames"
        );
    }
    Ok(at.unwrap())
}
pub(super) fn rejected(code: &str) -> Result<()> {
    let s = Session::room(
        Library::default(),
        code,
        "stale invitation",
        Faults::default(),
    )?;
    let start = Instant::now();
    loop {
        let status = s.status.lock().clone();
        ensure!(!status.online, "A retired invitation joined");
        if status.group.as_ref().unwrap().ended == Some(Exit::Expired) {
            ensure!(status.invite.is_empty(), "Expired invitation exposed");
            return Ok(());
        }
        ensure!(
            start.elapsed() < Duration::from_secs(4),
            "Invitation wasn’t retired"
        );
        pause(5);
    }
}
fn blocked(d: &Desk, action: impl FnOnce() -> Result<()>) -> Result<()> {
    let before = d.room.status.lock().blocked;
    action()?;
    d.wait("rejected action", |s| s.room.status.lock().blocked > before)
}
pub fn run(songs: &[Entry]) -> Result<()> {
    let relay = Relay::bind(std::net::Ipv4Addr::LOCALHOST, 0)?.with_playout(playout());
    let code = relay.invite();
    let clock = thread::spawn(move || relay.run(Duration::from_secs(8)));
    let now = Instant::now();
    let open = |id: usize, ms: u64| {
        Desk::with_network(
            &code,
            id,
            songs.get(id),
            now,
            Faults {
                delay: Duration::from_millis(ms),
                unreachable_first_clock: id == 3,
                ..Faults::default()
            },
        )
    };
    let a = open(0, 13)?;
    let b = open(1, 47)?;
    let c = open(2, 5)?;
    let d = open(3, 9)?;
    let all = [&a, &b, &c, &d];
    a.wait("four seats", |s| {
        s.metrics().people.iter().filter(|p| p.live).count() == 4
    })?;
    ensure!(
        access(&c, a.who()) == Some(Access::Owner) && c.metrics().timing.leader == Some(a.who()),
        "Wrong owner"
    );
    blocked(&b, || b.room.manage(Manage::Grant { target: d.who() }))?;
    a.room.manage(Manage::Grant { target: c.who() })?;
    c.wait("moderator", |x| {
        access(x, x.who()) == Some(Access::Moderator)
    })?;
    blocked(&c, || {
        c.room.manage(Manage::Remove {
            target: a.who(),
            expected: Access::Owner,
        })
    })?;
    blocked(&c, || c.room.lead(Lead::Offer { target: d.who() }))?;
    let id = offer(&a, &d)?;
    d.room.lead(Lead::Decline { id })?;
    a.wait("declined", |x| x.metrics().timing.proposal.is_none())?;
    ensure!(invite(&a) == code, "Decline changed the room");
    for (i, p) in all.iter().enumerate() {
        p.load(i, &songs[i])?;
        p.ready(i)?;
        p.act(i, Op::Fader, if i == 1 { 0. } else { 0.45 })?;
    }
    a.act(0, Op::Play, 0.)?;
    b.room.live.lock().mix.phones.cue[1] = true;
    b.act(1, Op::Play, 0.)?;
    b.wait("private entrance", |x| x.audio.lock().private)?;
    b.act(1, Op::Fader, 0.4)?;
    c.act(2, Op::Play, 0.)?;
    d.act(3, Op::Play, 0.)?;
    a.wait("four live decks", |x| {
        x.board().decks[..4].iter().all(|d| d.playing)
    })?;
    a.act(0, Op::Loop, 1.)?;
    a.act(0, Op::Pitch, 1.5)?;
    a.act(0, Op::Lock, 1.)?;
    b.act(1, Op::Low, 0.35)?;
    pause(220);
    let fail_at = a.room.live.lock().mix.frame;
    let refused = offer(&a, &d)?;
    d.room.lead(Lead::Accept { id: refused })?;
    for dj in all {
        dj.wait("failed handoff recovery", |x| {
            x.metrics().timing.proposal.is_none()
                && x.room.status.lock().message.contains("connect everyone")
        })?;
        ensure!(
            invite(dj) == code
                && dj.metrics().timing.leader == Some(a.who())
                && dj.metrics().timing.generation == 0,
            "A failed leader took control"
        );
    }
    blocked(&d, || d.room.lead(Lead::Accept { id: refused }))?;
    let recovered_at = a.room.live.lock().mix.frame;
    ensure!(recovered_at > fail_at, "Playback stalled during recovery");
    let partial = a
        .metrics()
        .decks
        .iter()
        .flatten()
        .filter(|t| t.prepared < t.pages)
        .count();
    let first = transfer(&a, &b, &all)?;
    a.wait("original clock exited", |_| clock.is_finished())?;
    clock.join().map_err(|_| anyhow::anyhow!("Clock panic"))??;
    ensure!(
        invite(&a) != code && access(&a, b.who()) == Some(Access::Member),
        "Leadership changed other roles"
    );
    b.act(1, Op::BeatJump, 4.)?;
    c.act(2, Op::High, 0.8)?;
    let late = Desk::open(&invite(&a), 4, None, now)?;
    late.wait("late on another clock", |x| {
        x.board().decks[..4].iter().all(|d| d.playing)
    })?;
    pause(420);
    let joined = compare(&a, &[&late])?;
    let stale = invite(&a);
    c.room.manage(Manage::Remove {
        target: late.who(),
        expected: Access::Member,
    })?;
    late.wait("removed", |p| p.metrics().ended == Some(Exit::Removed))?;
    b.wait("rotated", |p| invite(p) != stale)?;
    rejected(&stale)?;
    let second = transfer(&b, &c, &all)?;
    ensure!(
        second > first && access(&b, c.who()) == Some(Access::Moderator),
        "Second handoff lost roles"
    );
    let third = transfer(&c, &a, &all)?;
    ensure!(
        third > second && c.metrics().timing.leader == Some(a.who()),
        "Original leader couldn’t take over again"
    );
    pause(460);
    for s in all {
        ensure!(
            s.board().decks[..4]
                .iter()
                .all(|d| d.playing && d.starts == 1),
            "Interrupted transport"
        );
        ensure!(
            s.audio.lock().attacks.len() == 4 && s.room.status.lock().reconnects == 0,
            "Reconnect or repeated attack during handoff"
        );
    }
    let captures = compare(&a, &all)?;
    let stale = invite(&a);
    b.room.manage(Manage::Propose { target: d.who() })?;
    c.wait("pending ballot", |s| s.metrics().ballot.is_some())?;
    let poll = c.metrics().ballot.unwrap();
    ensure!(
        poll.needed == 2 && poll.yes == 1 && poll.eligible && poll.choice.is_none(),
        "Wrong count"
    );
    blocked(&b, || {
        b.room.manage(Manage::Vote {
            poll: poll.id,
            yes: true,
        })
    })?;
    blocked(&d, || {
        d.room.manage(Manage::Vote {
            poll: poll.id,
            yes: true,
        })
    })?;
    c.room.manage(Manage::Vote {
        poll: poll.id,
        yes: true,
    })?;
    d.wait("removed by vote", |p| {
        p.metrics().ended == Some(Exit::Removed)
    })?;
    a.wait("vote changed invite", |p| invite(p) != stale)?;
    rejected(&stale)?;
    let replacement = Desk::open(&invite(&c), 5, None, now)?;
    replacement.wait("offered live deck", |s| s.board().decks[3].offered)?;
    replacement.act(3, Op::Claim, 0.)?;
    a.wait("continued by replacement", |x| {
        x.board().decks[3].owner == Some(replacement.who())
    })?;
    a.room.manage(Manage::Transfer { target: c.who() })?;
    b.wait("owner change", |x| {
        access(x, c.who()) == Some(Access::Owner) && access(x, a.who()) == Some(Access::Member)
    })?;
    ensure!(
        a.metrics().timing.leader == Some(a.who()),
        "Owner change moved room time"
    );
    pause(420);
    let end = compare(&a, &[&b, &c, &replacement])?;
    let ok = [&captures, &end, &joined].into_iter().all(|v| {
        v.as_array()
            .unwrap()
            .iter()
            .all(|row| row["during_play"] == 0 && row["late"] == 0 && row["unprepared"] == 0)
    });
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({
            "ok":ok, "buffer_frames":playout().frames(), "outbound_ms":[13,47,5,9], "original_clock_exited":true, "declined":true,
            "unreachable":{"failed_at":fail_at,"recovered_at":recovered_at,"old_clock_preserved":true,"stale_accept_rejected":true},
            "partially_shared_tracks":partial,"cut_frames":[first,second,third],"starts":[1,1,1,1],
            "handoff":captures,"late_arrival":joined,"after_vote":end,
            "direct_removal":true,"vote_threshold":poll.needed,"vote_removal":true,"retired_invites":2,
            "preserved_private_cue":b.audio.lock().private && b.room.live.lock().mix.phones.cue[1],
            "access_checks":true, "independent_roles":true
        }))?
    );
    ensure!(ok, "An output paused during the test");
    Ok(())
}
