import { useEffect, useRef, useState } from "react";
import { send } from "./api";
import { dismissVisuals, useVisualsStatus } from "./obs-connect";
import { Icon } from "./icons";
import {
  canDismiss,
  visualsNews,
  visualsReason,
  visualsWord,
  type VisualsStatus,
} from "./visuals-text";

/** A shape for each state, so colour is never the only sign. */
function Mark({ state }: { state: VisualsStatus["state"] }) {
  if (state === "not-showing") return <Icon name="warning" size={13} />;
  return (
    <svg className="visualsMark" viewBox="0 0 10 10" aria-hidden>
      <circle cx="5" cy="5" r="3.8" />
      {state === "in-obs" && <path d="M5 1.2A3.8 3.8 0 0 1 5 8.8Z" />}
      {state === "on-air" && <circle className="full" cx="5" cy="5" r="3.8" />}
    </svg>
  );
}
/** Beside the Visuals icon in the title bar. */
export function VisualsWord({ status }: { status?: VisualsStatus }) {
  const last = useRef<VisualsStatus["state"]>(undefined);
  const [news, say] = useState("");
  useEffect(() => {
    const next = visualsNews(last.current, status);
    if (status) last.current = status.state;
    if (next) say(next);
  }, [status]);
  return (
    <>
      {status && status.state !== "off" && (
        <b
          className={
            "visualsWord " +
            status.state +
            (status.state === "not-showing"
              ? " trouble" + (status.serious ? " serious" : "")
              : "")
          }
          data-id="visuals-state"
        >
          <Mark state={status.state} />
          <em>{visualsWord[status.state]}</em>
        </b>
      )}
      <i className="sr" role="status">
        {news}
      </i>
    </>
  );
}

/** What is known, and the one thing to do, at the top of the OBS page. */
export function VisualsNote({ openSwitcher }: { openSwitcher: () => void }) {
  const status = useVisualsStatus();
  const [error, fail] = useState("");
  if (!status) return null;
  const { state, kind } = status;
  async function start(restart: boolean) {
    fail("");
    try {
      if (restart) await send("stage", { enable: false });
      await send("stage", { enable: true });
      window.dispatchEvent(new Event("stage-change"));
    } catch (e) {
      fail(String(e));
    }
  }
  return (
    <p className={"visualsNote " + state} data-id="visuals-note">
      <strong
        className={
          state === "not-showing"
            ? "trouble" + (status.serious ? " serious" : "")
            : ""
        }
      >
        <Mark state={state} /> {visualsWord[state] || "Off"}
      </strong>
      <span>{visualsReason(status)}</span>
      {kind === "off" && (
        <button className="primary" onClick={() => void start(false)}>
          Start visuals
        </button>
      )}
      {kind === "no-data" && (
        <button className="primary" onClick={() => void start(true)}>
          Restart Stage
        </button>
      )}
      {(kind === "nothing-taken" || kind === "old-scene") && (
        <button className="primary" onClick={openSwitcher}>
          Open Switcher
        </button>
      )}
      {canDismiss(status) && <button onClick={dismissVisuals}>Dismiss</button>}
      {(state === "in-obs" || state === "on-air") && (
        <small>Selecta can’t see if something covers them in OBS.</small>
      )}
      {error && <span role="alert">{error}</span>}
    </p>
  );
}
