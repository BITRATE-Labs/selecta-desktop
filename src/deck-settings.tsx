import { issue, type DeckSettings } from "./api";

export function DeckDefaults({ settings }: { settings: DeckSettings }) {
  const change = (setting: string, on: boolean) =>
    issue("deck_setting", { setting, on });
  return (
    <div className="deckDefaults">
      <strong>When loading a track</strong>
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
            {text} {some && <small>on {active.join(", ")}</small>}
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
      <label>
        Prepare Studio stems
        <input
          data-id="studio-stems"
          type="checkbox"
          checked={settings.studio}
          onChange={(e) => change("studio", e.currentTarget.checked)}
        />
      </label>
      <p>
        Offline practice only. Each local track starts preparing as it loads and
        uses Instant until a section is ready.
      </p>
    </div>
  );
}
