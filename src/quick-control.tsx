import { useState } from "react";
import { issue, type DeckSettings } from "./api";
import type { Layout, Update } from "./layout";
import type { Found } from "./settings";
import { rules } from "./settings-registry";
import { setSetting, useSetting } from "./settings-store";

export type QuickPreferences = {
  layout: Layout;
  patch: Update;
  decks: DeckSettings;
};

const flags = [
  "load.practicePlay",
  "load.firstAtZero",
  "load.muted",
  "load.offMaster",
  "controller.ghosts",
  "controller.selectNext",
  "controller.smartSwap",
] as const;
const controls = [
  "snap_cue",
  "phrase_call",
  "smart_load",
  "solo_fader",
  "match_loudness",
  "stop_memory",
  "stop_hot",
  "stop_loops",
  "stop_sections",
  "stop_phrases",
  "stop_notes",
] as const;
const sliders = [
  "overviewHeight",
  "waveHeight",
  "playhead",
  "trackOffset",
] as const;

type Props = {
  setting: Found;
  prefs: QuickPreferences;
  active: boolean;
  select: () => void;
};
function Toggle({
  setting,
  active,
  select,
  on,
  change,
}: Props & {
  on: boolean;
  change: (next: boolean) => void | Promise<unknown>;
}) {
  const [pending, wait] = useState(false);
  return (
    <button
      type="button"
      data-id={"quick-toggle-" + setting.key}
      className="quickToggle"
      aria-label={setting.label}
      role="switch"
      aria-checked={on}
      aria-disabled={pending}
      tabIndex={active ? 0 : -1}
      onFocus={select}
      onMouseDown={(e) => e.preventDefault()}
      onClick={async (e) => {
        if (pending || e.detail > 1) return;
        select();
        wait(true);
        try {
          await change(!on);
        } finally {
          wait(false);
        }
      }}
    >
      <span aria-hidden>{on ? "On" : "Off"}</span>
      <i aria-hidden />
    </button>
  );
}

function LocalToggle(props: Props & { name: (typeof flags)[number] }) {
  const on = useSetting(props.name);
  return (
    <Toggle
      {...props}
      on={on}
      change={(value) => setSetting(props.name, value)}
    />
  );
}

function Adjust({
  setting,
  prefs: { layout, patch },
  active,
  select,
  name,
}: Props & { name: (typeof sliders)[number] }) {
  const rule = rules[setting.key];
  const value = layout[name];
  const unit = name === "waveHeight" ? "px" : "%";
  const sizing = name === "overviewHeight" || name === "waveHeight";
  const disabled =
    (sizing && layout.locked) ||
    (name === "overviewHeight" && !layout.overview);
  return (
    <label
      className="quickRange"
      data-hint={
        disabled
          ? layout.locked
            ? "Sizes are locked"
            : "Show the whole track first"
          : undefined
      }
    >
      <input
        type="range"
        data-id={"quick-control-" + setting.key}
        tabIndex={active ? 0 : -1}
        aria-label={setting.label}
        aria-valuetext={value + unit}
        min={rule.min}
        max={rule.max}
        value={value}
        disabled={disabled}
        onFocus={select}
        onChange={(e) => patch({ [name]: e.currentTarget.valueAsNumber })}
      />
      <span aria-hidden>
        {value}
        {unit}
      </span>
    </label>
  );
}

// Only expose simple controls here. More consequential actions still open
// their original flow, including reviews, confirmations and permissions.
export function QuickControl(props: Props) {
  const {
    setting: { key, field },
    prefs: { decks, layout, patch },
  } = props;
  if (field)
    return (
      <Toggle
        {...props}
        on={layout[field]}
        change={(value) => patch({ [field]: value })}
      />
    );
  const name = flags.find((f) => f === key);
  if (name) return <LocalToggle {...props} name={name} />;
  const control = controls.find((f) => f === key);
  if (control)
    return (
      <Toggle
        {...props}
        on={decks[control] ?? control.startsWith("stop_")}
        change={(on) => issue("deck_setting", { setting: control, on })}
      />
    );
  const value = sliders.find((k) => "view." + k === key);
  return value ? <Adjust {...props} name={value} /> : null;
}
