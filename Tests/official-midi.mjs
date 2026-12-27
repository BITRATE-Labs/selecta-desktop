// Local, opt-in cross-check against an unmodified copy of AlphaTheta's E1
// PDF. Only counts and exceptions go in the report. No build input is
// generated from the PDF. The portable app never needs this tool.
import { createHash } from "node:crypto";
import process from "node:process";
import console from "node:console";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import assert from "node:assert/strict";

const pdf = resolve(process.argv[2]);
const sha256 = createHash("sha256").update(readFileSync(pdf)).digest("hex");
assert.equal(
  sha256,
  "c6fbe89c909bdabed911d315a35fc6c00c5af45ec4dd66ef20f49e86e90ac26c",
  "Expected the E1 PDF identified in ORIGINS.md",
);
const source = execFileSync(
  "pdftotext",
  ["-layout", "-enc", "UTF-8", pdf, "-"],
  { encoding: "utf8", windowsHide: true },
);
const pages = source
  .split("\f")
  .filter((p) => p.trim())
  .map((p) =>
    p
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/\s+/g, " "))
      .filter(Boolean),
  );
assert.equal(pages.length, 7);
const hex = (s) => Number.parseInt(s, 16);
const refs = { inputs: new Set(), outputs: new Set() };
function record(direction, status, n, row) {
  const number = hex(n);
  assert(number <= 127);
  // Use the wire-status column. E1 uses n for four deck channels and
  // p for the two interleaved sets of normal and shifted performance pads.
  let channels;
  if (status.endsWith("p")) {
    assert(row.includes("9/11/13/15") || row.includes("8/10/12/14"));
    channels = row.includes("9/11/13/15") ? [8, 10, 12, 14] : [7, 9, 11, 13];
  } else if (status.endsWith("n")) {
    // M11 shows a single example channel but explicitly uses 9n. M16 has
    // line/phono selectors only on layers 3 and 4.
    channels = row.includes("3/4 NOTE 70 ") ? [2, 3] : [0, 1, 2, 3];
  } else channels = [hex(status[1])];
  for (const ch of channels) {
    const id = ((hex(status[0]) * 16 + ch) << 8) | number;
    refs[direction].add(id);
  }
}

for (const [i, page] of pages.entries()) {
  let wide = null;
  for (const [j, line] of page.entries()) {
    if (i === 6 && line.startsWith("*1 ")) break;
    // The F13 and F14 selectors leave Data 2 blank. Their note number
    // identifies the switch. They have no corresponding output column.
    const selector = i === 2 && line.match(/\b(94) ([0-9A-F]{2}) - - - OFF=/);
    if (selector) {
      record("inputs", selector[1], selector[2], line);
      continue;
    }
    const messages = [
      ...line.matchAll(
        /\b(9[0-9A-Fnp]|B[0-9A-Fn]) ([0-9A-F]{2}) (?:hh|00|7F)\b/g,
      ),
    ];
    assert(messages.length <= 2, line);
    if (messages.length > 0) {
      const send = i === 6 || line.startsWith("M22 ");
      if (!send) record("inputs", messages[0][1], messages[0][2], line);
      if (send || messages.length === 2)
        record("outputs", messages.at(-1)[1], messages.at(-1)[2], line);
      continue;
    }
    // Paired CC fields in the PDF straddle merged cells. The status can
    // be on either the high-byte line or the following control label.
    const field = line.match(/\b([0-9A-F]{2}) (MSB|LSB)\b/);
    if (!field) continue;
    if (field[2] === "MSB") {
      const s = (line + " " + page[j + 1]).match(/\b(B[n046F])\b/);
      assert(s, "Missing CC channel for " + field[1]);
      assert(!wide);
      wide = { s: s[1], n: field[1] };
      continue;
    }
    assert(wide);
    assert.equal(hex(field[1]), hex(wide.n) + 32);
    for (const byte of [wide.n, field[1]])
      record(i === 6 ? "outputs" : "inputs", wide.s, byte, line);
    wide = null;
  }
  assert.equal(wide, null);
}

const test = execFileSync(
  "cargo",
  [
    "test",
    "--locked",
    "--offline",
    "-p",
    "selecta-desktop",
    "--bin",
    "selecta-desktop",
    "midi::tests_flx::e1_profile_addresses",
    "--",
    "--exact",
    "--nocapture",
  ],
  {
    env: {
      ...process.env,
      SELECTA_DESKTOP_E1_AUDIT: "1",
      CARGO_TARGET_DIR: resolve("target/verify"),
    },
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "inherit"],
  },
);
const captured = JSON.parse(test.match(/^FLX10_AUDIT=(.*)$/m)[1]);
const show = (id) => id.toString(16).padStart(4, "0").toUpperCase();
const difference = (left, right) =>
  [...left]
    .filter((id) => !right.has(id))
    .sort((a, b) => a - b)
    .map(show);
const report = {
  source: "AlphaTheta DDJ-FLX10 MIDI Message List E1",
  document:
    "https://downloads.support.alphatheta.com/software_info/dj-controllers/DDJ-FLX10/DDJ-FLX10_MIDI_Message_List_E1.pdf",
  deviceTested: false,
  assumptions: [
    "The hex status column governs when text and status disagree. The jog key format is also sent on channels 1 to 4, the text reading of its row, and left out of the counts.",
    "M11 uses 9n on four deck channels. M16 is limited to decks 3 and 4.",
    "F13 and F14 use selector note numbers with a legal nonzero velocity.",
  ],
  sha256,
  method:
    "Unique status and data-1 pairs, including both halves of paired CC controls. Normal and shifted pads across all decks account for 1024 addresses in each direction. Note-off release aliases and repeated selector states are counted once. This proves address coverage only. User-disabled actions still decode. Physical operation and audio endpoints require hardware.",
};
for (const direction of ["inputs", "outputs"]) {
  const expected = refs[direction];
  const actual = new Set(
    direction === "inputs"
      ? Object.keys(captured.inputs).map(Number)
      : captured.outputs,
  );
  const unavailable = difference(expected, actual);
  const outsideTable = difference(actual, expected);
  const pads = Array.from(expected).filter(
    (n) => n >> 8 >= 0x97 && n >> 8 <= 0x9e,
  ).length;
  assert.equal(pads, 1024);
  report[direction] = {
    listed: expected.size,
    observed: actual.size,
    listedPads: pads,
    unavailable,
    outsideTable,
  };
}
// The four unshifted Mix Point Link addresses are intentionally free.
// Check each exception by address so no other control can disappear.
assert.equal(report.inputs.listed, 1611);
assert.equal(report.outputs.listed, 1423);
assert.deepEqual(report.inputs.unavailable, ["904A", "914A", "924A", "934A"]);
assert.deepEqual(report.inputs.outsideTable, []);
assert.deepEqual(report.outputs.unavailable, []);
assert.deepEqual(report.outputs.outsideTable, []);
assert(!Object.values(captured.inputs).some((n) => n.endsWith(".parts")));
const routes = {};
for (const n of Object.values(captured.inputs)) {
  const action = n.split(".").at(-1);
  routes[action] = (routes[action] || 0) + 1;
}
for (const key of [
  "guidance",
  "drums",
  "inst",
  "vocal",
  "splitdrums",
  "splitinst",
  "splitvocal",
  "faderplay",
  "fadercue",
  "fadersync",
  "realign",
  "repeatleft",
  "repeatright",
  "parteq",
])
  assert.equal(routes[key], 4, key);
for (const key of [
  "senddrums",
  "sendinst",
  "sendvocal",
  "solodrums",
  "soloinst",
  "solovocal",
])
  assert.equal(routes[key], 1, key);
for (const key of ["booth", "michigh", "miclow", "line", "layerkey", "dual"])
  assert.equal(routes[key], 2, key);
assert.equal(routes.input, 12);
assert.equal(routes.mic, 3);
report.inputs.actionCounts = routes;
console.log(JSON.stringify(report, null, 2));
