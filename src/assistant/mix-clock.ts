import { send, type Side } from "../api";
import { getChoices, targets } from "../control-choices";
import { canAutomate, controlKey } from "../pickup-rules";
import {
  describeMoves,
  draftMoves,
  eventCount,
  follow,
  matchesDeck,
  waiting,
  type ClockDeck,
  type Draft,
  type EntryLevels,
  type Move,
} from "./automation";
import { receipt, stale, type Desk, type State } from "./desk";
import { Guidance, hz, only, requireThat, type Args } from "./input";
import { manual, ready } from "./play";
import type { Approval } from "./turn";

export const stopWarning =
  "Selecta couldn't confirm Stop. Check playback and the mixer levels.";
type Status = {
  revision: number;
  state: "idle" | "running" | "finished" | "cancelled" | "takeover" | "expired";
  total: number;
  finished: number;
};
export function solo({ s, auto }: State) {
  requireThat(!s.review, "Go back to the decks first.");
  requireThat(
    s.room?.role === "solo" && !s.room.group,
    "Live and timed mixer moves need a solo desk. Leave the room first.",
  );
  requireThat(!auto.on, "Turn off Auto Mix first.");
  requireThat(s.room.online, "The desk isn’t ready yet. Try again.");
}
export function allowMove(state: State, side: Side, op: string) {
  manual(side, op);
  requireThat(
    canAutomate(getChoices(), targets(state.s), controlKey(side, op)),
    "Deck " + (side + 1) + " " + op + " is controlled by hardware.",
  );
}
function compatible(desk: Desk, draft: Draft) {
  solo(desk.read());
  const { side } = draft.reference;
  const ref = ready(desk, side);
  const mine = (t: ClockDeck) => t.side === side;
  requireThat(
    matchesDeck(draft.reference, ref) &&
      (ref.playing ||
        draft.launch?.some(mine) ||
        // Its own stop is the last event of the plan.
        draft.cues?.some((c) => mine(c.deck) && c.at <= ref.pos)),
    stale,
  );
  // A deck with nothing left to do belongs to the DJ again.
  const { steps } = waiting(draft, ref.pos);
  for (const move of steps)
    allowMove(desk.read(), move.deck.side, move.control);
  for (const t of [...steps, ...(draft.cues ?? [])].map((x) => x.deck))
    requireThat(matchesDeck(t, ready(desk, t.side)), stale);
}

const time = (frame: number) => Number((frame / hz).toFixed(3));
const moveText = (m: Omit<Move, "position">) =>
  `Deck ${m.deck.side + 1} · ${m.control} ${m.from.toFixed(2)} → ${m.to} · ${time(m.start)}–${time(m.end)}s`;
/** What the desk still has to do. */
const left = (desk: Desk, plan: Draft) =>
  waiting(plan, desk.read().s.view.board.decks[plan.reference.side].pos);

// The renderer edits a complete sheet. The mixer compares its revision again
// after checking account access, so Stop also covers a write in transit.
export class MixClock {
  status?: Status;
  draft?: Draft;
  private version = 0;
  private writing = false;
  private checking = false;
  private cancelling?: Promise<boolean>;
  private member: string;
  constructor(member: string) {
    this.member = member;
  }
  get active() {
    return (
      (this.writing && this.status != null) || this.status?.state === "running"
    );
  }
  get revision() {
    requireThat(this.status, "The mixer clock is unavailable.");
    return this.status.revision;
  }
  description() {
    return this.status && this.draft
      ? {
          state: this.status.state,
          finished: this.status.finished,
          ...describeMoves(this.draft),
        }
      : { state: "idle" };
  }
  /** Leave out what the desk has already done. */
  private advance(desk: Desk) {
    const { decks } = desk.read().s.view.board;
    if (this.draft) this.draft = follow(this.draft, (side) => decks[side]);
    return this.draft;
  }
  async claim(desk: Desk) {
    solo(desk.read());
    const version = this.version;
    await this.cancelling;
    const state = await desk.account.ask<Status>("assistant_clock", {
      action: "read",
    });
    requireThat(version === this.version && !this.writing, stale);
    requireThat(
      state.state !== "running" ||
        (this.status?.revision === state.revision && this.draft),
      "A mix is already running. Stop it first.",
    );
    if (this.draft)
      requireThat(
        state.revision === this.status?.revision && state.state === "running",
        "The current plan has ended.",
      );
    this.status = state;
    this.advance(desk);
    return state.revision;
  }
  async poll(desk: Desk) {
    const before = this.status;
    if (
      !this.draft ||
      this.writing ||
      this.checking ||
      before?.state !== "running"
    )
      return;
    compatible(desk, this.advance(desk)!);
    this.checking = true;
    try {
      const result = await desk.account.ask<Status>("assistant_clock", {
        action: "read",
        renew: before.revision,
      });
      if (this.status !== before || this.writing) return;
      this.status = result;
      if (result.state === "expired")
        throw new Guidance("Mixer heartbeat lost. The levels are held.");
      requireThat(
        result.revision === before.revision &&
          (result.state === "running" || result.state === "finished"),
        "The desk changed. Mixer automation stopped.",
      );
    } finally {
      this.checking = false;
    }
  }
  /** `levels` are those the decks that enter were set to. The desk refuses the
   * plan when one of them was moved since. */
  async install(
    desk: Desk,
    plan: Draft,
    revision: number,
    levels: EntryLevels[] = [],
  ) {
    requireThat(
      !this.writing && this.status?.revision === revision,
      "Read the current mix plan before editing.",
    );
    compatible(desk, plan);
    const version = this.version;
    const sheet = left(desk, plan);
    this.writing = true;
    try {
      const result = await desk.account.ask<Status>("assistant_plan", {
        approved: true,
        revision,
        ...sheet,
        levels,
      });
      requireThat(
        version === this.version &&
          result.state === "running" &&
          result.total === eventCount(sheet),
        stale,
      );
      this.status = result;
      this.draft = plan;
    } catch (error) {
      if (version === this.version && desk.signal.aborted) this.cancel(true);
      throw error;
    } finally {
      this.writing = false;
    }
  }
  cancel(force = false) {
    ++this.version;
    const sendStop = force || this.active;
    this.status = undefined;
    this.draft = undefined;
    if (!sendStop) return Promise.resolve(true);
    this.cancelling = send<Status>("selecta", {
      op: "assistant_clock",
      member: this.member,
      action: "cancel",
    }).then(
      (s) => s?.state === "cancelled",
      () => false,
    );
    return this.cancelling;
  }
  async edit(
    desk: Desk,
    a: Args,
    approve: Approval,
    guard?: (plan: Draft | undefined) => void,
  ) {
    if (a.action === "list") {
      only(a, "action");
      return { result: this.description() };
    }
    const revision = await this.claim(desk);
    const before = this.draft;
    let plan: Draft | undefined;
    if (a.action === "cancel") {
      only(a, "action");
      requireThat(before, "There are no scheduled moves.");
    } else {
      plan = draftMoves(a, (i) => ready(desk, i), before);
      compatible(desk, plan);
    }
    guard?.(plan);
    const steps = plan ? left(desk, plan).steps : [];
    const going = steps.length || plan?.cues?.length ? plan : undefined;
    await approve({
      kind: "live",
      ...(going
        ? {
            title: "Schedule on deck " + (going.reference.side + 1),
            lines: steps.map(moveText),
          }
        : { title: "Cancel mixer moves", lines: ["Hold current levels"] }),
    });
    requireThat(
      before === this.draft && this.status?.revision === revision,
      stale,
    );
    guard?.(plan);
    if (!going) {
      requireThat(await this.cancel(), stopWarning);
      return receipt("Cancelled mixer moves");
    }
    await this.install(desk, going, revision);
    const text =
      "Scheduled " +
      steps.length +
      (steps.length === 1 ? " move" : " moves") +
      " on deck " +
      (going.reference.side + 1);
    return {
      receipt: text,
      result: { completed: text, ...this.description() },
    };
  }
}
