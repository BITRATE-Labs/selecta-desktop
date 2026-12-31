import { useEffect, useMemo, useState } from "react";
import { complain } from "./api";
import { Icon } from "./icons";
import { readLibrary, shareable } from "./selecta-sync";
import {
  checkVault,
  chooseVault,
  toggleVaultPause,
  useVault,
  loadVaultPlan,
} from "./vault-state";
import { candidates, long as isLong, pending } from "./vault-work";
import type { Reason, Skip } from "./sync-pause";

const why: Record<Exclude<Reason, "refused">, string> = {
  private: "Private, stays here",
  stored: "Already in your vault",
  missing: "No file on this computer",
  format: "Not a WAV, AIFF, FLAC or MP3 file",
  large: "Over 4 GB",
  long: "Over 20 minutes",
  full: "Vault full",
};
export function Skipped({ rows }: { rows: Skip[] }) {
  // A refusal says why in its own words.
  const groups = new Map<string, Skip[]>(
    Object.values(why).map((label) => [label, []]),
  );
  for (const row of rows) {
    const label = row.reason === "refused" ? row.note! : why[row.reason];
    groups.set(label, [...(groups.get(label) ?? []), row]);
  }
  return [...groups].map(
    ([label, rows]) =>
      rows.length > 0 && (
        <details className="selChange" key={label} data-skip={rows[0].reason}>
          <summary>
            {label}: {rows.length}
          </summary>
          <ul tabIndex={0}>
            {rows.map((r) => (
              <li key={r.id}>{r.name || "Unavailable track"}</li>
            ))}
          </ul>
        </details>
      ),
  );
}

export function SyncScope() {
  return (
    <small>
      Back up audio and playlist order to your account, including new additions
      and linked libraries. Private tracks, private playlists, cues, notes and
      grids stay here. Removing local files leaves your Vault copies in place.
    </small>
  );
}

type Lists = ReturnType<typeof shareable>;
function Choices({
  close,
  initialWhole,
}: {
  close: () => void;
  initialWhole: boolean;
}) {
  const { plan } = useVault();
  const [whole, setWhole] = useState(initialWhole || plan.whole);
  const [long, setLong] = useState(plan.long);
  const [picked, select] = useState(() => new Set(plan.playlists));
  const [lists, setLists] = useState<Lists>();
  const [count, setCount] = useState(0);
  const [longer, setLonger] = useState(0);
  const [find, search] = useState("");
  const [saving, save] = useState(false);
  const [error, fail] = useState("");
  useEffect(() => {
    let active = true;
    void readLibrary()
      .then((lib) => {
        if (!active) return;
        setLists(shareable(lib));
        const tracks = candidates(lib);
        setCount(tracks.length);
        setLonger(tracks.filter(isLong).length);
      })
      .catch((e) => {
        if (active) fail(String(e));
      });
    return () => {
      active = false;
    };
  }, []);
  const visible = useMemo(
    () =>
      lists?.filter((l) =>
        l.name.toLowerCase().includes(find.trim().toLowerCase()),
      ) ?? [],
    [lists, find],
  );
  const include = (keys: string[], on: boolean) =>
    select((prev) => {
      const next = new Set(prev);
      for (const k of keys) {
        if (on) next.add(k);
        else next.delete(k);
      }
      return next;
    });
  async function apply() {
    save(true);
    try {
      // Preserve individually followed playlists when turning whole sync on.
      await chooseVault({
        ...(plan.whole !== whole && { whole }),
        ...(plan.long !== long && { long }),
        playlists: [...picked],
        unfollow: plan.playlists.filter((k) => !picked.has(k)),
        paused: false,
      });
      close();
    } catch (e) {
      fail(String(e));
      save(false);
    }
  }
  return (
    <div className="vaultChoices">
      <h3>Sync to Vault</h3>
      <label className="vaultWhole">
        <input
          data-id="vault-whole"
          type="checkbox"
          checked={whole}
          onChange={(e) => setWhole(e.target.checked)}
        />
        <strong>Whole library</strong>
        {lists && (
          <small>
            {count.toLocaleString()} tracks · {lists.length.toLocaleString()}{" "}
            playlists
          </small>
        )}
      </label>
      <label className="vaultWhole">
        <input
          data-id="vault-long"
          type="checkbox"
          checked={long}
          onChange={(e) => setLong(e.target.checked)}
        />
        <span>Tracks over 20 minutes</span>
        {lists && <small>{longer.toLocaleString()} tracks</small>}
      </label>
      <SyncScope />
      {!whole && lists && (
        <>
          <div className="selLine">
            <input
              type="search"
              placeholder="Find playlists"
              aria-label="Find playlists to sync"
              value={find}
              onChange={(e) => search(e.target.value)}
            />
            <button
              className="bare"
              onClick={() =>
                include(
                  visible.map((l) => l.key),
                  true,
                )
              }
            >
              {find ? "Select matches" : "Select all"}
            </button>
            <button className="bare" onClick={() => select(new Set())}>
              Clear
            </button>
          </div>
          <div className="vaultChoicesList">
            {visible.map((l) => (
              <label key={l.key} data-hint={l.name}>
                <input
                  type="checkbox"
                  checked={picked.has(l.key)}
                  onChange={(e) => include([l.key], e.target.checked)}
                />
                <span>{l.name}</span>
                <small>
                  {!l.own && "Linked · "}
                  {l.ids.length}
                </small>
              </label>
            ))}
            {!visible.length && <small>No matching playlists</small>}
          </div>
          <small>
            {picked.size} selected · Keep the selected playlists and their
            tracks in sync.
          </small>
        </>
      )}
      <small>Syncing doesn’t share your music with other DJs.</small>
      {error && (
        <span role="alert" className="selBad">
          {error}
        </span>
      )}
      <div className="selLine">
        <button className="bare" onClick={close}>
          Cancel
        </button>
        <span className="grow" />
        <button
          data-id="vault-save-sync"
          className="primary"
          disabled={!lists || saving}
          onClick={() => void apply()}
        >
          {whole
            ? "Sync whole library"
            : picked.size
              ? "Sync playlists"
              : "Save choices"}
        </button>
      </div>
    </div>
  );
}

function planButtons({
  plan,
  working,
  sessionPaused,
}: ReturnType<typeof useVault>) {
  const active = pending(plan);
  const paused = plan.paused || sessionPaused;
  return (
    <>
      {active && !working && !paused && (
        <button className="bare" onClick={checkVault}>
          Sync now
        </button>
      )}
      {(active || sessionPaused) && (
        <button
          className="bare"
          data-id="vault-pause-sync"
          onClick={() => void toggleVaultPause().catch(complain)}
        >
          {paused ? "Resume" : "Pause"}
        </button>
      )}
    </>
  );
}

function transferStatus({
  plan,
  sessionPaused,
  working,
  note,
  problem,
}: ReturnType<typeof useVault>) {
  if (problem) return problem;
  if (plan.paused || sessionPaused) return "Paused";
  return working ? note : note || "Ready";
}

export function VaultOptions({
  initialWhole,
  open,
  edit,
}: {
  initialWhole: boolean;
  open: boolean;
  edit: (on: boolean) => void;
}) {
  const vault = useVault();
  const { member, plan, problem, note, planReady } = vault;
  if (!member) return null;
  if (!planReady)
    return (
      <div className="selLine" role="status">
        {problem ? (
          <>
            <small className="selBad">{problem}</small>
            <button onClick={loadVaultPlan}>Retry</button>
          </>
        ) : (
          <small>Loading sync settings…</small>
        )}
        {open && (
          <button className="bare" onClick={() => edit(false)}>
            Back
          </button>
        )}
      </div>
    );
  if (open)
    return (
      <Choices
        key={member}
        initialWhole={initialWhole}
        close={() => edit(false)}
      />
    );
  const active = pending(plan);
  const status = transferStatus(vault);
  return (
    <div className="vaultPolicy">
      <div className="selLine">
        <Icon name="cloud" size={17} />
        <strong>
          {plan.whole
            ? "Whole library"
            : plan.playlists.length
              ? plan.playlists.length + " synced playlists"
              : "Sync to Vault"}
        </strong>
        <span className="grow" />
        {planButtons(vault)}
        <button data-id="vault-choose" onClick={() => edit(true)}>
          Choose what to sync…
        </button>
      </div>
      {(active || problem || note) && (
        <small role="status" className={problem ? "selBad" : ""}>
          {status}
        </small>
      )}
      {active && <Skipped rows={vault.skipped} />}
      {plan.paused && !!(plan.uploads.length + plan.downloads.length) && (
        <button
          className="bare"
          onClick={() =>
            void chooseVault({
              uploaded: plan.uploads,
              downloaded: plan.downloads,
            }).catch(complain)
          }
        >
          Clear pending file transfers
        </button>
      )}
    </div>
  );
}
