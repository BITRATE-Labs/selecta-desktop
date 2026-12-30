import { browserMusic } from "./browser-music";
import { useState, useEffect } from "react";
import {
  send,
  complain,
  type Midi,
  type PickupPreferences,
  type PickupMode,
} from "./api";
import { InputCurve } from "./input-curve";
import { bindingName } from "./midi-targets";
import { useChoices, changeChoices } from "./control-choices";
import { startPoints, type Policy } from "./pickup-rules";
import { chooseMode, startChoice, type StartChoice } from "./start-choice";
import "./pickup.css";
import { useNativeSetting } from "./settings-store";

const presets = {
  assist: "Assisted · instant",
  manual: "Manual · catch",
  hardware: "Hardware only",
};
const pickupHelp = {
  assist:
    "Selecta can adjust knobs and faders. Move one to take over immediately.",
  manual:
    "You control the levels. Move a knob or fader to its on-screen position to take over.",
  hardware:
    "Only your controller can move its assigned knobs and faders. They respond immediately.",
};
const options = Object.entries(presets).map(([key, name]) => (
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
// Loading then goes straight on air.
const airing = "Tracks start on load, at the current fader level.";
function LiveLoadChoice() {
  const { live, mute, assisted } = useChoices();
  const detail = mute
    ? "Matched tracks start in sync with the fader down."
    : "Matched tracks start in sync at the current fader level.";
  const paused = assisted
    ? "Assisted waits at your chosen start point until you press Play."
    : "Rekordbox-style waits at the track’s cue point until you press Play.";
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
      <small id="live-load-description">{live ? detail : paused}</small>
    </div>
  );
}

export function LoadOptions({ wizard = false }: { wizard?: boolean }) {
  const p = useChoices();
  const { mode, start } = startChoice(p);
  return (
    <>
      {wizard && <LiveLoadChoice />}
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
            {mode === "auto" && !p.mute && <small>{airing}</small>}
          </>
        )}
        {mode !== "classic" && (
          <label>
            {p.live ? "Fallback start" : "Start at"}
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
      {p.live && !wizard && (
        <label className="check">
          <input
            type="checkbox"
            checked={p.leadIn}
            onChange={(e) => changeChoices({ leadIn: e.target.checked })}
          />
          Live load one phrase before the incoming drop
        </label>
      )}
      {p.live && (
        <label className="check">
          <input
            type="checkbox"
            checked={p.mute}
            onChange={(e) => changeChoices({ mute: e.target.checked })}
          />
          {wizard ? (
            <span>
              Smart mute
              <small>
                Live Load and waveform snaps start with the fader down. Raise it
                when you’re ready.
              </small>
            </span>
          ) : (
            "Smart mute"
          )}
        </label>
      )}
    </>
  );
}
function customPickup(
  p: ReturnType<typeof useChoices>,
  prefs: PickupPreferences | undefined,
) {
  return (
    Object.keys(p.custom).length ||
    Object.keys(prefs?.overrides ?? {}).length ||
    (prefs && prefs.mode !== (p.policy === "manual" ? "catch" : "instant"))
  );
}

function pickupDescription(wizard: boolean, custom: boolean, policy: Policy) {
  if (!wizard && !custom) return null;
  return (
    <small id={wizard ? "setup-pickup-help" : undefined}>
      {custom
        ? "Choosing a preset replaces your custom choices."
        : pickupHelp[policy]}
    </small>
  );
}

export function PickupSettings({ wizard = false }: { wizard?: boolean }) {
  const p = useChoices();
  const [initial, set] = useState<PickupPreferences>();
  const mode = useNativeSetting("pickup.mode") as PickupMode | undefined;
  const overrides = useNativeSetting("pickup.overrides") as
    PickupPreferences["overrides"] | undefined;
  const curves = useNativeSetting(
    "pickup.curves",
  ) as PickupPreferences["curves"];
  const prefs = mode && overrides ? { mode, overrides, curves } : initial;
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
  const custom = customPickup(p, prefs);
  const selector = (
    <label>
      Controller preset
      <select
        aria-label="Controller preset"
        aria-describedby={wizard ? "setup-pickup-help" : undefined}
        disabled={!prefs || busy}
        value={custom ? "custom" : p.policy}
        onChange={(e) => {
          const policy = e.currentTarget.value as Policy;
          void save(
            {
              mode: policy === "manual" ? "catch" : "instant",
              overrides: {},
              curves: prefs?.curves,
            },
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
      {pickupDescription(wizard, !!custom, p.policy)}
      {error && <p role="alert">{error}</p>}
      {!wizard && prefs && (
        <>
          <label className="check">
            <input
              type="checkbox"
              checked={p.ghosts}
              onChange={(e) => changeChoices({ ghosts: e.target.checked })}
            />
            Show physical positions when they differ
          </label>
          {p.ghosts && (
            <div className="pickupLegend">
              <small data-pickup="catch">Catch · Match first</small>
              <small data-pickup="instant">Instant · Moves immediately</small>
            </div>
          )}
          <label className="check">
            <input
              type="checkbox"
              checked={p.selectNext}
              onChange={(e) => changeChoices({ selectNext: e.target.checked })}
            />
            Select the next track after loading
          </label>
          <details>
            <summary>Knobs and faders</summary>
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
                      {p.custom[k] || prefs.overrides[k] || prefs.curves?.[k]
                        ? " *"
                        : ""}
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
                <option value="">Default ({presets[p.policy]})</option>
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
            <InputCurve
              key={key}
              control={key}
              value={prefs.curves?.[key]}
              disabled={busy}
              apply={(points) => {
                const curves = { ...prefs.curves };
                if (points) curves[key] = points;
                else delete curves[key];
                void save({ ...prefs, curves });
              }}
            />
          </details>
        </>
      )}
    </div>
  );
}
