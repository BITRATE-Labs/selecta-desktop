// Every command the desktop answers has exactly one row in web/PARITY.md,
// and every row the page answers has a handler.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { page, readMenu, readTable } from "../src/commands.ts";

const read = (path: string) =>
  readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const table = readTable(read("web/PARITY.md"));

function desktopCommands() {
  const names = new Set<string>();
  // Desk::command's match arms: `"a" | "b" if guard =>`, over several lines.
  const desk = read("src-tauri/src/desk.rs");
  const body = desk.slice(
    desk.indexOf("match cmd {"),
    desk.indexOf('_ => return Err(anyhow!("Unknown operation"))'),
  );
  for (const m of body.matchAll(
    /^\s+\|?\s*("[a-z_]+"(?:\s*\|\s*"[a-z_]+")*)\s*(?:\||if\b|=>)/gm,
  ))
    for (const n of m[1].matchAll(/"([a-z_]+)"/g)) names.add(n[1]);
  // A guard such as `if self.qa == "friend"` is not a command.
  names.delete("friend");
  // main.rs: direct Tauri commands and the requests it answers itself.
  const main = read("src-tauri/src/main.rs");
  const handler = /generate_handler!\[([^\]]+)\]/.exec(main)![1];
  for (const n of handler.split(","))
    names.add(n.trim().replace("caption::", ""));
  names.delete("request");
  for (const m of main.matchAll(/req\["cmd"\] == "([a-z_]+)"/g))
    names.add(m[1]);
  for (const m of main.matchAll(/Some\("(qa_[a-z_]+)"\)/g)) names.add(m[1]);
  return names;
}

test("the command table lists every desktop command once", () => {
  const desktop = desktopCommands();
  assert.ok(desktop.size > 110, "parsed " + desktop.size);
  assert.deepEqual([...desktop].filter((n) => !table.has(n)).sort(), []);
  assert.deepEqual([...table.keys()].filter((n) => !desktop.has(n)).sort(), []);
});

test("every refusal says why, and every page row has a handler", () => {
  for (const [name, row] of table) {
    assert.ok(row.reason.length > 10, name);
    if (row.kind === "page") assert.equal(typeof page[name], "function", name);
  }
  assert.deepEqual(
    Object.keys(page).filter((n) => table.get(n)?.kind !== "page"),
    [],
  );
});

test("each listed menu item is in the desktop menus and leads to a refusal", () => {
  // The menus, and the B2B dialog's Start a room tab.
  const menus = read("src/main.tsx") + read("src/session.tsx");
  const items = readMenu(read("web/PARITY.md"));
  assert.equal(items.get("start-room"), "room");
  for (const [item, cmd] of items) {
    assert.ok(menus.includes(`"${item}`), item);
    assert.match(table.get(cmd)?.kind ?? "", /later|never/, item);
  }
});
