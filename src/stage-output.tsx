import { useEffect, useState } from "react";
import { send } from "./api";
import { Icon } from "./icons";

type Stage = { enabled: boolean; url?: string; clients?: number };
const browserSize = "Custom frame rate 30";

/** The stage page for an OBS Browser Source. Same shape as ObsOutput. */
export function StageOutput() {
  const [stage, set] = useState<Stage>({ enabled: false });
  const [busy, setBusy] = useState(false);
  const [copied, showCopied] = useState(false);
  const [error, warn] = useState("");
  const [address, select] = useState("");
  // Follow the reader count while the panel is open.
  useEffect(() => {
    const read = () =>
      void send<Stage>("stage").then(set, (e) => warn(String(e)));
    read();
    const timer = setInterval(read, 2000);
    return () => clearInterval(timer);
  }, []);
  async function toggle() {
    setBusy(true);
    warn("");
    showCopied(false);
    select("");
    try {
      set(await send<Stage>("stage", { enable: !stage.enabled }));
    } catch (e) {
      warn(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function copy() {
    warn("");
    if (!stage.url) return;
    try {
      await navigator.clipboard.writeText(stage.url);
      showCopied(true);
      select("");
    } catch {
      select(stage.url);
    }
  }
  return (
    <section className="obsOutput" data-id="stage-output">
      <div className="obsHead">
        <div>
          <h3>Stage page for OBS</h3>
          <span data-id="stage-status">
            {!stage.enabled
              ? "Off"
              : stage.clients
                ? "Showing in " +
                  stage.clients +
                  (stage.clients === 1 ? " source" : " sources")
                : "Waiting for OBS"}
          </span>
        </div>
        <button
          data-id="stage-toggle"
          disabled={busy}
          className={stage.enabled ? "" : "primary"}
          onClick={() => void toggle()}
        >
          {stage.enabled ? "Stop stage" : "Start stage"}
        </button>
      </div>
      <ol>
        <li>
          Add a <strong>Browser</strong> source in OBS and paste the address
          into <strong>URL</strong>.
        </li>
        <li>
          Set <code>{browserSize}</code>. Width and height follow the layout:
          1280 × 720 for simple, 1920 × 1080 for orbit.
        </li>
        <li>
          Add <code>?layout=orbit</code> for the Orbit world, or{" "}
          <code>?test=1</code> to calibrate a layout.
        </li>
      </ol>
      <div className="obsHead">
        <button
          data-id="stage-copy"
          disabled={!stage.enabled}
          onClick={() => void copy()}
        >
          <Icon name="link" size={15} />
          {copied ? "Address copied" : "Copy stage address"}
        </button>
        <span>Layouts live in the Stage folder of this profile</span>
      </div>
      {address && stage.enabled && (
        <input
          aria-label="Stage address"
          value={address}
          readOnly
          onFocus={(e) => e.target.select()}
        />
      )}
      {error && <p className="bad">{error}</p>}
    </section>
  );
}
