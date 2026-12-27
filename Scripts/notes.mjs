// Show the exact release text and its fingerprint. Record it only after the
// words and pictures have been approved. No npm packages in the signing job.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { changeText, noteVersions } from "../src/note-rules.ts";
import { releaseNotes } from "./release-notes.mjs";

const base = resolve(import.meta.dirname, "..");
const current = JSON.parse(
  readFileSync(join(base, "package.json"), "utf8"),
).version;
const digest = (data) => createHash("sha256").update(data).digest("hex");
const approved = "src/notes/approved.json";
function approvals(root) {
  const path = join(root, approved);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}

export function approvalReview(version = current, root = base) {
  const read = (file) =>
    readFileSync(join(root, file), "utf8").replaceAll("\r\n", "\n");
  const json = (file) => JSON.parse(read(file));
  const labels = json("src/notes/labels.json");
  const settings = changeText(
    json("src/settings-changes.json"),
    json("src/settings-registry.json"),
    labels,
  );
  const privacy = read("docs/Privacy.md")
    .split(/^### Settings in usage reports *$/m)[1]
    ?.split(/^#{1,3} /m)[0]
    .trim();
  assert(privacy, "Missing Settings in usage reports in docs/Privacy.md");
  const versions = noteVersions(
    readdirSync(join(root, "src/notes"))
      .filter((f) => f.endsWith(".md"))
      .map((f) => f.slice(0, -3)),
    version,
  );
  assert.equal(
    versions[0],
    version,
    "Write src/notes/" + version + ".md first",
  );
  const pages = versions.map((v) => {
    const name = "src/notes/" + v;
    const dir = join(root, name);
    const pictures = (existsSync(dir) ? readdirSync(dir).sort() : []).map(
      (file) => ({
        path: name + "/" + file,
        sha256: digest(readFileSync(join(dir, file))),
      }),
    );
    return { version: v, markdown: read(name + ".md"), pictures };
  });
  const release = releaseNotes(version, pages[0].markdown);
  const wording = [
    labels,
    json("src/settings-labels.json"),
    json("src/usage-copy.json"),
  ];
  const hash = digest(
    JSON.stringify({ version, pages, release, settings, wording, privacy }),
  );
  const text = [
    release.line,
    release.body,
    ...wording.flatMap(Object.values),
    ...settings.map(
      ({ label, before, after }) => label + "    " + before + " → " + after,
    ),
    "### Settings in usage reports\n\n" + privacy,
    ...pages.flatMap((page) => [
      ...(page.version === version
        ? []
        : [page.version + "\n\n" + page.markdown]),
      ...page.pictures.map((pic) => pic.path + "  " + pic.sha256),
    ]),
  ].join("\n\n");
  return {
    version,
    hash,
    text,
    approved: approvals(root)[version] === hash,
    line: release.line,
  };
}

export function assertApproved(review = approvalReview()) {
  assert(
    review.approved,
    "Release notes not approved for " +
      review.version +
      ". Run node Scripts/notes.mjs to review them.",
  );
  return review;
}

// Never sign a trial build or a ZIP built before the approved wording changed.
export function verifyBuild(dir, archive, review = approvalReview()) {
  assertApproved(review);
  const stamp = JSON.parse(readFileSync(join(dir, "build-notes.json"), "utf8"));
  assert.equal(
    stamp.review,
    review.hash,
    "Build with the reviewed notes first",
  );
  assert.equal(
    stamp.archive,
    archive,
    "This review belongs to another archive",
  );
  return review;
}

// The website can be built for local testing before a release is approved.
// A deploy needs the very build that contained the approved words.
export function webStamp(review) {
  if (!review && !approvals(base)[current]) return "";
  review ??= approvalReview();
  return review.approved
    ? '<meta name="selecta-notes" content="' + review.hash + '">'
    : "";
}
export function verifyWebBuild(dir, review = approvalReview()) {
  assertApproved(review);
  assert(
    readFileSync(join(dir, "app.html"), "utf8").includes(webStamp(review)),
    "Rebuild the website with the reviewed notes first",
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const args = process.argv.slice(2);
    const version = /^\d+\.\d+\.\d+$/.test(args[0]) ? args.shift() : current;
    const [op, hash] = args;
    assert(
      !args.length ||
        (args.length === 1 && (op === "--check" || op === "--check-web")) ||
        (args.length === 2 && op === "--approve"),
      "Use node Scripts/notes.mjs [version] [--check | --check-web | --approve <hash>]",
    );
    if (op === "--check-web" && process.env.WRANGLER_COMMAND === "dev")
      process.exit(0);
    const review = approvalReview(version);
    if (op === "--check-web") {
      verifyWebBuild(join(base, "web/dist"), review);
    } else if (op === "--check") {
      console.log(assertApproved(review).hash);
    } else {
      if (op === "--approve") {
        assert.equal(
          hash,
          review.hash,
          "Wording or pictures changed. Review them again.",
        );
        const all = approvals(base);
        all[version] = hash;
        writeFileSync(
          join(base, approved),
          JSON.stringify(all, null, 2) + "\n",
        );
      }
      console.log(review.text + "\n\n" + review.hash);
      console.log(
        op === "--approve" || review.approved ? "Approved" : "NOT APPROVED",
      );
    }
  } catch (e) {
    console.error(e.message.split("\n")[0]);
    process.exitCode = 1;
  }
}
