import type { Side, Song } from "../api";
import { deskSummary, master, stale, type Desk } from "./desk";
import { hz, requireThat } from "./input";
import { nameOf, Directory } from "./library";
import { transitions, type Taste } from "./sets";
import type { Changes } from "./events";
import {
  type Crate,
  SetLog,
  recording,
  upcoming,
  minimumSeconds,
} from "./live-queue";
import { offer, pickRequest, acceptPick, type PickAdvice } from "./supervise";
import {
  closing,
  checkHandoff,
  chooseMoment,
  crossfade,
  describeMoment,
  type MusicClock,
  type Moment,
} from "./mix-plan";
import { allowMove, solo, type MixClock } from "./mix-clock";
import {
  chooseDecks,
  deckSong,
  music,
  stageable,
  Transport,
  verify,
  watch,
  type Watched,
} from "./live-transport";
import type { Args } from "./input";
import type { Draft } from "./automation";

type Prepared = { track: Watched; timing: Moment; advice: PickAdvice };
export type Pair = ReturnType<typeof chooseDecks>;

export class LiveRun {
  crate: Crate;
  source?: Watched;
  target: Side;
  prepared?: Prepared;
  phase: "opening" | "playing" | "mixing" | "closing" | "complete" = "opening";
  decisions = 0;
  skipped = 0;
  completed = 0;
  thinking = false;
  busy = false;
  why = "";
  ended = "";
  private desk: Desk;
  private clock: MixClock;
  private transport: Transport;
  private taste: Taste;
  private changes: Changes;
  private revision = 0;
  private heardChanges = 0;
  private reconsidered = false;
  private offered = false;
  private advice?: PickAdvice;
  private expedite = false;
  private lastCenter = 0;
  private log: SetLog;
  constructor(
    desk: Desk,
    clock: MixClock,
    crate: Crate,
    pair: Pair,
    taste: Taste,
    changes: Changes,
    log: SetLog,
  ) {
    this.desk = desk;
    this.clock = clock;
    this.transport = new Transport(desk, clock);
    this.crate = crate;
    this.target = pair.target;
    this.taste = taste;
    this.changes = changes;
    this.log = log;
  }
  private get elapsed() {
    return this.log.elapsed;
  }
  private get remaining() {
    return this.crate.minutes * 60 - this.elapsed;
  }
  get used() {
    const ids = this.log.used;
    for (const row of [this.source, this.prepared?.track]) {
      const song = row && this.desk.dir.read().track(row.id);
      if (song) ids.add(recording(song));
    }
    return ids;
  }
  async open(pair: Pair) {
    let first: Watched;
    if (pair.first.playing) first = watch(this.desk.read(), pair.source);
    else {
      for (;;) {
        const pick = this.crate.queue.shift();
        requireThat(pick, "No tracks long enough for the opening mix.");
        const song = this.desk.dir.read().track(pick.id);
        requireThat(stageable(song), stale);
        const loaded = await this.transport.stage(pair.source, song);
        if (await this.tooShort(loaded)) continue;
        first = await this.transport.start(loaded);
        break;
      }
    }
    this.source = first;
    this.phase = "playing";
  }
  private async tooShort(loaded: Watched) {
    const { deck, speed } = music(this.desk.read(), loaded.side);
    if (deck.length / (speed * hz) >= minimumSeconds) return false;
    await this.transport.discard(loaded);
    this.skipped++;
    return true;
  }
  private pick() {
    return this.crate.queue[this.advice?.index ?? 0];
  }
  private async think(source: Watched, from: Song) {
    const token = this.revision;
    this.thinking = true;
    this.offered = true;
    try {
      const dir = new Directory(this.desk.dir.read);
      const position = verify(this.desk, source).pos;
      const choices = offer(dir, this.crate, from, position, this.taste);
      const changes = this.changes.since(this.heardChanges);
      this.heardChanges = this.changes.revision;
      const request = pickRequest(
        dir,
        this.crate,
        this.log,
        deskSummary({ ...this.desk, dir }),
        position,
        changes,
        choices,
      );
      const answer = await this.desk.account.step(request);
      if (this.revision !== token || this.prepared || this.phase !== "playing")
        return;
      if (!this.reconsidered && this.changes.revision !== this.heardChanges) {
        // A turn may span several observations. Give it one fresh snapshot
        // before committing a choice, without accumulating queued calls.
        this.reconsidered = true;
        this.offered = false;
        return;
      }
      const vote = acceptPick(answer, choices, this.crate);
      const picked = this.crate.queue[vote.index];
      if (!picked || !stageable(dir.read().track(picked.id))) return;
      this.advice = vote;
      this.decisions++;
      this.why = vote.why;
    } catch {
      // A late or invalid vote cannot block the local transition.
      if (token === this.revision) this.why = "Using the crate order";
    } finally {
      this.thinking = false;
    }
  }
  private resetDecision() {
    this.revision++;
    this.offered = false;
    this.reconsidered = false;
    this.advice = undefined;
    this.why = "";
  }
  edit(next: Crate, soon = false) {
    requireThat(
      !this.busy && this.phase !== "closing",
      "Wait for this deck move to finish.",
    );
    if (soon) {
      requireThat(
        this.phase === "playing" &&
          (!!this.prepared || !!this.crate.queue.length),
        "No upcoming transition.",
      );
      this.expedite = true;
    }
    this.crate = next;
    if (!this.prepared) this.resetDecision();
  }
  status(dir: Directory, a: Args = { limit: 3 }) {
    const track = (row?: Watched) => {
      const song = row && dir.read().track(row.id);
      return song ? { deck: row!.side + 1, ...dir.describe(song) } : undefined;
    };
    return {
      phase: this.phase,
      minutes: this.crate.minutes,
      theme: this.crate.theme,
      intent: this.crate.intent,
      bars: this.crate.bars,
      transition: this.crate.transition,
      playing: track(this.source),
      staged: track(this.prepared?.track),
      plan: this.prepared ? describeMoment(this.prepared.timing) : undefined,
      transitions: this.completed,
      modelPicks: this.decisions,
      skippedShortTracks: this.skipped,
      thinking: this.thinking,
      preferredPosition: this.advice ? this.advice.index + 1 : undefined,
      why: this.why || undefined,
      queue: upcoming(dir, this.crate, a),
    };
  }
  get preferred() {
    return !this.prepared && this.phase === "playing"
      ? this.pick()?.id
      : undefined;
  }
  get title() {
    const next = this.prepared?.track.id ?? this.preferred;
    const song = next && this.desk.dir.read().track(next);
    return song ? nameOf(song) : "";
  }
  private async prepare(first: Watched, secondsToMix: number) {
    const pick = this.pick();
    const song = this.desk.dir.read().track(pick.id);
    requireThat(stageable(song), stale);
    const advice = this.advice ?? {
      index: 0,
      bars: this.crate.bars,
      transition: this.crate.transition,
      why: pick.reason,
    };
    this.revision++;
    const beforeLoad = this.desk.read().s.view.at;
    const loaded = await this.transport.stage(this.target, song);
    const target = await this.transport.prepare(
      first,
      loaded,
      advice.transition === "bass_swap",
    );
    if (await this.tooShort(target)) {
      this.crate.queue.splice(advice.index, 1);
      this.resetDecision();
      return;
    }
    const state = this.desk.read();
    const a = music(state, first.side),
      b = music(state, this.target);
    const points = transitions(
      deckSong(this.desk, first.side),
      deckSong(this.desk, target.side),
      this.taste.groups,
      a.deck.pos,
    );
    // Decoding and access checks can take several seconds. Keep the
    // requested meeting point on the original, uninterrupted clock.
    const waited = (state.s.view.at - beforeLoad) / hz;
    const timing = chooseMoment(
      a,
      b,
      Math.max(8, secondsToMix - waited),
      points,
      advice,
    );
    const track =
      timing.transition !== advice.transition && target.low === 0
        ? await this.transport.prepare(first, target, false)
        : target;
    this.prepared = { track, timing, advice };
    this.crate.queue.splice(advice.index, 1);
    this.advice = undefined;
    this.expedite = false;
    this.why = advice.why;
  }
  private async beginMix(first: Watched, ready: Prepared) {
    const { timing } = ready;
    const second = await this.transport.align(first, ready.track, timing);
    const a = verify(this.desk, first),
      b = verify(this.desk, second);
    const plan = crossfade(first.side, a, second.side, b, timing);
    await this.clock.install(this.desk, plan, this.clock.revision);
    ready.track = second;
    this.phase = "mixing";
    this.lastCenter = this.elapsed + (timing.source - a.pos) / first.speed / hz;
  }
  validateEdit(plan: Draft | undefined) {
    requireThat(
      !this.busy && this.phase !== "opening" && this.phase !== "complete",
      stale,
    );
    requireThat(
      plan?.steps.length && this.source,
      "Stop Live to cancel a handoff.",
    );
    if (this.phase === "mixing" && this.prepared) {
      checkHandoff(plan, this.source.side, this.target, this.prepared.timing);
      return;
    }
    requireThat(this.phase === "playing", "Wait for the final fade.");
    const first = this.source;
    const { deck, speed } = music(this.desk.read(), first.side);
    const deadline = Math.min(
      this.prepared?.timing.alignAfter ?? Infinity,
      deck.length - 25 * speed * hz,
      deck.pos + (this.remaining - 24) * speed * hz,
    );
    requireThat(
      plan.reference.side === first.side &&
        plan.steps.every(
          (step) =>
            step.deck.side === first.side &&
            step.end < deadline &&
            (!(step.control === "fader" || step.control === "trim") ||
              step.to > 0.01),
        ),
      "Keep the playing deck audible and leave room for its next transition.",
    );
  }
  private async finishMix(first: Watched) {
    const closing = this.phase === "closing";
    const other = this.prepared?.track;
    if (other) {
      const now = verify(this.desk, other, true);
      requireThat(
        now.playing && now.fader > 0 && master(this.desk.read(), other.side),
        "The next deck did not reach master. Check both decks.",
      );
    }
    await this.transport.retire(first, !closing);
    if (closing) {
      this.phase = "complete";
      return;
    }
    this.clock.draft = undefined;
    this.completed++;
    this.source = watch(this.desk.read(), other!.side);
    this.target = first.side;
    this.prepared = undefined;
    this.resetDecision();
    this.phase = "playing";
  }
  // The heartbeat only arms complete plans. Interpolation and the final
  // endpoints continue on the audio thread, even while a model is thinking.
  async pulse() {
    if (this.busy || !this.source || this.phase === "complete") return;
    this.busy = true;
    try {
      await this.advance(this.source);
    } finally {
      this.busy = false;
    }
  }

  private validQueueSize() {
    const used = this.used;
    const index = this.desk.dir.read();
    const current = this.crate.queue;
    const valid = current.filter((p) => {
      const t = index.track(p.id);
      return stageable(t) && !used.has(recording(t));
    });
    if (valid.length !== current.length) {
      this.crate.queue = valid;
      this.resetDecision();
    }

    return this.crate.queue.length;
  }

  private async advancePrepared(
    first: Watched,
    source: MusicClock,
    queued: Prepared,
  ) {
    const state = this.desk.read();
    const next = queued.track;
    verify(this.desk, next);
    allowMove(state, next.side, "fader");
    if (this.expedite) {
      const to = music(state, next.side);
      queued.timing = chooseMoment(source, to, 12, {}, queued.advice);
      this.expedite = false;
    }
    if (source.deck.pos >= queued.timing.alignAfter)
      await this.beginMix(first, queued);
  }

  private async closeWhenDue(first: Watched, source: MusicClock, room: number) {
    const remaining = this.remaining;
    if (Math.min(room, remaining) > 22) return;
    const end = closing(first.side, source, remaining);
    this.ended = room + 2 < remaining ? "End of crate" : "Set complete";
    this.phase = "closing";
    this.revision++;
    await this.clock.install(this.desk, end, this.clock.revision);
  }

  private async planNext(
    first: Watched,
    source: MusicClock,
    room: number,
    target: number,
  ) {
    const d = source.deck,
      remaining = this.remaining;
    if (!this.thinking && !this.offered)
      void this.think(first, deckSong(this.desk, first.side));
    const chosen = this.advice?.pair;
    const marked = chosen ? (chosen.source - d.pos / hz) / source.speed : 0;
    const expected = this.lastCenter + target - this.elapsed;
    const anchor =
      marked > 15 && Math.abs(marked - expected) < 35 ? marked : expected;
    const mixIn = this.expedite
      ? 14
      : Math.min(anchor, room - 14, remaining - 17);
    if (mixIn > 50) return;
    if (
      this.thinking &&
      !this.expedite &&
      mixIn > 28 &&
      this.elapsed - this.lastCenter < 10
    )
      return;
    await this.prepare(first, Math.max(8, mixIn));
  }

  private async advanceTrack(first: Watched) {
    const state = this.desk.read();
    const d = verify(this.desk, first);
    requireThat(master(state, first.side), "The playing deck left master.");
    const source = music(state, first.side);
    const room = (d.length - d.pos) / source.speed / hz;
    const queued = this.prepared;

    if (queued) return this.advancePrepared(first, source, queued);
    const n = this.validQueueSize();
    const remaining = this.remaining;
    const duration = remaining + this.elapsed - this.lastCenter;
    const ideal = duration / (n + 1);
    const target = this.crate.ordered
      ? Math.max(25, ideal)
      : Math.max(90, ideal);
    const finish =
      !n ||
      remaining < 28 ||
      (!this.expedite && remaining + 2 < room && duration <= target + 24);

    if (finish) return this.closeWhenDue(first, source, room);
    return this.planNext(first, source, room, target);
  }
  private async advance(first: Watched) {
    const state = this.desk.read(),
      board = state.s.view.board;
    solo(state);
    requireThat(
      board.decks.every(
        (d, i) =>
          !d.playing ||
          i === first.side ||
          (this.phase === "mixing" && i === this.target),
      ),
      "Another deck started. You have control.",
    );
    if (this.phase === "mixing" || this.phase === "closing") {
      requireThat(
        this.clock.active || this.clock.status?.state === "finished",
        "The mixer plan stopped.",
      );
      if (this.clock.status?.state === "finished") await this.finishMix(first);
      return;
    }
    if (this.clock.active) return;
    if (this.clock.draft && this.clock.status?.state === "finished") {
      // Wait for the snapshot that includes the last sample before
      // measuring the new levels and scheduling another transition.
      const end = Math.max(...this.clock.draft.steps.map((s) => s.end));
      if (board.decks[first.side].pos < end) return;
      verify(this.desk, first, true);
      this.source = watch(state, first.side);
      this.clock.draft = undefined;
      return;
    }

    return this.advanceTrack(first);
  }
}
