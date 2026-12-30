import { send, type Side } from "../api";
import { getChoices, targets } from "../control-choices";
import { canAutomate, controlKey } from "../pickup-rules";
import {
  describeMoves,
  draftMoves,
  matchesDeck,
  type Draft,
} from "./automation";
import { receipt, stale, type Desk, type State } from "./desk";
import { Guidance, only, requireThat, type Args } from "./input";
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
  requireThat(
    !s.review &&
      s.room?.role === "solo" &&
      s.room.online &&
      !s.room.group &&
      !auto.on,
    "Use a solo desk with Auto Mix off.",
  );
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
  const ref = ready(desk, draft.reference.side);
  requireThat(matchesDeck(draft.reference, ref) && ref.playing, stale);
  for (const move of draft.steps) {
    allowMove(desk.read(), move.deck.side, move.control);
    requireThat(matchesDeck(move.deck, ready(desk, move.deck.side)), stale);
  }
}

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
    compatible(desk, this.draft);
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
  async install(desk: Desk, plan: Draft, revision: number) {
    requireThat(
      !this.writing && this.status?.revision === revision,
      "Read the current mix plan before editing.",
    );
    compatible(desk, plan);
    const version = this.version;
    this.writing = true;
    try {
      const result = await desk.account.ask<Status>("assistant_plan", {
        approved: true,
        revision,
        ...plan,
      });
      requireThat(
        version === this.version &&
          result.state === "running" &&
          result.total === plan.steps.length,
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
    const lines = plan?.steps.length
      ? describeMoves(plan).moves.map(
          (m) =>
            "Deck " +
            m.deck +
            " · " +
            m.control +
            " " +
            m.from.toFixed(2) +
            " → " +
            m.to +
            " · " +
            Number(m.startAt.toFixed(3)) +
            "–" +
            Number(m.endAt.toFixed(3)) +
            "s",
        )
      : ["Hold current levels"];
    const title = plan?.steps.length
      ? "Schedule on deck " + (plan.reference.side + 1)
      : "Cancel mixer moves";
    await approve({ kind: "live", title, lines });
    requireThat(
      before === this.draft && this.status?.revision === revision,
      stale,
    );
    guard?.(plan);
    if (!plan?.steps.length) {
      requireThat(await this.cancel(), stopWarning);
      return receipt("Cancelled mixer moves");
    }
    await this.install(desk, plan, revision);
    const text =
      "Scheduled " +
      plan.steps.length +
      (plan.steps.length === 1 ? " move" : " moves") +
      " on deck " +
      (plan.reference.side + 1);
    return {
      receipt: text,
      result: { completed: text, ...this.description() },
    };
  }
}
