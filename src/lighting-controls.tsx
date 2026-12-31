import { Fragment, useMemo, useRef, useState } from "react";
import { Empty } from "./empty";
import {
  channelByte,
  channelLabel,
  parseProfile,
  profileKey,
  profileLimit,
  type LightingControl,
  type LightingProfile,
} from "./lighting-profile";
import type { LightingSession } from "./lighting-session";
import { readChannel, writeChannel } from "./lighting-wire";
import { localStorage } from "./window-storage";
import "./lighting-controls.css";

export function readProfile() {
  try {
    const text = localStorage.getItem(profileKey);
    if (text) return parseProfile(text);
  } catch {
    // A damaged file must not prevent access to the built-in controls.
  }
}

type Props = {
  session: LightingSession;
  patch?: LightingProfile;
  replace: (patch?: LightingProfile) => void;
  expanded: boolean;
  expand: (open: boolean) => void;
};

export function LightingPicker({
  session,
  patch,
  replace,
  expanded,
  expand,
}: Props) {
  const file = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const { enabled, overrides } = session.read().values;
  function change(next?: LightingProfile) {
    if (session.active() || !file.current) return;
    try {
      if (next) localStorage.setItem(profileKey, JSON.stringify(next));
      else localStorage.removeItem(profileKey);
      session.adjust({ overrides: undefined });
      replace(next);
      expand(!!next);
      setMessage("");
    } catch {
      setMessage("Couldn’t save the lighting profile.");
    }
  }
  async function open(input: HTMLInputElement) {
    const source = input.files?.[0];
    input.value = "";
    if (!source || loading || session.active()) return;
    setLoading(true);
    try {
      if (source.size > profileLimit) {
        setMessage("Choose a lighting profile under 128 KB.");
        return;
      }
      const next = parseProfile(await source.text());
      if (session.active()) setMessage("Stop DMX before switching profiles.");
      else change(next);
    } catch {
      setMessage("Choose a valid Selecta lighting profile (.json).");
    } finally {
      setLoading(false);
    }
  }
  return (
    <div className="lightingPicker">
      <input
        type="file"
        hidden
        ref={file}
        accept=".json"
        aria-label="Lighting profile"
        onChange={(event) => void open(event.currentTarget)}
      />
      {patch && (
        <div className="lightingOptions">
          <button aria-pressed={!expanded} onClick={() => expand(false)}>
            Room &amp; lasers
          </button>
          <button aria-pressed={expanded} onClick={() => expand(true)}>
            {patch.name}
          </button>
          {overrides && (
            <button onClick={() => session.adjust({ overrides: undefined })}>
              Release all
            </button>
          )}
        </div>
      )}
      {(!patch || expanded) && (
        <>
          {!enabled && (
            <div className="lightingFile">
              <button disabled={loading} onClick={() => file.current?.click()}>
                {patch ? "Replace profile…" : "Add lighting profile…"}
              </button>
              {patch && (
                <button disabled={loading} onClick={() => change()}>
                  Remove profile
                </button>
              )}
            </div>
          )}
          {patch ? (
            <p>Release a control to follow the world’s desk again.</p>
          ) : (
            !enabled && (
              <p>Extra controls need a matching receiver in the world.</p>
            )
          )}
        </>
      )}
      {message && <span role="alert">{message}</span>}
    </div>
  );
}

function Channel({
  control,
  byte,
  set,
}: {
  control: LightingControl;
  byte?: number;
  set: (value?: number) => void;
}) {
  const { label, options, initial } = control;
  const level = byte ?? channelByte(control, initial);
  const text = channelLabel(control, level);
  return (
    <div
      className="lightingChannel"
      data-held={byte !== undefined}
      data-fader={!options}
    >
      <div>
        <strong>{label}</strong>
        <span>{byte === undefined ? "World" : text}</span>
        {byte !== undefined ? (
          <button aria-label={"Release " + label} onClick={() => set()}>
            Release
          </button>
        ) : (
          !options && (
            <button
              aria-label={"Set " + label + " to " + text}
              onClick={() => set(level)}
            >
              Set {text}
            </button>
          )
        )}
      </div>
      {options ? (
        <div className="lightingOptions">
          {options.map((option, i) => (
            <button
              key={option}
              aria-pressed={byte !== undefined && text === option}
              onClick={() => set(channelByte(control, i))}
            >
              {option}
            </button>
          ))}
        </div>
      ) : (
        <input
          aria-label={label}
          type="range"
          min={0}
          max={255}
          value={level}
          aria-valuetext={byte === undefined ? "Following the world" : text}
          onChange={(event) => set(event.currentTarget.valueAsNumber)}
        />
      )}
    </div>
  );
}

export function LightingControls({
  session,
  patch,
}: {
  session: LightingSession;
  patch: LightingProfile;
}) {
  const [query, search] = useState("");
  const [chosen, choose] = useState(0);
  const { overrides } = session.read().values;
  const matches = useMemo(() => {
    if (!query.trim()) return patch.groups;
    const terms = query.toLowerCase().trim().split(/\s+/);
    return patch.groups.filter((group) => {
      const text = [
        group.bank,
        group.name,
        ...group.controls.flatMap((c) => [c.label, ...(c.options ?? [])]),
      ]
        .join(" ")
        .toLowerCase();
      return terms.every((term) => text.includes(term));
    });
  }, [patch, query]);
  const group = matches[chosen] ?? matches[0];
  return (
    <div className="lightingBanks">
      <input
        type="search"
        placeholder="Find a group or control"
        aria-label="Find a lighting control"
        value={query}
        onChange={(event) => {
          search(event.target.value);
          choose(0);
        }}
      />
      {group ? (
        <>
          <div
            key={query}
            className="lightingGroups"
            role="group"
            aria-label="Lighting groups"
          >
            {matches.map((row, i) => (
              <Fragment key={JSON.stringify([row.bank, row.name])}>
                {row.bank !== matches[i - 1]?.bank && <span>{row.bank}</span>}
                <button
                  aria-label={row.bank + " / " + row.name}
                  data-hint={row.bank + " / " + row.name}
                  aria-pressed={group === row}
                  onClick={() => choose(i)}
                >
                  <strong>{row.name}</strong>
                  {row.controls.some(
                    (c) => readChannel(overrides, c.channel) !== undefined,
                  ) && <i aria-label="Overridden" />}
                </button>
              </Fragment>
            ))}
          </div>
          <h3>{group.name}</h3>
          {group.controls.map((control) => (
            <Channel
              key={control.channel}
              control={control}
              byte={readChannel(overrides, control.channel)}
              set={(value) =>
                session.adjust({
                  overrides: writeChannel(
                    session.read().values.overrides,
                    patch.id,
                    control.channel,
                    value,
                  ),
                })
              }
            />
          ))}
        </>
      ) : (
        <Empty icon="search" name="No matches" />
      )}
    </div>
  );
}
