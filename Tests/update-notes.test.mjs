import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { notePages, renderPage } from "../Scripts/note-pages.mjs";
import {
  assertApproved,
  approvalReview,
  verifyBuild,
  verifyWebBuild,
  webStamp,
} from "../Scripts/notes.mjs";
import { noteVersions, changeText, unseenNotes } from "../src/note-rules.ts";

test("an upgrade shows every missed version in order, never a fresh install or a rollback", () => {
  assert.equal(
    notePages.load("/src/notes/9999.1.0.md?selecta-note"),
    'export default ""',
  );
  const pages = noteVersions(
    ["0.10.0", "0.8.1", "0.8.0", "0.9.7", "0.8.12", "0.8.2"],
    "0.9.7",
  );
  assert.deepEqual(pages, ["0.9.7", "0.8.12", "0.8.2", "0.8.1", "0.8.0"]);
  assert.deepEqual(unseenNotes(pages, "0.8.1"), pages.slice(0, 3));
  assert.deepEqual(unseenNotes(pages, ""), []);
  assert.deepEqual(unseenNotes(pages, "0.9.7"), []);
  assert.deepEqual(unseenNotes(pages, "0.10.0"), []);
  assert.deepEqual(unseenNotes(pages, "0.7.12"), pages);
});

const registry = {
  lamps: { label: "Lights", default: true },
  columns: { label: "Library columns" },
};
const changes = [
  { id: "0.8.1-lamps", key: "lamps", was: false, tell: true },
  {
    id: "0.8.1-view",
    key: "columns",
    tell: true,
    says: ["Your columns", "Default columns"],
  },
  { id: "0.8.1-other", key: "hidden", was: 5, value: 3 },
];

test("the app and the approval check use the same text for a change", () => {
  const rows = changeText(changes, registry, { on: "On", off: "Off" });
  assert.deepEqual(rows, [
    { id: "0.8.1-lamps", label: "Lights", before: "Off", after: "On" },
    {
      id: "0.8.1-view",
      label: "Library columns",
      before: "Your columns",
      after: "Default columns",
    },
  ]);
  assert.throws(
    () =>
      changeText(
        [{ id: "0.8.1-oops", key: "missing", tell: true }],
        registry,
        {},
      ),
    /missing/,
  );
});

test("build the Markdown into the page, including tables, captions and paired pictures", () => {
  const bytes = Buffer.from("picture");
  const html = renderPage(
    "0.8.1",
    [
      "## New tools",
      "**Controls** and [help](https://example.test/?a=1&b=2)",
      "",
      "| Before | After |",
      "|---|---|",
      "| 1 | 2 |",
      "",
      "![First](0.8.1/first.webp) ![Next](0.8.1/last.png)",
      "",
      "![Single](0.8.1/one.jpg)",
      "",
      "- _Music_",
      "",
      "~~~",
      "<sample>",
      "~~~",
    ].join("\n"),
    () => bytes,
  );
  for (const fragment of [
    "<strong>Controls</strong>",
    "<table>",
    "<em>Music</em>",
    "<figcaption>Next</figcaption>",
    "data:image/webp;base64," + bytes.toString("base64"),
    "data:image/jpeg;base64,",
    'rel="noopener noreferrer"',
    "&lt;sample&gt;",
  ])
    assert.ok(html.includes(fragment), fragment);
  assert.equal(html.match(/<figure>/g)?.length, 3);
  assert.equal(html.match(/class="notePictures"/g)?.length, 2);
});

test("a build rejects HTML, remote pictures, unknown paths, missing pictures and links outside HTTPS", () => {
  for (const text of [
    "<iframe src='about:blank'>",
    "An <i>inline</i> example.",
    "![embedded](https://example.test/test.webp)",
    "![invalid](0.8.1/file.svg)",
    "![outside](0.8.1/../test.webp)",
    "![older](0.8.0/test.png)",
    "[link](file:/text)",
    "[local](//example.test/help)",
    "[offsite](http://example.test/help)",
    "[wrong](javascript:open)",
    "![incomplete]()",
  ]) {
    assert.throws(
      () => renderPage("0.8.1", text, () => Buffer.from("read")),
      undefined,
      text,
    );
  }
  assert.throws(
    () =>
      renderPage("0.8.1", "![missing](0.8.1/missing.webp)", () => {
        throw Error("missing picture");
      }),
    /missing picture/,
  );
});

test("approval covers notes, pictures, all displayed wording, privacy text and the build it was made for", () => {
  const folder = mkdtempDisposableSync(join(tmpdir(), "selecta-notes-"));
  const dir = folder.path;
  const write = (name, data) =>
    writeFileSync(
      join(dir, name),
      typeof data === "string" ? data : JSON.stringify(data),
    );
  const version = "0.8.1";
  try {
    mkdirSync(join(dir, "src/notes/0.8.1"), { recursive: true });
    mkdirSync(join(dir, "docs"));
    write("src/notes/0.8.1.md", "Short notice.\n\n![Play](0.8.1/play.webp)\n");
    write("src/notes/0.8.0.md", "Earlier version.\n");
    write("src/notes/0.8.1/play.webp", "bytes");
    write("src/notes/labels.json", { on: "On", off: "Off", undo: "Undo" });
    write("src/settings-labels.json", { reset: "Reset" });
    write("src/settings-changes.json", changes);
    write("src/settings-registry.json", registry);
    write("src/usage-copy.json", { settings: "What we collect" });
    write(
      "docs/Privacy.md",
      "## Usage reporting\n\n### Settings in usage reports\n\nDetails\n\n## Other\n\nOther text",
    );
    const first = approvalReview(version, dir);
    assert.equal(first.approved, false);
    assert.equal(webStamp(first), "");
    assert.throws(() => verifyWebBuild(dir, first), /not approved/i);
    assert.throws(() => assertApproved(first), /not approved/i);
    assert.match(first.hash, /^[a-f0-9]{64}$/);
    // Fake project only. There is no approval for a real release in this test.
    write("src/notes/approved.json", { [version]: first.hash });
    const review = () => approvalReview(version, dir);
    assertApproved(review());
    write("app.html", "<head></head>");
    assert.throws(() => verifyWebBuild(dir, review()), /rebuild the website/i);
    write("app.html", "<head>" + webStamp(review()) + "</head>");
    verifyWebBuild(dir, review());
    write(
      "src/notes/0.8.1.md",
      "Short notice.\r\n\r\n![Play](0.8.1/play.webp)\r\n",
    );
    assert.equal(review().hash, first.hash);
    write("build-notes.json", { review: first.hash, archive: "test-archive" });
    verifyBuild(dir, "test-archive", review());
    assert.throws(
      () => verifyBuild(dir, "different-archive", review()),
      /archive/i,
    );
    write("build-notes.json", { review: null, archive: "test-archive" });
    assert.throws(() => verifyBuild(dir, "test-archive", review()), /review/i);
    for (const [file, altered] of [
      ["src/notes/0.8.1.md", "Short notice.\n\nChanged words."],
      ["src/notes/0.8.0.md", "Changed history."],
      ["src/notes/0.8.1/play.webp", "other image"],
      ["src/notes/labels.json", { on: "On", off: "Off", undo: "Restore" }],
      ["src/settings-labels.json", { reset: "Reset this" }],
      ["src/usage-copy.json", { settings: "New wording" }],
      [
        "src/settings-registry.json",
        { ...registry, lamps: { label: "Light", default: true } },
      ],
      ["docs/Privacy.md", "### Settings in usage reports\n\nChanged."],
    ]) {
      const data = readFileSync(join(dir, file), "utf8");
      write(file, altered);
      assert.equal(review().approved, false, file);
      write(file, data);
    }
  } finally {
    folder.remove();
  }
});
