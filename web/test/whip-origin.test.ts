import assert from "node:assert/strict";
import test from "node:test";
import { whipOrigin } from "../src/whip-origin.ts";

test("a configured publisher can add only its exact HTTPS origin to the app policy", () => {
  assert.equal(whipOrigin(), "");
  assert.equal(
    whipOrigin("https://ingest.example:8443/live/"),
    "https://ingest.example:8443 ",
  );
  for (const address of [
    "http://ingest.example",
    "https://a@ingest.example",
    "https://*.example",
    "https://%2a.example/live",
    "https://ingest.example/live?",
    "https://ingest.example/live#",
    "https://ingest.example/live?q=one",
    "https://ingest.example/ not-a-directive",
    "https://ingest.example/\\test",
    "https://ingest.example/*",
  ])
    assert.throws(() => whipOrigin(address));
});
