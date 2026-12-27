// Every command the desktop answers has exactly one row in web/PARITY.md,
// and every row the page answers has a handler.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { deskSource } from "./desktop-source.ts";
import { desktopCommands, page, readMenu, readTable } from "../src/commands.ts";

const read = (path: string) =>
  readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const table = readTable(read("web/PARITY.md"));

test("the command table lists every desktop command once", () => {
  const desktop = desktopCommands(deskSource(), read("src-tauri/src/main.rs"));
  assert.ok(desktop.size > 110, "parsed " + desktop.size);
  assert.deepEqual([...desktop].filter((n) => !table.has(n)).sort(), []);
  assert.deepEqual([...table.keys()].filter((n) => !desktop.has(n)).sort(), []);
});

test("split command groups include every arm and exclude nested values and guards", () => {
  const source = `
   match cmd {
       "one" | "two" => answer(),
       _ => next(cmd),
   }
   match cmd {
       "three"
       | "four"
       | "five" if role == "friend" => {
           match action {
               "nested" => answer(),
               _ => stop(),
           }
       }
       "last"
           if view == "active" => answer(),
       _ => stop(),
   }`;
  assert.deepEqual(
    [...desktopCommands(source, "generate_handler![request]")],
    ["one", "two", "three", "four", "five", "last"],
  );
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
