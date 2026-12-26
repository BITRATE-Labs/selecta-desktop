import { createRoot } from "react-dom/client";
import { useState } from "react";
import { added } from "./music";
import "./vault.css";

type Folder = { folderId: string; name: string; owner: string | null };
type Entry = { entryId: string; filename: string };
type Page = {
  folders: Folder[];
  entries: Entry[];
  nextFolderCursor?: string;
  nextEntryCursor?: string;
  incomplete: boolean;
};
let key = "";
function request<T>(op: string, args: unknown, token = key): Promise<T> {
  if (!token)
    return Promise.reject(
      Error("Connect to Selecta Vault from Library first."),
    );
  return new Promise((resolve, reject) => {
    const worker = new Worker("/vault-transfer.js", { type: "module" });
    const stop = () => {
      clearTimeout(timer);
      worker.terminate();
    };
    const timer = setTimeout(() => {
      stop();
      reject(Error("Vault timed out. Try again."));
    }, 180000);
    worker.onerror = () => {
      stop();
      reject(Error("Vault is unavailable."));
    };
    worker.onmessage = ({ data }) => {
      stop();
      if (data.error) reject(Error(data.error));
      else resolve(data.result);
    };
    worker.postMessage({ op, args, key: token });
  });
}
export const download = (entryId: string) =>
  request<File>("download", { entryId });
function Vault({ dialog }: { dialog: HTMLDialogElement }) {
  const [connected, setConnected] = useState(!!key);
  const [page, setPage] = useState<Page>();
  const [folder, setFolder] = useState<Folder>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  async function run(label: string, fn: () => Promise<void>) {
    setBusy(true);
    setNotice(label);
    try {
      await fn();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Vault unavailable.");
    } finally {
      setBusy(false);
    }
  }
  async function browse(target?: Folder, more = false, token = key) {
    const result = await request<Page>(
      "list",
      {
        folderId: target?.folderId,
        folderCursor: more ? (page?.nextFolderCursor ?? undefined) : undefined,
        entryCursor: more ? (page?.nextEntryCursor ?? undefined) : undefined,
      },
      token,
    );
    key = token;
    setConnected(true);
    setFolder(target);
    setPage(
      more && page
        ? {
            ...result,
            entries: [...page.entries, ...result.entries],
            folders: [...page.folders, ...result.folders],
          }
        : result,
    );
    setNotice(
      result.incomplete ? "Some shared folders could not be listed." : "",
    );
  }
  return (
    <>
      <header>
        <strong>Selecta Vault</strong>
        <button onClick={() => dialog.close()}>Close</button>
      </header>
      {!connected ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const input = e.currentTarget.elements.namedItem(
              "key",
            ) as HTMLInputElement;
            const token = input.value.trim();
            input.value = "";
            void run("Connecting…", () => browse(undefined, false, token));
          }}
        >
          <label>
            Vault API key
            <input
              name="key"
              type="password"
              autoComplete="off"
              required
              disabled={busy}
            />
          </label>
          <p>
            <a
              target="_blank"
              rel="noreferrer"
              href="https://trackselecta.com/library/keys"
            >
              Create a key
            </a>{" "}
            with Vault read access. Uploads also need Vault and library write
            access. The key stays in this tab.
          </p>
          <button className="primary" disabled={busy}>
            Connect
          </button>
        </form>
      ) : (
        <>
          <div>
            <button
              disabled={busy}
              onClick={() => void run("Loading…", () => browse())}
            >
              {folder ? "All folders" : "Refresh"}
            </button>
            <button
              disabled={busy}
              onClick={() => {
                key = "";
                setConnected(false);
                setPage(undefined);
                setFolder(undefined);
                setNotice("");
              }}
            >
              Disconnect
            </button>
          </div>
          <label>
            Upload to DJ app
            <input
              type="file"
              accept=".wav,.wave,.flac,.mp3"
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file)
                  void run("Uploading…", async () => {
                    await request("upload", file);
                    await browse();
                    setNotice(file.name + " saved in DJ app.");
                  });
              }}
            />
          </label>
          {folder && <strong>{folder.name}</strong>}
          {page && !page.entries.length && !page.folders.length && (
            <p>{folder ? "No available tracks." : "No available folders."}</p>
          )}
          {page?.folders.map((f) => (
            <button
              disabled={busy}
              key={f.folderId}
              onClick={() => void run("Loading…", () => browse(f))}
            >
              {f.name}
              {f.owner ? " · " + f.owner : ""}
            </button>
          ))}
          {page?.entries.map((e) => (
            <button
              disabled={busy}
              key={e.entryId}
              onClick={() =>
                void run("Adding " + e.filename + "…", async () => {
                  const file = await download(e.entryId);
                  const report = await added(
                    [{ file, path: "Vault/" + file.name }],
                    true,
                    e.entryId,
                  );
                  setNotice(
                    report.count
                      ? file.name + " added to Library."
                      : "Use WAV, MP3 or FLAC audio.",
                  );
                })
              }
            >
              Add · {e.filename}
            </button>
          ))}
          {(page?.nextEntryCursor || page?.nextFolderCursor) && (
            <button
              disabled={busy}
              onClick={() => void run("Loading…", () => browse(folder, true))}
            >
              More
            </button>
          )}
        </>
      )}
      <p role="status">{notice}</p>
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
