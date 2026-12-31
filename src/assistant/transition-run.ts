import type { Deck, Side } from "../api";
import { analysis } from "./markers";
import type { AnalysisFile } from "./audio";
import { deckAt, fill, holds, names, onDecks, type Slot } from "./deck-set";
import { master, stale, type Desk, type State } from "./desk";
import { Guidance, only, requireThat, word, type Args } from "./input";
import { nameOf, playable } from "./library";
import { channel, deckSong, music } from "./live-transport";
import { allowMove, solo, type MixClock } from "./mix-clock";
import { edit, moves, same, until } from "./play";
import {
  adjustments,
  asAsked,
  asDrawn,
  barAt,
  barLabel,
  describe,
  edited,
  progress,
  readShape,
  resolve,
  type Part,
  type Shape,
  type Source,
  type Transition,
} from "./transition";
import {
  findPlan,
  removePlan,
  savedPlans,
  savePlan,
  type Saved,
} from "./transition-store";
import type { Approval, Consent, Output } from "./turn";

// A plan is made in bars and turned into frames against the decks as they are.
// The audio clock performs it. Nothing here decides a musical moment.

/** Seconds a running mix must leave before the first event. */
const lead = 4;
const loading = 6;

export type Planned = { shape: Shape; plan: Transition };
type Files = Map<Side, AnalysisFile>;
export type Request = {
  shape: Shape;
  replace: boolean;
  /** Given just now, so it takes the place of the plan that waits. */
  fresh?: boolean;
  /** The decks when the DJ said yes. Until then their levels may move. */
  agreed?: Deck[];
};
export type Staged = Planned & {
  files: Files;
  before: Deck[];
  consent: Consent;
  fresh?: boolean;
  agreed?: Deck[];
};

const sideOf = (p: Part) => (p.deck - 1) as Side;
function songOf(desk: Desk, p: Part) {
  const song = desk.dir.read().track(p.track);
  requireThat(
    song,
    `The track for deck ${p.deck} is no longer in the library. Make the plan again.`,
  );
  return song;
}
const titleOf = (desk: Desk, id: string) => {
  const song = desk.dir.read().track(id);
  return song ? nameOf(song) : "Unavailable";
};
function onDeck(desk: Desk, p: Part) {
  const d = deckAt(desk, sideOf(p));
  return d.length > 0 && desk.dir.read().track(d.id)?.id === p.track;
}

// ---- What the planner reads ----

function fromFile(desk: Desk, p: Part, { deck, song }: AnalysisFile): Source {
  // The channel and its tempo lock outlast a load.
  const { trim, tempo_lock } = deckAt(desk, sideOf(p));
  return {
    speed: 1,
    drop: song.primary_drop ?? undefined,
    phrases: song.phrases,
    deck: {
      ...deck,
      trim,
      tempo_lock,
      pitch: 0,
      sync: false,
      playing: false,
      loop_in: 0,
      loop_out: 0,
    },
  };
}
const current = (desk: Desk, side: Side): Source => ({
  ...music(desk.read(), side),
  phrases: deckSong(desk, side).phrases,
});
type Look = {
  files: Files;
  /** The files are on their decks now. */
  loaded?: boolean;
  /** Where the decks were cued. */
  cued?: Transition;
};
function sourceOf(desk: Desk, part: Part, { files, loaded }: Look): Source {
  const side = sideOf(part),
    file = files.get(side);
  if (file && !loaded) return fromFile(desk, part, file);
  requireThat(onDeck(desk, part), stale);
  const source = current(desk, side);
  const { deck } = source;
  // A cued deck is taken off Tempo Sync and starts from its own tempo.
  return deck.sync && !deck.playing
    ? { ...source, speed: 1, deck: { ...deck, sync: false } }
    : source;
}
const fit = (desk: Desk, shape: Shape, margin: number, look: Look) =>
  resolve(
    shape,
    (side) =>
      sourceOf(
        desk,
        shape.decks.find((p) => sideOf(p) === side)!,
        look,
      ),
    margin,
    look.cued,
  );
/** Seconds before the first event, with time for the loads. */
const spare = (files: Files) => lead + (files.size ? loading : 0);
/** The analysis of every track that is not on its deck yet. */
async function readFiles(desk: Desk, shape: Shape): Promise<Files> {
  const missing = shape.decks.filter((p) => {
    const song = songOf(desk, p);
    requireThat(
      playable(song),
      nameOf(song) +
        " can’t be played from this computer. Choose another copy.",
    );
    return !onDeck(desk, p);
  });
  return new Map(
    await Promise.all(
      missing.map(async (p): Promise<[Side, AnalysisFile]> => {
        const { id } = desk.dir.describe(songOf(desk, p));
        return [sideOf(p), await analysis(desk, id)];
      }),
    ),
  );
}
async function draw(desk: Desk, shape: Shape) {
  const files = await readFiles(desk, shape);
  const plan = fit(desk, shape, spare(files), { files });
  return { shape: asDrawn(shape, plan), plan };
}

// ---- What stands in the way ----

/** Decks of the plan that hold something else. */
export const occupied = (desk: Desk, shape: Shape) =>
  shape.decks.filter((p) => holds(deckAt(desk, sideOf(p))) && !onDeck(desk, p));
const outside = (desk: Desk, shape: Shape) =>
  desk
    .read()
    .s.view.board.decks.flatMap((d, i) =>
      d.playing && !shape.decks.some((p) => p.deck === i + 1)
        ? [i as Side]
        : [],
    );
const audible = (state: State, sides: Side[]) =>
  sides.filter((i) => master(state, i));

function checkTracks(desk: Desk, shape: Shape, replace: boolean) {
  const full = occupied(desk, shape).map(sideOf);
  const live = full.filter((i) => deckAt(desk, i).playing);
  requireThat(
    !live.length,
    `There is another track playing on ${names(live)}. A plan never replaces it. Pause it first, or plan with other decks.`,
  );
  requireThat(
    !full.length || replace,
    `There is another track on ${names(full)}. If the DJ wants it replaced, add replace:true. Nothing was changed.`,
  );
}
function checkDesk(desk: Desk, { shape, plan }: Planned) {
  const state = desk.read();
  const { decks } = state.s.view.board;
  const others = outside(desk, shape);
  const heard = audible(state, others);
  requireThat(
    !plan.draft.launch.length || !heard.length,
    `Music is playing on ${names(heard)}. Add it to the plan so the others join on its beat, or pause it first.`,
  );
  const cued = plan.setup.map((s) => s.deck.side);
  const tied = decks.findIndex(
    (d, i) => d.playing && d.sync && d.leader !== i && cued.includes(d.leader),
  );
  requireThat(
    tied < 0,
    `Deck ${tied + 1} is playing at the tempo of a deck in this plan. Turn off its Tempo Sync first.`,
  );
  for (const p of shape.decks) channel(state, sideOf(p));
  for (const side of plan.unsync) allowMove(state, side, "sync");
  for (const s of plan.setup) {
    const { side } = s.deck;
    const now = { speed: 1, deck: decks[side] };
    for (const { op } of adjustments(s, now)) allowMove(state, side, op);
    allowMove(state, side, "play");
  }
  for (const m of plan.draft.steps) allowMove(state, m.deck.side, m.control);
}
const changed = (deck: number) =>
  `Deck ${deck} changed before the start. You have control.`;
const heardOn = [
  "fader",
  "low",
  "mid",
  "high",
  "trim",
  "pitch",
  "loop_in",
  "loop_out",
] as const;
/** After each wait, what the DJ agreed to must still hold. Gives the plan for
 * the decks as they are now. */
function recheck(
  desk: Desk,
  { shape, before, agreed }: Pick<Staged, "shape" | "before" | "agreed">,
  margin: number,
  look: Look,
) {
  for (const p of shape.decks) {
    const old = before[sideOf(p)],
      now = deckAt(desk, sideOf(p));
    requireThat(
      same(old, now) &&
        old.starts === now.starts &&
        old.playing === now.playing &&
        (!old.playing ||
          !agreed ||
          heardOn.every((key) => agreed[sideOf(p)][key] === now[key])),
      changed(p.deck),
    );
  }
  const plan = fit(desk, shape, margin, look);
  checkDesk(desk, { shape, plan });
  return plan;
}

// ---- Words ----

const barCount = ({ startsAtBar, endsAtBar }: Transition) =>
  Math.round(endsAtBar - startsAtBar);
const quoted = ({ name }: Shape) => (name ? ` “${name}”` : "");
export const summary = ({ shape, plan }: Planned) =>
  `Transition ready${quoted(shape)} · ${shape.decks.length} ${shape.decks.length === 1 ? "deck" : "decks"} · ${barCount(plan)} bars`;

function forModel(desk: Desk, { shape, plan }: Planned) {
  const { decks, ...rest } = describe(plan);
  return {
    ...(shape.name && { name: shape.name }),
    ...rest,
    decks: decks.map((d) => ({
      ...d,
      track: titleOf(
        desk,
        shape.decks.find((p) => p.deck === d.deck)?.track ?? "",
      ),
      // For the drawing only.
      points: undefined,
    })),
  };
}
/** What `start` will ask for. The plan itself is fine. */
function beforeStart(desk: Desk, shape: Shape) {
  const others = outside(desk, shape);
  return [
    ...occupied(desk, shape).map((p) =>
      deckAt(desk, sideOf(p)).playing
        ? `Deck ${p.deck} is playing another track. It has to be paused first.`
        : `Deck ${p.deck} has another track paused. Replacing it needs replace:true.`,
    ),
    ...(others.length
      ? [`Not in the plan, but playing: ${names(others)}.`]
      : []),
  ];
}
function consentFor(desk: Desk, { shape, plan }: Planned): Consent {
  const swapped = occupied(desk, shape);
  const others = outside(desk, shape);
  return {
    kind: "live",
    title: `Start the transition${quoted(shape)}`,
    lines: [
      ...shape.decks.map((p, n) => {
        const { enter } = plan.lanes[n];
        const old = deckAt(desk, sideOf(p)).id;
        return [
          "Deck " + p.deck,
          titleOf(desk, p.track),
          enter == null ? "keeps playing" : `starts at bar ${barLabel(enter)}`,
          ...(swapped.includes(p) ? ["replaces " + titleOf(desk, old)] : []),
        ].join(" · ");
      }),
      `${barCount(plan)} bars at ${Math.round(plan.bpm * 10) / 10} BPM`,
      ...(others.length ? [`Playing outside the plan: ${names(others)}`] : []),
    ],
  };
}

// ---- Performing ----

const slotsFor = (desk: Desk, { shape, files, before }: Staged): Slot[] =>
  shape.decks.flatMap((p) => {
    const side = sideOf(p),
      file = files.get(side);
    return file
      ? [
          {
            side,
            file,
            track: songOf(desk, p),
            before: before[side],
            old: desk.read().songs[side],
          },
        ]
      : [];
  });

/** Tempo, levels and position of the paused decks, in one request. Returns the
 * decks that no longer follow another tempo, also those already playing. */
async function cue(desk: Desk, clock: MixClock, plan: Transition) {
  const open = (s: Transition["setup"][number]) =>
    adjustments(s, current(desk, s.deck.side));
  const state = desk.read();
  const action = (side: Side, change: { op: string; value: number }) => {
    allowMove(state, side, change.op);
    const deck = deckAt(desk, side);
    return { ...edit(side, deck), ...change, expected_playing: deck.playing };
  };
  const actions = [
    ...plan.unsync.map((side) => action(side, { op: "sync", value: 0 })),
    ...plan.setup.flatMap((s) =>
      open(s).map((change) => action(s.deck.side, change)),
    ),
  ];
  if (actions.length) {
    await moves(desk, actions, clock.revision);
    await until(
      desk,
      () =>
        plan.setup.every((s) => !open(s).length) &&
        plan.unsync.every((side) => !deckAt(desk, side).sync),
    );
  }
  return actions.filter((a) => a.op === "sync").map((a) => a.side);
}
/** The desk may still correct the grid of a deck that has not played. Its
 * phrases appear once that is settled, for the grid it keeps. */
const settled = (desk: Desk, shape: Shape) =>
  until(
    desk,
    () => {
      const { s, songs } = desk.read();
      return shape.decks.map(sideOf).every((side) => {
        const d = s.view.board.decks[side];
        return (
          d.playing ||
          d.starts > 0 ||
          (songs[side]?.id === d.id &&
            songs[side]?.phrases != null &&
            !s.room?.arriving?.[side])
        );
      });
    },
    20000,
  );
async function install(desk: Desk, clock: MixClock, staged: Staged) {
  const look = { files: staged.files, loaded: true };
  await settled(desk, staged.shape);
  const cued = recheck(desk, staged, 2, look);
  const freed = await cue(desk, clock, cued);
  // A new grid or moved cues have the deck checked again.
  await settled(desk, staged.shape);
  // The desk has moved on. Late decks may enter later, a launch stays put.
  const plan = recheck(desk, staged, 1, { ...look, cued });
  const moved = plan.setup.find((s) =>
    adjustments(s, current(desk, s.deck.side)).some(
      ({ op }) =>
        op !== "seek" || plan.draft.launch.some((d) => d.side === s.deck.side),
    ),
  );
  requireThat(!moved, changed((moved?.deck.side ?? 0) + 1));
  const levels = plan.setup.map(({ deck, fader, low, mid, high }) => ({
    side: deck.side,
    fader,
    low,
    mid,
    high,
  }));
  await clock.install(desk, plan.draft, clock.revision, levels);
  return { plan, freed };
}

/** The same plan, whatever it is called. A saved one is a copy. */
const alike = (a: Shape | undefined, b: Shape) =>
  JSON.stringify({ ...a, name: undefined }) ===
  JSON.stringify({ ...b, name: undefined });

export class Transitions {
  /** The plan the panel shows. */
  pending?: Planned;
  running?: Planned;
  saved: Saved[];
  /** Taken off the list on the panel, until the next request. */
  removed?: Saved;
  /** The last plan that was made or asked for, also when it was refused. */
  private last?: Shape;
  private member: string;
  constructor(member: string) {
    this.member = member;
    this.saved = savedPlans(member);
  }

  /** Something the panel can start, or give back. */
  get waiting() {
    return !!(this.pending || this.saved.length || this.removed);
  }

  // ---- The running plan ----

  private position(state: State) {
    const { side } = this.running!.plan.draft.reference;
    return state.s.view.board.decks[side].pos;
  }
  bar(state: State) {
    return this.running && barAt(this.running.plan, this.position(state));
  }
  status(state: State) {
    return this.running && progress(this.running.plan, this.position(state));
  }
  /** The moves were edited with `schedule`. A new set of moves is its own plan. */
  changed(clock: MixClock, action: unknown, state: State) {
    const { running } = this;
    if (!running) return;
    const { draft } = clock;
    this.running =
      draft && action !== "set"
        ? {
            ...running,
            plan: edited(
              running.plan,
              draft,
              (side) => state.s.view.board.decks[side],
            ),
          }
        : undefined;
  }
  /** One line for the model with every step. */
  view(state: State) {
    const { running, pending } = this;
    if (running)
      return {
        state: "running",
        now: this.status(state),
        name: running.shape.name,
      };
    return pending && { state: "ready", what: summary(pending) };
  }

  // ---- Planning ----

  private shape(a: Args, desk: Desk): Shape {
    const plan = { ...a };
    delete plan.action;
    delete plan.replace;
    return readShape(plan, (ref, side) => {
      if (ref != null) return desk.dir.track(ref).id;
      const song = desk.dir.read().track(deckAt(desk, side).id);
      requireThat(song, `Deck ${side + 1} is empty. Name a track for it.`);
      return song.id;
    });
  }
  private named(name: unknown) {
    const wanted = word(name, 60);
    const plan = findPlan(this.member, wanted);
    requireThat(
      plan,
      `There is no saved transition called “${wanted}”. Use list to see them.`,
    );
    return plan;
  }
  private wanted(a: Args, desk: Desk) {
    if (a.decks != null) return this.shape(a, desk);
    only(a, "action name replace");
    if (a.name != null) return this.named(a.name);
    requireThat(this.last, "There is no plan yet. Give decks and moves.");
    return this.last;
  }
  asked(a: Args, desk: Desk): Request {
    requireThat(a.replace == null || typeof a.replace === "boolean");
    return {
      shape: this.wanted(a, desk),
      replace: a.replace === true,
      fresh: a.decks != null,
    };
  }
  dismiss() {
    if (this.pending && alike(this.last, this.pending.shape))
      this.last = undefined;
    this.pending = undefined;
  }
  private async plan(a: Args, desk: Desk): Promise<Output> {
    const { shape, plan } = await draw(desk, this.shape(a, desk));
    this.pending = { shape, plan };
    this.last = shape;
    return { result: this.ready(desk, this.pending) };
  }
  private ready(desk: Desk, planned: Planned) {
    return {
      state: "ready, nothing was changed",
      ...forModel(desk, planned),
      beforeStart: beforeStart(desk, planned.shape),
    };
  }
  private async show(a: Args, desk: Desk): Promise<Output> {
    only(a, "action name");
    if (a.name != null) {
      const shape = this.named(a.name);
      try {
        return { result: this.ready(desk, await draw(desk, shape)) };
      } catch (e) {
        if (!(e instanceof Guidance)) throw e;
        return { result: { ...this.listed(desk, shape), problem: e.message } };
      }
    }
    const { running, pending } = this;
    if (running)
      return {
        result: {
          state: "running",
          now: this.status(desk.read()),
          ...forModel(desk, running),
        },
      };
    return {
      result: pending ? this.ready(desk, pending) : { state: "no plan" },
    };
  }
  private listed(desk: Desk, { name, decks, moves }: Shape) {
    return {
      name,
      decks: decks.map((p) => ({ ...p, track: titleOf(desk, p.track) })),
      moves: moves.length,
    };
  }

  // ---- Saved plans ----

  private async save(a: Args, desk: Desk, approve: Approval): Promise<Output> {
    only(a, "action name");
    const shape = this.last;
    requireThat(shape, "Make a plan first, then save it.");
    requireThat(a.name ?? shape.name, "Give the plan a name to save it.");
    const name = word(a.name ?? shape.name, 60);
    await approve({
      kind: "change",
      title: `Save the transition “${name}”`,
      lines: [
        ...shape.decks.map((p) => `Deck ${p.deck} · ${titleOf(desk, p.track)}`),
        ...(findPlan(this.member, name)
          ? ["Replaces the saved plan with this name"]
          : []),
      ],
    });
    this.keep({ ...shape, name });
    if (this.last === shape) this.last = { ...shape, name };
    if (this.pending?.shape === shape)
      this.pending = { ...this.pending, shape: { ...shape, name } };
    const text = `Saved the transition “${name}”`;
    return { receipt: text, result: { completed: text } };
  }
  keep(shape: Saved) {
    savePlan(this.member, shape);
    this.removed = undefined;
    this.saved = savedPlans(this.member);
  }
  remove(name: string) {
    this.removed = findPlan(this.member, name);
    removePlan(this.member, name);
    this.saved = savedPlans(this.member);
  }
  private async forget(a: Args, approve: Approval): Promise<Output> {
    only(a, "action name");
    const { name } = this.named(a.name);
    await approve({
      kind: "delete",
      title: `Remove the saved transition “${name}”?`,
      lines: ["The tracks and decks stay as they are."],
    });
    this.remove(name);
    this.removed = undefined;
    const text = `Removed the transition “${name}”`;
    return { receipt: text, result: { completed: text } };
  }
  async tool(a: Args, desk: Desk, approve: Approval): Promise<Output> {
    switch (a.action) {
      case "plan":
        return this.plan(a, desk);
      case "show":
        return this.show(a, desk);
      case "save":
        return this.save(a, desk, approve);
      case "remove":
        return this.forget(a, approve);
      case "list":
        only(a, "action");
        return {
          result: { plans: this.saved.map((p) => this.listed(desk, p)) },
        };
      default:
        throw new Guidance("Choose plan, start, show, save, list or remove.");
    }
  }

  // ---- Starting ----

  /** Everything that can be known before a deck is touched. */
  async stage(
    { shape, replace, fresh, agreed }: Request,
    desk: Desk,
  ): Promise<Staged> {
    solo(desk.read());
    const shown = alike(this.pending?.shape, shape);
    // A refused plan can be started or saved later, when something else plays.
    this.last = shown
      ? shape
      : asAsked(shape, (p) =>
          onDeck(desk, p) ? deckAt(desk, sideOf(p)) : undefined,
        );
    checkTracks(desk, shape, replace);
    const before = desk.read().s.view.board.decks;
    const files = await readFiles(desk, shape);
    const plan = recheck(desk, { shape, before, agreed }, spare(files), {
      files,
    });
    if (!shown) this.last = asDrawn(shape, plan);
    const consent = consentFor(desk, { shape, plan });
    return { shape, plan, files, before, fresh, agreed, consent };
  }
  /** The DJ agreed. Load, cue and hand the plan to the audio clock. */
  async perform(staged: Staged, desk: Desk, clock: MixClock): Promise<Output> {
    const { shape, files } = staged;
    const sides = shape.decks.map(sideOf);
    const revision = await clock.claim(desk);
    // The answer may have taken a while. Find out before a deck changes.
    recheck(desk, staged, spare(files), { files });
    const before = [...staged.before];
    if (files.size) {
      const slots = slotsFor(desk, staged);
      for (const { side, deck } of await fill(desk, slots, revision))
        before[side] = deck;
      desk.record("Loaded paused on " + names([...files.keys()]));
    }
    let freed: Side[];
    try {
      const done = await install(desk, clock, { ...staged, before });
      freed = done.freed;
      this.running = { shape, plan: done.plan };
      if (staged.fresh || alike(this.pending?.shape, shape))
        this.pending = undefined;
    } catch (e) {
      if (desk.signal.aborted) throw e;
      const why =
        e instanceof Guidance ? e.message : "The desk refused the plan.";
      throw new Guidance(`${why} ${onDecks(desk, sides)}`);
    }
    const text = `Started the transition${quoted(shape)} on ${names(sides)}`;
    return {
      receipt: text,
      result: {
        completed: text,
        ...forModel(desk, this.running),
        ...(freed.length && { tempoSyncTurnedOff: names(freed) }),
      },
    };
  }
}
