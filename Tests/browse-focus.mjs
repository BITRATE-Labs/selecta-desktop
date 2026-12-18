import assert from "node:assert/strict";
import { back, fit, press, turn } from "../src/browse-focus.ts";
assert.equal(back("tracks", 2), "playlists");
assert.equal(back("playlists", 2), "panes");
assert.equal(back("playlists", 4), "panes");
assert.equal(back("playlists", 1), "playlists");
assert.equal(back("tracks", 1), "playlists");
assert.equal(back("panes", 4), "panes");
assert.equal(press("panes"), "playlists");
assert.equal(press("playlists"), "tracks");
assert.equal(press("tracks"), "tracks");
assert.equal(fit("panes", 1), "playlists");
assert.equal(fit("panes", 2), "panes");
assert.equal(fit("tracks", 1), "tracks");
assert.equal(turn(0, -1, 4), 0);
assert.equal(turn(2, 5, 4), 3);
assert.equal(turn(1, 1, 2), 1);
console.log(
  "Back climbs tracks, playlists, views without wrapping; press descends",
);
