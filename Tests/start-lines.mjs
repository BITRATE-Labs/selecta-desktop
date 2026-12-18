// Compare each launch against the grid of the deck that was playing at
// the button press. This is separate from comparing two recordings, which
// could agree even if the DJ had missed the intended beat.
import assert from "node:assert/strict";
const beat = (48000 * 60) / 174;
export function startLines(events, long, mode) {
  assert(["manual", "beat"].includes(mode));
  const starts = events.filter((e) => e.change.op === "play");
  const buttons = mode === "beat";
  assert.equal(starts.length, long ? 24 : 6);
  const checks = starts.map((e, i) => {
    const cycle = Math.floor(i / 2);
    const side = (cycle % 2) * 2 + (i % 2);
    const targetBar = cycle * (long ? 72 : 18) + (i % 2) * 2;
    const at = e.at - starts[0].at;
    const target = Math.round(targetBar * 4 * beat);
    const pressed = !!e.change.next_beat;
    const d = e.board.decks[side];
    assert.equal(e.change.side, side);
    assert.equal(d.pos, d.marks.cue);
    assert.equal(d.starts, 1);
    assert.equal(d.marks.bpm, 174);
    assert.equal(
      pressed,
      buttons && i > 0,
      "Wrong beat button at bar " + targetBar,
    );
    const others = e.board.decks
      .map((deck, k) => ({ deck, k }))
      .filter(({ deck, k }) => k !== side && deck.playing);
    // In this rotation the previous pair keeps playing through both new
    // launches. Its lead remains master until the old pair stops. Check
    // that against the script before measuring the master's beat.
    const lead = Math.max(0, cycle - 1) * 2;
    const master = lead % 4;
    assert.equal(
      e.board.tempo_master,
      master,
      "Wrong tempo master at bar " + targetBar,
    );
    const ref = others.find(({ k }) => k === master);
    if (i === 0) assert.equal(others.length, 0);
    else {
      assert(ref, "No playing master at bar " + targetBar);
      const launch = starts[lead];
      const expected = launch.board.decks[master].marks.cue + e.at - launch.at;
      assert.equal(
        ref.deck.pos,
        expected,
        "Master position at bar " + targetBar,
      );
    }
    const residual = ({ deck }) => {
      const offset = deck.pos - deck.marks.grid;
      return offset - Math.round(Math.round(offset / beat) * beat);
    };
    const gap = ref ? residual(ref) : 0;
    // Deck 2 or 4 must start two bars after the current lead. Preserve
    // actual source cue rounding. Two adjacent bars need not round alike.
    const pair = i % 2 ? e.at - starts[i - 1].at - Math.round(8 * beat) : null;
    if (pressed) {
      assert.equal(
        gap,
        0,
        "Button missed the playing deck's beat at bar " + targetBar,
      );
      assert(
        Math.abs(at - target) <= cycle + 2,
        "Late start at bar " + targetBar + " by " + (at - target) + " frames",
      );
      assert(
        pair === null || Math.abs(pair) <= 1,
        "Pair differs by " + pair + " frames",
      );
    }
    return {
      deck: side + 1,
      bar: targetBar,
      at,
      relativeToOpening: at - target,
      anchor: ref ? ref.k + 1 : null,
      anchorOffset: gap,
      pairOffset: pair,
      otherGrids: others.map(residual),
      pressed,
    };
  });
  const max = (xs) => Math.max(...xs.map(Math.abs));
  return {
    mode,
    checks,
    queued: checks.filter((x) => x.pressed).length,
    worstAnchorFrames: max(checks.map((x) => x.anchorOffset)),
    worstPairFrames: max(
      checks.filter((x) => x.pairOffset !== null).map((x) => x.pairOffset),
    ),
    worstOtherGridFrames: max(checks.flatMap((x) => x.otherGrids)),
    worstOpeningFrames: max(checks.map((x) => x.relativeToOpening)),
  };
}
