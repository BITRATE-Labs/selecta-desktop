use super::*;

/// Two DJs with real queues, on the given network versions.
fn linked(minors: [u16; 2]) -> Result<Clock> {
    let mut c = room();
    for (who, minor) in [OWNER, FRIEND].into_iter().zip(minors) {
        let mut build = Build::default();
        build.network.minor = minor;
        let peer = c.participants.get_mut(&who).unwrap();
        peer.ports.control = Some(Port::queued(false, build.clone(), 0)?.0);
        peer.ports.bulk = Some(Port::queued(true, build, 0)?.0);
    }
    Ok(c)
}
fn waves(flow: &Flow) -> Vec<usize> {
    let mut parts: Vec<_> = flow
        .iter()
        .filter_map(|(_, page)| page.checked_sub(media::WAVE))
        .collect();
    parts.sort_unstable();
    parts
}
fn answer(c: &mut Clock, key: Key, part: usize) -> Result<()> {
    let bytes = media::pack_wave(key, media::WAVE + part, Some(vec![part as u8; 60]));
    c.upload(OWNER, bytes.clone(), media::digest(&bytes))
}

#[test]
fn the_waveform_follows_the_first_sound_and_starts_at_the_playhead() -> Result<()> {
    let mut c = linked([ROOM.minor; 2])?;
    let key = select(&mut c, OWNER, 0, 75)?;
    publish(&mut c, key, 0..0)?;
    c.distribute()?;
    assert!(
        waves(&c.participants[&OWNER].issued).is_empty(),
        "not ready"
    );
    // The first pages make the deck ready. Then the waveform goes before
    // the pages that nobody needs yet.
    for i in 0..5 {
        let page = media::pack(key, i, &vec![[0.125, -0.5]; PAGE]);
        let digest = media::digest(&page);
        c.upload(OWNER, page, digest)?;
        let guest = c.participants.get_mut(&FRIEND).unwrap();
        guest.receiving.insert((key, i), c.now);
        c.ack(FRIEND, key, i, digest)?;
    }
    c.participants.get_mut(&OWNER).unwrap().issued = Flow::default();
    c.distribute()?;
    assert!(c.cache[&key].ready_since.is_some());
    let parts = Clip::wave_parts(48 * PAGE);
    assert_eq!(
        waves(&c.participants[&OWNER].issued),
        (0..parts.min(SPARE_WINDOW)).collect::<Vec<_>>()
    );
    answer(&mut c, key, 0)?;
    c.distribute()?;
    assert_eq!(waves(&c.participants[&FRIEND].receiving), [0]);
    // Confirmed parts are not sent again.
    let digest = c.cache[&key].wave[&0].1;
    assert!(c.ack(FRIEND, key, media::WAVE, Id([1; 32])).is_err());
    c.participants
        .get_mut(&FRIEND)
        .unwrap()
        .receiving
        .insert((key, media::WAVE), c.now);
    c.ack(FRIEND, key, media::WAVE, digest)?;
    c.distribute()?;
    assert!(!waves(&c.participants[&FRIEND].receiving).contains(&0));
    Ok(())
}

#[test]
fn an_older_selecta_keeps_the_outline() -> Result<()> {
    for minors in [[24, 25], [25, 24]] {
        let mut c = linked(minors)?;
        let key = select(&mut c, OWNER, 0, 76)?;
        publish(&mut c, key, 0..5)?;
        c.distribute()?;
        assert!(c.cache[&key].ready_since.is_some());
        for peer in c.participants.values() {
            assert!(waves(&peer.issued).is_empty() && waves(&peer.receiving).is_empty());
        }
    }
    Ok(())
}

#[test]
fn a_supplier_without_a_waveform_is_asked_once() -> Result<()> {
    let mut c = linked([ROOM.minor; 2])?;
    let key = select(&mut c, OWNER, 0, 77)?;
    publish(&mut c, key, 0..5)?;
    c.distribute()?;
    let bytes = media::pack_wave(key, media::WAVE, None);
    c.upload(OWNER, bytes.clone(), media::digest(&bytes))?;
    c.participants.get_mut(&OWNER).unwrap().issued = Flow::default();
    c.distribute()?;
    assert!(waves(&c.participants[&OWNER].issued).is_empty());
    Ok(())
}
