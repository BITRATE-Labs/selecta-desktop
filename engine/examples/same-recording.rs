//! What Selecta can already say about which files hold the same recording, in
//! the form Tests/same-recording/score.py reads. Never writes to the music.
//!   same-recording alike|exact|aligned|tags files.tsv out.jsonl
//! files.tsv has one "id<TAB>path" per line.
use anyhow::{Context, Result, bail};
use selecta_engine::{
    Entry, audio_id, decode,
    recording::Signature,
    same::{ENOUGH, Level, Search, Sound, compare, print},
    scan,
};
use serde_json::json;
use std::{
    collections::HashMap,
    env, fs,
    io::Write,
    path::Path,
    sync::atomic::{AtomicUsize, Ordering},
    thread,
};

const THREADS: usize = 8;

fn main() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    let [mode, files, out] = &args[..] else {
        bail!("same-recording alike|exact|aligned|tags files.tsv out.jsonl")
    };
    let list = fs::read_to_string(files)?;
    let files: Vec<_> = list
        .lines()
        .map(|l| l.split_once('\t').context("Expected id<TAB>path"))
        .collect::<Result<_>>()?;
    let mut out = std::io::BufWriter::new(fs::File::create(out)?);
    match mode.as_str() {
        "alike" => alike(&files, &mut out)?,
        "exact" => exact(&files, &mut out)?,
        "tags" => tags(&files, &mut out)?,
        "aligned" => aligned(&files, &mut out)?,
        _ => bail!("Unknown mode"),
    }
    Ok(out.flush()?)
}

fn link(a: &str, b: &str, frames: i32) -> serde_json::Value {
    json!({"a": a, "b": b, "link": "same", "offset": f64::from(frames) / 48000., "rate": 1})
}

// What the library does: fingerprints, then a comparison of every
// pair that resembles each other.
fn alike(files: &[(&str, &str)], out: &mut impl Write) -> Result<()> {
    let prints = each(files, |(id, path)| {
        let made = scan(Path::new(path)).and_then(|e| Ok(print(&decode(&e)?.data)));
        made.inspect_err(|e| eprintln!("{id}: {e:#}"))
            .unwrap_or_default()
    });
    let all: Vec<usize> = (0..files.len()).collect();
    let near = each(&all, |&i| {
        let search = Search::new(&prints[i]);
        let like = |&j: &usize| search.votes(&prints[j]) >= ENOUGH;
        (0..i).filter(like).collect::<Vec<_>>()
    });
    eprintln!("{} pairs", near.iter().map(Vec::len).sum::<usize>());
    let found = each(&all, |&i| -> Result<Vec<_>> {
        let read = |i: usize| -> Result<_> {
            let entry = scan(Path::new(files[i].1))?;
            let sound = Sound::new(&decode(&entry)?.data);
            Ok((entry, sound))
        };
        if near[i].is_empty() {
            return Ok(vec![]);
        }
        let (entry, sound) = read(i)?;
        let mut rows = vec![];
        for &j in &near[i] {
            let (other, theirs) = read(j)?;
            let v = compare(&sound, &theirs, &|| true)?.heed_names(&entry, &other);
            let mut row =
                json!({"a": files[i].0, "b": files[j].0, "link": "version", "differs": v.differs});
            match v.level {
                Level::A | Level::B => {
                    row["link"] = "same".into();
                    row["offset"] = v.stretches[0].offset.into();
                    row["rate"] = v.stretches[0].rate.into();
                }
                Level::C => (),
                Level::D => continue,
            }
            rows.push(row);
        }
        Ok(rows)
    });
    for row in found.into_iter().flat_map(Result::unwrap_or_default) {
        writeln!(out, "{row}")?;
    }
    Ok(())
}

fn exact(files: &[(&str, &str)], out: &mut impl Write) -> Result<()> {
    let names = each(files, |(_, path)| {
        let path = Path::new(path);
        let file = audio_id::audio_facts(path, &|| true)?.file_sha;
        let mut id = [0; 32];
        hex::decode_to_slice(file, &mut id)?;
        audio_id::sound(path, selecta_engine::Id(id), &|| true)
    });
    let mut seen = HashMap::<String, Vec<&str>>::new();
    for ((id, _), name) in files.iter().zip(names) {
        let Ok(name) = name else { continue };
        let same = seen.entry(name).or_default();
        for other in same.iter() {
            writeln!(out, "{}", link(other, id, 0))?;
        }
        same.push(id);
    }
    Ok(())
}

fn tags(files: &[(&str, &str)], out: &mut impl Write) -> Result<()> {
    for ((id, _), entry) in files.iter().zip(entries(files)) {
        let Some(e) = entry else { continue };
        let row = json!({"id": id, "title": e.title, "artist": e.artist, "meta": e.meta});
        writeln!(out, "{row}")?;
    }
    Ok(())
}

// The Beatport list's own comparison, asked about every pair. It only
// accepts lengths within a tenth of a second, so neighbours suffice.
fn aligned(files: &[(&str, &str)], out: &mut impl Write) -> Result<()> {
    let mut rows: Vec<_> = files
        .iter()
        .zip(entries(files))
        .filter_map(|((id, _), e)| {
            let e = e?;
            let seconds: f64 = e.meta.get("TotalTime")?.parse().ok()?;
            Some((*id, seconds, e))
        })
        .collect();
    rows.sort_by(|a, b| a.1.total_cmp(&b.1));
    let mut near: Vec<(&str, f64, Signature)> = vec![];
    for part in rows.chunks(32) {
        let read = each(part, |(_, _, e)| Signature::read(e, &|| true));
        let first = near.len();
        near.extend(
            part.iter()
                .zip(read)
                .filter_map(|(r, s)| Some((r.0, r.1, s.ok()?))),
        );
        let pairs: Vec<_> = (first..near.len())
            .flat_map(|b| (0..b).map(move |a| (a, b)))
            .filter(|&(a, b)| near[b].1 - near[a].1 < 0.5)
            .collect();
        let found = each(&pairs, |&(a, b)| near[a].2.alignment(&near[b].2, &|| true));
        for ((a, b), lag) in pairs.into_iter().zip(found) {
            if let Some(lag) = lag? {
                writeln!(out, "{}", link(near[a].0, near[b].0, lag))?;
            }
        }
        let last = part.last().map_or(0., |r| r.1);
        near.retain(|r| last - r.1 < 0.5);
    }
    Ok(())
}

fn entries(files: &[(&str, &str)]) -> Vec<Option<Entry>> {
    each(files, |(_, path)| scan(Path::new(path)).ok())
}

fn each<T: Sync, R: Send>(items: &[T], work: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let next = AtomicUsize::new(0);
    let mut done: Vec<_> = thread::scope(|s| {
        let run = || {
            let mut mine = vec![];
            loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(item) = items.get(i) else {
                    return mine;
                };
                mine.push((i, work(item)));
            }
        };
        let threads: Vec<_> = (0..THREADS).map(|_| s.spawn(run)).collect();
        threads
            .into_iter()
            .flat_map(|t| t.join().unwrap())
            .collect()
    });
    done.sort_by_key(|d| d.0);
    done.into_iter().map(|d| d.1).collect()
}
