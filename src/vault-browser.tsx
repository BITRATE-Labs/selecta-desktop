import { useEffect, useMemo, useState } from "react";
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
  vaultProgress,
  type Progress,
} from "./vault-state";
import { vaultRows } from "./vault-rows";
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

function useVaultProgress(
  member: ReturnType<typeof useVault>["member"],
  busy: boolean,
) {
  const [progress, setProgress] = useState<Progress>();
  useEffect(() => {
    if (!member || !busy) return;
    let active = true,
      timer: number;
    const read = () =>
      void vaultProgress(member)
        .then(
          (p) => {
            if (active) setProgress(p);
          },
          () => {},
        )
        .finally(() => {
          if (active) timer = window.setTimeout(read, 550);
        });
    read();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [member, busy]);
  return busy && progress?.running ? progress : undefined;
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
  const reading = useVaultProgress(member, !!fetching || (working && !paused));
  const { entries, tracks } = source;
  const bytes = useMemo(
    () => size(entries.reduce((n, t) => n + t.size, 0)),
    [entries],
  );
  const status = vaultStatus(vault, tracks.length);
  return (
    <div className="vaultBar">
      <Icon name="cloud" size={16} />
      {member ? (
        <>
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
        </>
      ) : (
        <strong>Selecta Vault</strong>
      )}
      <button
        className="vaultOpen"
        data-id="vault-settings"
        onClick={() => openVault()}
      >
        {member ? "Sync…" : "Sign in"}
      </button>
    </div>
  );
}

export function VaultEmpty() {
  const { member, problem, listing, ready, shelf } = useVault();
  return (
    <div role="status" className="emptyLibrary">
      {problem ||
        (!ready || listing
          ? "Checking Vault…"
          : !member
            ? "Sign in to browse your Vault."
            : shelf?.folders.some((f) => f.entries.length)
              ? "No tracks match this view."
              : "Sync tracks or playlists to see them here.")}
    </div>
  );
}
