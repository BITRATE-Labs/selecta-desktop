// Release notes come from "What's new in <version>" in docs/Versions.md.
// `line` is shown inside the app, `body` on the GitHub release page.
//   node Scripts/release-notes.mjs 0.8.0
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const read = (file) =>
  readFileSync(new URL("../" + file, import.meta.url), "utf8");
export const repository = new URL(
  JSON.parse(read("src-tauri/update-channel.json")).feed,
).pathname
  .split("/")
  .slice(1, 3)
  .join("/");

export function releaseNotes(
  version = JSON.parse(read("package.json")).version,
  text = read("docs/Versions.md"),
) {
  const heading = "## What's new in " + version;
  const sections = text.replaceAll("\r", "").split(/^(?=## )/m);
  const found = sections.filter((s) => s.split("\n")[0].trim() === heading);
  assert.equal(
    found.length,
    1,
    'docs/Versions.md needs one "' + heading + '" section',
  );
  const bullets = found[0].match(/^- .+(?:\n {2,}\S.*)*/gm) ?? [];
  assert(bullets.length, '"' + heading + '" has no list of changes');
  // The app shows one plain line of 500 characters at most. Keep whole points.
  let line = "";
  let shown = 0;
  for (const bullet of bullets) {
    const plain = bullet
      .slice(2)
      .replace(/\s+/g, " ")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/\*\*|`/g, "")
      .trim();
    const next = line ? line + " " + plain : plain;
    if (next.length > 500) break;
    line = next;
    shown++;
  }
  assert(line, "The first change is too long to show in the app");
  assert(!/\p{Cc}/u.test(line), "Unexpected control character in the notes");
  const files =
    "https://github.com/" + repository + "/releases/download/v" + version;
  const body = `[Download Selecta ${version} for Windows x64](${files}/Selecta-${version}-x64-Setup.exe)

Already installed? Open **Help → Version and updates**.

${bullets.join("\n")}

To check where a file was built: \`gh attestation verify <file> --repo ${repository}\`
`;
  return { line, body, shown, total: bullets.length };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  process.stdout.write(releaseNotes(process.argv[2]).body);
