// The first paragraph is the one-line update notice. The release page and the
// app show the whole Markdown file. No dependencies in the signing job.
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
  source,
) {
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const text = (source ?? read("src/notes/" + version + ".md"))
    .replaceAll("\r\n", "\n")
    .trim();
  const line = text.split(/\n\s*\n/, 1)[0].replace(/\n/g, " ");
  assert(
    line &&
      [...line].length <= 500 &&
      !/[\p{Cc}*`\[\]<>]|^[-#+>]|^\d+[.)]\s|\b_[^_]+_\b|~~/u.test(line),
    "Start the release notes with up to 500 characters of plain text",
  );
  const files =
    "https://github.com/" + repository + "/releases/download/v" + version;
  const images =
    "https://raw.githubusercontent.com/" +
    repository +
    "/v" +
    version +
    "/src/notes/";
  const body =
    [
      "[Download Selecta " +
        version +
        " for Windows x64](" +
        files +
        "/Selecta-" +
        version +
        "-x64-Setup.exe)",
      "Already installed? Open **Help → About Selecta**. In earlier versions, choose **Help → Version and updates**.",
      text.replace(
        /(!\[[^\n]*?\]\(\s*<?|^\s*\[.+?\]:\s*<?)(\d+\.\d+\.\d+\/[-\w]+\.(?:webp|png|jpe?g))/gm,
        "$1" + images + "$2",
      ),
      "To check where a file was built, run `gh attestation verify <file> --repo " +
        repository +
        "`.",
    ].join("\n\n") + "\n";
  return { line, body };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  process.stdout.write(releaseNotes(process.argv[2]).body);
