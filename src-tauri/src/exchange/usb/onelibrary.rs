//! Unprotected snapshots only. Column names and units follow
//! https://pyrekordbox.readthedocs.io/en/stable/formats/onelibrary.html
use super::*;

fn id(s: &str) -> Result<u32> {
    s.parse()
        .context("Invalid OneLibrary identifier or sequence")
}

pub(super) fn load(
    path: &Path,
    library: &mut Library,
    progress: &mut impl FnMut(usize, usize) -> Result<()>,
) -> Result<()> {
    let db = sqlite::Db::open(path)?;
    let columns = db
        .columns("content", &["content_id", "title", "path"])
        .context("Unsupported OneLibrary content table")?;
    db.columns(
        "playlist",
        &[
            "playlist_id",
            "sequenceNo",
            "name",
            "attribute",
            "playlist_id_parent",
        ],
    )?;
    db.columns(
        "playlist_content",
        &["playlist_id", "content_id", "sequenceNo"],
    )?;

    // Construct the projection from literal column and table names only.
    let mut query = String::from("SELECT c.content_id,c.path,c.title");
    let mut fields = vec!["Name"];
    for (column, field) in [
        ("bpmx100", "Bpm100"),
        ("length", "Length"),
        ("djComment", "Comments"),
        ("rating", "Rating"),
        ("releaseYear", "Year"),
        ("dateAdded", "DateAdded"),
        ("fileSize", "Size"),
        ("bitrate", "BitRate"),
        ("djPlayCount", "PlayCount"),
        ("trackNo", "TrackNumber"),
        ("releaseDate", "ReleaseDate"),
        ("samplingRate", "SampleRate"),
        ("bitDepth", "BitsPerSample"),
        ("color_id", "Colour"),
    ] {
        if columns.contains(column) {
            query.push_str(&format!(",c.{column}"));
            fields.push(field);
        }
    }
    let mut from = String::from(" FROM content c");
    for (table, column, field) in [
        ("artist", "artist_id_artist", "Artist"),
        ("album", "album_id", "Album"),
        ("genre", "genre_id", "Genre"),
        ("key", "key_id", "Tonality"),
        ("label", "label_id", "Label"),
    ] {
        if columns.contains(column) {
            let key = format!("{table}_id");
            db.columns(table, &[&key, "name"])?;
            query.push_str(&format!(",[{table}].name"));
            from.push_str(&format!(
                " LEFT JOIN [{table}] ON [{table}].{key}=c.{column}"
            ));
            fields.push(field);
        }
    }
    let mut tick = |lib: &mut Library| -> Result<()> {
        lib.count_row()?;
        if lib.rows.is_multiple_of(64) {
            progress(lib.rows, 0)?;
        }
        Ok(())
    };
    db.rows(&(query + &from), |row| {
        tick(library)?;
        let mut metadata: Fields = fields
            .iter()
            .zip(&row[2..])
            .filter(|(_, s)| !s.is_empty())
            .map(|(field, s)| (field.to_string(), s.clone()))
            .collect();
        let bpm = metadata
            .remove("Bpm100")
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        if let Some(length) = metadata
            .remove("Length")
            .and_then(|s| s.parse::<u32>().ok())
            .filter(|&n| n > 0)
        {
            metadata.insert("TotalTime".into(), (f64::from(length) / 1000.).to_string());
        }
        library.track(id(&row[0])?, &row[1], bpm, metadata)
    })?;
    db.rows(
        "SELECT COALESCE(playlist_id_parent,0),playlist_id,sequenceNo,attribute,name FROM playlist",
        |row| {
            tick(library)?;
            library.node(
                id(&row[0])?,
                id(&row[1])?,
                id(&row[2])?,
                row[3] == "1",
                row[4].clone(),
            )
        },
    )?;
    db.rows(
        "SELECT playlist_id,sequenceNo,content_id FROM playlist_content",
        |row| {
            tick(library)?;
            library.entry(id(&row[0])?, id(&row[1])?, id(&row[2])?);
            Ok(())
        },
    )
}
