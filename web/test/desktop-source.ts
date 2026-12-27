import { existsSync, readFileSync, readdirSync } from "node:fs";

const root = new URL("../../src-tauri/src/", import.meta.url);
const read = (url: URL) => readFileSync(url, "utf8");

// A Rust module can be one file or have sibling files under its own name.
// A command mentioned in a test must never count as an implementation.
function moduleSource(path: string) {
  const file = new URL(path + ".rs", root);
  const dir = new URL(path + "/", root);
  const parts = existsSync(file) ? [read(file)] : [];
  if (existsSync(dir)) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (
        !entry.isFile() ||
        !entry.name.endsWith(".rs") ||
        entry.name === "tests.rs"
      )
        continue;
      parts.push(read(new URL(entry.name, dir)));
    }
  }
  return parts.join("\n");
}

export function deskSource() {
  return [read(new URL("desk.rs", root)), moduleSource("desk/commands")].join(
    "\n",
  );
}

export function agentSource() {
  return moduleSource("desk/agent");
}
