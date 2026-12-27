import { createRoot } from "react-dom/client";
import { useEffect, useRef, useState } from "react";
import { chooseVault, hasVaultTracks } from "./music";
import {
  download,
  list,
  signIn,
  signedIn,
  signOut,
  upload,
  type Approval,
  type Entry,
  type Folder,
  type Page,
} from "./vault-account";
import "./vault.css";

function Vault({ dialog }: { dialog: HTMLDialogElement }) {
  const [account, setAccount] = useState(signedIn);
  const [write, setWrite] = useState(false);
  const [approval, setApproval] = useState<Approval>();
  const login = useRef<AbortController | undefined>(undefined);
  const [page, setPage] = useState<Page>();
  const [folder, setFolder] = useState<Folder>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [leaving, leave] = useState(!account && hasVaultTracks());
  const working = useRef(false);
  useEffect(() => {
    function cancel(e: Event) {
      if (working.current && !login.current) e.preventDefault();
    }
    dialog.addEventListener("cancel", cancel);
    return () => {
      login.current?.abort();
      dialog.removeEventListener("cancel", cancel);
    };
  }, [dialog]);

  async function run(label: string, fn: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setNotice(label);
    try {
      await fn();
    } catch (e) {
      if (!signedIn()) {
        setAccount(undefined);
        setPage(undefined);
        setFolder(undefined);
        leave(hasVaultTracks());
      }
      setNotice(
        login.current?.signal.aborted
          ? ""
          : e instanceof Error
            ? e.message
            : typeof e === "string"
              ? e
              : "Vault unavailable.",
      );
    } finally {
      login.current = undefined;
      setApproval(undefined);
      working.current = false;
      setBusy(false);
    }
  }

  async function browse(target?: Folder, more = false, who = account) {
    if (!who) return;
    const result = await list(who, target, more ? page : undefined);
    setFolder(target);
    setPage(result);
    setNotice("");
  }
  useEffect(() => {
    if (account) void run("Loading…", () => browse());
    // Opening the dialog refreshes the first page once. Paging is explicit.
  }, []);

  function connect() {
    void run("Starting sign-in…", async () => {
      login.current = new AbortController();
      const who = await signIn(
        (pending) => {
          setApproval(pending);
          setNotice("Waiting for approval…");
        },
        login.current.signal,
        write,
      );
      setWrite(false);
      setApproval(undefined);
      setAccount(who);
      setNotice("Loading…");
      await browse(undefined, false, who);
    });
  }
  function disconnect() {
    void run("Signing out…", async () => {
      const revoked = await signOut();
      if (hasVaultTracks()) {
        // This also releases any decoded clips, sampler cuts, in-flight jobs
        // and room audio. A second member never inherits the first desk.
        location.replace(location.pathname);
        return;
      }
      setPage(undefined);
      setFolder(undefined);
      setAccount(undefined);
      setNotice(
        revoked
          ? ""
          : "Signed out in this tab. Remove this browser on Selecta when you reconnect.",
      );
    });
  }
  function select(entry: Entry, side?: number) {
    if (!account) return;
    void run("Opening " + entry.filename + "…", async () => {
      const read = () => download(account, entry);
      await chooseVault(undefined, entry.fileSha, read, side);
      if (side !== undefined) dialog.close();
      else setNotice(entry.filename + " added to Library for this visit.");
    });
  }
  function save(file: File) {
    if (!account) return;
    void run("Uploading " + file.name + "…", async () => {
      const result = await upload(account, file);
      const entry = { ...result, filename: file.name, sizeBytes: file.size };
      try {
        await chooseVault(file, entry.fileSha, () => download(account, entry));
        await browse({
          folderId: result.folderId,
          name: "Selecta private",
          owner: null,
        });
        setNotice(
          result.existing
            ? "Already in Selecta private. Added to Library."
            : file.name + " saved in Selecta private and added to Library.",
        );
      } catch {
        setNotice(file.name + " was saved. Refresh your Vault to open it.");
      }
    });
  }

  return (
    <>
      <header>
        <strong>Selecta Vault</strong>
        <button disabled={busy && !approval} onClick={() => dialog.close()}>
          Close
        </button>
      </header>
      {leaving ? (
        <>
          <p>
            Signing out clears Vault tracks from this tab, closes the decks and
            leaves any room.
          </p>
          <div>
            {account && (
              <button disabled={busy} onClick={() => leave(false)}>
                Cancel
              </button>
            )}
            <button disabled={busy} onClick={disconnect}>
              Sign out and close decks
            </button>
          </div>
        </>
      ) : !account ? (
        approval ? (
          <section data-agent-secret>
            <p>
              Enter this code on Selecta. Check that the request says
              <strong> Selecta in this browser</strong> and allows
              <strong> Download audio</strong>
              {write ? " and Upload audio" : ""}. The approval page may call
              this a desktop sign-in.
            </p>
            <output data-id="vault-code">{approval.code}</output>
            <div>
              <button onClick={() => login.current?.abort()}>Cancel</button>
              <a href={approval.page} target="_blank" rel="noopener noreferrer">
                Continue to Selecta
              </a>
            </div>
          </section>
        ) : (
          <>
            <p>
              Open music from your Vault or upload a track privately. This
              sign-in lasts for this tab.
            </p>
            <label className="vaultWrite">
              <input
                type="checkbox"
                data-id="vault-write"
                checked={write}
                disabled={busy}
                onChange={(e) => setWrite(e.target.checked)}
              />
              Also let me upload music
            </label>
            <button
              className="primary"
              disabled={busy}
              data-id="vault-sign-in"
              onClick={connect}
            >
              Sign in to Selecta
            </button>
          </>
        )
      ) : (
        <>
          <div>
            <strong>{account.name || "My Vault"}</strong>
            <button
              disabled={busy}
              onClick={() => (hasVaultTracks() ? leave(true) : disconnect())}
            >
              Sign out
            </button>
          </div>
          {account.write ? (
            <label>
              Upload a track to Selecta private
              <input
                type="file"
                data-id="vault-file"
                accept=".wav,.wave,.flac,.mp3"
                disabled={busy}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) save(file);
                }}
              />
              <small>
                WAV, MP3 or FLAC, up to 128 MB. Only the file you choose is
                uploaded.
              </small>
            </label>
          ) : (
            <p>Read only. To upload, sign in again and allow Upload audio.</p>
          )}
          <VaultTracks
            busy={busy}
            folder={folder}
            page={page}
            select={select}
            browse={(next, more) =>
              void run("Loading…", () => browse(next, more))
            }
          />
        </>
      )}
      <p role="status">{notice}</p>
    </>
  );
}

function VaultTracks({
  busy,
  folder,
  page,
  select,
  browse,
}: {
  busy: boolean;
  folder?: Folder;
  page?: Page;
  select: (entry: Entry, side?: number) => void;
  browse: (target?: Folder, more?: boolean) => void;
}) {
  return (
    <>
      <div>
        <strong>{folder?.name || "My folders"}</strong>
        <button disabled={busy} onClick={() => browse()}>
          {folder ? "All folders" : "Refresh"}
        </button>
      </div>
      {page && !page.entries.length && !page.folders.length && (
        <p>
          {folder
            ? "No tracks in this folder."
            : "No tracks in your Vault yet."}
        </p>
      )}
      {page?.folders.map((f) => (
        <button
          disabled={busy}
          key={f.folderId}
          data-id="vault-folder"
          onClick={() => browse(f)}
        >
          {f.name}
        </button>
      ))}
      {page?.entries.map((e) => (
        <div className="vaultTrack" key={e.entryId}>
          <span>{e.filename}</span>
          <button disabled={busy} onClick={() => select(e)}>
            Add
          </button>
          {[0, 1].map((side) => (
            <button
              key={side}
              disabled={busy}
              data-id={"vault-load-" + side}
              onClick={() => select(e, side)}
            >
              Load {side === 0 ? "A" : "B"}
            </button>
          ))}
        </div>
      ))}
      {(page?.nextEntryCursor || page?.nextFolderCursor) && (
        <button disabled={busy} onClick={() => browse(folder, true)}>
          More
        </button>
      )}
    </>
  );
}

export function openVault() {
  if (document.querySelector("dialog.vault")) return;
  const dialog = document.createElement("dialog");
  dialog.className = "vault";
  document.body.append(dialog);
  const root = createRoot(dialog);
  dialog.onclose = () => {
    root.unmount();
    dialog.remove();
  };
  root.render(<Vault dialog={dialog} />);
  dialog.showModal();
}

let signedOutOnHide = false;
window.addEventListener("pagehide", () => {
  signedOutOnHide = !!signedIn() || hasVaultTracks();
  void signOut();
});
window.addEventListener("pageshow", (e) => {
  if (e.persisted && signedOutOnHide) location.replace(location.pathname);
});
