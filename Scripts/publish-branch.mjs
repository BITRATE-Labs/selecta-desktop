// Publish a branch as one clean commit, without its local history.
//   node Scripts/publish-branch.mjs <branch> --to <name> --message "..."
// Prints the push. Add --push to run it. Add --base <commit> to choose the
// public commit it goes on top of. Without it: the branch on GitHub if it
// exists, otherwise the newest public commit in this branch's history.
// Private files (see check-private.mjs) are left out. The check then reads
// the whole result, and everything the push would send.
import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  findings,
  git,
  isPrivateFile,
  listed,
  outgoing,
  publicCommits,
  refuse,
} from "./check-private.mjs";

const text = (...args) => git(args).toString().trim();
const commitOf = (name) =>
  text("rev-parse", "--verify", "--end-of-options", name + "^{commit}");

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      to: { type: "string" },
      message: { type: "string" },
      base: { type: "string" },
      push: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  const { to, message, push } = values;
  if (values.help || positionals.length !== 1 || !to || !message?.trim())
    throw Error(
      'Use: node Scripts/publish-branch.mjs <branch> --to <name on GitHub> --message "..." [--base <commit>] [--push]',
    );
  git(["check-ref-format", "refs/heads/" + to]);
  const source = commitOf(positionals[0]);
  const known = publicCommits("origin");
  const head = text("ls-remote", "origin", "refs/heads/" + to).split("\t")[0];
  if (head && !known.includes(head))
    throw Error(to + " on GitHub is newer than this copy. Run git fetch.");
  const published = new Set(
    git(["rev-list", "--stdin"], known.join("\n") + "\n")
      .toString()
      .split("\n")
      .filter(Boolean),
  );
  const base = values.base
    ? commitOf(values.base)
    : head ||
      text("rev-list", "--topo-order", source)
        .split("\n")
        .find((id) => published.has(id));
  if (!base || !published.has(base))
    throw Error("The base is not a commit on GitHub.");
  if (head && base !== head)
    throw Error(to + " is on GitHub already, so the base must be its tip.");

  // A separate index, so the checkout and its staged files stay as they are.
  const index = resolve(text("rev-parse", "--git-dir"), "publish-index");
  const inIndex = (args, input) =>
    execFileSync("git", args, {
      input,
      env: { ...process.env, GIT_INDEX_FILE: index },
      maxBuffer: 2 ** 28,
      windowsHide: true,
    }).toString();
  let tree, removed;
  try {
    inIndex(["read-tree", source]);
    removed = inIndex(["ls-files", "-z"]).split("\0").filter(isPrivateFile);
    if (removed.length)
      inIndex(
        ["update-index", "--force-remove", "-z", "--stdin"],
        removed.join("\0") + "\0",
      );
    tree = inIndex(["write-tree"]).trim();
  } finally {
    if (existsSync(index)) rmSync(index);
  }
  if (tree === text("rev-parse", base + "^{tree}"))
    throw Error("Nothing to publish: GitHub has these files already.");
  const commit = git(["commit-tree", tree, "-p", base, "-F", "-"], message)
    .toString()
    .trim();

  // The tree alone covers old public files. The commit covers what is new.
  const found = [
    ...findings("branch name", to),
    ...outgoing([tree], []),
    ...outgoing([commit], known),
  ];
  if (!refuse(found)) {
    const command = ["push", "origin", commit + ":refs/heads/" + to];
    console.log(
      `${positionals[0]} as one commit ${commit.slice(0, 10)} on ${base.slice(0, 10)}
${text("diff", "--shortstat", base, commit)}
Left out: ${removed.length ? removed.length + " private files" : "nothing"}
Check: nothing private found${listed ? "" : " (no private word list)"}`,
    );
    if (push) {
      execFileSync("git", command, { stdio: "inherit", windowsHide: true });
      console.log("Pushed " + to + ".");
    } else
      console.log(
        `Not pushed. To push, run the same command with --push, or:
  git ${command.join(" ")}`,
      );
  }
} catch (e) {
  console.error(e.stderr?.toString().trim() || e.message);
  process.exitCode = 1;
}
