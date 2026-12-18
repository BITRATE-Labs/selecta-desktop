//! Local, portable library access. No network, audio or live control surface.
mod moments;

use anyhow::{Context, Result, bail, ensure};
use selecta_engine::{
    Entry, Id, RATE,
    take::{History, Info},
};
use selecta_room::{
    Library,
    playlists::{self, Edit, List},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    env, fs,
    io::{self, BufRead, BufReader, BufWriter, Write},
    path::PathBuf,
};

fn print(value: &Value) -> Result<()> {
    let mut stdout = io::stdout().lock();
    serde_json::to_writer(&mut stdout, value)?;
    writeln!(stdout)?;
    Ok(())
}
fn main() {
    if let Err(e) = run() {
        eprintln!("{}", json!({"ok":false,"error":format!("{e:#}")}));
        std::process::exit(1)
    }
}

struct Book {
    root: PathBuf,
    app: PathBuf,
    data: Value,
    lib: Library,
}

fn initial() -> Value {
    json!({"entries":[],"catalog":{},"favorites":{},"links":[]})
}

fn valid_take(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

impl Book {
    fn open(app: PathBuf) -> Result<Self> {
        let root = selecta_room::version::data_dir(&app);
        let file = root.join("collection.json");
        let data: Value = if file.try_exists()? {
            serde_json::from_slice(&fs::read(file)?)?
        } else {
            initial()
        };
        ensure!(
            data["entries"].is_array() && data["favorites"].is_object() && data["links"].is_array(),
            "Unknown collection format"
        );
        let lib = Library::default();
        for row in data["entries"].as_array().unwrap() {
            let entry: Entry = serde_json::from_value(row.clone())?;
            lib.entries.write().insert(entry.id, entry);
        }
        if !selecta_room::version::installed(&app) {
            lib.demos(&app.join("Crate"))?;
            lib.studies(&app.join("Crate"))?;
        } else {
            lib.entries
                .write()
                .retain(|_, e| !selecta_room::version::bundled(&app, &e.path))
        }
        Ok(Self {
            root,
            app,
            data,
            lib,
        })
    }

    fn take(&self, name: &str) -> Result<PathBuf> {
        ensure!(valid_take(name), "Use an exact name from history");
        let dir = if name == "example" {
            self.app.join("Example")
        } else {
            self.root.join("Takes").join(name)
        };
        ensure!(
            dir.is_dir() && !fs::symlink_metadata(&dir)?.file_type().is_symlink(),
            "Unknown take"
        );
        Ok(dir)
    }

    fn notes(&self, name: &str) -> Value {
        let fav = &self.data["favorites"][name];
        let mut points = self.data["moments"][name]
            .as_array()
            .cloned()
            .unwrap_or_default();
        if !fav.is_null() && !points.iter().any(|p| p["at"] == *fav) {
            points.push(json!({"at":fav,"favorite":true,"note":""}));
        }
        json!({"favorite":fav,"moments":points})
    }

    fn history(&self) -> Result<Value> {
        let mut items = Vec::new();
        if !selecta_room::version::installed(&self.app) {
            items.push("example".to_owned());
        }
        let folder = self.root.join("Takes");
        if folder.try_exists()? {
            for found in fs::read_dir(folder)? {
                let entry = found?;
                let name = entry.file_name().to_string_lossy().into_owned();
                if entry.file_type()?.is_dir() && valid_take(&name) && name != "example" {
                    items.push(name)
                }
            }
        }
        items.sort_unstable_by(|a, b| b.cmp(a));
        let mut results = vec![];
        let mut incomplete = vec![];
        for name in items {
            let p = self.take(&name)?.join("take.json");
            if !p.try_exists()? {
                incomplete.push(name);
                continue;
            }
            let Ok(info) = serde_json::from_slice::<Info>(&fs::read(p)?) else {
                incomplete.push(name);
                continue;
            };
            results.push(json!({"take":name,"info":info,"review":self.notes(&name)}));
        }
        Ok(json!({"takes":results,"unfinished":incomplete}))
    }

    fn tracks(&self, query: &str) -> Result<Value> {
        let mut plays = HashMap::<Id, u64>::new();
        let log = self.root.join("plays.log");
        if log.try_exists()? {
            for line in BufReader::new(fs::File::open(log)?).lines() {
                if let Ok(id) = Id::try_from(line?) {
                    *plays.entry(id).or_default() += 1;
                }
            }
        }
        let query = query.to_lowercase();
        let mut result = vec![];
        for e in self.lib.list() {
            let label = format!("{} {}", e.label().to_lowercase(), e.id);
            if !query.split_whitespace().all(|q| label.contains(q)) {
                continue;
            }
            let local = plays.get(&e.id).copied().unwrap_or_default();
            let linked =
                &self.data["catalog"]["linked"]["items"][e.id.to_string()]["fields"]["PlayCount"];
            let external = linked
                .as_str()
                .or_else(|| e.meta.get("PlayCount").map(String::as_str))
                .and_then(|n| n.parse::<u64>().ok())
                .unwrap_or(0);
            result.push(json!({"id":e.id,"artist":e.artist,"title":e.title,"key":e.key,"marks":e.marks,"local_plays":local,"linked_plays":external,"dj_plays":local.saturating_add(external)}));
        }
        Ok(json!({"tracks":result}))
    }

    fn inspect(&self, name: &str, cmd: &str, at: Option<u64>) -> Result<Value> {
        let history = History::open(&self.take(name)?)?;
        let mut result = json!({"take":name,"info":history.info,"review":self.notes(name)});
        if let Some(notes) = &history.notes {
            // The recorded track labels and DJ names belong to this take.
            // Looking up today's library alone loses a friend's contribution.
            result["room"] = json!(notes);
        }
        if let Some(frame) = at {
            ensure!(frame < history.info.frames, "Frame outside this take");
            result["at"] = json!(frame);
            result["inspection"] = json!(history.inspect(frame));
        } else if cmd == "moves" {
            result["moves"]=Value::Array(history.events.iter().map(|event|{
                let m=event.change;
                let d=event.board.decks[m.side];
                json!({"at":event.at,"sequence":event.seq,"who":event.who,"deck":m.side+1,"id":d.id,"revision":d.rev,"control":m.op,"value":m.value,"marks":d.marks,"color_fx":event.board.fx,"quantized":m.next_beat})
            }).collect());
        } else {
            let mut titles = serde_json::Map::new();
            for p in &history.entries {
                let id = p.id.to_string();
                if !titles.contains_key(&id) {
                    let title = history
                        .notes
                        .as_ref()
                        .and_then(|n| n.tracks.iter().find(|t| t.id == p.id))
                        .map(|t| json!({"artist":t.artist,"title":t.title}))
                        .or_else(|| {
                            self.lib
                                .lookup(p.id)
                                .ok()
                                .map(|e| json!({"artist":e.artist,"title":e.title}))
                        });
                    titles.insert(id, json!(title));
                }
            }
            result["edits"] = Value::Object(titles);
            result["entries"] = Value::Array(
                history
                    .entries
                    .iter()
                    .map(|p| json!({"deck":p.side+1,"id":p.id,"start":p.start,"end":p.end}))
                    .collect(),
            );
            result["doubles"] = json!(moments::doubles(&history));
        }
        Ok(result)
    }

    fn lists(&self) -> Result<(Vec<List>, Vec<List>)> {
        let read = |v: &Value| -> Result<Vec<List>> {
            if v.is_null() {
                Ok(vec![])
            } else {
                Ok(serde_json::from_value(v.clone())?)
            }
        };
        Ok((
            read(&self.data["catalog"]["playlists"])?,
            read(&self.data["catalog"]["linked"]["lists"])?,
        ))
    }

    fn edit(mut self, edit: Edit, token: Option<&str>) -> Result<Value> {
        let (mut native, linked) = self.lists()?;
        // The confirmation binds the exact edit and the playlist order the
        // agent saw. Native keys are reproducible between preview and apply.
        let hash = |value: Value| -> Result<String> {
            Ok(hex::encode(Sha256::digest(serde_json::to_vec(&value)?)))
        };
        let seed = hash(json!([native, edit]))?;
        let key = format!("mine-{}", &seed[..16]);
        let before = native.clone();
        let changed = edit.apply(&mut native, &linked, &self.lib, key)?;
        let old = before.iter().find(|l| l.key == changed);
        let next = native.iter().find(|l| l.key == changed);
        let preview = hash(json!([seed, next]))?;
        if let Some(s) = token {
            ensure!(
                s == preview,
                "The command or playlist changed. Preview again"
            );
            if before != native {
                self.data["catalog"]["playlists"] = json!(native);
                let tmp = self
                    .root
                    .join(format!("playlist-{:016x}.tmp", rand::random::<u64>()));
                let mut file = fs::File::create_new(&tmp)?;
                let save = (|| -> Result<()> {
                    // Whole-library edits emit millions of small JSON tokens.
                    // Flush the buffer before syncing and replacing the file.
                    {
                        let mut out = BufWriter::with_capacity(128 * 1024, &mut file);
                        serde_json::to_writer_pretty(&mut out, &self.data)?;
                        out.flush()?;
                    }
                    file.sync_all()?;
                    drop(file);
                    fs::rename(&tmp, self.root.join("collection.json"))?;
                    Ok(())
                })();
                if save.is_err() {
                    let _ = fs::remove_file(&tmp);
                }
                save?;
            }
        }
        Ok(
            json!({"applied":token.is_some(),"preview":preview,"key":changed,"before":old,"after":next}),
        )
    }
}

fn parse_edit(args: &[String]) -> Result<Edit> {
    let id = |arg: &String| Id::try_from(arg.clone()).context("Use a full track ID from tracks");
    let ids = |values: &[String]| values.iter().map(id).collect::<Result<Vec<_>>>();
    let Some((op, rest)) = args.split_first() else {
        bail!("Expected playlist action")
    };
    Ok(match (op.as_str(), rest) {
        ("create", [name, tracks @ ..]) => Edit::Create {
            name: name.clone(),
            id: None,
            ids: ids(tracks)?,
        },
        ("copy", [key, name]) => Edit::Duplicate {
            key: key.clone(),
            name: name.clone(),
        },
        ("rename", [key, name]) => Edit::Rename {
            key: key.clone(),
            name: name.clone(),
        },
        ("delete", [key]) => Edit::Delete { key: key.clone() },
        ("add", [key, track]) => Edit::Include {
            key: key.clone(),
            id: id(track)?,
        },
        ("remove", [key, track]) => Edit::Exclude {
            key: key.clone(),
            id: id(track)?,
        },
        ("move", [key, from, to]) => Edit::Move {
            key: key.clone(),
            from: from.parse()?,
            to: to.parse()?,
        },
        ("replace", [key, tracks @ ..]) => Edit::Replace {
            key: key.clone(),
            ids: ids(tracks)?,
        },
        ("json", []) => serde_json::from_reader(io::stdin().lock())?,
        _ => bail!("Unknown playlist operation. Run SelectaTool help"),
    })
}

fn run() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    let command = args.first().map(String::as_str).unwrap_or("help");
    let rest = args.get(1..).unwrap_or_default();
    let app = env::current_exe()?
        .parent()
        .context("Missing application directory")?
        .to_path_buf();
    let mut output = if matches!(command, "help" | "--help" | "-h") {
        json!({"read":["version","tracks [text]","playlists","history","overlaps TAKE","moves TAKE","inspect TAKE FRAME"],
        "preview":"playlist ACTION ...","apply":"playlist --apply PREVIEW ACTION ...",
        "actions":["create NAME [ID ...]","copy KEY NAME","rename KEY NAME","delete KEY","add KEY ID","remove KEY ID","move KEY FROM TO","replace KEY [ID ...]","json (stdin)"],
        "notes":"Run beside Selecta.exe. Close the app to apply a playlist edit. Positions start at 1. Times are frames, ends exclusive. See Local tool.md."})
    } else if command == "version" && rest.is_empty() {
        json!({"build":selecta_room::version::Build::default()})
    } else if command == "playlist" {
        let (token, parts) = match rest {
            [flag, token, more @ ..] if flag == "--apply" => (Some(token.as_str()), more),
            _ => (None, rest),
        };
        let edit = parse_edit(parts)?;
        let _writer = if token.is_some() {
            let root = selecta_room::version::data_dir(&app);
            fs::create_dir_all(&root)?;
            Some(playlists::writer(&root)?)
        } else {
            None
        };
        Book::open(app)?.edit(edit, token)?
    } else {
        let book = Book::open(app)?;
        match (command, rest) {
            ("tracks", terms) => book.tracks(&terms.join(" "))?,
            ("playlists", []) => {
                let (native, linked) = book.lists()?;
                json!({"native":native,"linked_read_only":linked})
            }
            ("history", []) => book.history()?,
            ("moves" | "overlaps", [key]) => book.inspect(key, command, None)?,
            ("inspect", [key, frame]) => book.inspect(key, command, Some(frame.parse()?))?,
            _ => bail!("Unknown command. Run SelectaTool help"),
        }
    };
    output["ok"] = json!(true);
    output["schema"] = json!(1);
    output["frames_per_second"] = json!(RATE);
    print(&output)
}
