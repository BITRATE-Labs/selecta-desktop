import { OutputPanel } from "./output";
import { useState } from "react";
import { type Snapshot, send } from "./api";
import { Pop } from "./widgets";
import { ShortcutEditor } from "./shortcut-editor";
import { keys, deckKey, labelFor, mac, useKeymap } from "./shortcuts";
import type { CommandId } from "./keyboard-bindings";
import { on } from "./flags";
import { OutputDevices, useAudioRoute } from "./output-devices";
import { Icon } from "./icons";
import { StageOutput } from "./stage-output";
import { ObsConnect } from "./obs-connect";
import { Destinations } from "./destinations";

export { Learn } from "./controller-learn";
export { Takes } from "./recordings-browser";
export {
  load,
  asksFirst,
  canLoad,
  canRequestLoad,
  loadBlock,
  firstFreeDeck,
} from "./deck-load";

type Close = { close: () => void };
const quickProbe = "probesize=64 analyzeduration=10000";
export function ObsSetup({ s }: { s: Snapshot }) {
  const [venue, setVenue] = useState<"simple" | "orbit">("simple");
  if (!on("stage")) return <ObsOutput s={s} />;
  return (
    <>
      <Destinations value={venue} pick={setVenue} />
      <ObsConnect venue={venue} />
      <details>
        <summary>Advanced · Manual source addresses</summary>
        <ObsOutput s={s} />
        <StageOutput />
      </details>
    </>
  );
}

function ObsSwitch({
  s,
  busy,
  toggle,
}: {
  s: Snapshot;
  busy: boolean;
  toggle: () => Promise<void>;
}) {
  const enabled = !!s.obs;
  const hasOutput = s.audio.running || s.audio.continuing;
  return (
    <>
      <div className="obsHead">
        <div>
          <h3>Send master to OBS</h3>
          <span data-id="obs-status">
            {!enabled
              ? "Off"
              : s.obs?.connected
                ? "Connected"
                : "Waiting for OBS"}
          </span>
        </div>
        <button
          data-id="obs-toggle"
          disabled={busy || !!s.review || (!enabled && !hasOutput)}
          className={enabled ? "" : "primary"}
          onClick={() => void toggle()}
        >
          {enabled ? "Stop output" : "Start output"}
        </button>
      </div>
      {(s.review || !hasOutput) && (
        <p>
          {s.review
            ? "Return to the decks to send live audio."
            : "Open an audio output before starting."}
        </p>
      )}
    </>
  );
}

export function ObsOutput({ s }: { s: Snapshot }) {
  const [busy, setBusy] = useState(false);
  const [copied, showCopied] = useState<"address" | "options">();
  const [error, warn] = useState("");
  const [address, select] = useState("");
  const enabled = !!s.obs;
  async function toggle() {
    setBusy(true);
    warn("");
    showCopied(undefined);
    select("");
    try {
      await send("obs", { enable: !enabled });
    } catch (e) {
      warn(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function copy(what: "address" | "options") {
    warn("");
    showCopied(undefined);
    try {
      const value =
        what === "address"
          ? (await send<{ url?: string }>("obs")).url
          : quickProbe;
      if (!value) return;
      try {
        await navigator.clipboard.writeText(value);
        showCopied(what);
        select("");
      } catch {
        select(value);
      }
    } catch (e) {
      warn(String(e));
    }
  }
  return (
    <section className="obsOutput" data-id="obs-output">
      <ObsSwitch s={s} busy={busy} toggle={toggle} />
      <ol>
        <li>
          Add a <strong>Media Source</strong>, uncheck{" "}
          <strong>Local File</strong>
        </li>
        <li>
          <strong>Input</strong>: the address · <strong>Input Format</strong>:{" "}
          <code>wav</code>
        </li>
        <li>
          <strong>FFmpeg Options</strong>: <code>{quickProbe}</code>
        </li>
        <li>Mute desktop capture, or the stream gets the mix twice.</li>
      </ol>
      <div className="obsHead">
        <button
          data-id="obs-copy"
          disabled={!enabled}
          onClick={() => void copy("address")}
        >
          <Icon name="link" size={15} />
          {copied === "address" ? "Address copied" : "Copy OBS address"}
        </button>
        <button data-id="obs-copy-options" onClick={() => void copy("options")}>
          {copied === "options" ? "Options copied" : "Copy FFmpeg options"}
        </button>
      </div>
      {address && (enabled || address === quickProbe) && (
        <input
          aria-label={address === quickProbe ? "FFmpeg options" : "OBS address"}
          data-agent-secret
          value={address}
          readOnly
          onFocus={(e) => e.target.select()}
        />
      )}
      {s.obs?.missed ? (
        <p className="bad">
          OBS fell behind by {s.obs.missed * 10} ms. Check the recording for
          gaps.
        </p>
      ) : null}
      {error && <p className="bad">{error}</p>}
    </section>
  );
}

const audioTabs = ["devices", "master", "phones", "obs"] as const;
type AudioTab = (typeof audioTabs)[number];
const labels = {
  devices: "Devices",
  master: "Master EQ & gain",
  phones: "Speakers & headphones",
  obs: "OBS",
};

const audioIcons = {
  devices: "speaker",
  master: "waves",
  phones: "phones",
  obs: "signal",
} as const;

function OutputNav({
  s,
  tab,
  choose,
}: {
  s: Snapshot;
  tab: AudioTab;
  choose: (tab: AudioTab) => void;
}) {
  return (
    <div className="outputNav">
      <div className="audioTabs" role="tablist" aria-label="Audio destinations">
        {audioTabs.map((key) => (
          <button
            role="tab"
            type="button"
            key={key}
            data-id={
              key === "master" || key === "phones" ? "bus-" + key : key + "-tab"
            }
            id={key + "-tab"}
            aria-controls={key + "-panel"}
            aria-selected={tab === key}
            tabIndex={tab === key ? 0 : -1}
            onClick={() => choose(key)}
            onKeyDown={(e) => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key))
                return;
              e.preventDefault();
              const offset = e.key === "ArrowRight" ? 1 : -1;
              const next =
                e.key === "Home"
                  ? "devices"
                  : e.key === "End"
                    ? "obs"
                    : audioTabs[
                        (audioTabs.indexOf(key) + offset + audioTabs.length) %
                          audioTabs.length
                      ];
              choose(next);
              document.getElementById(next + "-tab")?.focus();
            }}
          >
            <Icon name={audioIcons[key]} size={16} />
            {labels[key]}
            {key === "obs" && s.obs && <i aria-label="Sending audio" />}
          </button>
        ))}
      </div>
      <span className="outputStatus" aria-label="Current output">
        {s.audio.detail}
      </span>
    </div>
  );
}

export function AudioSetup({
  s,
  close,
  initial,
}: { s: Snapshot; initial: AudioTab } & Close) {
  const [tab, choose] = useState<AudioTab>(initial);

  const outputs = useAudioRoute(s, tab === "devices");
  return (
    <Pop title="Audio" close={close} closeId="bus-close" scrollBody>
      {outputs.prompt}
      <OutputNav s={s} tab={tab} choose={choose} />
      {(tab === "master" || tab === "phones") && (
        <OutputPanel key={tab} s={s} tab={tab} />
      )}
      <div
        role="tabpanel"
        id="obs-panel"
        aria-labelledby="obs-tab"
        hidden={tab !== "obs"}
      >
        {tab === "obs" && <ObsSetup s={s} />}
      </div>
      <div
        role="tabpanel"
        id="devices-panel"
        aria-labelledby="devices-tab"
        hidden={tab !== "devices"}
      >
        <OutputDevices s={s} outputs={outputs} close={close} />
      </div>
    </Pop>
  );
}

export function Help({
  close,
  edit = false,
}: {
  close: () => void;
  edit?: boolean;
}) {
  const [editing, set] = useState(edit);
  const map = useKeymap();
  const show = (id: CommandId) => labelFor(id, map) || "—";
  const forDeck = (i: number, command: Parameters<typeof deckKey>[1]) =>
    deckKey(i, command, map) || "—";
  const rows = [
    ["Play / pause", "Play"],
    ["Hold Cue", "Cue"],
    ["Headphone cue", "Phones"],
    ["Loop 4 bars", "Loop"],
    ["Back 8 bars", "Back"],
    ["Ahead 8 bars", "Ahead"],
    ["Nudge back / forward", "NudgeBack", "NudgeAhead"],
    ["Cut / open fader", "Fader"],
  ] as const;
  const lower = [0, 1, 2, 3];
  return (
    <Pop title="Keyboard shortcuts" close={close}>
      <div className="keyTabs" role="group" aria-label="Keyboard shortcuts">
        <button aria-pressed={!editing} onClick={() => set(false)}>
          Reference
        </button>
        <button
          aria-pressed={editing}
          data-id="edit-shortcuts"
          onClick={() => set(true)}
        >
          Edit shortcuts
        </button>
      </div>
      {editing ? (
        <ShortcutEditor />
      ) : (
        <>
          <div className="keys">
            <div>
              <span>Deck</span>
              {lower.map((i) => (
                <kbd key={i}>{i + 1}</kbd>
              ))}
            </div>
            <div>
              <span>Load selected track</span>
              {lower.map((i) => (
                <kbd key={i}>{keys.load(i) || "—"}</kbd>
              ))}
            </div>
            {rows.map(([what, cmd, also]) => (
              <div key={what}>
                <span>{what}</span>
                {lower.map((i) => (
                  <kbd key={i}>
                    {forDeck(i, cmd)}
                    {also && " / " + forDeck(i, also)}
                  </kbd>
                ))}
              </div>
            ))}
          </div>
          <div className="keyNotes">
            <p>
              <kbd>
                {[4, 5, 6, 7].map((i) => keys.load(i) || "—").join(" ")}
              </kbd>{" "}
              Load decks 5 to 8 · <kbd>{mac ? "Cmd" : "Ctrl"}</kbd> +{" "}
              <kbd>Alt</kbd> + key Control them
            </p>
            <p>
              <kbd>⇧</kbd> Shift · <kbd>{show("bass")}</kbd> Swap bass ·{" "}
              <kbd>{show("crossLeft")}</kbd> <kbd>{show("crossRight")}</kbd>{" "}
              Crossfader
            </p>
            <p>
              <kbd>{show("selectLeft")}</kbd> Next deck on left ·{" "}
              <kbd>{show("selectRight")}</kbd> Next deck on right
            </p>
            <p>
              <kbd>{show("search")}</kbd> Search · <kbd>{show("settings")}</kbd>{" "}
              Settings · <kbd>{show("help")}</kbd> Keyboard shortcuts
            </p>
            <p>
              <kbd>{show("findTrack")}</kbd> Find track ·{" "}
              <kbd>
                {["pane1", "pane2", "pane3", "pane4"]
                  .map((id) => show(id as CommandId))
                  .join(" ")}
              </kbd>{" "}
              Choose pane ·{" "}
              <kbd>
                {show("previousTrack")} {show("nextTrack")}
              </kbd>{" "}
              Select track
            </p>
            <p>
              <kbd>Ctrl +</kbd> Larger text · <kbd>Ctrl −</kbd> Smaller text ·{" "}
              <kbd>Ctrl 0</kbd> Follow Windows
            </p>
            <p>
              <kbd>Drag</kbd> Scrub · <kbd>Scroll</kbd> Zoom · <kbd>⇧ Drag</kbd>{" "}
              Seek freely · <kbd>Double-click</kbd> Reset
            </p>
          </div>
        </>
      )}
    </Pop>
  );
}
