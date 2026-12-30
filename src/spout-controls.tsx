import { useEffect, useState, useSyncExternalStore } from "react";
import { send } from "./api";

type State = { name?: string; status?: string; sources?: string[] };
let current: State = {};
let revision = 0;
const watchers = new Set<() => void>();
function read() {
  return current;
}
function watch(fn: () => void) {
  watchers.add(fn);
  return () => {
    watchers.delete(fn);
  };
}

async function input(
  action: "list" | "connect" | "stop" | "status",
  name?: string,
) {
  const id = ++revision;
  const reply = await send<State>("stage", { spoutInput: action, name });
  if (id !== revision) return;
  current = { ...reply, sources: reply.sources ?? current.sources };
  for (const f of watchers) f();
}

export function StopSpout() {
  const { name } = useSyncExternalStore(watch, read);
  const [error, warn] = useState(false);
  if (!name) return null;
  return (
    <button
      className="cameraButton on"
      data-agent-secret
      type="button"
      data-hint={
        error ? "Couldn’t disconnect. Try again." : "Disconnect " + name
      }
      onClick={() =>
        void input("stop").then(
          () => warn(false),
          () => warn(true),
        )
      }
    >
      Disconnect Spout
    </button>
  );
}

function SenderOptions({
  sources,
  selected,
}: Pick<State, "sources"> & { selected: string }) {
  return (
    <>
      {!sources?.includes(selected) && (
        <option value={selected}>
          {selected || (sources ? "No senders found" : "Searching…")}
        </option>
      )}
      {sources?.map((s) => (
        <option key={s} value={s}>
          {s}
        </option>
      ))}
    </>
  );
}
function SenderStatus({
  status,
  error,
}: Pick<State, "status"> & { error: string }) {
  if (!error && !status) return null;
  return (
    <span
      className={
        !error && (status === "Receiving" || status === "Connected")
          ? "good"
          : undefined
      }
      role="status"
    >
      {error || status}
    </span>
  );
}

export function SpoutInput() {
  const { name, status, sources } = useSyncExternalStore(watch, read);
  const [choice, pick] = useState("");
  const [busy, work] = useState(false);
  const [error, warn] = useState("");
  useEffect(() => {
    let here = true;
    void input("list").catch((e) => {
      if (here) warn(String(e));
    });
    return () => {
      here = false;
    };
  }, []);
  useEffect(() => {
    if (!name || busy) return;
    const timer = window.setInterval(
      () =>
        void input("status").catch(() => warn("Check the Stage connection.")),
      1000,
    );
    return () => clearInterval(timer);
  }, [name, busy]);
  const selected = sources?.includes(choice)
    ? choice
    : (name ?? sources?.[0] ?? "");
  async function change(action: "list" | "connect" | "stop", click: Event) {
    if (busy || (action === "connect" && !click.isTrusted)) return;
    work(true);
    warn("");
    try {
      await input(action, action === "connect" ? selected : undefined);
    } catch (e) {
      warn(String(e));
    } finally {
      work(false);
    }
  }
  return (
    <div className="cameraFields" data-agent-secret>
      <label>
        Spout sender
        <select
          aria-label="Spout sender"
          value={selected}
          disabled={busy || !!name || !sources?.length}
          onChange={(e) => pick(e.target.value)}
        >
          <SenderOptions sources={sources} selected={selected} />
        </select>
      </label>
      <div className="vlRow">
        {name ? (
          <button
            key="stop"
            type="button"
            disabled={busy}
            onClick={(e) => void change("stop", e.nativeEvent)}
          >
            Disconnect
          </button>
        ) : (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={(e) => void change("list", e.nativeEvent)}
            >
              Refresh
            </button>
            <button
              key="start"
              type="button"
              className="primary"
              disabled={busy || !selected}
              onClick={(e) => void change("connect", e.nativeEvent)}
            >
              Connect
            </button>
          </>
        )}
      </div>
      <SenderStatus status={status} error={error} />
    </div>
  );
}
