use super::*;
// Tests/selecta/vault-vector.mjs constructs this known answer using Node.
// Two all-zero ciphertext chunks, the last one only 73 bytes long.
fn data() -> (Access, Vec<u8>, [u8; 32]) {
    let v = json!({"fileSha":"d36adb47cdbd8d80bcaed9f1bd04bd6f35b178e036c07056de12d6dab5a9c2fc","keyVersion":9,"chunkTags":["1ca9f7b94054c51e67f70b970c864d10","431fbdd410d9397918830298dddfe52a"],"chunkSizeBytes":1048576,"sizeBytes":1048649,"ciphertextSha":"437886cdfb732df5e55d1d16b4e871900493e35eaaca2589d0e033563c04e988"});
    let mut raw = v;
    raw["filename"] = json!("local.wav");
    raw["blobSecret"] = json!("31".repeat(32));
    let access: Access = serde_json::from_value(raw).unwrap();
    let pin = digest(&access.file_sha).unwrap();
    (access, vec![0u8; CHUNK + 73], pin)
}
fn open(access: &Access, data: &[u8], pin: [u8; 32]) -> Result<Vec<u8>> {
    let folder = tempfile::tempdir()?;
    let mut source = tempfile::tempfile_in(folder.path())?;
    source.write_all(data)?;
    let out = access.open(&mut source, folder.path(), pin, access.size_bytes, &|| true)?;
    Ok(fs::read(out.path())?)
}
#[test]
fn independent_short_last_chunk_and_wrong_file_are_distinguished() {
    let (mut a, b, pin) = data();
    let plain = open(&a, &b, pin).unwrap();
    assert_eq!(<[u8; 32]>::from(Sha256::digest(&plain)), pin);
    assert!(open(&a, &b[..b.len() - 1], pin).is_err());
    let mut wrong = b.clone();
    wrong[2] ^= 1;
    assert!(open(&a, &wrong, pin).is_err());
    let tag = a.chunk_tags[1].clone();
    a.chunk_tags[1] = "11".repeat(16);
    assert!(open(&a, &b, pin).is_err());
    a.chunk_tags[1] = tag;
    assert!(open(&a, &b, [12; 32]).is_err());
    // Even a valid encrypted file must match the independently chosen edit.
    a.file_sha = hex::encode([12; 32]);
    assert!(
        open(&a, &b, [12; 32])
            .unwrap_err()
            .to_string()
            .contains("different edit")
    );
    a.file_sha = hex::encode(pin);
    a.chunk_size_bytes += 1;
    assert!(open(&a, &b, pin).is_err());
}
#[test]
fn a_storage_request_is_separate_from_the_member_api() {
    let (mut a, _, _) = data();
    let cloud = "https://sandbox-example.convex.cloud";
    a.url =
        Some("https://sandbox-example.convex.cloud/api/storage/abc?signature=fixture".to_owned());
    assert!(a.piece(cloud, 0).is_ok());
    for bad in [
        "http://sandbox-example.convex.cloud/api/storage/a",
        "https://sandbox-example.convex.site/api/storage/b",
        "https://anywhere.invalid/api/storage/c",
        "https://sandbox-example.convex.cloud/api/track",
        "https://127.0.0.1/api/storage/f",
    ] {
        a.url = Some(bad.into());
        assert!(a.piece(cloud, 0).is_err())
    }
    a.filename = "../../music.exe".into();
    assert!(
        a.check(&digest(&a.file_sha).unwrap(), a.size_bytes)
            .is_err()
    );
}
#[test]
fn sealing_matches_the_independent_writer_and_opens_again() -> Result<()> {
    let folder = tempfile::tempdir()?;
    let (mut access, zeros, pin) = data();
    let plain = open(&access, &zeros, pin)?;
    let write = |bytes: &[u8], pin, size| {
        let mut out = tempfile::tempfile_in(folder.path())?;
        let mut source = bytes;
        let key = "31".repeat(32);
        let recipe = Recipe {
            size,
            part: None,
            secret: &key,
            version: 9,
        };
        let made = seal(&mut source, &mut out, pin, &recipe, &|| true)?;
        let mut sent = vec![];
        out.read_to_end(&mut sent)?;
        anyhow::Ok((made, sent))
    };
    // Byte for byte what the Node implementation makes of this file.
    let (made, sent) = write(&plain, pin, plain.len())?;
    assert_eq!(sent, zeros);
    assert_eq!(made.ciphertext_sha, access.ciphertext_sha);
    assert_eq!(made.chunk_tags, access.chunk_tags);
    for size in [1, CHUNK - 1, CHUNK, 2 * CHUNK] {
        let plain: Vec<u8> = (0..size).map(|n| (n * 7 / 5) as u8).collect();
        let pin = Sha256::digest(&plain).into();
        let (made, sent) = write(&plain, pin, size)?;
        access.file_sha = hex::encode(pin);
        access.size_bytes = size;
        access.chunk_tags = made.chunk_tags;
        access.ciphertext_sha = made.ciphertext_sha;
        assert_eq!(open(&access, &sent, pin)?, plain);
        // Shorter, longer or different bytes than the ones that were named.
        assert!(write(&plain[1..], pin, size).is_err());
        assert!(write(&[&plain[..], b"x"].concat(), pin, size).is_err());
        assert!(write(&plain, [3; 32], size).is_err());
    }
    Ok(())
}

/// Both values also stand in the website's own tests.
#[test]
fn a_file_in_parts_is_named_by_the_hashes_of_its_parts() -> Result<()> {
    let mut whole = Whole::new(10, Some(4));
    for part in [&b"0123"[..], b"4567", b"89"] {
        whole.add(part);
    }
    assert_eq!(
        hex::encode(whole.finish().0),
        "20a2099db13f33ce66412c5f58416ee887abcc79f6987ed0c55f6d7db540743b"
    );
    let size = 64 * CHUNK + 1;
    let mut whole = Whole::new(size, Some(32 * CHUNK));
    let zeros = vec![0; CHUNK];
    for n in 0..65 {
        whole.add(&zeros[..(size - n * CHUNK).min(CHUNK)]);
    }
    let (name, parts) = whole.finish();
    assert_eq!(parts.len(), 3);
    assert_eq!(
        hex::encode(name),
        "4e0167693be5ab058342be02fe39f742a4191743a773cc23a3f94d7433b99f16"
    );

    // The same sealed bytes, named another way.
    let folder = tempfile::tempdir()?;
    let plain: Vec<u8> = (0..5 * CHUNK + 9).map(|n| (n * 7 / 5) as u8).collect();
    let pin = Sha256::digest(&plain).into();
    let write = |part| {
        let recipe = Recipe {
            size: plain.len(),
            part,
            secret: &"31".repeat(32),
            version: 9,
        };
        let mut out = tempfile::tempfile_in(folder.path())?;
        let made = seal(&mut &plain[..], &mut out, pin, &recipe, &|| true)?;
        let mut sent = vec![];
        out.read_to_end(&mut sent)?;
        anyhow::Ok((made, sent))
    };
    let (one, sealed) = write(None)?;
    let (made, same) = write(Some(2 * CHUNK))?;
    assert!(sealed == same && one.chunk_tags == made.chunk_tags);
    assert_ne!(one.ciphertext_sha, made.ciphertext_sha);
    let hashes = sealed
        .chunks(2 * CHUNK)
        .map(|p| hex::encode(Sha256::digest(p)));
    assert_eq!(made.parts, Vec::from_iter(hashes));
    let (mut access, ..) = data();
    access.file_sha = hex::encode(pin);
    access.size_bytes = plain.len();
    access.chunk_tags = made.chunk_tags;
    access.ciphertext_sha = made.ciphertext_sha;
    access.part_size_bytes = Some(2 * CHUNK);
    assert_eq!(open(&access, &sealed, pin)?, plain);
    let mut swapped = sealed.clone();
    swapped[..4 * CHUNK].rotate_left(2 * CHUNK);
    assert!(open(&access, &swapped, pin).is_err());
    for odd in [0, CHUNK + 1, MAX_PART + CHUNK] {
        assert!(part_size(odd).is_err());
    }
    Ok(())
}
