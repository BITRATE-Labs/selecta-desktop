// Assemble the offline walkthrough only when every linked capture is available.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { buildRoot } from "./release-path.mjs";

const template = fs.readFileSync(
  new URL("desk-guide.html", import.meta.url),
  "utf8",
);
const version = path.basename(buildRoot).slice(1);
const html = template.replaceAll("\r\n", "\n").replace("{{version}}", version);
const data = /const book = (\[[\s\S]*?\]);\nconst byId/.exec(html);
assert(data, "Missing walkthrough pages");
const ids = new Set();
const file = (name) => {
  const local = decodeURIComponent(name);
  assert(
    /^[\w ./-]+$/.test(local) &&
      !local.startsWith("/") &&
      !local.includes(".."),
    name,
  );
  const target = path.join(buildRoot, local);
  assert(fs.statSync(target).size > 0, "Empty walkthrough file " + name);
};
for (const [chapter, steps] of JSON.parse(data[1])) {
  assert(chapter && steps.length);
  for (const step of steps) {
    assert(step.length === 6 && step.every((value) => value.trim()));
    const [id, , image, , instructions, tip] = step;
    assert(/^[a-z0-9-]+$/.test(id) && !ids.has(id), id);
    ids.add(id);
    file("Evidence/" + image + ".png");
    for (const [, name] of (instructions + tip).matchAll(/href="([^"]+)"/g))
      file(name);
  }
}
for (const [, name] of html.split("<script>")[0].matchAll(/href="([^"]+)"/g))
  file(name);
const output = path.join(buildRoot, "Guide.html");
fs.writeFileSync(output, html);
console.log(output, ids.size, "illustrated steps");
