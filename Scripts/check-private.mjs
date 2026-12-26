// This repository is public. Refuse what must not leave this computer.
//   node Scripts/check-private.mjs                 check every tracked file
//   node Scripts/check-private.mjs --install       check before every push
//   node Scripts/check-private.mjs --push <remote> what the hook runs
// Your own words, one a line, go in ~/.selecta-private-words.txt or the file
// SELECTA_PRIVATE_WORDS names. A line "path:folder/file" keeps a file back.
// Findings name the place and the kind, never the text.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  readFileSync,
} from "node:fs";
import { homedir, hostname } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const people =
  /^(alice|bob|dj|example|me|name|public|runner|runneradmin|user|username|x|you|your-?name)$/i;
const sample = /example|test|fake|replace|1234|abcd/i;
const symbol = "[0-9A-HJKMNP-TV-Z]";
// A match is refused unless its first group (or all of it) is a known example.
const rules = [
  [
    "a user folder",
    /(?:\b[a-z]:|(?<!\w)\/(?:mnt\/)?[a-z]|\?)[\\/]+Users[\\/]+([\w.-]+)/gi,
    people,
  ],
  ["a user folder", /(?<![\w.}])\/(?:home|Users)\/([\w.-]+)\//g, people],
  ["a user folder", /\b[A-Z]--Users-([A-Za-z0-9]+)/g, people],
  [
    "a personal email",
    /\b[\w.+-]+@(?:gmail|googlemail|outlook|hotmail|live|yahoo|icloud|proton|protonmail)\.\w+/gi,
    sample,
  ],
  [
    "a private address",
    /(?<![\d.])(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}(?![\d.])/g,
  ],
  ["a private host", /\b[\w-]+\.(?:[\w-]+\.ts\.net|home\.arpa)\b/gi, sample],
  [
    "a private host",
    /(?:\/\/|\w@|\bssh )([\w.-]+\.(?:local|lan|internal))\b/gi,
    sample,
  ],
  ["an account host", /\b[\w-]+\.([\w-]+)\.workers\.dev\b/gi, sample],
  ["a private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----\s+[A-Za-z0-9+/=]{16}/g],
  [
    "a key",
    /\b(?:gh[pousr]_\w{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|[sr]k_(?:live|test)_\w{16,}|sk_[\w-]{40}\b|sk-[\w-]{24,}|phx_\w{16,}|(?:AKIA|ASIA)[A-Z0-9]{16}\b|xox[abprs]-[\w-]{16,}|AIza[\w-]{30,}|npm_\w{30,})/g,
    sample,
  ],
  ["a key", /\beyJ[\w-]{16,}\.eyJ[\w-]{16,}\.[\w-]{16,}/g],
  [
    "a room code",
    new RegExp(`(?<![\\w-])((?:${symbol}{4}-){4}${symbol}{4})(?![\\w-])`, "g"),
    sample,
  ],
  [
    "a room link",
    new RegExp(`(?:#|/)(?:join[=/]|listen=)?(${symbol}{20})(?![\\w-])`, "g"),
    sample,
  ],
  ["a room link", /#listen=([0-9A-Z]{6})(?!\w)/g, /^(CZM0H2|ABC123)$/],
];

const file =
  process.env.SELECTA_PRIVATE_WORDS ||
  join(homedir(), ".selecta-private-words.txt");
const own = (existsSync(file) ? readFileSync(file, "utf8") : "")
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith("#"));
const kept = own.filter((l) => l.startsWith("path:")).map((l) => l.slice(5));
const words = own.filter((l) => !l.startsWith("path:"));
if (!process.env.CI && hostname().length > 4) words.push(hostname());
const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
const word =
  words.length &&
  new RegExp(`(?<![A-Za-z0-9])(?:${escaped.join("|")})(?![A-Za-z0-9])`, "gi");
export const listed = existsSync(file);

export const isPrivateFile = (path) =>
  /(^|\/)private\/|\.private\.[^/]+$/i.test(path) || kept.includes(path);

export function findings(where, text) {
  text = text.replaceAll("\0", ""); // UTF-16 text files
  const out = [];
  const add = (at, kind) =>
    out.push(where + ":" + text.slice(0, at).split("\n").length + "  " + kind);
  for (const [kind, pattern, allowed] of rules)
    for (const m of text.matchAll(pattern))
      if (!allowed?.test(m[1] ?? m[0])) add(m.index, kind);
  if (word)
    for (const m of text.matchAll(word)) add(m.index, "a word on your list");
  return out;
}
const name = (path) => [
  ...(isPrivateFile(path) ? [path + "  a private file"] : []),
  ...findings("file name " + path, path),
];

export const git = (args, input) =>
  execFileSync("git", args, {
    input,
    maxBuffer: 2 ** 31 - 1,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });

// Commits GitHub has right now. Local origin/* refs can name deleted branches.
export function publicCommits(remote) {
  const ids = git(["ls-remote", remote])
    .toString()
    .split("\n")
    .map((row) => row.split("\t")[0])
    .filter(Boolean);
  const known = git(["cat-file", "--batch-check"], ids.join("\n") + "\n")
    .toString()
    .split("\n");
  return ids.filter((_, i) => !known[i].endsWith("missing"));
}

// Everything a push would send: old versions of files and messages too.
export function outgoing(tips, known) {
  const list = git(
    ["rev-list", "--objects", "--stdin"],
    [...tips, ...known.map((id) => "^" + id)].join("\n") + "\n",
  )
    .toString()
    .split("\n")
    .filter(Boolean)
    .map((row) => [row.slice(0, 40), row.slice(41)]);
  if (!list.length) return [];
  const data = git(
    ["cat-file", "--batch"],
    list.map(([id]) => id).join("\n") + "\n",
  );
  const out = [];
  let at = 0;
  for (const [id, path] of list) {
    const end = data.indexOf(10, at);
    const [, type, size] = data.toString("latin1", at, end).split(" ");
    const body = data.toString("utf8", end + 1, end + 1 + Number(size));
    at = end + 2 + Number(size);
    const short = id.slice(0, 7);
    if (type === "blob")
      out.push(...name(path), ...findings(`${path} (${short})`, body));
    else if (type !== "tree")
      out.push(
        ...findings(type + " " + short, body.slice(body.indexOf("\n\n") + 2)),
      );
  }
  return out;
}

export function tracked() {
  const files = git(["ls-files", "-z"]).toString().split("\0").filter(Boolean);
  return files.flatMap((path) => [
    ...name(path),
    ...(existsSync(path) && lstatSync(path).isFile()
      ? findings(path, readFileSync(path, "utf8"))
      : []),
  ]);
}

export function refuse(found) {
  if (!found.length) return false;
  console.error("Refused: this repository is public. Found:");
  for (const line of [...new Set(found)].slice(0, 40))
    console.error("  " + line);
  if (found.length > 40) console.error(`  and ${found.length - 40} more`);
  console.error(
    "Reword it or move it out. If it is in an older commit, publish the branch as one clean commit: node Scripts/publish-branch.mjs --help",
  );
  process.exitCode = 1;
  return true;
}

function main([mode, remote = "origin"]) {
  if (mode === "--install") {
    const dir = git(["rev-parse", "--git-path", "hooks"]).toString().trim();
    const hook = join(dir, "pre-push");
    const source = join(import.meta.dirname, "pre-push");
    if (
      existsSync(hook) &&
      !readFileSync(hook, "utf8").includes("check-private.mjs")
    )
      throw Error("Another pre-push hook exists: " + hook);
    copyFileSync(source, hook);
    chmodSync(hook, 0o755);
    console.log("Every push from this clone is checked first.");
    return;
  }
  if (mode && mode !== "--push") throw Error("Unknown option " + mode);
  if (!mode) {
    if (!refuse(tracked()))
      console.log(
        "Nothing private found" + (listed ? "." : " (no private word list)."),
      );
    return;
  }
  const refs = readFileSync(0, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((row) => row.split(" "))
    .filter(([, id]) => !/^0+$/.test(id));
  if (!refs.length) return;
  refuse([
    ...refs.flatMap(([, , ref]) => findings("branch or tag name", ref)),
    ...outgoing(
      refs.map(([, id]) => id),
      publicCommits(remote),
    ),
  ]);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e.stderr?.toString().trim() || e.message);
    process.exitCode = 1;
  }
