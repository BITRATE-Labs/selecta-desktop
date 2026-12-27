use super::*;

#[test]
fn a_flag_survives_restart_and_never_overwrites_a_note_or_star() {
    let mut data = Data::default();
    data.annotate("mix", 48000, Some("bass"), None).unwrap();
    data.annotate("mix", 48000, None, Some(true)).unwrap();
    data.set_flag("mix", 48000, true);
    data.set_flag("mix", 48000, true);
    data.set_flag("mix", 0, true);
    let mut restored: Data = serde_json::from_slice(&serde_json::to_vec(&data).unwrap()).unwrap();
    assert_eq!(restored.flags("mix", 47999), vec![0]);
    assert_eq!(restored.flags("mix", 48000), vec![0, 48000]);
    assert!(restored.flags("other", 48000).is_empty());
    let points = restored.points("mix");
    assert_eq!(points.len(), 2);
    assert!(points.iter().all(|p| p.flagged));
    assert_eq!(points[0].at, 0);
    restored.set_flag("mix", 0, false);
    let a = restored.set_flag("mix", 48000, false);
    assert_eq!(a.len(), 1);
    assert!(a[0].favorite && !a[0].flagged);
    assert_eq!(a[0].note, "bass");
}

#[test]
fn annotations_preserve_old_favorites_and_remove_only_the_chosen_point() {
    let mut data = Data::default();
    data.favorites.insert("one".into(), 240);
    assert!(data.points("one")[0].favorite);
    data.annotate("one", 120, Some(" Bass here "), None)
        .unwrap();
    data.annotate("one", 120, None, Some(true)).unwrap();
    let mut data: Data = serde_json::from_slice(&serde_json::to_vec(&data).unwrap()).unwrap();
    assert_eq!(data.favorites["one"], 120);
    let a = data.points("one");
    assert_eq!(a.len(), 2);
    assert_eq!(a[0].note, "Bass here");
    assert!(a.iter().all(|m| m.favorite));
    assert!(
        data.annotate("one", 120, Some(&"y".repeat(401)), None)
            .is_err()
    );
    assert_eq!(data.points("one"), a);
    let b = data.annotate("one", 120, None, Some(false)).unwrap();
    assert_eq!(data.favorites["one"], 240);
    assert_eq!(b[0].note, "Bass here");
    assert!(!b[0].favorite);
    assert!(data.points("two").is_empty());
    let c = data.annotate("one", 120, Some(""), None).unwrap();
    assert_eq!(c.len(), 1);
    data.annotate("one", 240, None, Some(false)).unwrap();
    assert!(data.favorites.is_empty());
    assert!(data.points("one").is_empty());
}
