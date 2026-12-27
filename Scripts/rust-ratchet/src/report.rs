use crate::git::{Blobs, Change, Plan, Repo, Source};
use crate::score::{self, File, Metrics};
use anyhow::{Error, Result, ensure};
use serde::Serialize;
use std::collections::BTreeMap;
use std::process::ExitCode;

const FILE_LIMIT: usize = 1000;
const SCORE_LIMIT: usize = 15;

#[derive(Default, Serialize)]
pub struct Report {
    mode: &'static str,
    base: Option<String>,
    head: Option<String>,
    coverage: Coverage,
    errors: Vec<Problem>,
    findings: Vec<Finding>,
    files: BTreeMap<String, File>,
}

#[derive(Default, Serialize)]
struct Coverage {
    eligible: usize,
    scanned: usize,
    functions: usize,
    opaque_macros: usize,
    excluded: usize,
    deleted: usize,
    renamed: usize,
}

#[derive(Serialize)]
struct Problem {
    side: &'static str,
    path: String,
    reason: String,
}

#[derive(Serialize)]
struct Finding {
    path: String,
    base_path: Option<String>,
    line: usize,
    name: String,
    current: Metrics,
    previous: Option<Metrics>,
    verdict: &'static str,
}

impl Report {
    pub fn failure(error: Error) -> Self {
        Self {
            mode: "error",
            errors: vec![Problem {
                side: "setup",
                path: String::new(),
                reason: format!("{error:#}"),
            }],
            ..Self::default()
        }
    }

    pub fn status(&self) -> ExitCode {
        if !self.errors.is_empty() {
            return ExitCode::from(2);
        }
        if self.mode == "check" && !self.findings.is_empty() {
            return ExitCode::FAILURE;
        }
        ExitCode::SUCCESS
    }

    pub fn display(&self) {
        let c = &self.coverage;
        println!(
            "Rust {}: {}/{} files, {} functions, {} opaque macros, {} excluded, {} deleted, {} renamed",
            self.mode,
            c.scanned,
            c.eligible,
            c.functions,
            c.opaque_macros,
            c.excluded,
            c.deleted,
            c.renamed
        );
        for error in &self.errors {
            eprintln!("{} {}: {}", error.side, error.path, error.reason);
        }
        for f in &self.findings {
            let m = f.current;
            let label = if f.line == 0 {
                format!("{} lines", m.lines)
            } else {
                format!(
                    "{}: cyclomatic {}, cognitive {}, {} lines",
                    f.name, m.cyclomatic, m.cognitive, m.lines
                )
            };
            println!("{}:{} {} {label}", f.path, f.line.max(1), f.verdict);
        }
    }

    fn read(
        &mut self,
        repo: &Repo,
        blobs: &Blobs,
        source: &Source,
        side: &'static str,
    ) -> Option<File> {
        match repo
            .read(source, blobs)
            .and_then(|text| score::measure(&text))
        {
            Ok(file) => Some(file),
            Err(err) => {
                self.errors.push(Problem {
                    side,
                    path: source.path.clone(),
                    reason: format!("{err:#}"),
                });
                None
            }
        }
    }

    fn inspect(&mut self, repo: &Repo, blobs: &Blobs, change: Change) {
        let current = self.read(repo, blobs, &change.after, "head");
        let old = change
            .before
            .as_ref()
            .and_then(|s| self.read(repo, blobs, s, "base"));
        let Some(file) = current else { return };
        if change.before.is_some() && old.is_none() {
            return;
        }
        let path = &change.after.path;
        let previous = change.before.as_ref().map(|s| &s.path);
        self.coverage.scanned += 1;
        self.coverage.renamed += usize::from(previous.is_some_and(|p| p != path));
        self.coverage.functions += file.functions.len();
        self.coverage.opaque_macros += file.opaque_macros;
        self.compare(&change, &file, old.as_ref());
        self.files.insert(change.after.path, file);
    }

    fn compare(&mut self, change: &Change, file: &File, old: Option<&File>) {
        let prior = old.map(|f| f.lines);
        if file.lines >= FILE_LIMIT && prior.is_none_or(|n| file.lines > n) {
            let size = |lines| Metrics {
                lines,
                ..Metrics::default()
            };
            self.record(change, 0, "<file>", size(file.lines), prior.map(size));
        }
        let scores: BTreeMap<_, _> = old
            .into_iter()
            .flat_map(|f| &f.functions)
            .map(|f| (&f.name, f.metrics))
            .collect();
        for function in &file.functions {
            let now = function.metrics;
            let before = scores.get(&function.name).copied();
            if regression(now, before) {
                self.record(change, function.line, &function.name, now, before);
            }
        }
    }

    fn record(
        &mut self,
        change: &Change,
        line: usize,
        name: &str,
        current: Metrics,
        previous: Option<Metrics>,
    ) {
        let verdict = match (self.mode, previous) {
            ("inventory", _) => "absolute",
            (_, None) => "new",
            _ => "grew",
        };
        self.findings.push(Finding {
            path: change.after.path.clone(),
            base_path: change.before.as_ref().map(|s| s.path.clone()),
            line,
            name: name.to_owned(),
            current,
            previous,
            verdict,
        });
    }
}

fn regression(now: Metrics, before: Option<Metrics>) -> bool {
    if now.cyclomatic <= SCORE_LIMIT && now.cognitive <= SCORE_LIMIT {
        return false;
    }
    before.is_none_or(|was| now.cyclomatic > was.cyclomatic || now.cognitive > was.cognitive)
}

pub fn scan(repo: &Repo, plan: Plan) -> Result<Report> {
    let mode = if plan.base.is_some() {
        "check"
    } else {
        "inventory"
    };
    ensure!(
        mode == "check" || !plan.changes.is_empty(),
        "no eligible Rust files"
    );
    let blobs = repo.blobs(&plan)?;
    let mut report = Report {
        mode,
        base: plan.base,
        head: plan.head,
        coverage: Coverage {
            eligible: plan.changes.len(),
            excluded: plan.excluded,
            deleted: plan.deleted,
            ..Coverage::default()
        },
        ..Report::default()
    };
    for change in plan.changes {
        report.inspect(repo, &blobs, change);
    }
    Ok(report)
}
