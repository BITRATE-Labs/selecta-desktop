import { useEffect, useState } from "react";
import { complain, send } from "./api";
import { Row, label } from "./settings-rows";

const key = "discord.activity";
const options = ["Off", "On", "On + track"];
const states = {
  idle: "Connecting…",
  connecting: "Connecting…",
  offline: "Discord unavailable",
  live: "Connecting…",
};
type Presence = {
  available: boolean;
  preferences: { enabled: boolean; tracks: boolean };
  status: keyof typeof states;
  /** What Discord accepted, under the app's name. */
  shown: string[] | null;
};

export function DiscordActivity() {
  const [value, set] = useState<Presence>();
  const [busy, pending] = useState(false);
  const active = value?.available && value.preferences.enabled;
  useEffect(() => {
    if (busy) return;
    let stopped = false;
    let timer = 0;
    async function read() {
      try {
        const next = await send<Presence>("discord_activity");
        if (stopped || !next) return;
        set(next);
        if (next.available && next.preferences.enabled)
          timer = window.setTimeout(read, 3000);
      } catch (e) {
        if (!stopped) complain(e);
      }
    }
    void read();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [busy]);

  async function choose(index: number) {
    pending(true);
    try {
      set(
        await send<Presence>("discord_activity", {
          preferences: { enabled: index !== 0, tracks: index === 2 },
        }),
      );
    } catch (e) {
      complain(e);
    } finally {
      pending(false);
    }
  }
  if (!value) return null;
  const current = active ? (value.preferences.tracks ? 2 : 1) : 0;
  return (
    <Row id={key}>
      <div className="settingLine discordActivity">
        <span>
          {label(key)}
          {!value.available && <small>Unavailable in this build</small>}
        </span>
        {value.available && (
          <div className="discordModes" role="group" aria-label={label(key)}>
            {options.map((name, index) => (
              <button
                key={name}
                type="button"
                disabled={busy}
                className={current === index ? "primary" : ""}
                aria-pressed={current === index}
                onClick={() => void choose(index)}
              >
                {name}
              </button>
            ))}
          </div>
        )}
        {active && (
          <small role="status" data-agent-secret>
            {value.shown
              ? ["On Discord: Selecta", ...value.shown].join(" · ")
              : states[value.status]}
          </small>
        )}
      </div>
    </Row>
  );
}
