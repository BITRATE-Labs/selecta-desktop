use super::*;

/// Two DJs with real queues.
fn linked() -> Result<Clock> {
    let mut c = room();
    for who in [OWNER, FRIEND] {
        let build = Build::default();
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
    let mut c = linked()?;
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
fn a_supplier_without_a_waveform_is_asked_once() -> Result<()> {
    let mut c = linked()?;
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
