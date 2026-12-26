import test from "node:test";
import assert from "node:assert/strict";
import { offerSetup } from "../src/first-run-rules.ts";
test("first launch is desktop-only, once, and yields to active sessions", () => {
  const initial = { desktop: true };
  assert.equal(offerSetup(initial), true);
  for (const override of [
    { desktop: false },
    { seen: true },
    { previousLayout: true },
    { invite: true },
    { qa: true },
    { active: true },
  ])
    assert.equal(offerSetup({ ...initial, ...override }), false);
});
