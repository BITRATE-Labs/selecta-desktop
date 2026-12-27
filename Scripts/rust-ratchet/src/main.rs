mod git;
mod report;
mod score;

use anyhow::{Context, Result, bail};
use std::env;
use std::process::ExitCode;

const USAGE: &str = "rust-ratchet check --base <commit> [--head <commit>] [--json]
rust-ratchet inventory [--head <commit>] [--json]";

struct Options {
    base: Option<String>,
    head: Option<String>,
}

fn options(mut args: impl Iterator<Item = String>) -> Result<Options> {
    let mode = args.next();
    let mut base = None;
    let mut head = None;
    while let Some(flag) = args.next() {
        match flag.as_str() {
            "--base" if base.is_none() => base = Some(args.next().context("missing --base value")?),
            "--head" if head.is_none() => head = Some(args.next().context("missing --head value")?),
            _ => bail!("unexpected argument {flag}\n{USAGE}"),
        }
    }
    match mode.as_deref() {
        Some("inventory") if base.is_none() => {
            head = Some(head.unwrap_or_else(|| "HEAD".to_owned()))
        }
        Some("check") if base.is_some() => (),
        _ => bail!("{USAGE}"),
    }
    Ok(Options { base, head })
}

fn run(args: Vec<String>) -> Result<report::Report> {
    let opts = options(args.into_iter().filter(|arg| arg != "--json"))?;
    let repo = git::Repo::open()?;
    let plan = repo.plan(opts.base, opts.head)?;
    report::scan(&repo, plan)
}

fn main() -> ExitCode {
    let args: Vec<_> = env::args().skip(1).collect();
    if args == ["--help"] || args == ["-h"] {
        println!("{USAGE}");
        return ExitCode::SUCCESS;
    }
    let json = args.iter().any(|arg| arg == "--json");
    let report = run(args).unwrap_or_else(report::Report::failure);
    if json {
        println!(
            "{}",
            serde_json::to_string(&report).expect("serializable report")
        );
    } else {
        report.display();
    }
    report.status()
}
