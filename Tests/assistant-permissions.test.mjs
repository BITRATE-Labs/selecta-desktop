import assert from "node:assert/strict";
import { test } from "node:test";
import { listeningRequest, toolNames } from "../src/assistant/turn.ts";
import { permission, automatic } from "../src/assistant/permissions.ts";

test("only the current request can ask for excerpts", () => {
  for (const text of [
    "Cue the drop",
    "Are we off by one?",
    "Place them instead of trying to send the audio",
    "Don't listen, move the drop",
    "Review my track list",
    "Verify the track title",
    "Review which track to play next",
    "Review my playlist for tracks with a drop",
    "Review the drop playlist",
    "Review marker names",
    "Show my listening history",
    "What did I listen to last?",
    "Find the track called “Listen to the drop”",
    "Find tracks to listen to",
    "I can't hear the speakers",
    "Do not recheck the markers",
    "Don’t review the drop. Just set it.",
    "Review those markers without sending audio",
    "Can you verify the track metadata without listening?",
    "Skip the audio review and cue the drop",
    "Please listen to this but don’t send any excerpts",
    "Listen to this but do not send it",
    "Review the first drop, metadata only",
    "Review the markers but no uploads",
    "Review the cues without passing anything to Astra",
  ])
    assert.equal(listeningRequest(text), false, text);
  for (const text of [
    "Listen to the track",
    "Verify the markers by ear",
    "Review a drop on deck 1",
    "Review the first two markers",
    "Please listen and adjust the first drop",
    "Can you listen to the two passages?",
    "Recheck the primary drop",
    "Please send the audio for a review",
    "Listen to distant passages",
  ])
    assert.equal(listeningRequest(text), true, text);
});
test("automatic assistant control covers routine operations and keeps sensitive approvals", () => {
  for (const invalid of [
    null,
    undefined,
    {},
    true,
    "full",
    "automatic",
    "AUTO",
  ])
    assert.equal(permission(invalid), "ask");
  for (const mode of ["off", "ask", "auto"]) {
    for (const tool of [...toolNames, "unknown"]) {
      for (const kind of ["audio", "delete", "share"])
        assert.equal(automatic(mode, tool, { action: "add" }, kind), false);
    }
  }
});

test("only routine live controls and library edits may run automatically", () => {
  for (const mode of ["off", "ask", "auto"]) {
    for (const action of [
      "play",
      "pause",
      "seek",
      "return_cue",
      "unload",
      "pitch",
      "low",
      "mid",
      "high",
      "trim",
      "sync",
      "fader",
    ])
      assert.equal(
        automatic(mode, "control", { action }, "live"),
        mode === "auto",
      );
    for (const tool of ["align", "drops", "bass_swap", "auto_mix", "load"])
      assert.equal(automatic(mode, tool, {}, "live"), mode === "auto");
    for (const tool of ["load", "queue", "metadata", "set_drop"])
      assert.equal(automatic(mode, tool, {}, "change"), mode === "auto");
    for (const action of [
      "add",
      "move",
      "rename",
      "create",
      "rename_folder",
      "create_folder",
      "substitute",
      "reorder",
    ])
      assert.equal(
        automatic(mode, "playlist", { action }, "change"),
        mode === "auto",
      );
  }
  for (const action of ["remove", "delete", "delete_folder", "unknown"])
    assert.equal(automatic("auto", "playlist", { action }, "change"), false);
  for (const tool of [
    "friend",
    "friend_access",
    "share_track",
    "cloud_playlists",
    "transfer",
    "listen",
    "setting",
    "unknown",
  ])
    assert.equal(automatic("auto", tool, { action: "add" }, "change"), false);
  for (const [tool, args, ok] of [
    ["friend", { action: "accept" }, true],
    ["friend", { action: "request" }, true],
    ["friend", { action: "remove" }, false],
    ["friend_access", { action: "set", mode: "browse" }, false],
    ["cloud_playlists", { action: "sync" }, true],
    ["cloud_playlists", { action: "share" }, false],
    ["transfer", { action: "download" }, true],
    ["transfer", { action: "upload" }, true],
    ["transfer", { action: "follow" }, false],
    ["marker", { action: "add" }, true],
    ["marker", { action: "move" }, true],
    ["marker", { action: "remove" }, true],
    ["marker", { action: "undo" }, true],
    ["marker", { action: "clear" }, false],
    ["mixes", { action: "favorite" }, true],
    ["mixes", { action: "unfavorite" }, true],
    ["mixes", { action: "delete" }, false],
    ["setting", { key: "smart_load" }, true],
    ["setting", { key: "live_eject" }, false],
    ["setting", { key: "assistant" }, false],
    ["setting", { key: "usage_analytics" }, false],
    ["setting", { key: "updates" }, false],
  ])
    assert.equal(automatic("auto", tool, args, "change"), ok);
  assert.equal(
    automatic("auto", "control", { action: "unknown" }, "live"),
    false,
  );
});
