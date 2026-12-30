import { DialogClose, useDismissal } from "../../src/modal";
import { musicDialog } from "./music-source";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  currentCloud,
  mountCloud,
  stopCloud,
  type CloudLibrary,
} from "./cloud-library";
import { chooseVault, hasVaultTracks } from "./music";
import { FriendSharing } from "../../src/friend-sharing";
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
  type LoginChoice,
  type Page,
} from "./vault-account";

// Open in the click handler. Once the account service answers the browser may
// no longer consider this a user gesture. The manual link works either way.
function approvalTab() {
  let target: Window | null = null;
  try {
    target = window.open("about:blank", "_blank");
    if (target) {
      target.opener = null;
      target.document.title = "Selecta Cloud";
      target.document.body.textContent = "Connecting to Selecta…";
    }
  } catch {
    target = null;
  }
  return {
    navigate(url: string) {
      if (!target || target.closed) return false;
      try {
        target.location.replace(url);
        target = null;
        return true;
      } catch {
        return false;
      }
    },
    close() {
      try {
        if (target?.location.href === "about:blank") target.close();
      } catch {
        // The visitor navigated the tab elsewhere.
      }
    },
  };
}

export function CloudPane({ close }: { close: () => void }) {
  return (
    <section className="vault inlineVault">
      <Vault close={close} />
    </section>
  );
}

function UploadTrack({
  busy,
  save,
}: {
  busy: boolean;
  save: (file: File) => void;
}) {
  return (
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
        WAV, MP3 or FLAC, up to 128 MB. Only the file you choose is uploaded.
      </small>
    </label>
  );
}
function ConfirmSignOut({
  busy,
  cancel,
  disconnect,
}: {
  busy: boolean;
  cancel?: (value: boolean) => void;
  disconnect: () => void;
}) {
  return (
    <>
      <p>
        Signing out clears Vault tracks from this tab, closes the decks and
        leaves any room.
      </p>
      {currentCloud()?.unsaved && (
        <p>
          Changes that haven’t synced will be lost. Cancel to finish syncing.
        </p>
      )}
      <div>
        {cancel && (
          <button disabled={busy} onClick={() => cancel(false)}>
            Cancel
          </button>
        )}
        <button disabled={busy} onClick={disconnect}>
          Sign out and close decks
        </button>
      </div>
    </>
  );
}

function Vault({
  dialog,
  close,
}: {
  dialog?: HTMLDialogElement;
  close: () => void;
}) {
  const [account, setAccount] = useState(signedIn);
  const [sharing, setSharing] = useState(false);
  const [flow, setFlow] = useState<LoginChoice["flow"]>("sign-in");
  const [opened, setOpened] = useState(false);
  const [approval, setApproval] = useState<Approval>();
  const login = useRef<AbortController | undefined>(undefined);
  const [page, setPage] = useState<Page>();
  const [folder, setFolder] = useState<Folder>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [leaving, leave] = useState(!account && hasVaultTracks());
  const working = useRef(false);
  const dismissal = busy && !approval ? "locked" : "any";
  const inline = useRef<HTMLDialogElement | null>(null);
  useDismissal(dialog ?? inline, close, dismissal);
  useEffect(() => () => login.current?.abort(), []);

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

  function connect(method: LoginChoice["method"]) {
    void run("Starting sign-in…", async () => {
      login.current = new AbortController();
      const popup = approvalTab();
      const who = await signIn(
        (pending) => {
          setApproval(pending);
          setOpened(popup.navigate(pending.page));
          setNotice("");
        },
        login.current.signal,
        true,
        true,
        { method, flow },
      ).finally(popup.close);
      setApproval(undefined);
      mountCloud(who);
      setAccount(who);
      setNotice("Loading…");
      await browse(undefined, false, who);
    });
  }
  function disconnect() {
    void run("Signing out…", async () => {
      const reload = hasVaultTracks();
      stopCloud();
      const revoked = await signOut();
      if (reload) {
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
      if (side !== undefined) close();
      else setNotice(entry.filename + " added to Library for this visit.");
    });
  }
  function save(file: File) {
    if (!account) return;
    void run("Uploading " + file.name + "…", async () => {
      const result = await upload(account, file);
      currentCloud()?.refresh();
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

  function signInControls() {
    return approval ? (
      <section className="cloudApproval" data-agent-secret>
        <p>
          {opened
            ? "Enter this code in the Selecta tab that opened."
            : "Open Selecta and enter this code."}{" "}
          Review access there, then return to your decks.
        </p>
        <output data-id="vault-code">{approval.code}</output>
        <div>
          <button onClick={() => login.current?.abort()}>Cancel</button>
          <a href={approval.page} target="_blank" rel="noopener noreferrer">
            {opened ? "Open Selecta again" : "Open Selecta"}
          </a>
        </div>
      </section>
    ) : (
      <section className="cloudLogin">
        <div role="group" aria-label="Selecta account">
          {(["sign-in", "sign-up"] as const).map((intent) => (
            <button
              key={intent}
              data-id={"vault-" + intent + "-mode"}
              disabled={busy}
              aria-pressed={flow === intent}
              onClick={() => setFlow(intent)}
            >
              {intent === "sign-in" ? "Sign in" : "Create account"}
            </button>
          ))}
        </div>
        <p>
          {flow === "sign-in"
            ? "Open your tracks, playlists and cues on these decks."
            : "Keep your playlists, beatgrids and cues in sync across devices."}
        </p>
        <button
          className="primary"
          disabled={busy}
          data-id="vault-sign-in"
          onClick={() => connect("google")}
        >
          Continue with Google
        </button>
        <button
          disabled={busy}
          data-id="vault-email"
          onClick={() => connect("email")}
        >
          Continue with email
        </button>
        <small>
          Access lasts for this tab. Only music you choose to upload goes to
          your Vault.
        </small>
      </section>
    );
  }

  function content() {
    if (leaving)
      return (
        <ConfirmSignOut
          busy={busy}
          cancel={account ? leave : undefined}
          disconnect={disconnect}
        />
      );
    if (!account) return signInControls();
    if (sharing && account.friends)
      return <FriendSharing back={() => setSharing(false)} close={close} />;
    const library = account.sync && currentCloud();
    return (
      <>
        <div>
          <strong>{account.name || "My Vault"}</strong>
          {account.friends && (
            <button
              type="button"
              disabled={busy}
              data-id="friend-vault"
              onClick={() => setSharing(true)}
            >
              Vault access
            </button>
          )}
          <button
            disabled={busy}
            onClick={() => (hasVaultTracks() ? leave(true) : disconnect())}
          >
            Sign out
          </button>
        </div>
        {library && <CloudStatus library={library} />}
        {account.write ? (
          <UploadTrack busy={busy} save={save} />
        ) : (
          <p>Read only. Sign in again to upload music.</p>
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
    );
  }

  return (
    <>
      {dialog && (
        <header>
          <strong>Selecta Cloud</strong>
          <DialogClose close={close} policy={dismissal} />
        </header>
      )}
      {content()}
      <p role="status">{notice}</p>
    </>
  );
}

function CloudStatus({ library }: { library: CloudLibrary }) {
  useSyncExternalStore(library.subscribe, library.revision);
  const { lists, tracks } = library.conflicts;
  const count = library.count;
  const disabled = library.paused || library.busy;
  return (
    <section className="cloudStatus">
      <div>
        <span>
          <b data-id="cloud-status">{library.message}</b>
          <small>
            {count.files} {count.files === 1 ? "track" : "tracks"} ·{" "}
            {count.lists} {count.lists === 1 ? "playlist" : "playlists"}
          </small>
        </span>
        <button data-id="cloud-pause" onClick={() => library.pause()}>
          {library.paused ? "Resume" : "Pause"}
        </button>
        <button
          data-id="cloud-refresh"
          disabled={disabled}
          onClick={() => library.refresh()}
        >
          Sync now
        </button>
      </div>
      {lists.map(({ key, name, copy }) => (
        <div key={key}>
          <span>{name} changed on another device.</span>
          <button
            disabled={disabled}
            onClick={() =>
              library.resolve({ kind: "playlist", key, keep: false })
            }
          >
            Use cloud playlist
          </button>
          {copy && (
            <button
              disabled={disabled}
              onClick={() =>
                library.resolve({ kind: "playlist", key, keep: true })
              }
            >
              Keep both
            </button>
          )}
        </div>
      ))}
      {tracks.map(({ id, name }) => (
        <div key={id}>
          <span>Grid or cues changed on another device for {name}.</span>
          <button
            disabled={disabled}
            onClick={() =>
              library.resolve({ kind: "track", key: id, keep: false })
            }
          >
            Use cloud on next load
          </button>
          <button
            disabled={disabled}
            onClick={() =>
              library.resolve({ kind: "track", key: id, keep: true })
            }
          >
            Keep this tab’s edits
          </button>
        </div>
      ))}
    </section>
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
  musicDialog("Selecta Cloud", (dialog) => (
    <Vault dialog={dialog} close={() => dialog.close()} />
  ));
}

let signedOutOnHide = false;
window.addEventListener("pagehide", () => {
  signedOutOnHide = !!signedIn() || hasVaultTracks();
  stopCloud();
  void signOut();
});
window.addEventListener("pageshow", (e) => {
  if (e.persisted && signedOutOnHide) location.replace(location.pathname);
});
