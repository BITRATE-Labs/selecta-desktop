import { useEffect, useState } from "react";
import {
  complain,
  issue,
  onSettingsChanged,
  send,
  type DeckSettings,
} from "./api";

export function DeckDefaults({ settings }: { settings: DeckSettings }) {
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
      <p>Each deck keeps its Sync, Key lock, pad page and crossfader side.</p>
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
        Double-click fills an empty deck first, then your quietest deck, and
        lowers its fader to zero.
      </p>
    </div>
  );
}
/** Advanced deck options: room seeks and live eject. */
export function DeckAdvanced({ settings }: { settings: DeckSettings }) {
  const change = (setting: string, on: boolean) =>
    issue("deck_setting", { setting, on });
  return (
    <div className="deckDefaults">
      <label>
        Wait for room audio
        <select
          value={settings.seek_timeout_ms ?? 2000}
          onChange={(e) =>
            void issue("deck_setting", {
              setting: "seek_timeout_ms",
              value: Number(e.currentTarget.value),
            })
          }
        >
          <option value={0}>Always confirm</option>
          {[500, 1000, 2000, 3000, 5000].map((ms) => (
            <option key={ms} value={ms}>
              {ms / 1000} s
            </option>
          ))}
        </select>
      </label>
      <p>
        While playing, keep the current audio going. After this time, click the
        marker to jump.
      </p>
      <label>
        Skip confirmation when ejecting a playing track
        <input
          data-id="live-eject"
          type="checkbox"
          checked={settings.live_eject}
          onChange={(e) => change("live_eject", e.currentTarget.checked)}
        />
      </label>
      <p>Solo mode only. Paused tracks always eject immediately.</p>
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
      <p>Uses this computer as tracks load.</p>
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
        {(cache / 2 ** 30).toFixed(1)} GB used. Sections used longest ago go
        first. Tracks on a deck stay.{" "}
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
