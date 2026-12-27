use anyhow::{Context, Result, bail, ensure};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::process::{Command, Output, Stdio};

pub struct Repo(PathBuf);

pub struct Source {
    pub path: String,
    oid: Option<String>,
    regular: bool,
}

impl Source {
    fn new(path: &str, mode: &str, oid: Option<&str>) -> Self {
        Self {
            path: path.to_owned(),
            oid: oid.map(str::to_owned),
            regular: matches!(mode, "100644" | "100755"),
        }
    }
}

pub struct Change {
    pub before: Option<Source>,
    pub after: Source,
}

#[derive(Default)]
pub struct Plan {
    pub base: Option<String>,
    pub head: Option<String>,
    pub changes: Vec<Change>,
    pub excluded: usize,
    pub deleted: usize,
}

fn excluded(path: &str) -> bool {
    path.ends_with(".generated.rs")
        || path.split('/').any(|part| {
            matches!(
                part,
                "vendor" | "target" | "generated" | "dist" | "node_modules"
            )
        })
}

impl Plan {
    fn add(&mut self, before: Option<Source>, after: Source) {
        let before = before.filter(|s| s.path.ends_with(".rs") && !excluded(&s.path));
        if !after.path.ends_with(".rs") || excluded(&after.path) {
            self.deleted += usize::from(before.is_some());
            self.excluded += usize::from(after.path.ends_with(".rs"));
            return;
        }
        self.changes.push(Change { before, after });
    }

    fn diff(&mut self, diff: &str) -> Result<()> {
        let mut records = diff.split_terminator('\0');
        while let Some(header) = records.next() {
            let fields: Vec<_> = header.trim_start_matches(':').split_whitespace().collect();
            let [old_mode, new_mode, old_oid, new_oid, status] = fields[..] else {
                bail!("invalid Git diff header: {header}");
            };
            let old_path = records.next().context("missing Git diff path")?;
            let new_path = if status.starts_with('R') {
                records.next().context("missing Git rename destination")?
            } else {
                ensure!(
                    matches!(status, "A" | "M" | "T" | "D"),
                    "unsupported Git change {status} in {old_path}"
                );
                old_path
            };
            if status == "D" {
                self.deleted += usize::from(old_path.ends_with(".rs") && !excluded(old_path));
                continue;
            }
            let old = (status != "A").then(|| Source::new(old_path, old_mode, Some(old_oid)));
            let new = Source::new(new_path, new_mode, self.head.as_ref().map(|_| new_oid));
            self.add(old, new);
        }
        Ok(())
    }

    fn tree(&mut self, tree: &str) -> Result<()> {
        for record in tree.split_terminator('\0') {
            let (header, path) = record.split_once('\t').context("missing Git tree path")?;
            let fields: Vec<_> = header.split_whitespace().collect();
            let [mode, _, oid] = fields[..] else {
                bail!("invalid Git tree header: {header}");
            };
            self.add(None, Source::new(path, mode, Some(oid)));
        }
        Ok(())
    }
}

fn git() -> Command {
    let mut cmd = Command::new("git");
    cmd.args(["--no-optional-locks", "--no-replace-objects"]);
    cmd
}

fn checked(output: Output) -> Result<Vec<u8>> {
    ensure!(
        output.status.success(),
        "git failed ({}): {}",
        output.status,
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(output.stdout)
}

impl Repo {
    pub fn open() -> Result<Self> {
        let result = git().args(["rev-parse", "--show-toplevel"]).output()?;
        let dir = String::from_utf8(checked(result)?)?;
        Ok(Self(fs::canonicalize(dir.trim_end_matches(['\r', '\n']))?))
    }

    fn text(&self, args: &[&str]) -> Result<String> {
        let out = git().current_dir(&self.0).args(args).output()?;
        String::from_utf8(checked(out)?).context("Git paths must be UTF-8")
    }

    fn commit(&self, name: &str) -> Result<String> {
        let spec = format!("{name}^{{commit}}");
        let id = self.text(&["rev-parse", "--verify", "--end-of-options", &spec])?;
        Ok(id.trim().to_owned())
    }

    pub fn plan(&self, base: Option<String>, head: Option<String>) -> Result<Plan> {
        let mut plan = Plan {
            base: base.map(|s| self.commit(&s)).transpose()?,
            head: head.map(|s| self.commit(&s)).transpose()?,
            ..Plan::default()
        };
        if let Some(base) = &plan.base {
            let mut args = vec![
                "diff",
                "--raw",
                "--no-abbrev",
                "-z",
                "--find-renames=50%",
                "-l0",
                "--no-ext-diff",
                "--no-textconv",
                base,
            ];
            if let Some(head) = &plan.head {
                args.push(head);
            }
            args.push("--");
            plan.diff(&self.text(&args)?)?;
        } else {
            let head = plan.head.as_deref().context("missing inventory revision")?;
            plan.tree(&self.text(&["ls-tree", "--full-tree", "-rz", head])?)?;
        }
        if plan.head.is_none() {
            let others = self.text(&["ls-files", "--others", "--exclude-standard", "-z"])?;
            for path in others.split_terminator('\0') {
                plan.add(None, Source::new(path, "100644", None));
            }
        }
        plan.changes.sort_by(|a, b| a.after.path.cmp(&b.after.path));
        Ok(plan)
    }

    // One process for both snapshots. Write concurrently so a large inventory
    // can't deadlock if Git fills stdout before it finishes reading stdin.
    pub fn blobs(&self, plan: &Plan) -> Result<Blobs> {
        let ids: BTreeSet<_> = plan
            .changes
            .iter()
            .flat_map(|c| c.before.iter().chain([&c.after]))
            .filter(|s| s.regular)
            .filter_map(|s| s.oid.as_deref())
            .collect();
        if ids.is_empty() {
            return Ok(BTreeMap::new());
        }
        let input: String = ids.iter().map(|id| format!("{id}\n")).collect();
        let mut child = git()
            .current_dir(&self.0)
            .args(["cat-file", "--batch"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        let mut stdin = child.stdin.take().context("missing git stdin")?;
        let writer = std::thread::spawn(move || stdin.write_all(input.as_bytes()));
        let output = child.wait_with_output()?;
        writer
            .join()
            .map_err(|_| anyhow::anyhow!("git input thread failed"))??;
        parse_blobs(ids, &checked(output)?)
    }

    pub fn read(&self, source: &Source, blobs: &Blobs) -> Result<String> {
        ensure!(source.regular, "unsupported Git mode for Rust file");
        if let Some(id) = &source.oid {
            let body = blobs.get(id).context("missing Git blob")?;
            return Ok(std::str::from_utf8(body)?.to_owned());
        }
        let path = self.0.join(&source.path);
        ensure!(
            path.symlink_metadata()?.is_file(),
            "expected a regular file"
        );
        ensure!(
            path.canonicalize()?.starts_with(&self.0),
            "path escapes repository"
        );
        Ok(fs::read_to_string(path)?)
    }
}

pub type Blobs = BTreeMap<String, Vec<u8>>;

fn parse_blobs(ids: BTreeSet<&str>, mut data: &[u8]) -> Result<Blobs> {
    let mut blobs = BTreeMap::new();
    for id in ids {
        let mut header = String::new();
        data.read_line(&mut header)?;
        let fields: Vec<_> = header.split_whitespace().collect();
        let [actual, "blob", size] = fields[..] else {
            bail!("missing or invalid Git blob {id}");
        };
        ensure!(actual == id, "unexpected Git blob for {id}");
        let (bytes, rest) = data
            .split_at_checked(size.parse()?)
            .context("truncated Git blob")?;
        data = rest
            .strip_prefix(b"\n")
            .context("missing Git blob delimiter")?;
        blobs.insert(id.to_owned(), bytes.to_vec());
    }
    ensure!(data.is_empty(), "unexpected Git batch output");
    Ok(blobs)
}
