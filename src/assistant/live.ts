import {
  collection,
  deskSummary,
  master,
  receipt,
  stale,
  taste,
  type State,
  type Desk,
} from "./desk";
import { Guidance, only, requireThat, type Args } from "./input";
import {
  occupied,
  Transitions,
  type Request,
  type Staged,
} from "./transition-run";
import type { Shape } from "./transition";
import type { Side } from "../api";
import type { Changes } from "./events";
import { Directory, nameOf } from "./library";
import { type Taste, recommendTracks } from "./sets";
import { account } from "./session";
import type { Owner } from "./tools";
import type { Approval, Output } from "./turn";
import { MixClock, solo, stopWarning } from "./mix-clock";
import { names } from "./deck-set";
import { chooseDecks, deckSong, stageable } from "./live-transport";
import { LiveRun, type Pair } from "./live-run";
import { dig, editCrate, recording, SetLog, type Crate } from "./live-queue";
import { offer, acceptPick, pickRequest } from "./supervise";

function samePair(pair: Pair, current: Pair) {
  return (
    pair.source === current.source &&
    pair.target === current.target &&
    pair.first.rev === current.first.rev &&
    pair.first.id === current.first.id &&
    pair.first.starts === current.first.starts &&
    pair.second.rev === current.second.rev &&
    pair.first.playing === current.first.playing
  );
}

const aborted = (e: unknown) =>
  e instanceof DOMException && e.name === "AbortError";
function reason(e: unknown) {
  if (e instanceof Guidance) return e.message;
  return aborted(e)
    ? "The start was stopped. Check the decks."
    : "Check the decks and account access.";
}

// One session per signed-in desk, independent of chat visibility and model
// calls. Only a user gesture can grant a fresh Live session.
export class LiveDJ {
  readonly clock: MixClock;
  readonly transitions: Transitions;
  on = false;
  message = "";
  hint = "";
  run?: LiveRun;
  private log = new SetLog();
  private owner: Owner;
  private read: () => State;
  private events: Changes;
  private timer?: number;
  private controller = new AbortController();
  private listeners = new Set<() => void>();
  private epoch = 0;
  private version = 0;
  private previous = "";
  private checking = false;
  private opening = false;
  private pending = false;
  private cursor = -1;
  private lastCall = -Infinity;
  constructor(owner: Owner, read: () => State, events: Changes) {
    this.owner = owner;
    this.read = read;
    this.events = events;
    this.clock = new MixClock(owner.member);
    this.transitions = new Transitions(owner.member);
  }
  get active() {
    return this.on || this.opening || this.clock.active;
  }
  get elapsed() {
    return Math.floor(this.log.elapsed);
  }
  get count() {
    return this.log.size;
  }
  get thinking() {
    return this.pending || !!this.run?.thinking;
  }
  get status() {
    if (this.opening) return "Starting…";
    if (!this.run) return this.solo;
    const r = this.run;
    if (r.phase === "closing") return "Final fade";
    if (r.phase === "mixing" && r.prepared && r.source) {
      const d = this.read().s.view.board.decks[r.source.side];
      return (
        (d.pos < r.prepared.timing.begin ? "Cued · " : "Mixing in ") + r.title
      );
    }
    return r.title ? "Next · " + r.title : "Last track";
  }
  /** Without a set that Ask is playing. */
  private get solo() {
    const planned = this.transitions.status(this.read());
    if (planned) return planned;
    if (this.on) return this.hint || "Watching the decks";
    return this.clock.active ? "Mixer plan" : this.message;
  }
  /** Where the playhead of a running transition is. */
  get bar() {
    return this.transitions.bar(this.read());
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  current = () => this.version;
  running = () => this.active;
  private emit(force = false) {
    const key = [
      this.on,
      this.status,
      this.elapsed,
      this.count,
      this.thinking,
      this.clock.status?.finished,
      this.clock.status?.state,
      this.run?.phase,
      this.run?.prepared?.track.rev,
      Math.floor((this.bar ?? 0) * 4),
    ].join("/");
    if (!force && key === this.previous) return;
    this.previous = key;
    this.version++;
    for (const notify of this.listeners) notify();
  }
  private desk(): Desk {
    const signal = this.controller.signal;
    return {
      dir: new Directory(() => collection(this.read().lib)),
      read: this.read,
      account: account(this.owner, signal),
      signal,
      record: () => {},
    };
  }
  private timerOn() {
    if (this.timer == null)
      this.timer = window.setInterval(() => this.beat(), 500);
    this.emit(true);
  }
  private timerOff() {
    window.clearInterval(this.timer);
    this.timer = undefined;
  }
  stop = (message = "") => {
    const fence = !!this.run || this.opening;
    const epoch = ++this.epoch;
    this.controller.abort();
    this.controller = new AbortController();
    this.timerOff();
    const stopped = this.clock.cancel(fence);
    this.on = this.opening = this.pending = this.checking = false;
    this.run = this.transitions.running = undefined;
    this.hint = "";
    this.message = message;
    this.emit(true);
    void stopped.then((ok) => {
      if (!ok && epoch === this.epoch && !this.active) {
        this.message = stopWarning;
        this.emit(true);
      }
    });
    return stopped;
  };
  private error(e: unknown, before = this.active ? "Live stopped. " : "") {
    if (!this.transitions.running) return void this.stop(before + reason(e));
    const why = aborted(e) ? "Check the decks." : reason(e);
    this.stop(why === stopWarning ? why : "Transition stopped. " + why);
  }
  /** A finished or refused start has nothing to say to the next request. */
  forget() {
    this.transitions.removed = undefined;
    if (this.active) return;
    this.message = "";
    this.emit(true);
  }
  watch() {
    try {
      requireThat(!this.clock.active, "Finish the mixer plan first.");
      solo(this.read());
      this.desk().account.valid();
      this.log = new SetLog();
      this.on = true;
      this.message = this.hint = "";
      this.cursor = -1;
      this.lastCall = -Infinity;
      this.timerOn();
      this.beat();
    } catch (e) {
      this.error(e);
    }
  }
  view(dir: Directory, a: Args = { limit: 3 }) {
    return {
      active: this.on,
      elapsed: this.elapsed,
      transition: this.transitions.view(this.read()),
      tracksHeard: this.count,
      recent: this.log.recent(dir),
      advice: this.hint || undefined,
      notice: this.message || undefined,
      ...this.run?.status(dir, a),
      mixer: this.clock.description(),
    };
  }
  private observe(desk: Desk) {
    const state = this.read();
    const positions = new Map<string, number>();
    const rows = state.shown.flatMap((i) => {
      const t = master(state, i)
        ? desk.dir.read().track(state.s.view.board.decks[i].id)
        : undefined;
      if (!t) return [];
      positions.set(t.id, state.s.view.board.decks[i].pos);
      return [t];
    });
    this.log.update(state.s.view.at, rows, positions);
  }
  private beat() {
    if (this.opening || this.checking || !this.active) return;
    const epoch = this.epoch;
    const desk = this.desk();
    this.checking = true;
    void (async () => {
      solo(this.read());
      desk.account.valid();
      if (this.on) this.observe(desk);
      await this.clock.poll(desk);
      if (epoch !== this.epoch) return;
      if (this.run) {
        const run = this.run;
        // Never make the render lease wait behind model latency or a file load.
        if (!run.busy)
          void run.pulse().then(
            () => {
              if (this.run !== run) return;
              if (run.phase === "complete") {
                this.stop(run.ended + " · " + this.count + " tracks");
              } else this.emit();
            },
            (error) => {
              if (this.run === run) this.error(error);
            },
          );
      } else if (this.clock.status?.state === "finished") {
        this.clock.cancel();
        if (!this.on) {
          this.timerOff();
          this.message = this.transitions.running
            ? "Transition complete"
            : "Mixer plan complete";
        }
        this.transitions.running = undefined;
      } else if (this.on && !this.clock.active) void this.suggest(desk, epoch);
      this.emit();
    })()
      .catch((e) => {
        if (epoch === this.epoch) this.error(e);
      })
      .finally(() => {
        if (epoch === this.epoch) this.checking = false;
      });
  }

  private suggestionQueue(
    dir: Directory,
    t: ReturnType<typeof deckSong>,
    interests: Taste,
    pos: number,
  ): Crate {
    const used = this.log.used;
    const rows = recommendTracks(
      dir,
      { track: dir.describe(t).id, limit: 5 },
      interests,
      pos,
    ).rows;

    return {
      queue: rows.flatMap((r) => {
        const song = dir.track(r.id);
        return stageable(song) && !used.has(recording(song))
          ? [{ id: song.id, reason: r.reason }]
          : [];
      }),
      ordered: false,
      intent: "Suggestion only",
      bars: 8,
      minutes: 60,
      transition: "bass_swap",
    };
  }
  // Live without a crate is an observer. Changes collapse into one fresh
  // snapshot while a previous suggestion is in flight. Silence costs no calls.
  private async suggest(desk: Desk, epoch: number) {
    if (
      this.pending ||
      this.cursor === this.events.revision ||
      this.log.elapsed - this.lastCall < 30
    )
      return;
    const prev = this.cursor;
    this.cursor = this.events.revision;
    const state = this.read();
    const i = state.shown.find((i) => master(state, i));
    this.hint = "";
    if (i == null) return;
    const current = state.s.view.board.decks[i];
    if (!desk.dir.read().track(current.id)) return;
    this.pending = true;
    try {
      const t = deckSong(desk, i);
      const interests = taste(state);
      const { dir } = desk;

      const crate = this.suggestionQueue(dir, t, interests, current.pos);
      if (!crate.queue.length) return;
      const choices = offer(dir, crate, t, current.pos, interests);
      const request = pickRequest(
        dir,
        crate,
        this.log,
        deskSummary(desk),
        current.pos,
        this.events.since(prev),
        choices,
        true,
      );
      this.lastCall = this.log.elapsed;
      const vote = acceptPick(await desk.account.step(request), choices, crate);
      if (
        epoch !== this.epoch ||
        this.run ||
        this.cursor !== this.events.revision
      )
        return;
      const song = dir.read().track(crate.queue[vote.index].id);
      if (song) this.hint = "Try " + nameOf(song);
    } catch {
      // Advice is optional. A failed call must leave the desk alone.
    } finally {
      if (epoch === this.epoch) this.pending = false;
    }
  }

  /** Nothing on the desk is planned. Watching does not count. */
  get idle() {
    return !this.run && !this.opening && !this.clock.active;
  }
  /** Whether Plan has something to show about what runs now. */
  get planned() {
    const { draft } = this.clock;
    return !!this.run || !!this.transitions.running || !!draft?.steps.length;
  }
  private free() {
    requireThat(this.idle, "Stop the current set or mixer plan first.");
  }
  private async startWatching(a: Args, approve: Approval, epoch: number) {
    only(a, "action");
    if (!this.on) {
      await approve({
        kind: "activate",
        title: "Turn on Live?",
        lines: ["Watch the solo decks and suggest tracks."],
      });
      requireThat(epoch === this.epoch, stale);
      this.watch();
      requireThat(this.on, this.message);
    }
    return receipt("Live on · suggestions only");
  }

  private async begin(
    a: Args,
    desk: Desk,
    approve: Approval,
    history: () => Promise<Taste>,
  ) {
    this.free();
    const epoch = this.epoch;
    solo(this.read());
    if (
      a.tracks == null &&
      a.theme == null &&
      a.seeds == null &&
      a.playlist == null
    ) {
      return this.startWatching(a, approve, epoch);
    }
    const pair = chooseDecks(desk, a);
    const interests = await history();
    const crate = dig(
      desk.dir,
      a,
      interests,
      pair.first.playing ? desk.dir.read().track(pair.first.id) : undefined,
    );
    crate.queue = crate.queue.filter((p) =>
      stageable(desk.dir.read().track(p.id)),
    );
    requireThat(
      crate.queue.length,
      "Choose local tracks that are available for playback.",
    );
    const names = crate.queue
      .slice(0, 3)
      .map((p) => nameOf(desk.dir.read().track(p.id)!));
    const title = "Start a " + crate.minutes + " min live set?";
    const decks = "Decks " + (pair.source + 1) + " and " + (pair.target + 1);
    requireThat(epoch === this.epoch, stale);
    await approve({
      // Watching never grants permission to start automated playback.
      kind: "activate",
      title,
      lines: [
        decks +
          " · " +
          crate.queue.length +
          " tracks · " +
          crate.bars +
          " bars",
        (pair.first.playing ? "Continue playback" : "Start playback") +
          " and mix automatically",
        ...names,
      ],
    });
    const current = chooseDecks(desk, a);
    requireThat(
      epoch === this.epoch &&
        !this.run &&
        !this.clock.active &&
        samePair(pair, current),
      stale,
    );
    this.opening = true;
    this.message = this.hint = "";
    this.emit(true);
    try {
      await this.clock.claim(desk);
      requireThat(epoch === this.epoch, stale);
      desk.account.valid();
      const active = this.desk();
      this.log = new SetLog();
      const run = (this.run = new LiveRun(
        active,
        this.clock,
        crate,
        current,
        interests,
        this.events,
        this.log,
      ));
      await run.open(current);
      requireThat(epoch === this.epoch, stale);
      this.on = true;
      this.opening = false;
      this.timerOn();
      this.beat();
      return {
        receipt: "Live · " + decks,
        result: { started: true, ...this.view(desk.dir) },
      };
    } catch (e) {
      if (epoch === this.epoch) this.error(e);
      throw e;
    }
  }
  // Direct edits in Plan use the same queue validation as a chat request.
  // Resolve the row again because a handoff may have happened during a drag.
  place(run: LiveRun, id: string, before?: string, remove = false) {
    const desk = this.desk();
    desk.account.valid();
    solo(this.read());
    requireThat(this.run === run && this.on, stale);
    const crate = run.crate;
    const queue = crate.queue;
    const from = queue.findIndex((p) => p.id === id);
    const to =
      before == null ? queue.length : queue.findIndex((p) => p.id === before);
    requireThat(to >= 0, stale);
    const change = (): Args => {
      if (remove) {
        requireThat(from >= 0, stale);
        return { action: "remove", position: from + 1 };
      }
      if (from >= 0) {
        return { action: "move", from: from + 1, to: to + (from < to ? 0 : 1) };
      }
      const song = desk.dir.read().track(id);
      requireThat(stageable(song), "Choose a playable local track.");
      return {
        action: "insert",
        tracks: [desk.dir.describe(song).id],
        position: to + 1,
      };
    };
    run.edit(editCrate(desk.dir, change(), crate, run.used, this.log.elapsed));
    this.emit(true);
  }

  private async schedule(
    a: Args,
    desk: Desk,
    approve: Approval,
  ): Promise<Output> {
    if (a.action === "list") return this.clock.edit(desk, a, approve);
    requireThat(!this.opening, "Wait for the opening deck.");
    const epoch = this.epoch,
      run = this.run;
    if (run && a.action === "cancel") {
      only(a, "action");
      await approve({
        kind: "live",
        title: "Cancel the plan and stop Live?",
        lines: ["Keep playback at the current levels."],
      });
      requireThat(epoch === this.epoch, stale);
      requireThat(await this.stop(), stopWarning);
      return receipt("Cancelled the plan and stopped Live");
    }
    const edit = this.clock.edit(desk, a, approve, (draft) => {
      requireThat(epoch === this.epoch && this.run === run, stale);
      run?.validateEdit(draft);
    });
    const result = await edit.catch((e) => {
      // Most refusals leave the plan running. Stop during the edit ends it.
      const ended = this.transitions.running && !this.clock.active;
      if (epoch === this.epoch && ended) this.error(e);
      throw e;
    });
    requireThat(epoch === this.epoch, stale);
    this.transitions.changed(this.clock, a.action, this.read());
    if (this.clock.active) {
      this.message = "";
      this.timerOn();
    } else if (!this.on) this.timerOff();
    this.emit(true);
    return result;
  }

  private async startTransition(
    a: Args,
    desk: Desk,
    approve: Approval,
  ): Promise<Output> {
    this.free();
    const epoch = this.epoch;
    const request = this.transitions.asked(a, desk);
    const staged = await this.transitions.stage(request, desk);
    await approve(staged.consent);
    requireThat(epoch === this.epoch, stale);
    this.free();
    this.open();
    return this.perform({ ...staged, agreed: this.decks }, desk);
  }
  private get decks() {
    return this.read().s.view.board.decks;
  }
  private open() {
    this.opening = true;
    this.message = "";
    this.emit(true);
  }
  private async perform(staged: Staged, desk: Desk): Promise<Output> {
    const epoch = this.epoch;
    try {
      // Stop here and Stop in the chat both end it.
      const signal = AbortSignal.any([this.controller.signal, desk.signal]);
      const output = await this.transitions.perform(
        staged,
        { ...desk, signal, account: account(this.owner, signal) },
        this.clock,
      );
      requireThat(epoch === this.epoch, stale);
      this.opening = false;
      this.timerOn();
      return output;
    } catch (e) {
      if (epoch === this.epoch) this.error(e, "");
      throw e;
    }
  }
  /** Start on the panel, exactly the plan it shows. The click is the approval,
   * and Stop is there from then on. */
  startPlan = async (request: Request) => {
    if (!this.idle) return;
    const desk = this.desk();
    const epoch = this.epoch,
      agreed = this.decks;
    this.open();
    try {
      const full = this.occupied(request.shape);
      requireThat(
        request.replace || !full.length,
        `There is another track on ${names(full)}. Press Replace and start to swap it.`,
      );
      const staged = await this.transitions.stage({ ...request, agreed }, desk);
      requireThat(
        await desk.account.access(),
        "Access changed. Sign in to Selecta again.",
      );
      await this.perform(staged, desk);
    } catch (e) {
      if (epoch === this.epoch) this.opening = false;
      if (!this.idle) return;
      // The model gets a time to try. The DJ asks for it.
      this.message = this.hint = reason(e).replace(
        / Use meet:.*$/,
        " Ask for a later point.",
      );
      this.emit(true);
    }
  };
  /** Paused decks whose track a plan replaces. */
  occupied(shape: Shape) {
    return occupied(this.desk(), shape)
      .map((p) => (p.deck - 1) as Side)
      .filter((i) => !this.read().s.view.board.decks[i].playing);
  }
  /** The saved plans or the one that waits changed on the panel. */
  arrange(change: (t: Transitions) => void) {
    change(this.transitions);
    this.emit(true);
  }

  private async editQueue(
    a: Args,
    desk: Desk,
    approve: Approval,
  ): Promise<Output> {
    const run = this.run;
    requireThat(run, "Start a live set first.");
    const before = run.crate;
    const queued = before.queue.map((p) => p.id).join(",");
    const soon = a.action === "next";
    if (soon) only(a, "action");
    const next = soon
      ? before
      : editCrate(desk.dir, a, before, run.used, this.log.elapsed);
    const title = soon
      ? "Mix sooner"
      : a.action === "steer"
        ? "Update live direction"
        : "Update the live queue";
    await approve({
      kind: "live",
      title,
      lines: [
        next.intent,
        ...next.queue.slice(0, 3).flatMap((p) => {
          const t = desk.dir.read().track(p.id);
          return t ? [nameOf(t)] : [];
        }),
      ].filter(Boolean),
    });
    requireThat(
      run === this.run &&
        run.crate === before &&
        queued === run.crate.queue.map((p) => p.id).join(","),
      stale,
    );
    run.edit(next, soon);
    this.emit(true);
    return { receipt: title, result: this.view(desk.dir) };
  }
  async tool(
    which: string,
    a: Args,
    desk: Desk,
    approve: Approval,
    history: () => Promise<Taste>,
  ): Promise<Output> {
    if (which === "schedule") return this.schedule(a, desk, approve);
    if (which === "transition") {
      if (a.action === "start") return this.startTransition(a, desk, approve);
      const output = await this.transitions.tool(a, desk, approve);
      this.emit(true);
      return output;
    }
    if (a.action === "history") {
      return { result: this.log.history(desk.dir, a) };
    }
    if (a.action === "status") {
      only(a, "action offset limit");
      return { result: this.view(desk.dir, a) };
    }
    if (a.action === "start") return this.begin(a, desk, approve, history);
    if (a.action === "stop") {
      only(a, "action");
      if (this.active) {
        const epoch = this.epoch;
        await approve({
          kind: "live",
          title: this.transitions.running
            ? "Stop the transition?"
            : "Stop Live?",
          lines: ["Leave playback and levels where they are."],
        });
        requireThat(epoch === this.epoch, stale);
        requireThat(await this.stop(), stopWarning);
      }
      return receipt("Live off");
    }

    return this.editQueue(a, desk, approve);
  }
}
