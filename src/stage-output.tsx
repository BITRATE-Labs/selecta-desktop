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
  const [preset, choose] = useState("simple");
  const [titles, setTitles] = useState(true);
  const [laptop, setLaptop] = useState("dj|vj");
  const [test, calibrate] = useState(false);
  const query = new URLSearchParams();
  if (preset !== "profile") query.set("preset", preset);
  if (preset === "orbit") query.set("laptop", laptop);
  if (!titles) query.set("titles", "off");
  if (test) query.set("test", "1");
  const url = stage.url
    ? stage.url + (query.size ? "?" + query.toString() : "")
    : "";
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
      await navigator.clipboard.writeText(url);
      showCopied(true);
      select("");
    } catch {
      select(url);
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
      <div
        onChange={() => {
          showCopied(false);
          select("");
        }}
      >
        <label>
          Browser source
          <select
            data-id="stage-layout"
            value={preset}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="simple">Full frame · 1280 × 720</option>
            <option value="orbit">Orbit UVs · 1920 × 1080</option>
            <option value="profile">Profile · simple.json</option>
          </select>
        </label>
        {preset === "orbit" && (
          <label>
            Laptop
            <select
              data-id="stage-laptop"
              value={laptop}
              onChange={(e) => setLaptop(e.target.value)}
            >
              <option value="dj|vj">DJ and visuals</option>
              <option value="dj">DJ only</option>
              <option value="vj">Visuals only</option>
              <option value="window">Selecta window via OBS</option>
              <option value="clip">Loop laptop.webm</option>
            </select>
          </label>
        )}
        {preset === "orbit" && laptop === "window" && (
          <p>
            Place a Selecta Window Capture under Stage in OBS. Fit it to the
            laptop at x 0, y 780, 512 × 300. Check that only Selecta is visible.
          </p>
        )}
        <label>
          Show track titles on Stage
          <input
            data-id="stage-titles"
            type="checkbox"
            checked={titles}
            onChange={(e) => setTitles(e.target.checked)}
          />
        </label>
        <details>
          <summary>Advanced · calibration</summary>
          <label>
            Show test pattern
            <input
              type="checkbox"
              checked={test}
              onChange={(e) => calibrate(e.target.checked)}
            />
          </label>
        </details>
      </div>
      <p>
        Paste the new URL into your OBS Browser source after each change. Set{" "}
        <code>{browserSize}</code>.
      </p>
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
          data-agent-secret
          value={address}
          readOnly
          onFocus={(e) => e.target.select()}
        />
      )}
      {error && <p className="bad">{error}</p>}
    </section>
  );
}
