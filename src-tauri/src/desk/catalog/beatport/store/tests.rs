use super::*;
#[test]
fn formats_normalize_and_hide_links() -> Result<()> {
    let item = json!({"id":874321,"artists":[{"name":"Paper"},{"name":"Leaf"}],"name":"Sun","mix_name":"VIP","length_ms":240500,"bpm":174,"key":{"camelot_letter":"A","camelot_number":6},"url":"do-not-export"});
    let data = json!({"count":2,"results":[{"track":item,"position":0},{"track":item,"position":1}],"next":null});
    let rows = read_page(&data, false)?;
    assert_eq!(rows["rows"][0]["id"], "874321");
    assert_eq!(rows["rows"][1]["artist"], "Paper, Leaf");
    assert_eq!(rows["rows"][0]["title"], "Sun (VIP)");
    assert_eq!(rows["rows"][0]["seconds"], 240.5);
    assert_eq!(rows["rows"][0]["key"], "6A");
    assert!(!rows.to_string().contains("do-not-export"));
    let flat = read_page(&json!({"tracks":[item]}), false)?;
    assert_eq!(flat["rows"][0], rows["rows"][1]);
    assert!(read_page(&json!({"results":[{"track":null}]}), false).is_err());
    assert!(read_page(&json!({"results":[],"next":"not-empty"}), false).is_err());
    let lists = read_page(
        &json!({"results":[{"id":577,"name":"Eight bars","track_count":2}],"next":"https://example.invalid/not-consumed"}),
        true,
    )?;
    assert_eq!(lists["more"], true);
    assert!(!lists.to_string().contains("example.invalid"));
    Ok(())
}
