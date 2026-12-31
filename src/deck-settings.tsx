import { setSetting, useSetting } from "./settings-store";
import { useEffect, useState } from "react";
import {
  complain,
  issue,
  onSettingsChanged,
  send,
  type DeckSettings,
} from "./api";

export function DeckDefaults({ settings }: { settings: DeckSettings }) {
  const practicePlay = useSetting("load.practicePlay");
  const change = (setting: string, on: boolean) =>
    issue("deck_setting", { setting, on });
  return (
    <div className="deckDefaults">
      {(["sync", "lock"] as const).map((key) => {
        const text = key === "sync" ? "Sync" : "Key lock";
        const active = settings.remember
          ? settings.last
              .map((d, i) => ((d[key] ?? settings[key]) ? String(i + 1) : ""))
              .filter(Boolean)
          : [];
        const some =
          settings.remember &&
          active.length > 0 &&
          active.length < settings.last.length;
        return (
          <label key={key}>
            {text} on load {some && <small>on {active.join(", ")}</small>}
            <input
              data-id={"load-" + key}
              type="checkbox"
              checked={
                settings.remember
                  ? active.length === settings.last.length
                  : settings[key]
              }
              ref={(el) => {
                if (el) el.indeterminate = some;
              }}
              onChange={(e) => change(key, e.currentTarget.checked)}
            />
          </label>
        );
      })}
      <label>
        Remember each deck
        <input
          data-id="remember-decks"
          type="checkbox"
          checked={settings.remember}
          onChange={(e) => change("remember", e.currentTarget.checked)}
        />
      </label>
      <label>
        Smart deck loading
        <input
          data-id="smart-load"
          type="checkbox"
          checked={settings.smart_load}
          onChange={(e) => change("smart_load", e.currentTarget.checked)}
        />
      </label>
      <p>
        If every deck is full, double-click a track to reuse a paused deck or
        one with its fader at zero. If another track is playing, the new track
        starts muted.
      </p>
      {settings.smart_load && (
        <>
          <label>
            Autoplay in Practice
            <input
              type="checkbox"
              data-id="practice-play"
              checked={practicePlay}
              onChange={(e) =>
                setSetting("load.practicePlay", e.currentTarget.checked)
              }
            />
          </label>
          <p>
            Double-click to start a track when you’re practicing alone and
            nothing is playing.
          </p>
        </>
      )}
      <label>
        Raise a closed fader when playing solo
        <input
          type="checkbox"
          data-id="solo-fader"
          checked={!!settings.solo_fader}
          onChange={(e) => change("solo_fader", e.currentTarget.checked)}
        />
      </label>
      <p>
        Without a controller fader, the channel opens on load or first Play if
        nothing else is playing. Moving it yourself cancels the lift.
      </p>
      <label>
        Turn off Sync when I turn the jog wheel
        <input
          data-id="jog-breaks-sync"
          type="checkbox"
          checked={settings.jog_breaks_sync}
          onChange={(e) => change("jog_breaks_sync", e.currentTarget.checked)}
        />
      </label>
    </div>
  );
}
/** Ejecting a live deck always has its own control. */
export function DeckAdvanced({ settings }: { settings: DeckSettings }) {
  const change = (setting: string, on: boolean) =>
    issue("deck_setting", { setting, on });
  return (
    <div className="deckDefaults">
      <label>
        Skip confirmation when ejecting a playing track (no other DJ)
        <input
          data-id="live-eject"
          type="checkbox"
          checked={settings.live_eject}
          onChange={(e) => change("live_eject", e.currentTarget.checked)}
        />
      </label>
    </div>
  );
}
export function StemSettings({ settings }: { settings: DeckSettings }) {
  return (
    <div className="deckDefaults">
      <label>
        Prepare Studio stems
        <input
          data-id="studio-stems"
          type="checkbox"
          checked={settings.studio}
          onChange={(e) =>
            issue("deck_setting", {
              setting: "studio",
              on: e.currentTarget.checked,
            })
          }
        />
      </label>
    </div>
  );
}
export function StemCache({ settings }: { settings: DeckSettings }) {
  // Bytes in the Studio stems cache. Unset where stems are unavailable.
  const [cache, measure] = useState<number>();
  const stemCache = (params?: { limit?: number; clear?: boolean }) =>
    send<number>("stem_cache", params).then(measure);
  useEffect(() => {
    const read = () => void stemCache().catch(() => measure(undefined));
    read();
    // An agent may lower the limit, which deletes stems.
    return onSettingsChanged(read);
  }, []);
  if (cache == null) return null;
  return (
    <div className="deckDefaults">
      <label>
        Studio stems cache
        <select
          data-id="stem-cache"
          value={settings.stem_cache}
          onChange={(e) =>
            stemCache({ limit: +e.currentTarget.value }).catch(complain)
          }
        >
          {[1, 2, 4, 8, 16, 0].map((gb) => (
            <option key={gb} value={gb}>
              {gb ? gb + " GB" : "No limit"}
            </option>
          ))}
        </select>
      </label>
      <p>
        {(cache / 2 ** 30).toFixed(1)} GB used{" "}
        <button
          data-id="stem-cache-clear"
          onClick={() => stemCache({ clear: true }).catch(complain)}
        >
          Clear cache
        </button>
      </p>
    </div>
  );
}
