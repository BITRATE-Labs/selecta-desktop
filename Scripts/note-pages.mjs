// The only part of the release path that uses a Markdown parser. It runs in
// Vite, never in the app or in the signing job. No Markdown comes from a feed.
import assert from "node:assert/strict";
import { lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Marked } from "marked";
import { noteVersions } from "../src/note-rules.ts";
import app from "../package.json" with { type: "json" };

const escape = (s) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const title = (s) => (s ? ' title="' + escape(s) + '"' : "");

export function renderPage(version, markdown, read) {
  const image = ({ href, text, title: tip }) => {
    const [folder, file, ...more] = href.split("/");
    const ext = /^[-A-Za-z0-9_]+\.(webp|png|jpg|jpeg)$/.exec(file)?.[1];
    assert(
      folder === version && ext && !more.length,
      "Use a picture in src/notes/" + version,
    );
    const type = ext === "jpg" ? "jpeg" : ext;
    const src =
      "data:image/" + type + ";base64," + read(href).toString("base64");
    return (
      '<img src="' + src + '" alt="' + escape(text) + '"' + title(tip) + ">"
    );
  };
  return new Marked({
    walkTokens(token) {
      assert(token.type !== "html", "HTML is not allowed in release notes");
    },
    renderer: {
      link({ href, title: tip, tokens }) {
        const url = new URL(href);
        assert(url.protocol === "https:", "Use HTTPS links in release notes");
        return (
          '<a target="_blank" rel="noopener noreferrer" href="' +
          escape(url.href) +
          '"' +
          title(tip) +
          ">" +
          this.parser.parseInline(tokens) +
          "</a>"
        );
      },
      image,
      paragraph({ tokens }) {
        const content = tokens.filter(
          (t) => t.type !== "text" || t.text.trim(),
        );
        if (!content.length || !content.every((t) => t.type === "image"))
          return false;
        return (
          '<div class="notePictures">' +
          content
            .map(
              (t) =>
                "<figure>" +
                image(t) +
                "<figcaption>" +
                escape(t.text) +
                "</figcaption></figure>",
            )
            .join("") +
          "</div>"
        );
      },
    },
  }).parse(markdown);
}

export const notePages = {
  name: "selecta-notes",
  enforce: "pre",
  load(id) {
    const page = /\/src\/notes\/(\d+\.\d+\.\d+)\.md\?selecta-note$/.exec(id);
    if (!page) return;
    // A draft for the next release must not enter this app's bundle.
    if (!noteVersions([page[1]], app.version).length)
      return 'export default ""';
    const file = id.split("?")[0];
    const html = renderPage(page[1], readFileSync(file, "utf8"), (href) => {
      const image = join(dirname(file), href);
      assert(
        lstatSync(dirname(image)).isDirectory() && lstatSync(image).isFile(),
        "Use a local picture file",
      );
      this.addWatchFile(image);
      return readFileSync(image);
    });
    return "export default " + JSON.stringify(html);
  },
};
