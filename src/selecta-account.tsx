import { useEffect, useState, useRef, useSyncExternalStore } from "react";
import type { Keep } from "./selecta-vault";
import { send } from "./api";
import { Icon } from "./icons";

export type Status = {
  configured: boolean;
  lab: boolean;
  vault: boolean;
  scopes?: string[];
  /** Kept on this computer until someone signs out. */
  stays: boolean;
  pending: { code: string } | null;
  name?: string | null;
  member?: string | null;
  revoked?: boolean;
};
const poll = 2000;
export function SelectaSignIn({
  state,
  update,
  warn,
}: {
  state: Status;
  update: (next: Status) => void;
  warn: (problem: string) => void;
}) {
  const [busy, work] = useState(false);
  const waiting = !!state.pending;
  useEffect(() => {
    if (!waiting) return;
    let timer: number;
    let mounted = true;
    const ask = () => {
      send<Status>("selecta", { op: "poll" })
        .catch(async (e) => {
          if (mounted) warn(String(e));
          return send<Status>("selecta", { op: "session" });
        })
        .then((next) => {
          if (!mounted) return;
          if (next.pending) timer = window.setTimeout(ask, poll);
          else update(next);
        })
        .catch(() => {});
    };
    timer = window.setTimeout(ask, poll);
    return () => {
      mounted = false;
      clearTimeout(timer);
    };
    // The parent's callbacks change on every render. Restarting for them
    // would postpone each question.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);
  const openPage = () =>
    send("selecta", { op: "open_page" }).catch((e) => warn(String(e)));
  async function act(op: "sign_in" | "cancel_sign_in") {
    work(true);
    warn("");
    try {
      update(await send<Status>("selecta", { op }));
      if (op === "sign_in") await openPage();
    } catch (e) {
      warn(String(e));
    } finally {
      work(false);
    }
  }
  if (state.pending)
    return (
      <div className="selConnect" data-agent-secret>
        <p>Code for your browser</p>
        <output className="selCode" data-id="selecta-code">
          {state.pending.code}
        </output>
        <div className="selLine">
          <button
            className="bare"
            data-id="selecta-cancel"
            disabled={busy}
            onClick={() => void act("cancel_sign_in")}
          >
            Cancel
          </button>
          <span className="grow" />
          <span role="status">Waiting for approval…</span>
          <button data-id="selecta-page" onClick={() => void openPage()}>
            <Icon name="outbound" size={15} /> Open page again
          </button>
        </div>
      </div>
    );
  return (
    <div className="selConnect" data-agent-secret>
      {!state.stays && <small>Signs out when this copy closes</small>}
      <div className="selLine">
        <button
          className="primary"
          data-id="selecta-connect"
          disabled={busy}
          onClick={() => void act("sign_in")}
        >
          <Icon name="outbound" size={16} />
          {busy ? "Opening your browser…" : "Sign in to Selecta"}
        </button>
      </div>
    </div>
  );
}

type Selection = { keep?: Keep; friends?: boolean };
let select: ((v: Selection) => void) | undefined;
let chosen: Selection | undefined;
const listeners = new Set<() => void>();
function publish() {
  for (const hear of listeners) hear();
}
function subscribe(hear: () => void) {
  listeners.add(hear);
  return () => void listeners.delete(hear);
}
/** Mounted by the live Windows desk. A browser or replay has no upload action. */
export function useSelectaAccount(open: () => void, available: boolean) {
  const latest = useRef(open);
  latest.current = open;
  useEffect(() => {
    if (!available) return;
    select = (request) => {
      chosen = request;
      latest.current();
    };
    publish();
    return () => {
      select = undefined;
      chosen = undefined;
      publish();
    };
  }, [available]);
}
export function useVaultPicker() {
  const launch = useSyncExternalStore(subscribe, () => select);
  return launch ? (keep: Keep) => launch({ keep }) : undefined;
}
export function useAccountSelection() {
  const [initial] = useState(chosen);
  useEffect(() => {
    if (chosen === initial) chosen = undefined;
  }, [initial]);
  return initial;
}
