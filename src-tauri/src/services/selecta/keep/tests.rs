use super::fake::{Fake, song};
use super::*;
use selecta_engine::audio_id::audio_facts;
use std::cell::Cell;

#[test]
fn beatport_paths_use_store_credits_then_a_clean_fallback() {
    let mut rows = vec![];
    find_files(&[
        json!({"entryId":"credit","fileId":"file","fileSha":"aa".repeat(32),"filename":"beatport/1234.flac.flac","purchase":{"artist":"Studio","title":"Example - Mix"}}),
        json!({"entryId":"old","fileId":"file","fileSha":"bb".repeat(32),"filename":"beatport/5678.wav.wav"}),
        json!({"entryId":"own","fileId":"file","fileSha":"cc".repeat(32),"filename":"Demo.wav"}),
    ],false,&mut HashSet::new(),&mut rows).unwrap();
    assert_eq!(rows[0].name, "Studio - Example - Mix.flac");
    assert_eq!(rows[1].name, "Beatport track 5678.wav");
    assert_eq!(rows[2].name, "Demo.wav");
    assert_eq!(rows[1].file, "file");
    assert_eq!(rows[1].entry, "old");
    assert_eq!(rows[1].id.0, [0xbb; 32]);
}

#[test]
fn vault_pagination_ends_only_when_both_cursors_finish_or_stall() {
    let end = Value::Null;
    let f = json!("folder");
    let e = json!("entry");
    let folders = json!({"nextFolderCursor": f});
    let entries = json!({"nextEntryCursor": e});
    assert_eq!(
        next_cursors(&folders, &end, &end),
        Some((f.clone(), end.clone()))
    );
    assert_eq!(
        next_cursors(&entries, &f, &end),
        Some((end.clone(), e.clone()))
    );
    assert_eq!(next_cursors(&entries, &end, &e), None);
    assert_eq!(next_cursors(&json!({}), &f, &e), None);
}

#[test]
fn directly_shared_entries_are_private_and_deduplicated_against_folder_grants() {
    let row = json!({"owner":"Member","entryId":"one","fileId":"a","fileSha":"aa".repeat(32),"filename":"edit.wav","sizeBytes":12,"shareId":"grant"});
    let page = json!({"page":[row,row],"cursor":null});
    let mut files = std::collections::BTreeMap::new();
    let mut seen = HashSet::new();
    direct_entries(&page, &mut files, &mut seen).unwrap();
    let rows = &files["Member"];
    assert_eq!(rows.len(), 1);
    assert!(rows[0].private);
    assert_eq!(rows[0].entry, "one");
    assert_eq!(json!(rows[0])["share"], "grant");
    let mut from_folder = std::collections::BTreeMap::new();
    direct_entries(&page, &mut from_folder, &mut seen).unwrap();
    assert!(from_folder["Member"].is_empty());
    assert!(direct_entries(&json!({}), &mut files, &mut seen).is_err());
}

#[test]
fn vault_credit_is_bounded_and_does_not_forward_unrelated_fields() {
    let input = json!({"entryId":"one","fileId":"a","fileSha":"aa".repeat(32),"filename":"test.wav","credit":{"artist":"Studio","title":"Example","bpm":174.25,"durationMs":185000,"musicalKey":"7A","comment":"Omitted"}});
    for shared in [false, true] {
        let mut files = Vec::new();
        find_files(
            std::slice::from_ref(&input),
            shared,
            &mut HashSet::new(),
            &mut files,
        )
        .unwrap();
        let data = json!(files[0]);
        if shared {
            assert!(data.get("credit").is_none());
        } else {
            assert_eq!(
                data["credit"],
                json!({"artist":"Studio","title":"Example","bpm":174.25,"durationMs":185000.0,"musicalKey":"7A"})
            )
        }
    }
}

fn put(s: &Services, path: &Path, name: &str) -> Result<()> {
    let facts = audio_facts(path, &|| true)?;
    s.vault_put(
        path,
        &facts,
        name,
        false,
        &path.with_extension("work"),
        &|_: usize| true,
    )
    .map(drop)
}
fn entries(s: &Services) -> Vec<Stored> {
    let listing = s.vault_list().unwrap();
    assert!(listing.complete);
    listing
        .folders
        .into_iter()
        .flat_map(|f| f.entries)
        .collect()
}
#[test]
fn a_kept_file_comes_back_as_the_same_bytes_and_tells_nobody_its_title() -> Result<()> {
    let fake = Fake::start();
    let s = fake.services();
    let dir = tempfile::tempdir()?;
    // 2.2 MB, so the last chunk is a short one.
    let path = dir.path().join("a.wav");
    song(&path, 12, 1);
    let sent = std::cell::Cell::new(0);
    let facts = audio_facts(&path, &|| true)?;
    let name = "Secret Artist - Secret Title.wav";
    s.vault_put(&path, &facts, name, false, dir.path(), &|n: usize| {
        sent.set(sent.get() + n);
        true
    })?;
    let plain = fs::read(&path)?;
    assert_eq!(sent.get(), plain.len());
    {
        let held = fake.held.lock();
        let stored = held.objects.values().next().unwrap();
        assert!(stored.len() == plain.len() && stored[..4096] != plain[..4096]);
        for (path, _, body) in &held.log {
            assert_ne!(path, "/api/vault/upload");
            assert!(body["operation"] == "commit" || !body.to_string().contains("Secret"));
        }
    }
    let item = entries(&s).remove(0);
    assert_eq!(item.id.to_string(), facts.file_sha);
    let other = tempfile::tempdir()?;
    let (row, file) = s.vault_get(&item, other.path(), &mut Partial::default(), &|_| true)?;
    assert_eq!(fs::read(file.path())?, plain);
    assert_eq!(
        (row.artist.as_str(), row.title.as_str()),
        ("Secret Artist", "Secret Title")
    );
    // A grant for another edit than the one that was listed is refused.
    let mut wrong = item.clone();
    wrong.id = Id([7; 32]);
    assert!(
        s.vault_get(&wrong, other.path(), &mut Partial::default(), &|_| true)
            .is_err()
    );
    Ok(())
}
#[test]
fn a_lost_answer_is_repeated_and_a_refused_file_leaves_nothing() -> Result<()> {
    let fake = Fake::start();
    let s = fake.services();
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("a.wav");
    song(&path, 1, 2);
    fake.held.lock().mute_commit = true;
    put(&s, &path, "One.wav")?;
    assert_eq!(entries(&s).len(), 1);
    song(&path, 1, 3);
    fake.held.lock().refuse_commit = true;
    let e = put(&s, &path, "Two.wav").unwrap_err().to_string();
    assert!(e.contains("damaged"), "{e}");
    // Stopped while sending.
    let facts = audio_facts(&path, &|| true)?;
    let stop = |n: usize| n == 0;
    assert!(
        s.vault_put(&path, &facts, "Two.wav", false, dir.path(), &stop)
            .is_err()
    );
    // The file changed after it was identified.
    song(&path, 1, 4);
    let e = s.vault_put(&path, &facts, "Two.wav", false, dir.path(), &|_: usize| {
        true
    });
    assert!(e.unwrap_err().to_string().contains("changed on disk"));
    assert_eq!((entries(&s).len(), fake.held.lock().objects.len()), (1, 1));
    Ok(())
}
#[test]
fn a_folder_shared_on_the_website_takes_no_file() -> Result<()> {
    let fake = Fake::start();
    let s = fake.services();
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("a.wav");
    song(&path, 1, 6);
    let says = |e: anyhow::Error| {
        let refusal = e.downcast_ref::<Refusal>().unwrap();
        assert_eq!(refusal.code.as_deref(), Some("folderShared"));
        let words = format!("{e:#}");
        assert!(
            words.starts_with("Can’t upload to your shared Vault folder “Selecta”")
                && words.ends_with("stop sharing it on trackselecta.com, then try again."),
            "{words}"
        );
    };
    fake.held.lock().shared = vec!["folder-own"];
    says(put(&s, &path, "One.wav").unwrap_err());
    // Shared while the file was on its way.
    fake.held.lock().shared.clear();
    let facts = audio_facts(&path, &|| true)?;
    let share = |n: usize| {
        if n > 0 {
            fake.held.lock().shared = vec!["folder-own"];
        }
        true
    };
    let e = s.vault_put(&path, &facts, "One.wav", false, dir.path(), &share);
    says(e.unwrap_err());
    let held = fake.held.lock();
    assert!(held.objects.is_empty() && held.entries.is_empty());
    drop(held);
    // The other folder isn't affected.
    s.vault_put(&path, &facts, "One.wav", true, dir.path(), &|_: usize| true)?;
    let folders = s.vault_list()?.folders;
    let names: Vec<_> = folders.iter().map(|f| f.name.as_str()).collect();
    assert_eq!(names, ["Selecta", "Selecta private", "Edits"]);
    assert_eq!(folders[1].entries.len(), 1);
    Ok(())
}
#[test]
fn an_interrupted_download_continues_where_it_can() -> Result<()> {
    let fake = Fake::start();
    let s = fake.services();
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("a.wav");
    song(&path, 12, 5);
    put(&s, &path, "One.wav")?;
    let item = entries(&s).remove(0);
    let plain = fs::read(&path)?;
    for no_ranges in [false, true] {
        {
            let mut held = fake.held.lock();
            held.no_ranges = no_ranges;
            held.cut = Some(1_500_000);
        }
        let mut partial = Partial::default();
        assert!(
            s.vault_get(&item, dir.path(), &mut partial, &|_| true)
                .is_err()
        );
        let have = partial.bytes();
        assert!(have > 0 && have <= 1_500_000);
        let read = std::cell::Cell::new(0);
        let (_, file) = s.vault_get(&item, dir.path(), &mut partial, &|n| {
            read.set(read.get() + n);
            true
        })?;
        assert_eq!(fs::read(file.path())?, plain);
        let expected = if no_ranges { 0 } else { have };
        assert_eq!(read.get() as u64, plain.len() as u64 - expected);
    }
    // Damaged on the server: refused, and not kept as a start for the next try.
    for object in fake.held.lock().objects.values_mut() {
        object[9] ^= 1;
    }
    let mut partial = Partial::default();
    let e = s.vault_get(&item, dir.path(), &mut partial, &|_| true);
    assert!(e.unwrap_err().to_string().contains("damaged") && partial.bytes() == 0);
    Ok(())
}

/// A queue that lets a track go until so many parts are stored.
struct Until(u64, Cell<u64>, Cell<usize>);
impl Transit for Until {
    fn step(&self, bytes: usize) -> bool {
        self.2.set(self.2.get() + bytes);
        true
    }
    fn allowed(&self) -> bool {
        self.1.get() < self.0
    }
    fn stored(&self, bytes: u64) {
        self.1.set(bytes);
    }
}
fn until(bytes: u64) -> Until {
    Until(bytes, Cell::new(0), Cell::new(0))
}
const PART: usize = vault::CHUNK;
#[test]
fn a_large_file_goes_in_parts_and_only_the_missing_ones_go_again() -> Result<()> {
    let fake = Fake::start();
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("a.wav");
    // Four whole parts and a short one.
    song(&path, 24, 11);
    let (facts, size) = (audio_facts(&path, &|| true)?, fs::read(&path)?.len());
    // A new sign-in each time, as after a restart: nothing here remembers.
    let put = |way: &dyn Transit| {
        let s = fake.services();
        s.vault_put(&path, &facts, "Set.wav", false, dir.path(), way)
    };
    let sent = || {
        let held = fake.held.lock();
        let files = held.log.iter().filter(|r| r.0 == "/api/storage/upload");
        (files.count(), held.objects.len(), held.entries.len())
    };
    {
        let mut held = fake.held.lock();
        (held.part, held.skip, held.cut) = (Some(PART), 2, Some(300_000));
    }
    assert_eq!(
        put(&until(u64::MAX)).unwrap_err().to_string(),
        crate::https::CONNECTION_ERROR
    );
    assert_eq!(sent(), (2, 2, 0));
    // Stopped in the third.
    let left = Cell::new(400_000);
    let stop = |n: usize| {
        left.set(left.get() - n as i64);
        left.get() > 0
    };
    assert!(put(&stop).is_err());
    assert_eq!(sent(), (2, 2, 0));
    // The third arrives changed. Only that one is let go.
    fake.held.lock().damage = true;
    assert!(
        put(&until(u64::MAX))
            .unwrap_err()
            .to_string()
            .contains("damaged")
    );
    assert_eq!(sent(), (3, 2, 0));
    // All of it arrives, and the service can't finish.
    fake.held.lock().fail_commit = 2;
    let way = until(u64::MAX);
    assert!(put(&way).is_err());
    assert_eq!((way.1.get(), way.2.get()), (size as u64, size - 2 * PART));
    assert_eq!(sent(), (6, 5, 0));
    // The next answer is lost on its way back.
    fake.held.lock().mute_commit = true;
    let way = until(u64::MAX);
    let file = put(&way)?.unwrap();
    assert_eq!((way.1.get(), way.2.get()), (size as u64, 0));
    assert_eq!(sent(), (6, 5, 1));
    let s = fake.services();
    let item = entries(&s).remove(0);
    assert_eq!(
        (item.file.as_str(), item.size),
        (file.as_str(), size as u64)
    );
    let (_, copy) = s.vault_get(&item, dir.path(), &mut Partial::default(), &|_| true)?;
    assert_eq!(fs::read(copy.path())?, fs::read(&path)?);
    // A refusal at the end leaves nothing.
    song(&path, 24, 12);
    fake.held.lock().refuse_commit = true;
    assert!(self::put(&s, &path, "Two.wav").is_err());
    assert_eq!(fake.held.lock().objects.len(), 5);
    Ok(())
}
#[test]
fn a_track_marked_private_on_its_way_is_never_published() -> Result<()> {
    let fake = Fake::start();
    let s = fake.services();
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("a.wav");
    song(&path, 24, 13);
    let facts = audio_facts(&path, &|| true)?;
    let put = |way: &dyn Transit| s.vault_put(&path, &facts, "Set.wav", false, dir.path(), way);
    let gone = |e: Result<Option<String>>| {
        assert_eq!(e.unwrap_err().to_string(), STAYS);
        let held = fake.held.lock();
        assert!(held.objects.is_empty() && held.entries.is_empty());
        assert_eq!(held.log.last().unwrap().2["operation"], "discard");
    };
    fake.held.lock().part = Some(PART);
    // While the third part travels, and after the last one.
    gone(put(&until(3 * PART as u64)));
    gone(put(&until(facts_size(&path))));
    // Everything arrived in an earlier try. Nothing is left to send.
    fake.held.lock().fail_commit = 2;
    assert!(put(&until(u64::MAX)).is_err());
    assert_eq!(fake.held.lock().objects.len(), 5);
    gone(put(&until(facts_size(&path))));
    // Marked while a part travels that then breaks off.
    struct Marked(Cell<usize>);
    impl Transit for Marked {
        fn step(&self, bytes: usize) -> bool {
            self.0.set(self.0.get() + bytes);
            true
        }
        fn allowed(&self) -> bool {
            self.0.get() <= 2 * PART
        }
    }
    {
        let mut held = fake.held.lock();
        (held.skip, held.cut) = (2, Some(500_000));
    }
    assert!(put(&Marked(Cell::new(0))).is_err());
    assert!(fake.held.lock().objects.is_empty());
    // An ordinary file has one part.
    fake.held.lock().part = None;
    struct Once(Cell<bool>);
    impl Transit for Once {
        fn step(&self, bytes: usize) -> bool {
            self.0.set(self.0.get() && bytes == 0);
            true
        }
        fn allowed(&self) -> bool {
            self.0.get()
        }
    }
    gone(put(&Once(Cell::new(true))));
    Ok(())
}
fn facts_size(path: &Path) -> u64 {
    path.metadata().unwrap().len()
}
#[test]
fn a_file_in_parts_continues_inside_a_part_and_keeps_its_order() -> Result<()> {
    let fake = Fake::start();
    let s = fake.services();
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("a.wav");
    song(&path, 24, 14);
    fake.held.lock().part = Some(PART);
    put(&s, &path, "Set.wav")?;
    let item = entries(&s).remove(0);
    let plain = fs::read(&path)?;
    for no_ranges in [false, true] {
        {
            let mut held = fake.held.lock();
            (held.skip, held.cut, held.no_ranges) = (1, Some(500_000), no_ranges);
        }
        let mut partial = Partial::default();
        let get = |partial: &mut Partial, step: &dyn Fn(usize) -> bool| {
            s.vault_get(&item, dir.path(), partial, step)
        };
        assert!(get(&mut partial, &|_| true).is_err());
        let have = partial.bytes();
        assert!((PART as u64 + 1..=PART as u64 + 500_000).contains(&have));
        let read = Cell::new(0);
        let (_, file) = get(&mut partial, &|n| {
            read.set(read.get() + n as u64);
            true
        })?;
        assert_eq!(fs::read(file.path())?, plain);
        // Without ranges the second part starts again, and only that one.
        let kept = if no_ranges { PART as u64 } else { have };
        assert_eq!(read.get(), plain.len() as u64 - kept);
    }
    let says = |change: &dyn Fn(&mut Vec<Value>)| {
        let before = fake.held.lock().entries[0].clone();
        change(
            fake.held.lock().entries[0]["grant"]["partUrls"]
                .as_array_mut()
                .unwrap(),
        );
        let e = s.vault_get(&item, dir.path(), &mut Partial::default(), &|_| true);
        fake.held.lock().entries[0] = before;
        e.unwrap_err().to_string()
    };
    assert!(says(&|urls| urls.swap(1, 2)).contains("damaged"));
    assert!(says(&|urls| drop(urls.pop())).contains("Incomplete"));
    assert!(says(&|urls| urls.clear()).contains("unavailable"));
    Ok(())
}
