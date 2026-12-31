import assert from "node:assert/strict";
import test from "node:test";
import {
  chooseLinks,
  hasApp,
  linkChoice,
  linkPlan,
} from "../../src/link-choice.ts";
import { appInvite, publicCode } from "../../src/room-link.ts";

const windows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/143.0.0.0";
const others = [
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15",
  "Mozilla/5.0 (X11; Linux x86_64) Chrome/143.0.0.0",
  "Mozilla/5.0 (Linux; Android 10; K) Chrome/143.0.0.0 Mobile",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) Mobile/15E148",
];
const room = "42".repeat(32);
const code = publicCode(room)!;
const dj = "ABCD1234EFGH5678WXYZ";
const dashed = "ABCD-1234-EFGH-5678-WXYZ";

test("each room link names the same room to the app", () => {
  for (const [path, hash, app] of [
    ["/" + code, "", code],
    ["/d/" + code, "", code],
    ["/l/" + code, "", code],
    ["/j/" + code, "", code],
    ["/", "#" + code, code],
    ["/", "#join=" + code, code],
    ["/", "#listen=" + code, code],
    ["/", "#listen=" + room, code],
    // A DJ invitation is never turned into a listener's code.
    ["/", "#" + dj, dashed],
    ["/", "#join=" + dashed, dashed],
  ])
    assert.equal(appInvite(path, hash), "selecta://join/" + app, path + hash);
  for (const [path, hash] of [
    ["/", ""],
    ["/", "#check"],
    ["/download", ""],
  ])
    assert.equal(appInvite(path, hash), undefined);
});

test("only a person on Windows is offered the app", () => {
  assert.equal(hasApp({ userAgent: windows, webdriver: false }), true);
  assert.equal(hasApp({ userAgent: windows, webdriver: true }), false);
  for (const userAgent of others)
    assert.equal(hasApp({ userAgent, webdriver: false }), false, userAgent);
});

test("the platform, the link and the last choice decide where a link opens", () => {
  const invite = "selecta://join/" + code;
  assert.equal(linkPlan(true, invite), "try");
  assert.equal(linkPlan(true, invite, "app"), "app");
  assert.equal(linkPlan(true, invite, "browser"), "browser");
  assert.equal(linkPlan(true, undefined, "app"), "browser");
  for (const choice of [undefined, "app", "browser"] as const)
    assert.equal(linkPlan(false, invite, choice), "browser");
});

test("the choice is remembered, also where storage is blocked", () => {
  const saved = new Map<string, string>();
  const store = {
    getItem: (k: string) => saved.get(k) ?? null,
    setItem: (k: string, v: string) => void saved.set(k, v),
  };
  assert.equal(linkChoice(store), undefined);
  chooseLinks("app", store);
  assert.equal(linkChoice(store), "app");
  chooseLinks("browser", store);
  assert.equal(linkChoice(store), "browser");
  const blocked = {
    getItem() {
      throw Error("blocked");
    },
    setItem() {
      throw Error("blocked");
    },
  };
  chooseLinks("app", blocked);
  assert.equal(linkChoice(blocked), undefined);
});
