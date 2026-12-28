use super::*;
#[test]
fn only_the_room_version_decides_who_can_join() {
    let me = Build::default();
    let mut guest = Build {
        app: "17.5.1".to_string(),
        ..Build::default()
    };
    assert_eq!(me.check(&guest, true), Ok(ROOM.minor));
    guest.network.minor = ROOM.minor + 5;
    assert_eq!(me.check(&guest, true), Ok(ROOM.minor));
    assert_eq!(guest.check(&me, false), Ok(ROOM.minor));
    guest.app = "Track titles must never be sent as versions".to_owned();
    assert_eq!(me.check(&guest, true), Err(Mismatch::Invalid));
}
#[test]
fn an_older_copy_is_told_to_update_whichever_side_it_is_on() {
    let before_pad_launch = Network {
        minor: 20,
        min_minor: 20,
        ..ROOM
    };
    assert_eq!(
        before_pad_launch.negotiate(ROOM),
        Err(Mismatch::GuestTooOld)
    );
    assert_eq!(ROOM.negotiate(before_pad_launch), Err(Mismatch::RoomTooOld));
    // Selecta 0.8.0, whose Sync still ends outside the fader's range.
    let old = Network {
        minor: 16,
        min_minor: 13,
        ..ROOM
    };
    assert_eq!(old.negotiate(ROOM), Err(Mismatch::GuestTooOld));
    assert_eq!(ROOM.negotiate(old), Err(Mismatch::RoomTooOld));
    for (version, said) in [
        ("invite/2.16-13".to_owned(), "runs an older Selecta"),
        ("invite/2.19-19".to_owned(), "runs an older Selecta"),
        ("invite/2.20-20".to_owned(), "runs an older Selecta"),
        ("invite/2.21-21".to_owned(), "runs an older Selecta"),
        ("invite/1.1-0".to_owned(), "runs an older Selecta"),
        (format!("invite/2.{0}-{0}", ROOM.minor + 1), "needs a newer"),
        ("invite/3.0-0".to_owned(), "needs a newer Selecta. Update"),
        ("invite".to_owned(), "Ask for a new invite"),
    ] {
        let told = Network::invitation(&version).unwrap_err().to_string();
        assert!(told.contains(said), "{version}: {told}");
    }
    assert_eq!(
        Network::invitation(&format!("invite/{}", ROOM.stamp())),
        Ok(("invite", ROOM))
    );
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
    let newer = Network {
        minor: ROOM.minor + 1,
        ..ROOM
    };
    assert_eq!(newer.negotiate(ROOM), Ok(ROOM.minor));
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
