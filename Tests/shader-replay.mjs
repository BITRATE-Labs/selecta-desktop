import assert from "node:assert/strict";
import console from "node:console";
import { URL } from "node:url";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { director } from "../src/shader/director.ts";
import { nextLanding } from "../src/shader/mix.ts";
import { replay } from "../src/shader/replay.ts";
import { music } from "../src/stage-music.ts";

// Recorded sets, where they are cut: work/slices is not in the repository.
/** Seconds of landings that must be caught: one deck alone, and three. */
const known = { d3: 9.1, full: 4.4 };
const folder = new URL("../work/slices/", import.meta.url);

function checkLandings(name, at, bass, heard) {
  const mean = (from, to) => {
    const part = bass.slice(from, to);
    return part.reduce((a, b) => a + b) / part.length;
  };
  for (const f of heard)
    assert.ok(
      mean(f - 41, f) < 0.45 &&
        mean(f - 300, f) < 0.45 &&
        mean(f, f + 20) > 0.65,
      name + ": no landing at " + f / 60,
    );
  if (known[name])
    assert.ok(
      at.some((t) => Math.abs(t - known[name]) < 0.3),
      `${name}: drops at ${at}`,
    );
}
function checkFrame(name, f, s, was, at, heard) {
  const dropped = was && s.drops > was.drops;
  if (!dropped) return false;
  at.push(f / 60);
  if (
    f > 300 &&
    !music.decks.some(
      (d) => d.audible >= 0.5 && Math.abs(nextLanding(d) - d.beats) < 1,
    )
  )
    heard.push(f);
  if (!was.intro[s.momentDeck] || !(was.due < 1)) return false;
  const d = music.decks[s.momentDeck];
  assert.ok(d.audible >= 0.5 && was.due < 0.2, name + " at " + f / 60);
  return true;
}

function checkSlice(name, slice, ids, report) {
  Object.assign(music, { decks: [], lead: -1, showBeat: 0, playing: false });
  const sound = replay(slice),
    direct = director(1);
  let was, plan;
  const at = [],
    bass = [],
    heard = [];
  for (let f = 0; f < slice.seconds * 60; f++) {
    const { signal: s } = sound.at((f * 1000) / 60),
      now = direct(s, ids);
    bass.push(s.bass);
    if (checkFrame(name, f, s, was, at, heard)) report.hits++;
    if (plan?.opens && !now.opens) {
      if (now.scene === plan.scene) report.opened++;
      else report.closed++;
      assert.equal(now.scene === plan.scene, s.drops > was.drops, name);
    }
    was = { due: s.due, drops: s.drops, intro: { [s.dueDeck]: true } };
    plan = now;
  }
  checkLandings(name, at, bass, heard);
}

export function checkReplays(ids) {
  const report = { opened: 0, closed: 0, hits: 0 };
  for (const name of existsSync(folder) ? readdirSync(folder) : []) {
    const file = new URL(name + "/slice.json", folder);
    if (!existsSync(file)) continue;
    const slice = JSON.parse(readFileSync(file, "utf8"));
    checkSlice(name, slice, ids, report);
  }
  const { hits, opened, closed } = report;
  if (hits)
    console.log(
      `real sets: ${hits} drops promised and heard, ${opened} scenes opened on one, ${closed} closed again`,
    );
}
