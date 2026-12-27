//! Destination changes with a real link and no driver, encoder or network peer.
use super::*;
use Need::{Nobody, Used};
use tempfile::tempdir;

#[test]
fn direct_and_spout_share_a_page_but_can_stop_independently() -> Result<()> {
    let folder = tempdir()?;
    let root = folder.path();
    let (_desk, mut link) = for_test(root);
    let (stream, _tap) = direct::Picture::local("orbit", 5000, 1);
    link.broadcast(root, Some(stream.clone()))?;
    assert!(link.sent().iter().all(Option::is_none));
    assert_eq!(link.outputs.len(), 1);
    link.send(root, [Nobody, Used], 60, true);
    assert_eq!(link.outputs.len(), 1);
    assert_eq!(link.sent()[1].as_ref().unwrap()["rate"], 60);
    link.send(root, [Nobody, Nobody], 30, false);
    assert_eq!(link.outputs.len(), 1);
    assert!(link.sent().iter().all(Option::is_none));
    assert!(Arc::ptr_eq(link.direct.as_ref().unwrap(), &stream));
    link.send(root, [Nobody, Used], 60, false);
    link.broadcast(root, None)?;
    assert_eq!(link.outputs.len(), 1);
    assert_eq!(link.sent()[1].as_ref().unwrap()["name"], "Selecta Orbit");
    assert_eq!(Arc::strong_count(&stream), 1);
    link.send(root, [Nobody, Nobody], 30, false);
    assert!(link.outputs.is_empty());
    Ok(())
}

#[test]
fn a_second_layout_never_evicts_one_already_live() -> Result<()> {
    let folder = tempdir()?;
    let root = folder.path();
    let (_desk, mut link) = for_test(root);
    let (stream, _tap) = direct::Picture::local("orbit", 5000, 1);
    link.send(root, [Used, Nobody], 60, false);
    link.pretend(true, false);
    assert!(link.broadcast(root, Some(stream.clone())).is_err());
    assert!(link.direct.is_none());
    assert!(link.outputs[0].shares());
    assert_eq!(link.outputs[0].plan.index(), 0);

    link.send(root, [Nobody, Nobody], 60, false);
    link.broadcast(root, Some(stream.clone()))?;
    link.send(root, [Used, Nobody], 60, false);
    assert_eq!(link.outputs.len(), 1);
    assert_eq!(link.outputs[0].plan.index(), 1);
    assert!(!link.outputs[0].shares());
    assert!(Arc::ptr_eq(link.direct.as_ref().unwrap(), &stream));
    assert_eq!(link.sent()[0].as_ref().unwrap()["fault"], "No memory");
    Ok(())
}
