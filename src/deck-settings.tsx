import { useEffect, useState } from "react";
import { complain, issue, send, type DeckSettings } from "./api";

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
          settings.remember && active.length > 0 && active.length < 4;
        return (
          <label key={key}>
            {text} on load {some && <small>on {active.join(", ")}</small>}
            <input
              data-id={"load-" + key}
              type="checkbox"
              checked={settings.remember ? active.length === 4 : settings[key]}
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
      <p>
        {settings.remember
          ? "Each deck remembers Sync, Key lock, its pad page and crossfader side. Set either switch above to apply it to all decks on the next load."
          : "Use these defaults for all decks. Every session starts with fresh pad pages and routing."}
      </p>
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
        Double-click or Shift-click to fill an empty deck first. When full,
        reuse your playing deck with its fader at zero, then your stopped deck
        with the most time in the mix.
      </p>
      <details>
        <summary>Advanced</summary>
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
          While playing, keep the current audio going. After this time, click
          the marker to jump.
        </p>
        <label>
          Allow eject during playback
          <input
            data-id="live-eject"
            type="checkbox"
            checked={settings.live_eject}
            onChange={(e) => change("live_eject", e.currentTarget.checked)}
          />
        </label>
        <p>
          Solo mode only. Loading another track still requires pausing the deck
          first.
        </p>
      </details>
    </div>
  );
}
export function StemSettings({ settings }: { settings: DeckSettings }) {
  // Bytes in the Studio stems cache. Unset where stems are unavailable.
  const [cache, measure] = useState<number>();
  const stemCache = (params?: { limit?: number; clear?: boolean }) =>
    send<number>("stem_cache", params).then(measure);
  useEffect(() => {
    stemCache().catch(() => measure(undefined));
  }, []);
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
      <p>
        Prepare tracks on this computer as audio loads. Rooms use Instant until
        everyone has matching Studio stems for the section.
      </p>
      {cache != null && (
        <details>
          <summary>Advanced · stem cache</summary>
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
        </details>
      )}
    </div>
  );
}
