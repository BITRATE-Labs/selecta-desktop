import { useState } from "react";
import type { Friend, ShareRule, SharingState } from "./sharing";
import { Pop } from "./widgets";
import "./sharing-panel.css";

const columns = [
  ["browse", "Browse"],
  ["preview", "Preview"],
  ["dj", "DJ"],
  ["download", "Download"],
  ["contribute", "Add tracks"],
] as const;
const blocked = {
  browse: false,
  preview: false,
  dj: false,
  download: false,
  contribute: false,
};
const fingerprint = (key: string) => key.slice(0, 6) + "…" + key.slice(-6);

export function SharingPanel({
  scope: initial,
  state,
  close,
  save,
}: {
  scope: string;
  state: SharingState;
  close: () => void;
  save: (rules: ShareRule[], friends: Friend[]) => Promise<void>;
}) {
  const [scope, setScope] = useState(initial);
  const [rules, setRules] = useState(state.rules);
  const [friends, setFriends] = useState(state.friends);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const visible = columns.filter(
    ([key]) => scope.startsWith("mine-") || key !== "contribute",
  );
  const devices = new Map(state.friends.map((f) => [f.device, f.name]));
  for (const p of state.people) if (p.device) devices.set(p.device, p.name);
  for (const r of rules) {
    if (!r.audience.startsWith("device:")) continue;
    const key = r.audience.slice(7);
    if (!devices.has(key)) devices.set(key, "Saved device");
  }

  async function apply() {
    setSaving(true);
    setError("");
    try {
      await save(rules, friends);
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  }

  function groups(device?: string) {
    const friend = friends.find((f) => f.device === device);
    return [
      ...(friend?.trusted ? ["trusted"] : []),
      ...(friend ? ["friends"] : []),
      "room",
    ];
  }

  function row(
    name: string,
    audiences: string[],
    detail?: string,
    device?: string,
  ) {
    const audience = audiences[0];
    const find = (key: string) =>
      audiences
        .map((a) => rules.find((r) => r.scope === key && r.audience === a))
        .find(Boolean);
    const current = find(scope);
    const explicit = current?.audience === audience;
    const effective = current ?? find("all") ?? blocked;
    const friend = friends.find((f) => f.device === device);
    const label = detail ? name + " " + detail : name;

    function replace(next?: typeof blocked) {
      const rest = rules.filter(
        (r) => r.scope !== scope || r.audience !== audience,
      );
      if (next) rest.push({ ...next, audience, scope });
      setRules(rest);
    }

    return (
      <tr key={audience} className={explicit ? "assigned" : "inherited"}>
        <th scope="row">
          <strong>{name}</strong>
          {detail && <small data-hint={device}>{detail}</small>}
          {device && (
            <select
              aria-label={"Saved device status for " + label}
              value={friend ? (friend.trusted ? "trusted" : "friend") : "none"}
              onChange={(e) => {
                const status = e.target.value;
                const next = friends.filter((f) => f.device !== device);
                if (status !== "none")
                  next.push({ device, name, trusted: status === "trusted" });
                setFriends(next);
              }}
            >
              <option value="none">Unsaved</option>
              <option value="friend">Saved device</option>
              <option value="trusted">Trusted device</option>
            </select>
          )}
        </th>
        {visible.map(([key, title]) => (
          <td key={key}>
            <input
              type="checkbox"
              aria-label={title + " for " + label}
              checked={effective[key]}
              onChange={(e) =>
                replace(
                  key === "browse" && !e.target.checked
                    ? blocked
                    : { ...effective, browse: true, [key]: e.target.checked },
                )
              }
            />
          </td>
        ))}
        <td>
          <select
            aria-label={"Access for " + label}
            value={
              explicit ? (effective.browse ? "custom" : "block") : "default"
            }
            onChange={(e) => {
              if (e.target.value === "default") replace();
              else
                replace(
                  e.target.value === "block"
                    ? blocked
                    : { ...effective, browse: true },
                );
            }}
          >
            <option value="default">Default</option>
            <option value="custom">Custom</option>
            <option value="block">Blocked</option>
          </select>
        </td>
      </tr>
    );
  }

  return (
    <Pop
      title="Sharing permissions"
      close={() => {
        if (!saving) close();
      }}
    >
      <fieldset
        className="sharingPanel"
        disabled={saving}
        onKeyDown={(e) => {
          if (saving && e.key === "Escape") e.preventDefault();
        }}
      >
        <label>
          Share from my library
          <select value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="all">All tracks</option>
            {state.lists.map((list) => (
              <option key={list.key} value={list.key}>
                {list.title}
              </option>
            ))}
          </select>
        </label>
        <p>
          Playlist rules apply first. Even if you hide a playlist, people can
          still access songs you share through All tracks. Private locks always
          apply.
        </p>
        <div className="sharingScroll">
          <table aria-label="Sharing permissions">
            <thead>
              <tr>
                <th scope="col">Audience</th>
                {visible.map(([key, title]) => (
                  <th key={key} scope="col">
                    {title}
                  </th>
                ))}
                <th scope="col">Access</th>
              </tr>
            </thead>
            <tbody>
              {row("Trusted devices", ["trusted", "friends", "room"])}
              {row(
                "All saved devices",
                ["friends", "room"],
                "Includes trusted devices",
              )}
              {row("All room DJs", ["room"], "Includes future rooms")}
            </tbody>
            {!!state.people.length && (
              <tbody>
                <tr>
                  <th colSpan={visible.length + 2}>This session only</th>
                </tr>
                {state.people.map((p) =>
                  row(
                    p.name,
                    [
                      "guest:" + p.role,
                      ...(p.device ? ["device:" + p.device] : []),
                      ...groups(p.device),
                    ],
                    p.device
                      ? fingerprint(p.device) + " · " + p.role
                      : "Guest · " + p.role,
                  ),
                )}
              </tbody>
            )}
            <tbody>
              <tr>
                <th colSpan={visible.length + 2}>
                  Saved devices · Applies across your library
                </th>
              </tr>
              {!devices.size && (
                <tr>
                  <td colSpan={visible.length + 2}>
                    Connect with someone in a room to add a verified device.
                  </td>
                </tr>
              )}
              {Array.from(devices, ([key, name]) =>
                row(
                  name,
                  ["device:" + key, ...groups(key)],
                  fingerprint(key),
                  key,
                ),
              )}
            </tbody>
          </table>
        </div>
        <p>
          Compare fingerprints before trusting a device. Your fingerprint is{" "}
          <small data-hint={state.device}>
            {state.device ? fingerprint(state.device) : "unavailable"}
          </small>
          .
        </p>
        <p>
          Default follows the first matching rule for the session, device,
          trusted devices, saved devices or room. Clearing Browse blocks access.
        </p>
        <p className="sharingNotice">
          DJ playback shares audio with the room. Add tracks uses matching files
          already in your library. Downloaded copies are permanent.
        </p>
        {error && <p role="alert">{error}</p>}
        <div className="sharingActions">
          <button onClick={close}>Cancel</button>
          <button className="primary" onClick={apply}>
            {saving ? "Saving…" : "Save changes"}
          </button>
        </div>
      </fieldset>
    </Pop>
  );
}
