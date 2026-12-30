import { useState } from "react";
import type { Friend, ShareRule, SharingState } from "./sharing";
import { Pop } from "./widgets";
import { SharingScope } from "./sharing-scope";
import { PlaylistSharing } from "./playlist-sharing";
import { browserMusic } from "./browser-music";
import "./sharing-panel.css";

const columns = [
  ["browse", "Browse"],
  ["preview", "Preview"],
  ["dj", "DJ"],
  ["download", "Download"],
  ["contribute", "Add tracks"],
  ["organize", "Reorder & remove"],
] as const;
const blocked = {
  browse: false,
  preview: false,
  dj: false,
  download: false,
  contribute: false,
  organize: false,
};
const fingerprint = (key: string) => key.slice(0, 6) + "…" + key.slice(-6);

function downloadRows(
  rules: ShareRule[],
  state: SharingState,
  devices: Map<string, string>,
) {
  const names = new Map<string, string>([
    ["trusted", "Trusted devices"],
    ["friends", "All saved devices"],
    ["room", "All room DJs, including future rooms"],
    ["here", "Everyone in this room"],
  ]);
  const lists = new Map(state.lists.map((list) => [list.key, list.title]));
  for (const p of state.people)
    names.set("guest:" + p.role, p.name + " · This room");
  for (const [id, name] of devices)
    names.set("device:" + id, name + " · " + fingerprint(id));
  return rules
    .filter((r) => r.download)
    .map(({ audience, scope }) => (
      <li key={JSON.stringify([scope, audience])}>
        <strong>
          {scope === "all"
            ? "All tracks"
            : (lists.get(scope) ?? "Unavailable playlist")}
        </strong>
        {" · "}
        {names.get(audience) ?? "Unavailable device"}
      </li>
    ));
}

function knownDevices(state: SharingState, rules: ShareRule[]) {
  const devices = new Map(state.friends.map((f) => [f.device, f.name]));
  for (const p of state.people) if (p.device) devices.set(p.device, p.name);
  for (const r of rules) {
    if (!r.audience.startsWith("device:")) continue;
    const key = r.audience.slice(7);
    if (!devices.has(key)) devices.set(key, "Saved device");
  }
  return devices;
}

function PlaylistAccess({ scope }: { scope: string }) {
  return (
    <>
      {scope !== "all" &&
        scope !== "mine-queue" &&
        !browserMusic.selectaService && (
          <PlaylistSharing key={scope} scope={scope} />
        )}
      {scope.startsWith("mine-") ? (
        <p>
          Changes go straight to this playlist. Removing an entry keeps the file
          in your library.
        </p>
      ) : (
        <p>Hidden playlists still share their songs through All tracks.</p>
      )}
    </>
  );
}
export function SharingPanel({
  scope: initial,
  state,
  close,
  save,
  stopContributions,
}: {
  stopContributions: () => Promise<void>;
  scope: string;
  state: SharingState;
  close: () => void;
  save: (
    rules: ShareRule[],
    friends: Friend[],
    downloads: boolean,
  ) => Promise<boolean>;
}) {
  const [scope, setScope] = useState(initial);
  const [rules, setRules] = useState(state.rules);
  const [friends, setFriends] = useState(state.friends);
  const [saving, setSaving] = useState(false);
  const [review, setReview] = useState(false);
  const [error, setError] = useState("");
  const visible = columns.filter(
    ([key]) =>
      scope.startsWith("mine-") || (key !== "contribute" && key !== "organize"),
  );
  const devices = knownDevices(state, rules);

  async function apply() {
    setSaving(true);
    setError("");
    try {
      if (await save(rules, friends, review)) close();
      else {
        setSaving(false);
        setReview(true);
      }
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
      "here",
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
              checked={!!effective[key]}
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

  if (review) {
    const back = () => {
      if (!saving) setReview(false);
    };
    return (
      <Pop key="downloads" title="Allow original file downloads?" close={back}>
        <p>
          These permissions let DJs save copies of unlocked tracks. Turning
          downloads off later won’t remove their copies.
        </p>
        <ul className="downloadRules">{downloadRows(rules, state, devices)}</ul>
        {error && <p role="alert">{error}</p>}
        <div className="sharingActions">
          <button disabled={saving} onClick={back}>
            Back
          </button>
          <button
            data-id="allow-downloads"
            className="primary"
            disabled={saving}
            onClick={apply}
          >
            {saving ? "Saving…" : "Allow downloads and save"}
          </button>
        </div>
      </Pop>
    );
  }
  return (
    <Pop
      title="Sharing permissions"
      close={close}
      dismissal={saving ? "locked" : "explicit"}
    >
      <fieldset className="sharingPanel" disabled={saving}>
        <SharingScope
          lists={state.lists}
          scope={scope}
          rules={rules}
          choose={setScope}
        />

        <PlaylistAccess scope={scope} />
        {!!state.contributions && (
          <p className="line">
            You’re sharing playback of {state.contributions}{" "}
            {state.contributions === 1 ? "track" : "tracks"} you added this
            session.
            <button
              type="button"
              onClick={() =>
                void stopContributions().catch((e) => setError(String(e)))
              }
            >
              Stop sharing these tracks
            </button>
          </p>
        )}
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
              {row("Trusted devices", ["trusted", "friends", "here", "room"])}
              {row("All saved devices", ["friends", "here", "room"])}
              {row("All room DJs", ["room"], "Includes future rooms")}
            </tbody>
            {(state.inRoom || !!state.people.length) && (
              <tbody>
                <tr>
                  <th colSpan={visible.length + 2}>This session only</th>
                </tr>
                {row(
                  "Everyone here",
                  ["here", "room"],
                  "Until you leave this room",
                )}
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
            {!!devices.size && (
              <tbody>
                <tr>
                  <th colSpan={visible.length + 2}>Saved devices</th>
                </tr>
                {Array.from(devices, ([key, name]) =>
                  row(
                    name,
                    ["device:" + key, ...groups(key)],
                    fingerprint(key),
                    key,
                  ),
                )}
              </tbody>
            )}
          </table>
        </div>
        <p>
          Compare fingerprints before you trust a device. Yours:{" "}
          <small data-hint={state.device}>
            {state.device ? fingerprint(state.device) : "unavailable"}
          </small>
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
