import { bpm, blank, send, type Deck, type Side, type Song } from "../api";
import { firstFreeDeck } from "../deck-load";
import { loadError } from "../deck-state";
import { analysis } from "./markers";
import { beforeDrop } from "./audio";
import { compareDrops, groupStart, type GroupStart } from "./timing";
import {
  count,
  Guidance,
  hz,
  items,
  oneOf,
  only,
  requireThat,
  seconds,
  type Args,
} from "./input";
import { nameOf, playable } from "./library";
import { stale, type Desk, type State } from "./desk";
import {
  edit,
  manual,
  moves,
  pairEdit,
  permitted,
  ready,
  same,
  sideOf,
  until,
} from "./play";
import type { Approval } from "./turn";

// Loading and starting several decks together. Everything that can be known
// beforehand is checked before a deck is touched.

export const deckAt = (desk: Desk, i: Side) =>
  desk.read().s.view.board.decks[i];
export const names = (sides: Side[]) =>
  (sides.length === 1 ? "deck " : "decks ") +
  sides.map((i) => i + 1).join(", ");

/** After a failure, say what the DJ finds. */
export const onDecks = (desk: Desk, sides: Side[]) =>
  sides
    .map((side) => {
      const d = deckAt(desk, side);
      const song = desk.dir.read().track(d.id);
      const state = !d.length ? "not loaded" : d.playing ? "playing" : "paused";
      return `Deck ${side + 1}: ${holds(d) ? `${song ? nameOf(song) : "Unavailable"}, ${state}` : "empty"}.`;
    })
    .join(" ");

function currentDrop(desk: Desk, side: Side, deck: Deck) {
  const song = desk.read().songs[side];
  if (song?.id === deck.id && song.primary_drop != null)
    return song.primary_drop;
  if (deck.marks.drop > 0) return deck.marks.drop;
}

async function dropCheck(desk: Desk, sides: Side[]) {
  const originals = sides.map((i) => ready(desk, i));
  const targets = await Promise.all(
    originals.map(async (d, n) => {
      const side = sides[n];
      const loaded = currentDrop(desk, side, d);
      if (loaded != null) return loaded;
      const file = await analysis(
        desk,
        desk.dir.describe(desk.dir.read().track(d.id)!).id,
      );
      requireThat(
        file.deck.id === d.id &&
          file.deck.length === d.length &&
          file.deck.marks.bpm === d.marks.bpm &&
          file.deck.marks.grid === d.marks.grid,
        "The loaded grid on deck " +
          (side + 1) +
          " differs from the saved grid.",
      );
      return beforeDrop(file, 0);
    }),
  );
  function sample(n: number) {
    const side = sides[n],
      deck = side + 1;
    const d = ready(desk, side);
    const primary = currentDrop(desk, side, d);
    requireThat(
      same(originals[n], d) &&
        originals[n].marks.bpm === d.marks.bpm &&
        originals[n].marks.grid === d.marks.grid &&
        originals[n].marks.drop === d.marks.drop &&
        (primary == null || primary === targets[n]),
      "The track or grid on deck " + deck + " changed.",
    );
    requireThat(
      !d.no_tempo &&
        d.has_grid !== false &&
        targets[n] > 0 &&
        targets[n] < d.length,
      "Check the grid and primary drop on deck " + deck + ".",
    );
    requireThat(
      !(d.loop_out > d.loop_in),
      "Exit the loop on deck " + deck + " first.",
    );
    return {
      deck,
      position: d.pos,
      playing: d.playing,
      drop: targets[n],
      sourceBpm: d.marks.bpm,
      tempo: bpm(desk.read().s.view.board, side),
    };
  }
  return { originals, targets, sample };
}

type Ready = { side: Side; deck: Deck };

/** A late track starts when the others reach its first moment. The engine
 * places it by the shared drop, so a slow poll costs music, never timing. */
async function joinLate(
  desk: Desk,
  lead: Ready & { drop: number },
  late: Ready & { drop: number; beats: number },
  beat: number,
) {
  const { side, deck, drop } = late;
  const tempo = (i: Side) => bpm(desk.read().s.view.board, i);
  const rate = (t: Ready) => tempo(t.side) / t.deck.marks.bpm;
  // A synced deck lands on its leader's nearest beat, which may be earlier.
  const room = deck.sync ? (0.55 * 60 * hz) / deck.marks.bpm : 0;
  desk.progress?.(
    `Deck ${side + 1} joins in ${Math.ceil((late.beats * beat) / 1000)} s`,
  );
  await until(
    desk,
    () => {
      const now = ready(desk, lead.side);
      ready(desk, side, deck);
      requireThat(
        same(now, lead.deck) && now.playing && now.pos < lead.drop,
        "Deck " + (lead.side + 1) + " stopped or moved.",
      );
      return drop - ((lead.drop - now.pos) / rate(lead)) * rate(late) >= room;
    },
    late.beats * beat + 5000,
  );
  const from = ready(desk, lead.side);
  const to = ready(desk, side, deck);
  await moves(desk, [
    {
      ...edit(side, to),
      op: "align_point",
      value: drop,
      expected_playing: false,
      expected_mix: [from.fader, from.low, to.fader, to.low],
      align: { leader: lead.side, id: from.id, rev: from.rev, at: lead.drop },
    },
  ]);
  await until(desk, () => deckAt(desk, side).playing);
}

/** Position the decks, start those with the full lead-in on one frame, then
 * bring in the rest. `decks` are paused and unchanged since the review. */
async function startGroup(desk: Desk, decks: Ready[], plan: GroupStart) {
  const rows = decks.map((d, n) => ({
    ...plan.rows[n],
    ...d,
    beats: plan.rows[n].lateBeats,
  }));
  // The plan counts in beats of the first deck, which can be a late one.
  const beat = 60000 / bpm(desk.read().s.view.board, rows[0].side);
  await position(desk, rows);
  const first = rows.filter((r) => !r.beats);
  const pairs = first.map(({ side, deck }) => {
    manual(side, "play");
    return pairEdit(side, ready(desk, side, deck));
  });
  desk.account.valid();
  await send("play_all", { decks: pairs });
  await until(desk, () =>
    first.every(({ side, deck }) => {
      const d = deckAt(desk, side);
      requireThat(same(deck, d), stale);
      return d.playing;
    }),
  );
  const late = rows.filter((r) => r.beats).sort((a, b) => a.beats - b.beats);
  if (late.length) desk.record("Started " + names(first.map((r) => r.side)));
  for (const r of late) {
    try {
      await joinLate(desk, first[0], r, beat);
    } catch (e) {
      if (desk.signal.aborted) throw e;
      const why =
        e instanceof Guidance ? e.message : "the desk refused the start.";
      throw new Guidance(
        `Deck ${r.side + 1} did not join: ${why} The other decks are still playing.`,
      );
    }
  }
}
async function position(desk: Desk, rows: (Ready & { position: number })[]) {
  const there = (r: (typeof rows)[number]) =>
    Math.abs(ready(desk, r.side, r.deck).pos - r.position) <= 1;
  const seek = rows.filter((r) => !there(r));
  if (seek.length)
    await moves(
      desk,
      seek.map((r) => ({
        ...edit(r.side, r.deck),
        op: "seek",
        value: r.position,
        expected_playing: false,
      })),
    );
  await until(desk, () => rows.every(there));
}

const lateNote = (plan: GroupStart) =>
  plan.rows
    .filter((r) => r.lateBeats)
    .map((r) => `deck ${r.deck} joined ${r.lateBeats} beats later`)
    .join(", ");
function groupResult(plan: GroupStart) {
  const late = lateNote(plan);
  return {
    leadInBeats: plan.leadBeats,
    ...(late && {
      late: late + ", because its intro is shorter. All drops land together.",
    }),
    ...(plan.shortened && {
      shortened:
        "No track has the full lead-in, so the start is closer to the drop.",
    }),
  };
}

// ---- Loading ----

type File = Awaited<ReturnType<typeof analysis>>;
export type Slot = {
  side: Side;
  track: Song;
  file: File;
  /** What the deck held when the DJ agreed. */
  before: Deck;
  old?: Song;
};
export const holds = (d: Deck) => d.id !== blank;

function chooseSides(desk: Desk, a: Args, needed: number, replace: boolean) {
  const { s, shown } = desk.read();
  const board = s.view.board.decks;
  if (a.decks) return items(a.decks, 4).map(sideOf);
  const usable = shown.filter((i) => permitted(desk.read(), i));
  const free = usable.filter((i) => !holds(board[i]));
  const paused = usable.filter((i) => holds(board[i]) && !board[i].playing);
  return [...free, ...(replace ? paused : [])]
    .slice(0, needed)
    .sort((x, y) => x - y);
}

/** Refuse here, while every deck is still as the DJ left it. */
function checkSides(desk: Desk, sides: Side[], needed: number, a: Args) {
  const { s } = desk.read();
  const board = s.view.board.decks;
  requireThat(
    sides.length === needed && new Set(sides).size === needed,
    `Not enough free decks for ${needed} tracks. If the DJ wants the loaded tracks replaced, add replace:true. Nothing was changed.`,
  );
  for (const i of sides)
    requireThat(
      permitted(desk.read(), i),
      `Deck ${i + 1} is not yours to load, or Auto Mix is on. Nothing was changed.`,
    );
  const full = sides.filter((i) => holds(board[i]));
  requireThat(
    !full.length || a.replace === true,
    `There is a track on ${names(full)}. If the DJ wants it replaced, add replace:true. Nothing was changed.`,
  );
  const live = full.filter((i) => board[i].playing);
  requireThat(
    !live.length || a.replacePlaying === true,
    `${names(live)} still playing. Ask the DJ before replacing, then add replacePlaying:true. Nothing was changed.`,
  );
}

const dropOf = (file: File) => beforeDrop(file, 0);
function planDrops(slots: Slot[], phrases: number, together: boolean) {
  const bad = slots.filter(({ file }) => {
    try {
      return dropOf(file) <= 0;
    } catch {
      return true;
    }
  });
  requireThat(
    !bad.length,
    bad.map((s) => nameOf(s.track)).join(", ") +
      " has no drop or beatgrid to line up. Set the drop first or choose another track. Nothing was changed.",
  );
  return groupStart(
    slots.map(({ side, file }) => ({
      deck: side + 1,
      drop: dropOf(file),
      tempo: file.deck.marks.bpm,
      sourceBpm: file.deck.marks.bpm,
    })),
    phrases,
    together,
  );
}

async function prepareLoad(desk: Desk, a: Args) {
  only(a, "tracks decks phrasesBeforeDrop playTogether replace replacePlaying");
  for (const flag of [a.playTogether, a.replace, a.replacePlaying])
    requireThat(flag == null || typeof flag === "boolean");
  const refs = items(a.tracks, 4),
    tracks = desk.dir.selection(refs);
  const missing = tracks.filter((t) => !playable(t));
  requireThat(
    !missing.length,
    missing.map(nameOf).join(", ") +
      " can’t be played from this computer. Choose other copies. Nothing was changed.",
  );
  const play = a.playTogether === true;
  const sides = chooseSides(desk, a, tracks.length, a.replace === true);
  checkSides(desk, sides, tracks.length, a);
  const files = await Promise.all(refs.map((ref) => analysis(desk, ref)));
  const { s, songs } = desk.read();
  const slots: Slot[] = sides.map((side, n) => ({
    side,
    track: tracks[n],
    file: files[n],
    before: s.view.board.decks[side],
    old: songs[side],
  }));
  const phrases =
    a.phrasesBeforeDrop == null ? undefined : count(a.phrasesBeforeDrop, 0, 8);
  const plan = phrases == null ? undefined : planDrops(slots, phrases, !play);
  for (const { side, before } of slots) {
    if (play) manual(side, "play");
    if (plan) manual(side, "seek");
    if (before.playing) manual(side, "pause");
  }
  return { slots, refs, phrases, plan, play };
}

function loadPrompt(
  slots: Slot[],
  plan: GroupStart | undefined,
  play: boolean,
) {
  const live = play || slots.some((x) => x.before.playing);
  return {
    kind: (live ? "live" : "change") as "live" | "change",
    title: play ? "Load and start together" : "Load paused",
    lines: slots.map(({ side, track, before, old }, n) => {
      const row = plan?.rows[n];
      const parts = [`Deck ${side + 1}`, nameOf(track)];
      if (row) parts.push(seconds(row.position) + "s");
      if (row?.lateBeats) parts.push(`joins ${row.lateBeats} beats later`);
      if (holds(before))
        parts.push(
          (before.playing ? "stops " : "replaces ") +
            (old ? nameOf(old) : "the loaded track"),
        );
      return parts.join(" · ");
    }),
  };
}

async function clearDecks(desk: Desk, slots: Slot[], revision?: number) {
  const full = slots.filter((x) => holds(x.before));
  if (!full.length) return;
  // One batch. The desk checks all of it before it moves anything.
  const batch = (op: string, rows: Slot[], playing: boolean) =>
    rows.map(({ side, before }) => ({
      ...edit(side, before),
      op,
      value: 0,
      expected_playing: playing,
    }));
  const playing = full.filter((x) => x.before.playing);
  await moves(
    desk,
    [...batch("pause", playing, true), ...batch("unload", full, false)],
    revision,
  );
  await until(desk, () =>
    full.every(({ side }) => firstFreeDeck(desk.read().s, [side]) === side),
  );
}

type Wanted = { side: Side; id: string; track: string; rev: number };
const busy = ({ s }: State, side: Side) =>
  !!(s.checking?.[side] || s.copying?.[side]);

/** Wait for tracks to arrive. An empty deck nobody is working on for a few
 * seconds has failed, and a busy one may take its time. */
async function arrive(desk: Desk, wanted: Wanted[]) {
  let active = performance.now();
  await until(
    desk,
    () => {
      const state = desk.read();
      const waiting = wanted.filter(({ side, id, rev }) => {
        const d = deckAt(desk, side);
        if (d.rev === rev || !d.length) return true;
        requireThat(d.id === id && !d.playing, stale);
        return !permitted(desk.read(), side);
      });
      const working = waiting.some(
        ({ side }) => busy(state, side) || holds(deckAt(desk, side)),
      );
      if (working || !waiting.length) active = performance.now();
      const failed = waiting.filter(({ side }) => loadError(state.s, side));
      const lost = failed.length ? failed : waiting;
      requireThat(
        !failed.length && performance.now() - active < 3000,
        lost.map((x) => x.track).join(", ") + " did not load.",
      );
      return !waiting.length;
    },
    20000,
  );
}

/** `sent` tells the caller which loads were asked for, also after a failure. */
async function loadAll(desk: Desk, slots: Slot[], sent: Wanted[]) {
  const wanted = slots.map(({ side, track, file }) => ({
    side,
    id: file.deck.id,
    track: nameOf(track),
    rev: deckAt(desk, side).rev,
  }));
  for (const [n, { side, track }] of slots.entries()) {
    desk.account.valid();
    requireThat(
      desk.read().put(side, track, "stage"),
      `${nameOf(track)} would not load on deck ${side + 1}.`,
    );
    sent.push(wanted[n]);
  }
  await arrive(desk, wanted);
  return slots.map(({ side, file }) => {
    const deck = ready(desk, side);
    requireThat(
      !deck.playing &&
        deck.id === file.deck.id &&
        deck.length === file.deck.length,
      stale,
    );
    return { side, deck };
  });
}

/** Give the DJ back what was there. Paused, because the moment has passed. */
async function restoreDeck(desk: Desk, { side, before, old }: Slot) {
  const now = deckAt(desk, side);
  if (holds(now) && !now.playing)
    await moves(desk, [
      { ...edit(side, now), op: "unload", value: 0, expected_playing: false },
    ]);
  await until(desk, () => firstFreeDeck(desk.read().s, [side]) === side);
  requireThat(old, stale);
  const { rev } = deckAt(desk, side);
  requireThat(desk.read().put(side, old, "stage"), stale);
  await arrive(desk, [{ side, id: before.id, track: nameOf(old), rev }]);
  const d = deckAt(desk, side);
  const value = Math.min(before.pos, d.length - 1);
  await moves(desk, [
    { ...edit(side, d), op: "seek", value, expected_playing: false },
  ]);
}
async function putBack(desk: Desk, slots: Slot[]) {
  const gone = slots.filter(
    ({ side, before }) => holds(before) && !same(deckAt(desk, side), before),
  );
  const done = await Promise.allSettled(
    gone.map((slot) => restoreDeck(desk, slot)),
  );
  if (desk.signal.aborted) desk.account.valid();
  const which = (status: string) =>
    gone.filter((_, n) => done[n].status === status).map((x) => x.side);
  const back = which("fulfilled"),
    lost = which("rejected");
  return [
    back.length && `The previous tracks are back on ${names(back)}, paused.`,
    lost.length &&
      `Could not put the previous track back on ${names(lost)}. Tell the DJ.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** Wait for the screen without asking the account, so it also works after Stop. */
async function shows(done: () => boolean, ms: number) {
  const end = performance.now() + ms;
  while (!done() && performance.now() < end)
    await new Promise((resolve) => setTimeout(resolve, 30));
}
/** Stop ends the request, not the DJ's decks. An eject that was already on its
 * way shows a little later. */
async function giveBack(desk: Desk, slots: Slot[]) {
  const full = slots.filter((x) => holds(x.before));
  const free = (side: Side) => firstFreeDeck(desk.read().s, [side]) === side;
  const taken = (side: Side) =>
    holds(deckAt(desk, side)) || busy(desk.read(), side);
  await shows(
    () =>
      full.every(
        ({ side, before }) =>
          free(side) || (taken(side) && !same(deckAt(desk, side), before)),
      ),
    1000,
  );
  const lost = full.filter(
    ({ side, old }) =>
      !taken(side) &&
      !(old && free(side) && desk.read().put(side, old, "stage")),
  );
  const ejected = lost.map(
    ({ side, old }) =>
      `Ejected ${old ? nameOf(old) : "the track"} from deck ${side + 1}`,
  );
  ejected.forEach(desk.record);
  requireThat(!lost.length, `The start was stopped. ${ejected.join(". ")}.`);
}
/** After one load failed the others may still be on their way. */
async function settle(desk: Desk, sent: Wanted[]) {
  let active = performance.now();
  await shows(() => {
    const state = desk.read();
    const open = sent.filter(({ side, rev }) => {
      const d = deckAt(desk, side);
      return (d.rev === rev || !d.length) && !loadError(state.s, side);
    });
    if (open.some(({ side }) => busy(state, side))) active = performance.now();
    return !open.length || performance.now() - active > 500;
  }, 5000);
}
/** Decks that were empty, and what a failed load left there. */
function leftOver(desk: Desk, slots: Slot[], sent: Wanted[]) {
  const news = slots.filter(
    ({ side, before }) => !holds(before) && !same(deckAt(desk, side), before),
  );
  const late = sent.filter(
    ({ side }) => !holds(deckAt(desk, side)) && busy(desk.read(), side),
  );
  return [
    news.length &&
      onDecks(
        desk,
        news.map((x) => x.side),
      ),
    ...late.map((x) => `${x.track} may still arrive on deck ${x.side + 1}.`),
  ];
}

/** Load every track or say what became of the decks. After a failure they have
 * their previous tracks again. */
export async function fill(
  desk: Desk,
  slots: Slot[],
  revision?: number,
): Promise<Ready[]> {
  desk.account.valid();
  const sent: Wanted[] = [];
  try {
    await clearDecks(desk, slots, revision);
    return await loadAll(desk, slots, sent);
  } catch (e) {
    if (desk.signal.aborted) {
      await giveBack(desk, slots);
      throw e;
    }
    await settle(desk, sent);
    const why =
      e instanceof Guidance ? e.message : "The desk refused the load.";
    const back = await putBack(desk, slots);
    const state = [back, ...leftOver(desk, slots, sent)].filter(Boolean);
    throw new Guidance(`${why} ${state.join(" ") || "No track was replaced."}`);
  }
}

export async function load(desk: Desk, a: Args, approve: Approval) {
  const { slots, refs, phrases, plan, play } = await prepareLoad(desk, a);
  const sides = slots.map((x) => x.side);
  await approve(loadPrompt(slots, plan, play));
  requireThat(
    slots.every(
      (x, n) =>
        permitted(desk.read(), x.side) &&
        same(x.before, deckAt(desk, x.side)) &&
        x.before.playing === deckAt(desk, x.side).playing &&
        desk.dir.track(refs[n]).path === x.track.path,
    ),
    stale,
  );
  const loaded = await fill(desk, slots);
  if (!play && !plan)
    return {
      receipt: "Loaded paused on " + names(sides),
      result: { completed: "Loaded paused on " + names(sides) },
    };
  // Sync can change the speed of a fresh deck, so time it as it is now.
  const start =
    phrases == null
      ? undefined
      : groupStart(
          loaded.map(({ side, deck }, n) => ({
            deck: side + 1,
            drop: dropOf(slots[n].file),
            tempo: bpm(desk.read().s.view.board, side),
            sourceBpm: deck.marks.bpm,
          })),
          phrases,
          !play,
        );
  if (!play) {
    await position(
      desk,
      loaded.map((d, n) => ({ ...d, position: start!.rows[n].position })),
    );
    const text = "Loaded and cued on " + names(sides);
    return {
      receipt: text,
      result: { completed: text, ...groupResult(start!) },
    };
  }
  desk.record("Loaded paused on " + names(sides));
  await startGroup(
    desk,
    loaded,
    start ?? {
      leadBeats: 0,
      shortened: false,
      rows: loaded.map(({ side, deck }) => ({
        deck: side + 1,
        position: deck.pos,
        drop: 0,
        lateBeats: 0,
      })),
    },
  );
  const text = "Started together on " + names(sides);
  return {
    receipt: text,
    result: {
      completed: text,
      ...(start && {
        ...groupResult(start),
        timing: compareDrops(
          loaded.map(({ side, deck }, n) => ({
            deck: side + 1,
            position: deckAt(desk, side).pos,
            playing: deckAt(desk, side).playing,
            drop: start.rows[n].drop,
            sourceBpm: deck.marks.bpm,
            tempo: bpm(desk.read().s.view.board, side),
          })),
        ),
      }),
    },
  };
}

// ---- Drops on loaded decks ----

export async function drops(desk: Desk, a: Args, approve: Approval) {
  only(a, "action decks phrasesBeforeDrop");
  const action = oneOf(a.action, ["compare", "cue", "start"]);
  const sides = items(a.decks, 8).map(sideOf);
  requireThat(new Set(sides).size === sides.length, "Choose each deck once.");
  const { originals, sample } = await dropCheck(desk, sides);
  const rows = sides.map((_, n) => sample(n));
  if (action === "compare") {
    requireThat(a.phrasesBeforeDrop == null);
    return {
      result: {
        timing: compareDrops(rows),
        reference: rows[0].deck,
        note: "Signed times at current tempos. Paused decks assume a simultaneous start. Negative times have passed.",
      },
    };
  }
  const start = action === "start";
  const plan = groupStart(rows, count(a.phrasesBeforeDrop ?? 1, 0, 8), !start);
  for (const [n, i] of sides.entries()) {
    if (rows[n].playing) manual(i, "pause");
    manual(i, "seek");
    if (start) manual(i, "play");
  }
  await approve({
    kind: "live",
    title:
      (start ? "Line up drops and start " : "Cue drops and pause ") +
      names(sides),
    lines: plan.rows.map(
      (r, n) =>
        `Deck ${r.deck} · ${nameOf(desk.dir.read().track(originals[n].id)!)} · ` +
        `${seconds(r.position)}s → drop ${seconds(r.drop)}s` +
        (r.lateBeats ? ` · joins ${r.lateBeats} beats later` : ""),
    ),
  });
  function checked(n: number) {
    const t = sample(n);
    requireThat(
      Math.abs(t.tempo - rows[n].tempo) < 0.001,
      "The tempo on deck " + t.deck + " changed. Check the alignment.",
    );
    return t;
  }
  const rolling = sides.filter((_, n) => {
    const t = checked(n);
    requireThat(
      t.playing === rows[n].playing &&
        (t.playing || t.position === rows[n].position),
      "Playback on deck " + t.deck + " changed.",
    );
    return t.playing;
  });
  if (rolling.length) {
    await moves(
      desk,
      rolling.map((side) => ({
        ...edit(side, originals[sides.indexOf(side)]),
        op: "pause",
        value: 0,
        expected_playing: true,
      })),
    );
    await until(desk, () => sides.every((_, n) => !checked(n).playing));
    desk.record("Paused " + names(rolling));
  }
  const decks = sides.map((side) => ({ side, deck: ready(desk, side) }));
  const cued = "Lined up drops on " + names(sides);
  if (start) await startGroup(desk, decks, plan);
  else
    await position(
      desk,
      decks.map((d, n) => ({ ...d, position: plan.rows[n].position })),
    );
  const completed = start
    ? "Started " + names(sides) + (sides.length > 1 ? " together" : "")
    : cued;
  return {
    receipt: completed,
    result: {
      completed,
      ...groupResult(plan),
      timing: compareDrops(sides.map((_, n) => checked(n))),
      cues: plan.rows.map((r) => seconds(r.position)),
    },
  };
}
