use serde_json::Value;
use std::fs;
use std::path::Path;
use std::process::{Command, Output};
use tempfile::TempDir;

struct Fixture(TempDir);

impl Fixture {
    fn new() -> Self {
        let repo = Self(tempfile::tempdir().unwrap());
        repo.git(&["init", "--quiet"]);
        repo.write("README.md", "Synthetic test fixture\n");
        repo
    }

    fn command(&self, exe: &str, args: &[&str]) -> Output {
        let mut cmd = Command::new(exe);
        // Prevent a surrounding Git hook, global rewrite or local index from
        // selecting real project data when these tests run inside a repository.
        for (key, _) in std::env::vars_os() {
            if key.to_string_lossy().starts_with("GIT_") {
                cmd.env_remove(key);
            }
        }
        cmd.current_dir(self.0.path())
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", self.0.path().join("absent"))
            .env("GIT_TERMINAL_PROMPT", "0")
            .args(args)
            .output()
            .unwrap()
    }

    fn git(&self, args: &[&str]) {
        let result = self.command("git", args);
        assert!(result.status.success(), "{result:?}");
    }

    fn write(&self, path: &str, text: &str) {
        let dest = self.0.path().join(Path::new(path));
        fs::create_dir_all(dest.parent().unwrap()).unwrap();
        fs::write(dest, text).unwrap();
    }

    fn save(&self) {
        self.git(&["add", "--", "."]);
        self.commit();
    }

    fn commit(&self) {
        self.git(&[
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "--quiet",
            "-m",
            "fixture",
        ]);
    }

    fn run(&self, code: i32, args: &[&str]) -> Value {
        let mut args = args.to_vec();
        args.push("--json");
        let result = self.command(env!("CARGO_BIN_EXE_selecta-rust-ratchet"), &args);
        assert_eq!(result.status.code(), Some(code), "{result:?}");
        serde_json::from_slice(&result.stdout).unwrap()
    }

    fn check(&self, code: i32) -> Value {
        self.run(code, &["check", "--base", "HEAD"])
    }
}

fn body(branches: usize) -> String {
    format!("fn act() {{\n{}}}\n", "    if true {}\n".repeat(branches))
}

fn findings(report: &Value) -> &[Value] {
    report["findings"].as_array().unwrap()
}

#[test]
fn inventory_includes_tests_and_excludes_external_and_generated_code() {
    let repo = Fixture::new();
    repo.write("engine/tests/mix.rs", &body(15));
    repo.write("src/gui.rs", &body(14));
    for path in [
        "vendor/v.rs",
        "src/generated/f.rs",
        "src/events.generated.rs",
        "target/c.rs",
    ] {
        repo.write(path, "not syntax");
    }
    repo.save();
    repo.write("src/gui.rs", "not syntax");
    let report = repo.run(0, &["inventory"]);
    assert_eq!(report["coverage"]["excluded"], 4);
    assert_eq!(report["coverage"]["scanned"], 2);
    assert_eq!(report["coverage"]["functions"], 2);
    assert_eq!(findings(&report).len(), 1);
    let f = &findings(&report)[0];
    assert_eq!(f["path"], "engine/tests/mix.rs");
    assert_eq!(f["current"]["cyclomatic"], 16);
    assert_eq!(f["current"]["cognitive"], 15);
    assert_eq!(f["verdict"], "absolute");
}

#[test]
fn check_covers_staged_unstaged_and_untracked_changes_without_moving_the_index() {
    let repo = Fixture::new();
    repo.write("old.rs", &body(16));
    repo.save();
    repo.write("old.rs", &body(17));
    repo.write("staged.rs", &body(15));
    repo.git(&["add", "--", "staged.rs"]);
    repo.write("test dir/new.rs", &body(15));
    repo.write("vendor/helper.rs", "broken");
    let status = || repo.command("git", &["status", "--porcelain"]).stdout;
    let before = status();
    let report = repo.check(1);
    assert_eq!(status(), before);
    assert_eq!(report["coverage"]["eligible"], 3);
    assert_eq!(report["coverage"]["excluded"], 1);
    assert_eq!(findings(&report).len(), 3);
    assert_eq!(findings(&report)[0]["verdict"], "grew");
    assert_eq!(findings(&report)[2]["path"], "test dir/new.rs");
    assert_eq!(
        repo.run(0, &["check", "--base", "HEAD", "--head", "HEAD"])["coverage"]["eligible"],
        0
    );
}

#[test]
fn renamed_file_preserves_baseline_for_unchanged_or_shrinking_debt_and_flags_growth() {
    let repo = Fixture::new();
    let before = "mod tests/old.rs";
    let after = "mod tests/renamed.rs";
    repo.write(before, &body(18));
    repo.save();
    repo.git(&["mv", before, after]);
    assert_eq!(repo.check(0)["coverage"]["renamed"], 1);
    repo.write(after, &body(17));
    assert_eq!(repo.check(0)["coverage"]["renamed"], 1);
    repo.write(after, &body(19));
    repo.save();
    repo.write(after, "broken");
    let report = repo.run(1, &["check", "--base", "HEAD~", "--head", "HEAD"]);
    assert_eq!(report["coverage"]["renamed"], 1);
    let f = &findings(&report)[0];
    assert_eq!(f["path"], after);
    assert_eq!(f["base_path"], before);
    assert_eq!(f["previous"]["cyclomatic"], 19);
    assert_eq!(f["current"]["cyclomatic"], 20);
}

#[test]
fn physical_size_counts_trailing_newlines_once_and_ratchets_at_one_thousand() {
    let repo = Fixture::new();
    repo.write("existing.rs", &"\n".repeat(1002));
    repo.write("below.rs", &"\n".repeat(999));
    repo.save();
    repo.write("existing.rs", &"\n".repeat(1000));
    repo.write("below.rs", &"\r\n".repeat(1000));
    repo.write("new.rs", &"\r".repeat(1000));
    repo.write(
        "long_function.rs",
        &format!("fn f() {{\n{}}}", "\n".repeat(150)),
    );
    let report = repo.check(1);
    assert_eq!(findings(&report).len(), 2);
    assert_eq!(findings(&report)[0]["previous"]["lines"], 999);
    assert_eq!(findings(&report)[0]["current"]["lines"], 1000);
    assert_eq!(findings(&report)[1]["path"], "new.rs");
    assert_eq!(
        report["files"]["long_function.rs"]["functions"][0]["metrics"]["lines"],
        152
    );
}

#[test]
fn a_lower_cyclomatic_score_cannot_mask_cognitive_growth() {
    let repo = Fixture::new();
    repo.write("source.rs", &body(18));
    repo.save();
    let nested = format!("fn act() {{ {} {} }}", "if true {".repeat(6), "}".repeat(6));
    repo.write("source.rs", &nested);
    let report = repo.check(1);
    let f = &findings(&report)[0];
    assert_eq!(f["current"]["cyclomatic"], 7);
    assert_eq!(f["current"]["cognitive"], 21);
}

#[test]
fn malformed_files_on_both_sides_override_findings_and_report_all_errors() {
    let repo = Fixture::new();
    repo.write("base.rs", "fn broken(");
    repo.save();
    repo.write("base.rs", &body(2));
    repo.write("bad.rs", "fn broken(");
    repo.write("grew.rs", &body(18));
    let report = repo.check(2);
    assert_eq!(report["coverage"]["eligible"], 3);
    assert_eq!(report["coverage"]["scanned"], 1);
    assert_eq!(report["errors"][0]["side"], "head");
    assert_eq!(report["errors"][0]["path"], "bad.rs");
    assert_eq!(report["errors"][1]["side"], "base");
    assert_eq!(report["errors"][1]["path"], "base.rs");
    assert_eq!(findings(&report).len(), 1);
}

#[test]
fn missing_refs_invalid_invocations_and_empty_inventories_are_setup_errors() {
    let repo = Fixture::new();
    repo.save();
    for args in [
        &["check", "--base", "absent"][..],
        &["check"],
        &["inventory"],
        &["inventory", "--head"],
    ] {
        let report = repo.run(2, args);
        assert_eq!(report["errors"][0]["side"], "setup");
    }
}

#[test]
fn moving_vendor_code_into_the_product_is_a_new_file_and_removed_files_do_not_fail() {
    let repo = Fixture::new();
    repo.write("old.rs", &body(17));
    repo.write("vendor/v.rs", &body(18));
    repo.save();
    repo.git(&["mv", "vendor/v.rs", "product.rs"]);
    repo.git(&["rm", "old.rs"]);
    let report = repo.check(1);
    assert_eq!(report["coverage"]["deleted"], 1);
    assert_eq!(findings(&report)[0]["verdict"], "new");
}

#[test]
fn method_reordering_and_line_shifts_do_not_move_debt_to_another_owner() {
    let repo = Fixture::new();
    let a = format!("impl A {{ {} }}", body(19));
    let b = format!("impl B {{ {} }}", body(2));
    repo.write("lib.rs", &format!("{a}\n{b}"));
    repo.save();
    repo.write("lib.rs", &format!("\n// reordered\n{b}\n{a}"));
    repo.check(0);
    repo.write("lib.rs", &format!("impl B {{ {} }}\n{a}", body(16)));
    let report = repo.check(1);
    assert_eq!(findings(&report).len(), 1);
    assert_eq!(findings(&report)[0]["name"], "<B>::act");
    assert_eq!(findings(&report)[0]["previous"]["cyclomatic"], 3);
}

#[test]
fn growing_the_lower_metric_fails_when_the_other_remains_over_budget() {
    let repo = Fixture::new();
    let shared = "step()?;".repeat(16);
    repo.write("lib.rs", &format!("fn action() {{ {shared} step()?; }}"));
    repo.save();
    repo.write(
        "lib.rs",
        &format!("fn action() {{ {shared} if retry {{}} }}"),
    );
    let report = repo.check(1);
    let f = &findings(&report)[0];
    assert_eq!(f["current"]["cyclomatic"], f["previous"]["cyclomatic"]);
    assert_eq!(f["current"]["cognitive"], 1);
}

#[test]
fn invalid_bytes_and_committed_symlinks_are_coverage_errors() {
    let repo = Fixture::new();
    repo.save();
    fs::write(repo.0.path().join("invalid.rs"), [0xff]).unwrap();
    let report = repo.check(2);
    assert_eq!(report["errors"][0]["path"], "invalid.rs");
    let id = repo.command("git", &["rev-parse", "HEAD:README.md"]);
    let oid = String::from_utf8(id.stdout).unwrap();
    // Create a tree entry without following or creating an OS symlink.
    repo.git(&[
        "update-index",
        "--add",
        "--cacheinfo",
        "120000",
        oid.trim(),
        "alias.rs",
    ]);
    repo.commit();
    let inventory = repo.run(2, &["inventory"]);
    assert_eq!(inventory["errors"][0]["path"], "alias.rs");
    assert_eq!(inventory["coverage"]["scanned"], 0);
}
