use super::*;

fn parse(xml: &str) -> Result<snapshot::Index> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("collection.nml");
    fs::write(&file, xml)?;
    let result = read(&file, |_, _| Ok(()));
    assert_eq!(fs::read_to_string(file)?, xml);
    result
}

#[test]
fn nested_lists_resolve_collection_keys_in_order_including_repeats() -> Result<()> {
    let index = parse(
        r#"<NML VERSION="19"><COLLECTION ENTRIES="2">
        <ENTRY TITLE="A &amp; B" ARTIST="DJ"><LOCATION VOLUME="X:" DIR="/:Music/:" FILE="one.mp3"></LOCATION>
        <ALBUM TITLE="Single"/><INFO PLAYTIME_FLOAT="60.5" KEY="10m" GENRE="House" BITRATE="320000" COLOR="6"/>
        <TEMPO BPM="120"/><CUE_V2 TYPE="4" START="250" HOTCUE="-1"/>
        <CUE_V2 TYPE="5" START="1500" LEN="2000" HOTCUE="7" NAME="Roll"/>
        <CUE_V2 TYPE="3" START="10" HOTCUE="-1" NAME="n.n."/></ENTRY>
        <ENTRY TITLE="Other"><LOCATION VOLUME="Macintosh HD" DIR="/:Users/:Music/:" FILE="two.wav"/></ENTRY>
        </COLLECTION><PLAYLISTS><NODE NAME="$ROOT" TYPE="FOLDER"><SUBNODES>
        <NODE TYPE="FOLDER" NAME="Sets"><SUBNODES><NODE TYPE="PLAYLIST" NAME="Live">
        <PLAYLIST TYPE="LIST" UUID="abc">
        <ENTRY><PRIMARYKEY TYPE="TRACK" KEY="Macintosh HD/:Users/:Music/:two.wav"/></ENTRY>
        <ENTRY><PRIMARYKEY TYPE="TRACK" KEY="X:/:Music/:one.mp3"/></ENTRY>
        <ENTRY><PRIMARYKEY TYPE="TRACK" KEY="X:/:Music/:gone.mp3"/></ENTRY><ENTRY/>
        <ENTRY><PRIMARYKEY TYPE="TRACK" KEY="X:/:Music/:one.mp3"/></ENTRY>
        </PLAYLIST></NODE></SUBNODES></NODE>
        <NODE TYPE="FOLDER" NAME="Empty"><SUBNODES COUNT="0"/></NODE>
        <NODE TYPE="SMARTLIST" NAME="Auto"><SMARTLIST/></NODE>
        </SUBNODES></NODE></PLAYLISTS></NML>"#,
    )?;
    assert_eq!(index.items.len(), 2);
    assert_eq!((index.skipped_refs, index.smart, index.folders), (2, 1, 2));
    assert_eq!((index.outline[1].at, index.outline[1].depth), (1, 0));
    let list = &index.lists[0];
    assert_eq!(list.name, "Live");
    assert_eq!(list.folder, ["Sets"]);
    assert_eq!(list.ids.len(), 3);
    assert_eq!(list.ids[1], list.ids[2]);
    assert_eq!(index.items[&list.ids[0]].fields["Name"], "Other");
    let row = &index.items[&list.ids[1]];
    assert_eq!(row.fields["Name"], "A & B");
    assert_eq!(row.fields["Tonality"], "10m");
    assert_eq!(row.fields["BitRate"], "320");
    assert_eq!(row.fields["Colour"], "Purple");
    assert_eq!(row.fields["TotalTime"], "60.5");
    assert_eq!(row.tempos[0]["Inizio"], "0.25");
    assert_eq!(row.tempos[0]["Bpm"], "120");
    assert_eq!(row.cues[0].slot, Some(7));
    assert_eq!(row.cues[0].end, Some((3.5 * HZ) as u64));
    assert_eq!(row.cues[1].kind, "load");
    assert_eq!(row.cues[1].name, "");
    Ok(())
}

#[test]
fn unsafe_paths_and_bad_marks_stay_unplayable() -> Result<()> {
    let index = parse(
        r#"<NML><COLLECTION><ENTRY TITLE="Offline"><LOCATION VOLUME="C:" DIR="/:../:" FILE="x.mp3"/>
        <CUE_V2 TYPE="5" START="0" LEN="-2"/><CUE_V2 TYPE="0" START="NaN"/>
        <CUE_V2 TYPE="4" START="1000"/></ENTRY></COLLECTION></NML>"#,
    )?;
    let row = index.items.values().next().unwrap();
    assert!(!row.issue.is_empty());
    assert!(row.cues.is_empty() && row.tempos.is_empty());
    assert_eq!(row.markers.len(), 3);
    Ok(())
}

#[test]
fn rejects_incomplete_collections_and_honors_cancellation() -> Result<()> {
    for xml in [
        "<NML/>",
        "<OTHER><COLLECTION/></OTHER>",
        "<NML><COLLECTION>",
        "<NML><COLLECTION ENTRIES=\"1\"/></NML>",
    ] {
        assert!(parse(xml).is_err());
    }
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("collection.nml");
    fs::write(&file, "<NML><COLLECTION/></NML>")?;
    assert!(read(&file, |_, _| bail!("cancel")).is_err());
    Ok(())
}

#[test]
fn resolves_local_volume_and_keeps_playlists_stable_across_renames() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let audio = dir.path().join("song.wav");
    fs::write(&audio, b"fixture")?;
    let parent = dir.path().to_string_lossy().replace('\\', "/");
    let (volume, path) = if cfg!(windows) {
        parent.split_at(2)
    } else {
        ("Macintosh HD", parent.as_str())
    };
    let path = quick_xml::escape::escape(format!("{path}/").replace('/', "/:")).into_owned();
    let xml = format!(
        r#"<NML VERSION="20"><COLLECTION ENTRIES="1">
        <ENTRY><LOCATION DIR="{path}" FILE="song.wav" VOLUME="{volume}"/>
        <MUSICAL_KEY VALUE="21"/><TEMPO BPM="120"/>
        <CUE_V2 TYPE="4" START="-250" HOTCUE="-1"/>
        <CUE_V2 TYPE="4" START="10000" HOTCUE="-1"><GRID BPM="125"/></CUE_V2></ENTRY>
        </COLLECTION><PLAYLISTS><NODE TYPE="PLAYLIST" NAME="Set A">
        <PLAYLIST UUID="xyz"><ENTRY><PRIMARYKEY TYPE="TRACK" KEY="{volume}{path}song.wav"/></ENTRY></PLAYLIST>
        </NODE></PLAYLISTS></NML>"#
    );
    let a = parse(&xml)?;
    let b = parse(&xml.replace("Set A", "Set B"))?;
    assert_eq!(a.lists[0].key, b.lists[0].key);
    let row = &a.items[&a.lists[0].ids[0]];
    assert_eq!(row.issue, "");
    assert_eq!(Path::new(&row.fields["Location"]), audio);
    assert_eq!(row.fields["Tonality"], "Am");
    assert_eq!(row.tempos[0]["Inizio"], "1.75");
    assert_eq!(row.tempos[1]["Bpm"], "125");
    assert_eq!(fs::read(audio)?, b"fixture");
    Ok(())
}
