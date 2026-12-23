import { test } from "node:test";
import assert from "node:assert/strict";
import { reporter, project, accountKey } from "../src/analytics-core.ts";

function fixture() {
  const rows = [];
  const a = reporter("web", "desk", "1.2.3", (row) => rows.push(row));
  return { a, rows, names: () => rows.map((r) => r.event) };
}
test("invalid projects, personal keys and unknown regions are disabled", () => {
  assert.equal(project("us", "phx_1234567890123456"), undefined);
  assert.equal(project("other", "phc_1234567890123456"), undefined);
  assert.equal(project("eu", "phc_1234567890123456").host, "eu.i.posthog.com");
  assert.equal(accountKey("test@example.com"), undefined);
});
test("no collection before consent, partial sessions, distinct guest sessions and no replay after revoke", () => {
  const { a, rows, names } = fixture();
  a.join();
  a.local(true, true, false);
  assert.deepEqual(rows, []);
  const id = crypto.randomUUID();
  a.start(id, false, true);
  a.local(true, true, false);
  a.local(true, true, true);
  assert.deepEqual(names(), [
    "app_opened",
    "first_track_ready",
    "first_playback",
  ]);
  assert.equal(rows[0].properties.partial, true);
  a.stop();
  a.join();
  a.audio();
  assert.equal(rows.length, 3);
  a.start(id, false, false);
  assert.equal(rows[3].distinct_id, rows[0].distinct_id);
  assert.notEqual(rows[3].properties.visit, rows[0].properties.visit);
});
test("account switch resets attempts; labels are never identity and errors never leave", () => {
  const { a, rows, names } = fixture();
  a.start(crypto.randomUUID(), true, false);
  a.label("DJ Name");
  const attempt = a.join();
  a.failed(attempt, "secret title and #join=ABCDEF");
  a.label("");
  a.stop();
  a.start(crypto.randomUUID(), true, false);
  a.label("DJ Name");
  a.success(attempt);
  a.audio();
  assert.ok(!JSON.stringify(rows).includes("ABCDEF"));
  assert.notEqual(rows[0].distinct_id, rows.at(-1).distinct_id);
  assert.ok(!names().includes("room_joined"));
  assert.equal(rows[4].properties.$unset[0], "dj_name");
});
test("room audio requires admission, once per explicit attempt", () => {
  const { a, names } = fixture();
  a.start(crypto.randomUUID(), false, false);
  const first = a.join();
  a.audio();
  a.success(first);
  a.success(first);
  a.audio();
  a.audio();
  const next = a.join();
  a.success(first);
  a.failed(next, "Room is full");
  assert.deepEqual(names(), [
    "app_opened",
    "room_join_started",
    "room_joined",
    "room_audio_started",
    "room_join_started",
    "room_join_failed",
  ]);
});
test("layout reports aggregate deltas only, excluding raw positions and arbitrary controls", () => {
  const { a, rows, names } = fixture();
  a.start(crypto.randomUUID(), false, false);
  a.layout("keyboard.stack.snap", 0);
  a.press("play", "mouse", 2100, true, false);
  a.press("play", "mouse", 2100, false, true);
  a.press("title.mp3", "mouse", 3000, true, false);
  a.flush(5000);
  a.flush(5000);
  assert.deepEqual(names(), [
    "app_opened",
    "layout_exposure",
    "control_summary",
  ]);
  assert.equal(rows.at(-1).properties.presses, 2);
  assert.ok(!JSON.stringify(rows).includes("title.mp3"));
  a.press("play", "mouse", 1000, false, false);
  a.stop();
  a.flush(6000);
  assert.equal(rows.length, 3);
});
test("heatmap totals and fault transitions exclude private data and reset on opt out", () => {
  const { a, rows } = fixture();
  a.start(crypto.randomUUID(), false, false);
  a.layout("keyboard.stack.snap", 0);
  a.region("tracks-0");
  a.region("tracks-1");
  a.region("private_song.mp3");
  a.fault("output_lost", true);
  a.fault("output_lost", true);
  a.fault("private_song.mp3", true);
  a.fault("output_lost", false);
  a.fault("output_lost", true);
  a.flush(1000);
  assert.equal(rows.filter((r) => r.event === "desk_issue").length, 2);
  assert.equal(
    rows.find((r) => r.event === "region_summary").properties.presses,
    2,
  );
  assert.ok(!JSON.stringify(rows).includes("private_song"));
  const count = rows.length;
  a.region("mixer");
  a.stop();
  a.flush(2000);
  a.fault("room_load", true);
  assert.equal(rows.length, count);
});
