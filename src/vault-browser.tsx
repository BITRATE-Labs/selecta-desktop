import { useEffect, useMemo, useState } from "react";
import { Empty, Failed } from "./empty";
import { complain, type Song } from "./api";
import { Pop } from "./widgets";
import { Icon } from "./icons";
import { openVault } from "./selecta-account";
import { size } from "./selecta-vault";
import {
  chooseVault,
  refreshVault,
  toggleVaultPause,
  useShelf,
  useVault,
} from "./vault-state";
import { useVaultProgress } from "./vault-progress";
import { transferLabel } from "./sync-pause";
import { vaultRows } from "./vault-rows";
import { VaultUsage } from "./vault-usage";
import "./vault-browser.css";

export function useVaultSource(
  active: boolean,
  songs: ReadonlyMap<string, Song>,
) {
  const shelf = useShelf(active);
  const [selection, filter] = useState("all");
  const folders = shelf?.folders;
  const view =
    selection.startsWith("folder-") && !folders?.[Number(selection.slice(7))]
      ? "all"
      : selection;
  return useMemo(
    () =>
      active
        ? { ...vaultRows(folders ?? [], songs, view), folders, filter, view }
        : undefined,
    [active, folders, songs, view],
  );
}
type Source = NonNullable<ReturnType<typeof useVaultSource>>;

function vaultStatus(
  {
    problem,
    plan,
    sessionPaused,
    fetching,
    working,
    note,
    listing,
  }: ReturnType<typeof useVault>,
  count: number,
) {
  if (problem) return problem;
  if (fetching) return "Downloading track…";
  if (plan.paused || sessionPaused) return "Sync paused";
  if (working) return note;
  return listing ? "Refreshing…" : count.toLocaleString() + " tracks";
}

function folderControls({ folders, view, filter }: Source, listing: boolean) {
  return (
    <>
      <select
        value={view}
        aria-label="Vault folder"
        onChange={(e) => filter(e.target.value)}
      >
        <option value="all">All Vault tracks</option>
        <option value="cloud">Vault only</option>
        <option value="here">Also on this computer</option>
        {folders?.map((f, i) => (
          <option key={i} value={"folder-" + i}>
            {f.name}
            {f.owner ? " · " + f.owner : ""}
          </option>
        ))}
      </select>
      <button
        disabled={listing}
        className="bare"
        aria-label="Refresh Vault"
        onClick={() => void refreshVault().catch(complain)}
      >
        <Icon name="reset" size={14} />
      </button>
    </>
  );
}

export function VaultBar({ source }: { source: Source }) {
  const vault = useVault();
  const { member, working, fetching, listing, plan, problem, sessionPaused } =
    vault;
  const [confirm, request] = useState<typeof source.entries>();
  const busy = working || !!fetching || sessionPaused;
  const paused = plan.paused || sessionPaused;
  useEffect(() => {
    if (member) void refreshVault().catch(() => {});
  }, [member]);
  const reading = useVaultProgress(vault, !!fetching || (working && !paused));
  const { entries, tracks } = source;
  const bytes = useMemo(
    () => size(entries.reduce((n, t) => n + t.size, 0)),
    [entries],
  );
  const status =
    vault.batch && reading && !problem
      ? transferLabel(vault.batch, reading)
      : vaultStatus(vault, tracks.length);
  if (!member) return null;
  return (
    <div className="vaultBar">
      <Icon name="cloud" size={16} />
      {folderControls(source, listing)}
      {reading && reading.total > 0 && (
        <progress
          value={reading.bytes}
          max={reading.total}
          aria-label="Vault transfer progress"
        />
      )}
      <small
        className={problem ? "bad" : ""}
        data-hint={reading?.current || status}
      >
        {status}
      </small>
      <VaultUsage />
      {entries.length > 0 && !busy && (
        <button
          data-id="vault-get-view"
          disabled={listing}
          data-hint={
            "Keep all " +
            entries.length +
            " missing files from this view on this computer · " +
            bytes
          }
          onClick={() => request(entries)}
        >
          Get {entries.length.toLocaleString()} · {bytes}…
        </button>
      )}
      {confirm && (
        <Pop title="Keep on this computer" close={() => request(undefined)}>
          <p>
            Download {confirm.length.toLocaleString()} files (
            {size(confirm.reduce((n, t) => n + t.size, 0))}) from this Vault
            view? They stay in your Vault too.
          </p>
          <div className="selLine">
            <button className="bare" onClick={() => request(undefined)}>
              Cancel
            </button>
            <span className="grow" />
            <button
              data-id="vault-confirm-download"
              className="primary"
              onClick={() => {
                request(undefined);
                void chooseVault({
                  downloads: confirm.map((row) => row.entry),
                  paused: false,
                }).catch(complain);
              }}
            >
              Download
            </button>
          </div>
        </Pop>
      )}
      {(busy || paused) && (
        <button onClick={() => void toggleVaultPause().catch(complain)}>
          {paused ? "Resume" : "Pause"}
        </button>
      )}
      <button
        className="vaultOpen"
        data-id="vault-settings"
        onClick={() => openVault()}
      >
        Sync…
      </button>
    </div>
  );
}

export function VaultEmpty() {
  const { member, problem, listing, ready, shelf } = useVault();
  if (problem)
    return (
      <Failed
        problem={problem}
        retry={() => void refreshVault().catch(() => {})}
      />
    );
  if (!ready || listing) return <Empty state="busy" name="Opening Vault…" />;
  if (!member)
    return (
      <Empty icon="cloud" name="Selecta Vault">
        <button className="primary" onClick={() => openVault()}>
          Sign in
        </button>
      </Empty>
    );
  if (shelf?.folders.some((f) => f.entries.length))
    return <Empty icon="search" name="No matches" />;
  return (
    <Empty icon="cloud" name="No tracks in your Vault">
      <button onClick={() => openVault()}>Choose what to sync…</button>
    </Empty>
  );
}
