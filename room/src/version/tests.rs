use super::*;
#[test]
fn patch_or_even_major_app_changes_do_not_imply_a_wire_break() {
    let me = Build::default();
    let mut guest = Build {
        app: "17.5.1".to_string(),
        ..Build::default()
    };
    assert_eq!(me.check(&guest, true), Ok(ROOM.minor));
    guest.network.minor = ROOM.min_minor;
    assert_eq!(me.check(&guest, true), Ok(ROOM.min_minor));
    assert_eq!(guest.check(&me, false), Ok(ROOM.min_minor));
    guest.network.minor = 22;
    assert_eq!(me.check(&guest, true), Ok(ROOM.minor));
    guest.app = "Track titles must never be sent as versions".to_owned();
    assert_eq!(me.check(&guest, true), Err(Mismatch::Invalid));
}
#[test]
fn invites_state_minimum_and_preserve_compatibility_on_handoff() {
    let prior = Network {
        minor: 1,
        min_minor: 0,
        ..ROOM
    };
    for version in [
        "invite/2.0-0",
        "invite/2.1-0",
        "invite/2.1-1",
        "invite/2.2-2",
        "invite/2.3-3",
        "invite/2.4-4",
        "invite/2.5-4",
        "invite/2.6-6",
        "invite/2.7-6",
        "invite/2.8-8",
        "invite/2.9-9",
        "invite/2.10-10",
        "invite/2.11-10",
        "invite/2.11-11",
        "invite/2.12-11",
        "invite/2.12-12",
    ] {
        assert_eq!(Network::invitation(version), Err(Mismatch::RoomTooOld));
    }
    let prev = Network {
        minor: 10,
        min_minor: 10,
        ..ROOM
    };
    let legacy = Network { minor: 13, ..ROOM };
    assert_eq!(
        Network::invitation("invite/2.13-13"),
        Ok(("invite", legacy))
    );
    assert_eq!(legacy.negotiate(ROOM), Ok(13));
    assert_eq!(
        Network::invitation("invite/2.14-13"),
        Ok(("invite", Network { minor: 14, ..ROOM }))
    );
    assert_eq!(
        Network::invitation("invite/2.15-13"),
        Ok(("invite", Network { minor: 15, ..ROOM }))
    );
    assert_eq!(Network::invitation("invite/2.16-13"), Ok(("invite", ROOM)));
    assert_eq!(prev.negotiate(ROOM), Err(Mismatch::GuestTooOld));
    assert_eq!(ROOM.negotiate(prev), Err(Mismatch::RoomTooOld));
    for invalid in [
        "1",
        "1.0",
        "1.1-2",
        "0.0-0",
        "1.1-0/",
        "1.1-0a",
        "1.02-0",
        "1.8-+1",
        "1.70000-0",
    ] {
        assert_eq!(Network::read(invalid), Err(Mismatch::Invalid));
    }
    assert_eq!(Network::invitation("invite"), Err(Mismatch::Unversioned));
    assert_eq!(
        Network::invitation("invite/3.0-0"),
        Err(Mismatch::GuestTooOld)
    );
    assert_eq!(
        Network::invitation(&format!("invite/2.{0}-{0}", ROOM.minor + 1)),
        Err(Mismatch::GuestTooOld)
    );
    assert_eq!(
        Network::invitation("invite/1.1-0"),
        Err(Mismatch::RoomTooOld)
    );
    let newer = Network {
        minor: ROOM.minor + 1,
        ..ROOM
    };
    assert_eq!(newer.negotiate(ROOM), Ok(ROOM.minor));
    assert_eq!(newer.negotiate(prior), Err(Mismatch::RoomTooOld));
    assert_eq!(prior.negotiate(newer), Err(Mismatch::GuestTooOld));
    assert_eq!(ROOM.negotiate(newer), Ok(ROOM.minor));
    assert_eq!(
        Network { major: 3, ..ROOM }.negotiate(ROOM),
        Err(Mismatch::RoomTooOld)
    );
}

#[test]
fn portable_rehearsals_never_pick_up_installed_data() {
    let d = tempfile::tempdir().unwrap();
    let local = d.path().join("Local");
    let base = local.join("Programs").join("Selecta");
    let trial = d.path().join("work").join("Selecta");
    for folder in [&base, &trial] {
        std::fs::create_dir_all(folder).unwrap();
        assert_eq!(super::profile_at(folder, &local), folder.join("Data"));
        std::fs::write(folder.join("Selecta.install"), "0.5.0").unwrap();
    }
    assert_eq!(
        super::profile_at(&base, &local),
        local.join("Selecta").join("Data")
    );
    assert_eq!(super::profile_at(&trial, &local), trial.join("Data"));
    let update = base.join("Versions").join("a".repeat(64));
    std::fs::create_dir_all(&update).unwrap();
    std::fs::write(base.join("Selecta.exe"), []).unwrap();
    assert_eq!(
        super::profile_at(super::portable_base(&update), &local),
        local.join("Selecta").join("Data")
    );
}
