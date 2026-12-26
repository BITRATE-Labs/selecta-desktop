import { useEffect, useState } from "react";
import { onSettingsChanged, send } from "./api";
import { Icon } from "./icons";

type Level = "off" | "watch" | "play" | "full";
type Agent = {
  level: Level;
  url?: string | null;
  last_ms?: number | null;
};
const levels: [Level, string][] = [
  ["off", "Off"],
  ["watch", "Watch"],
  ["play", "Play"],
  ["full", "Full"],
];

/** Local API for AI agents. Same shape as the stage block. */
export function AgentControl() {
  const [agent, set] = useState<Agent>({ level: "off" });
  const [busy, setBusy] = useState(false);
  const [copied, showCopied] = useState(false);
  const [error, warn] = useState("");
  const [address, select] = useState("");
  useEffect(() => {
    const read = () =>
      void send<Agent>("agent").then(set, (e) => warn(String(e)));
    read();
    const timer = setInterval(read, 2000);
    const stop = onSettingsChanged(read);
    return () => {
      clearInterval(timer);
      stop();
    };
  }, []);
  async function change(args: Record<string, unknown>) {
    setBusy(true);
    warn("");
    showCopied(false);
    select("");
    try {
      set(await send<Agent>("agent", args));
    } catch (e) {
      warn(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function copy() {
    warn("");
    if (!agent.url) return;
    try {
      await navigator.clipboard.writeText(agent.url);
      showCopied(true);
    } catch {
      select(agent.url);
    }
  }
  const recent = agent.last_ms != null && agent.last_ms < 10000;
  return (
    // Kept out of agents' reach: an agent lowers its own access with
    // POST /access, and never raises it.
    <section className="obsOutput" data-id="agent-control" data-agent-secret>
      <div className="obsHead">
        <div>
          <h3>Agent control</h3>
          <span data-id="agent-status">
            {agent.level === "off"
              ? "Off"
              : recent
                ? "An agent is connected"
                : "Waiting for an agent"}
          </span>
        </div>
        <div role="radiogroup" aria-label="Agent access">
          {levels.map(([key, label]) => (
            <button
              key={key}
              role="radio"
              data-id={"agent-" + key}
              aria-checked={agent.level === key}
              className={agent.level === key ? "primary" : ""}
              disabled={busy}
              onClick={() => void change({ level: key })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <ol>
        <li>
          <strong>Watch</strong> lets agents on this computer read the decks and
          the library, saved scene names and visible controls.
        </li>
        <li>
          <strong>Play</strong> also lets them load tracks, move controls,
          switch visuals, change the view and use supported buttons. You can
          turn off the flashes.
        </li>
        <li>
          <strong>Full</strong> lets them do anything you can: rooms, sharing,
          settings, devices and the library. Never your sign-ins.
        </li>
      </ol>
      <p>Selecta remembers your choice.</p>
      <div className="obsHead">
        <button
          data-id="agent-copy"
          disabled={agent.level === "off"}
          onClick={() => void copy()}
        >
          <Icon name="link" size={15} />
          {copied ? "Address copied" : "Copy agent address"}
        </button>
        <button
          data-id="agent-stop"
          disabled={busy || agent.level === "off"}
          onClick={() => void change({ stop: true })}
        >
          Stop agent
        </button>
      </div>
      {address && agent.level !== "off" && (
        <input
          aria-label="Agent address"
          value={address}
          readOnly
          onFocus={(e) => e.target.select()}
        />
      )}
      {error && <p className="bad">{error}</p>}
    </section>
  );
}
