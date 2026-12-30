import { issue, send, complain, type Snapshot } from "./api";
import { useChoices } from "./control-choices";
import {
  setSetting,
  setSettings,
  settingsSaved,
  useSetting,
} from "./settings-store";
import type { Transport } from "./control-stats";
import { useState, type ReactNode } from "react";
import { DeckDemo, CueDemo, SyncDemo } from "./setup-demo";
import { Icon } from "./icons";

export type SetupTransport = {
  style: Transport;
  change: (style: Transport) => void;
};

const switches = [
  "smart_load",
  "snap_cue",
  "solo_fader",
  "phrase_call",
] as const;
function change(setting: (typeof switches)[number], on: boolean) {
  void issue("deck_setting", { setting, on });
}

function Choice({
  id,
  selected,
  title,
  detail,
  choose,
  children,
}: {
  id: string;
  selected: boolean;
  title: string;
  detail: string;
  choose: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" data-id={id} aria-pressed={selected} onClick={choose}>
      {children}
      <span className="setupLabel">
        <strong>{title}</strong>
        <small>{detail}</small>
        <span className="setupSelected" aria-hidden="true">
          {selected && <Icon name="check" />}
        </span>
      </span>
    </button>
  );
}

export function DeckButtons({ transport }: { transport: SetupTransport }) {
  return (
    <>
      <div className="setupStyles" role="group" aria-label="Button above Play">
        <Choice
          id="setup-deck-snap"
          selected={transport.style === "snap"}
          title="Smart Snap"
          detail="Jump so upcoming cue points land together. If the other deck is playing, this one starts too."
          choose={() => transport.change("snap")}
        >
          <DeckDemo snap />
        </Choice>
        <Choice
          id="setup-deck-cue"
          selected={transport.style === "wide"}
          title="CUE"
          detail="While paused, hold to play from your saved start point. Release to return to that cue."
          choose={() => transport.change("wide")}
        >
          <DeckDemo snap={false} />
        </Choice>
      </div>
      <SyncDemo />
    </>
  );
}

export function SetupCue({ s }: { s: Snapshot }) {
  const snap = !!s.deck_settings.snap_cue;
  return (
    <>
      <div
        className="setupStyles"
        role="group"
        aria-label="Controller CUE button"
      >
        <Choice
          id="setup-snap-cue"
          selected={snap}
          title="Smart Snap"
          detail="Tap CUE to move this track so its cue lands with one on the playing deck."
          choose={() => !snap && change("snap_cue", true)}
        >
          <CueDemo snap />
        </Choice>
        <Choice
          id="setup-preview-cue"
          selected={!snap}
          title="Cue preview"
          detail="Tap to pause and return to the cue. Hold while paused to preview from there."
          choose={() => snap && change("snap_cue", false)}
        >
          <CueDemo snap={false} />
        </Choice>
      </div>
      <label className="check">
        <input
          type="checkbox"
          data-id="setup-phrase-call"
          checked={!!s.deck_settings.phrase_call}
          onChange={(event) =>
            change("phrase_call", event.currentTarget.checked)
          }
        />
        Previous and Next jump 16 bars while playing. Pause to visit markers.
      </label>
    </>
  );
}

function Option({
  id,
  label,
  detail,
  on,
  disabled = false,
  toggle,
}: {
  id: string;
  label: string;
  detail: string;
  on: boolean;
  disabled?: boolean;
  toggle: (on: boolean) => void;
}) {
  return (
    <label className="check setupSmart">
      <input
        type="checkbox"
        data-id={id}
        checked={on}
        disabled={disabled}
        onChange={(event) => toggle(event.currentTarget.checked)}
      />
      <span>
        <strong>{label}</strong>
        <small>{detail}</small>
      </span>
    </label>
  );
}

export function FirstTrack({ s }: { s: Snapshot }) {
  const { firstAtZero } = useChoices();
  const autoplay = useSetting("load.practicePlay");
  const { smart_load: smart, solo_fader: lift } = s.deck_settings;
  return (
    <>
      <div className="setupOptions">
        <Option
          id="setup-smart-load"
          label="Smart Load"
          detail="If all decks are full, reuse a paused deck or one with its fader at zero. If music is playing, load muted."
          on={smart}
          toggle={(on) => change("smart_load", on)}
        />
        <Option
          id="setup-autoplay"
          label="Autoplay in Practice"
          detail={
            smart
              ? "Start the first track automatically when practicing alone."
              : "Turn on Smart Load to use Autoplay in Practice."
          }
          on={smart && autoplay}
          disabled={!smart}
          toggle={(on) => setSetting("load.practicePlay", on)}
        />
      </div>
      <h4>When nothing is playing</h4>
      <div className="setupOptions">
        <Option
          id="setup-zero"
          label="Start at 0:00"
          detail="Load the first track from the beginning, even if you’ve set a cue."
          on={firstAtZero}
          toggle={(on) => setSetting("load.firstAtZero", on)}
        />
        <Option
          id="setup-fader"
          label="Raise a closed fader"
          detail="When playing solo without a controller fader, open the channel on load or first Play."
          on={!!lift}
          toggle={(on) => change("solo_fader", on)}
        />
      </div>
    </>
  );
}

export function ExpressSetup({
  s,
  transport,
  finish,
}: {
  s: Snapshot;
  transport: SetupTransport;
  finish: () => void;
}) {
  const settings = s.deck_settings;
  const [saving, setSaving] = useState(false);
  async function choose(on: boolean) {
    if (saving) return;
    setSaving(true);
    try {
      setSettings({
        "load.mode": on,
        "load.assisted": false,
        "load.firstAtZero": on,
        "load.practicePlay": on,
      });
      transport.change(on ? "snap" : "wide");
      for (const setting of [...switches, "jog_breaks_sync", "sync"] as const) {
        const enabled =
          setting === "jog_breaks_sync" ? !on : setting === "sync" ? false : on;
        if (settings[setting] !== enabled)
          await send("deck_setting", { setting, on: enabled });
      }
      await settingsSaved();
      finish();
    } catch (e) {
      setSaving(false);
      complain(e);
    }
  }

  return (
    <div
      className="setupStyles setupPresets"
      role="group"
      aria-label="Express setup"
    >
      <button
        type="button"
        data-id="setup-selecta"
        disabled={saving}
        onClick={() => void choose(true)}
      >
        <span>
          <strong>Selecta</strong>
          <small>Our preferred setup</small>
        </span>
        <Icon name="arrow" />
      </button>
      <button
        type="button"
        data-id="setup-classic"
        disabled={saving}
        onClick={() => void choose(false)}
      >
        <span>
          <strong>Rekordbox-style</strong>
          <small>As close to Rekordbox as we can get</small>
        </span>
        <Icon name="arrow" />
      </button>
    </div>
  );
}
