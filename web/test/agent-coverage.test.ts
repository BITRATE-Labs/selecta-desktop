// Every desktop command has exactly one row in docs/Agent-coverage.md:
// a dedicated agent route, a button selector, Full through POST /do, a
// window control, the window's own drawing, or a refusal with a reason.
// The Rust test `the_coverage_doc_matches_what_full_allows` checks that
// refused rows are refused and full rows pass at Full.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { desktopCommands } from "../src/commands.ts";
import { agentSource, deskSource } from "./desktop-source.ts";

const read = (path: string) =>
  readFileSync(new URL("../../" + path, import.meta.url), "utf8");

const rows = new Map<string, { reach: string; how: string }>();
const duplicates: string[] = [];
for (const line of read("docs/Agent-coverage.md").split("\n")) {
  const m =
    /^\| `(\w+)` \| (route|selector|full|ui|internal|refused) \| (.*) \|\s*$/.exec(
      line,
    );
  if (!m) continue;
  if (rows.has(m[1])) duplicates.push(m[1]);
  rows.set(m[1], { reach: m[2], how: m[3].trim() });
}
const commands = deskSource();
const desktop = desktopCommands(commands, read("src-tauri/src/main.rs"));
// Commands the desk answers itself, so POST /do can send them.
const desk = desktopCommands(commands, "generate_handler![request]");

test("every desktop command is classified once for agents", () => {
  assert.deepEqual(duplicates, []);
  assert.deepEqual([...desktop].filter((n) => !rows.has(n)).sort(), []);
  assert.deepEqual([...rows.keys()].filter((n) => !desktop.has(n)).sort(), []);
});

test("routes exist, selectors exist, full rows reach the desk, refusals say why", () => {
  const server = agentSource();
  const ui = readdirSync(new URL("../../src", import.meta.url))
    .filter((f) => f.endsWith(".tsx"))
    .map((f) => read("src/" + f))
    .join("\n");
  for (const [name, { reach, how }] of rows) {
    assert.ok(how.length > 10, name);
    if (reach === "route") {
      const paths = [...how.matchAll(/`(?:GET|POST) \/([a-z/]+)/g)];
      assert.ok(paths.length, name + " names its route");
      for (const [, path] of paths)
        assert.ok(server.includes(`"${path}"`), name + ": /" + path);
    }
    if (reach === "selector") {
      const selector = /`([\w.-]+)`/.exec(how)?.[1];
      assert.ok(
        ui.includes(`data-agent="${selector}"`),
        name + ": " + selector,
      );
    }
    if (reach === "full")
      assert.ok(desk.has(name), name + " is a desk command");
    if (reach === "ui" || reach === "internal")
      assert.ok(!desk.has(name), name + " is answered by the window");
  }
  // New refusals require a reason and an explicit entry here.
  const refused = [...rows].filter(([, r]) => r.reach === "refused");
  for (const [name] of refused)
    assert.ok(
      name.startsWith("qa_") ||
        [
          "agent_bridge",
          // A profile switch can change accounts, preferences and the active library.
          "profiles",
          // Only the DJ can broadcast or share activity on Discord.
          "broadcast",
          "discord_activity",
          "camera",
          // Only the DJ chooses playlists and music to transfer to an account.
          "selecta_send",
          "selecta_vault",
          "soundcloud_connect",
          "soundcloud_set",
          "shown",
          "buffer_hints",
          // Only the DJ can send a private message or choose when a mic is heard.
          "annotate",
          "voice_key",
        ].includes(name),
      name + " should not be refused",
    );
});
