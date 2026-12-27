# Rust quality ratchet

Run from the repository root. This standalone Cargo workspace doesn't change the
desktop dependency graph. Git, a current stable Rust toolchain and the locked
crates are sufficient. Add `--offline` before Cargo's `--` with a warm cache.

```sh
cargo run --locked --manifest-path Scripts/rust-ratchet/Cargo.toml -- check --base HEAD
cargo run --locked --manifest-path Scripts/rust-ratchet/Cargo.toml -- check --base HEAD~ --head HEAD --json
cargo run --locked --manifest-path Scripts/rust-ratchet/Cargo.toml -- inventory --head HEAD --json
cargo test --locked --manifest-path Scripts/rust-ratchet/Cargo.toml
cargo clippy --locked --manifest-path Scripts/rust-ratchet/Cargo.toml --all-targets -- -D warnings
cargo fmt --manifest-path Scripts/rust-ratchet/Cargo.toml -- --check
```

`check` compares a base commit with the working tree, including staged, unstaged
and non-ignored untracked files. Supply `--head` for an exact commit pair.
Git renames at 50% similarity keep the former path and baseline. An untracked
destination is new until Git can identify its move. Deletions are counted.
`inventory` scans a commit (default `HEAD`) and reports all current violations.

The scope includes Rust tests and tools. Directory components `vendor`, `target`,
`generated`, `dist`, `node_modules` and the suffix `.generated.rs` are excluded.
The JSON report includes coverage, errors, findings, file sizes and every
function's metrics. Exit 0 means a completed inventory or passing check.
Regressions exit 1. Missing revisions, unsupported files, read failures or
unparseable Rust exit 2, even with findings.

## Metrics

* A new file or a growing file fails at 1,000 physical lines. CRLF, CR and LF
  each end one line. A trailing newline adds no empty line. Function length
  is informational.
* A new function fails above 15 on either metric. Existing functions fail if
  either score grows while either current score is over 15. The comparison
  uses the file, module, implementation type and trait, enclosing definitions,
  conditional attributes and function name. Directly bound closures use their
  binding. Anonymous siblings and repeated names use source order.
* Cyclomatic complexity starts at one. Add one for each conditional, loop,
  let-else, match arm after the first, match guard, `?`, `&&` and `||`.
* Cognitive complexity counts each conditional, loop, let-else and match
  as one plus nesting depth. Else, else-if, guards and each contiguous run
  of the same boolean operator add one apiece.
* `syn` visits source syntax including conditional branches, default methods,
  nested functions and closures. Each callable starts fresh. The scan parses
  comma-separated expression arguments in macros and counts opaque macro
  bodies separately. It does not compile code or expand macros.
