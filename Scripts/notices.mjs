// Capture the exact Windows graph and installed npm graph without network access.
import { buildRoot } from "./release-path.mjs";
import fs from "node:fs";
import path from "node:path";
const m = JSON.parse(
  fs.readFileSync("work/metadata.json", "utf8").replace(/^\uFEFF/, ""),
);
const lock = JSON.parse(fs.readFileSync("package-lock.json"));
const vendored = ["maolan-asio", "symphonia-bundle-mp3"];
const pkgs = m.packages.filter((x) => x.source || vendored.includes(x.name));
const notices = [];
const trial = process.argv[2];
if (trial && !/^[a-zA-Z0-9_-]+$/.test(trial)) throw Error("Invalid trial name");
const out = path.join(
  trial ? "work/" + trial : buildRoot,
  "Selecta",
  "Notices",
);
fs.mkdirSync(out, { recursive: true });
function dirOf(x) {
  return path.dirname(
    path.resolve(path.relative(m.workspace_root, x.manifest_path)),
  );
}
function add(title, content) {
  notices.push(
    "\n\n" + "=".repeat(70) + "\n" + title + "\n\n" + content.trim(),
  );
}
const manifest = [];
const read = (p) => fs.readFileSync(p, "utf8");
const mpl = read(
  path.join(dirOf(pkgs.find((p) => p.name === "cssparser")), "LICENSE"),
);
for (const p of pkgs) {
  const d = dirOf(p);
  const link = "https://crates.io/crates/" + p.name + "/" + p.version;
  const url =
    "https://static.crates.io/crates/" +
    p.name +
    "/" +
    p.name +
    "-" +
    p.version +
    ".crate";
  const title = p.name + " " + p.version + "  ·  " + p.license + "\n" + link;
  const files = fs
    .readdirSync(d)
    .filter(
      (f) =>
        /^(licen[cs]e|copying|notice|copyright|unlicense)/i.test(f) &&
        fs.statSync(path.join(d, f)).isFile(),
    );
  const texts = files.map((f) => f + "\n" + read(path.join(d, f)));
  if (p.name === "maolan-asio" && !p.source)
    texts.push(
      "Selecta modifies the callback lifetime and negotiated buffer reporting.",
    );
  if (p.name === "symphonia-bundle-mp3" && !p.source)
    texts.push(
      mpl,
      "Selecta changes one comparison in src/layer3/mod.rs, marked there. The changed source is in vendor/symphonia-bundle-mp3 at https://github.com/BITRATE-Labs/selecta-desktop.",
    );
  if (!texts.length) {
    if (p.license === "MPL-2.0") texts.push(mpl);
    else if (p.name.startsWith("webview2-com"))
      texts.push(read("Scripts/Notices/webview2-com.txt"));
    else if (p.name === "alloc-stdlib")
      texts.push(read("Scripts/Notices/alloc-stdlib.txt"));
    else if (p.name === "dasp_sample")
      texts.push(read("Scripts/Notices/dasp.txt"));
    else if (p.name === "opus-decoder" && p.version === "0.1.1") {
      // This release declares MIT OR Apache-2.0 but omits the text files.
      // Use the unmodified Apache 2.0 text in the local dependency tree.
      texts.push(
        read(
          path.join(
            dirOf(pkgs.find((p) => p.name === "anyhow")),
            "LICENSE-APACHE",
          ),
        ),
        "Upstream libopus notice (Xiph.Org, v1.5.2)\n" +
          read("Scripts/Notices/libopus.txt"),
      );
    } else throw Error("Missing " + title);
  }
  add(title, texts.join("\n\n"));
  manifest.push({
    ecosystem: "Cargo",
    name: p.name,
    version: p.version,
    license: p.license,
    repository: p.repository,
    source: url,
  });
}
// Compiled into Selecta from the released sources, unmodified.
const spout = {
  name: "Spout2",
  version: "2.007.018",
  license: "BSD-2-Clause",
  source: "https://github.com/leadedge/Spout2/tree/2.007.018",
};
add(
  `${spout.name} ${spout.version}  ·  ${spout.license}\n${spout.source}`,
  read(`src-tauri/vendor/spout-${spout.version}/LICENSE`),
);
manifest.push({ ecosystem: "C++", ...spout });
for (const [dir, p] of Object.entries(lock.packages)) {
  if (!dir) continue;
  const name = dir.split("node_modules/").at(-1);
  const title = name + " " + p.version + " · " + p.license + "\n" + p.resolved;
  if (!p.dev) {
    const files = fs
      .readdirSync(dir)
      .filter((f) =>
        /^(licen[cs]e|copying|notice|copyright|unlicense)/i.test(f),
      );
    if (!files.length) throw Error("Missing " + title);
    add(title, files.map((n) => read(path.join(dir, n))).join("\n\n"));
  }
  manifest.push({
    ecosystem: p.dev ? "npm tooling" : "npm client",
    name,
    version: p.version,
    license: p.license,
    source: p.resolved,
  });
}
fs.writeFileSync(
  path.join(out, "Libraries.json"),
  JSON.stringify(manifest, null, 2),
);
fs.writeFileSync(
  path.join(out, "License texts.txt"),
  "Selecta / Windows build. Includes Cargo build-time libraries and the npm client. Development packages are listed separately in Libraries.json.\n\nThe MPL 2.0 components remain unmodified, except for symphonia-bundle-mp3 as noted below. Obtain each corresponding source archive from its exact source URL in Libraries.json. The Mozilla Public License is at https://mozilla.org/MPL/2.0/.\n" +
    notices.join(""),
);
console.log(manifest.length, "manifest entries,", notices.length, "notices");
