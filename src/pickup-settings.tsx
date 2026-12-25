import { browserMusic } from "./browser-music";
import { useState, useEffect } from "react";
import {
  send,
  complain,
  type Midi,
  type PickupPreferences,
  type PickupMode,
} from "./api";
import { bindingName } from "./midi-targets";
import { useChoices, changeChoices } from "./control-choices";
import { startPoints, type Policy } from "./pickup-rules";
import { chooseMode, startChoice, type StartChoice } from "./start-choice";
import "./pickup.css";

const presets = {
  assist: [
    "Assisted",
    "Selecta can move controls. Hardware takes over immediately.",
  ],
  manual: [
    "Manual",
    "Mouse edits stay available. Move the hardware to the live value to take over.",
  ],
  hardware: [
    "Hardware only",
    "Only the controller moves mapped knobs and faders. Sync can still follow another deck.",
  ],
};
const options = Object.entries(presets).map(([key, [name]]) => (
  <option value={key} key={key}>
    {name}
  </option>
));
const channels = ["fader", "trim", "high", "mid", "low", "color", "pitch"];
const keys = [
  ..."abcdefgh".split("").flatMap((d) => channels.map((k) => d + "." + k)),
  ...[
    "cross",
    "master",
    "blend",
    "phones",
    "samplelevel",
    "beatdepth",
    "booth",
    "miclow",
    "michigh",
    "miclevel",
  ].map((k) => "mix." + k),
];
const modes = (
  <>
    <option value="instant">Instant</option>
    <option value="catch">Catch</option>
  </>
);
/** Smart deck loading closes the fader on a double-click. */
const faderText = (smart: boolean) =>
  "start in sync at the current fader level." +
  (smart ? " A double-click lowers the fader to zero." : "");
export function LiveLoadChoice({ smart }: { smart: boolean }) {
  const { live, mute } = useChoices();
  return (
    <div className="setupLiveLoad">
      <button
        type="button"
        className="liveLoadToggle"
        aria-label="Live load"
        aria-pressed={live}
        aria-describedby="live-load-description"
        onClick={() => changeChoices({ live: !live })}
      >
        Live load <span aria-hidden="true">{live ? "On" : "Off"}</span>
      </button>
      <small id="live-load-description">
        {!live
          ? "Tracks load paused. Press Play when you’re ready."
          : mute
            ? "When another deck is playing, matched tracks start in sync with the fader down."
            : "When another deck is playing, matched tracks " +
              faderText(smart)}
      </small>
    </div>
  );
}

export function LoadOptions({
  wizard = false,
  smart,
}: {
  wizard?: boolean;
  smart: boolean;
}) {
  const p = useChoices();
  const { mode, start } = startChoice(p);
  return (
    <>
      {wizard && <LiveLoadChoice smart={smart} />}
      <div className="pickupSettings">
        {(!wizard || !p.live) && (
          <>
            <label>
              Track loading
              <select
                aria-label="Track loading"
                value={mode}
                onChange={(e) =>
                  chooseMode(e.currentTarget.value as StartChoice["mode"])
                }
              >
                <option value="classic">Rekordbox-style</option>
                <option value="assisted">Assisted</option>
                {!wizard && <option value="auto">Automatic (Live load)</option>}
              </select>
            </label>
            <small>
              {mode === "classic"
                ? "Load paused at the usual cue."
                : mode === "assisted"
                  ? "Prepare the start point and wait for Play."
                  : p.mute
                    ? "Matched tracks start in sync with the fader down."
                    : "Matched tracks " + faderText(smart)}
            </small>
          </>
        )}
        {mode !== "classic" && (
          <label>
            {p.live ? "Preferred start" : "Start at"}
            <select
              aria-label="Track start point"
              value={start}
              onChange={(e) =>
                changeChoices({
                  start: e.currentTarget.value as StartChoice["start"],
                })
              }
            >
              {Object.entries(startPoints).map(([value, label]) => (
                <option value={value} key={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        {p.live && (
          <small>
            {start === "drop"
              ? "Live load uses the shortest lead-in. Saved mixes take priority."
              : "Live load can start later to align drops. Saved mixes take priority."}
          </small>
        )}
      </div>
      {!wizard && (
        <label className="check">
          <input
            type="checkbox"
            checked={p.firstAtZero}
            onChange={(e) => changeChoices({ firstAtZero: e.target.checked })}
          />
          Start at 0:00 when no other deck is playing
        </label>
      )}
      {p.live && (
        <label className="check">
          <input
            type="checkbox"
            checked={p.mute}
            onChange={(e) => changeChoices({ mute: e.target.checked })}
          />
          <span>
            Start muted
            {wizard && <small>Lower the channel fader to zero on load.</small>}
          </span>
        </label>
      )}
    </>
  );
}
export function PickupSettings({ wizard = false }: { wizard?: boolean }) {
  const p = useChoices();
  const [prefs, set] = useState<PickupPreferences>();
  const [key, choose] = useState("a.fader");
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  useEffect(() => {
    let current = true;
    void send<Midi>("midi").then(
      (m) => {
        if (current) set(m.pickup ?? { mode: "instant", overrides: {} });
      },
      () => {
        if (current) warn("Controller preferences unavailable.");
      },
    );
    return () => {
      current = false;
    };
  }, []);
  async function save(next: PickupPreferences, policy?: Policy) {
    if (busy) return;
    wait(true);
    warn("");
    try {
      await send("midi_pickup", next);
      set(next);
      if (policy) changeChoices({ policy, custom: {} });
    } catch (e) {
      warn("Could not save controller preferences.");
      complain(e);
    } finally {
      wait(false);
    }
  }
  const custom =
    Object.keys(p.custom).length ||
    Object.keys(prefs?.overrides ?? {}).length ||
    (prefs && prefs.mode !== (p.policy === "manual" ? "catch" : "instant"));
  const selector = (
    <label>
      Controller preset
      <select
        aria-label="Controller preset"
        disabled={!prefs || busy}
        value={custom ? "custom" : p.policy}
        onChange={(e) => {
          const policy = e.currentTarget.value as Policy;
          void save(
            { mode: policy === "manual" ? "catch" : "instant", overrides: {} },
            policy,
          );
        }}
      >
        {custom ? (
          <option disabled value="custom">
            Custom
          </option>
        ) : null}
        {options}
      </select>
    </label>
  );
  return (
    <div className="pickupSettings">
      {selector}
      <small>
        {custom
          ? "Individual choices saved. Choosing a preset replaces them."
          : presets[p.policy][1]}
      </small>
      <small>
        In a room with other DJs, faders, EQ, filter, trim, crossfader and
        master always use Catch.
      </small>
      {error && <p role="alert">{error}</p>}
      {!wizard && prefs && (
        <>
          <label className="check">
            <input
              type="checkbox"
              checked={p.ghosts}
              onChange={(e) => changeChoices({ ghosts: e.target.checked })}
            />
            Show physical positions in red when they differ
          </label>
          <details>
            <summary>Knobs and faders</summary>
            <p>
              Instant follows the next movement. Catch waits until the
              controller reaches the live value.
            </p>
            <label>
              Default pickup
              <select
                value={prefs.mode}
                disabled={busy}
                onChange={(e) =>
                  void save({
                    ...prefs,
                    mode: e.currentTarget.value as PickupMode,
                  })
                }
              >
                {modes}
              </select>
            </label>
            <label>
              Control
              <select
                value={key}
                onChange={(e) => choose(e.currentTarget.value)}
              >
                {keys
                  .filter(
                    (k) =>
                      !browserMusic.selectaMidi || !/^mix\.(booth|mic)/.test(k),
                  )
                  .map((k) => (
                    <option key={k} value={k}>
                      {bindingName(k)}
                      {p.custom[k] || prefs.overrides[k] ? " *" : ""}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Who can move it
              <select
                value={p.custom[key] ?? ""}
                disabled={busy}
                onChange={(e) => {
                  const custom = { ...p.custom };
                  const v = e.currentTarget.value as Policy;
                  if (v) custom[key] = v;
                  else delete custom[key];
                  changeChoices({ custom });
                }}
              >
                <option value="">Default ({presets[p.policy][0]})</option>
                {options}
              </select>
            </label>
            <label>
              Pickup
              <select
                value={prefs.overrides[key] ?? ""}
                disabled={busy}
                onChange={(e) => {
                  const overrides = { ...prefs.overrides };
                  const v = e.currentTarget.value as PickupMode;
                  if (v) overrides[key] = v;
                  else delete overrides[key];
                  void save({ ...prefs, overrides });
                }}
              >
                <option value="">Default ({prefs.mode})</option>
                {modes}
              </select>
            </label>
            {key.endsWith(".pitch") && (
              <small>
                Sync changes playback speed independently of the parked slider.
                After Sync, use the amber pickup mark.
              </small>
            )}
          </details>
        </>
      )}
    </div>
  );
}
