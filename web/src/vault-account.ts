// The website approves a short code, never a password entered into the desk.
// The tab identifier lives only here. The Worker holds the account credentials
// in a sealed HttpOnly cookie that also needs this identifier.
export type Approval = { code: string; page: string };
export type Account = { name: string; write: boolean };
export type Folder = { folderId: string; name: string; owner: string | null };
export type Entry = {
  entryId: string;
  filename: string;
  fileSha: string;
  sizeBytes: number;
};
export type Page = {
  folders: Folder[];
  entries: Entry[];
  nextFolderCursor?: string | null;
  nextEntryCursor?: string | null;
};

const SITE = "https://trackselecta.com";
const AGAIN = "Sign in to Selecta again.";
const MAX_BYTES = 128 * 1024 * 1024;
let current: { account: Account; tab: string } | undefined;
export const signedIn = () => current?.account;

function request(action: string, tab: string, body = {}, signal?: AbortSignal) {
  return fetch("/api/vault/" + action, {
    method: "POST",
    headers: {
      "x-selecta-tab": tab,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    keepalive: action === "revoke",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(15_000)])
      : AbortSignal.timeout(10_000),
  });
}
async function revoke(tab: string) {
  try {
    const r = await request("revoke", tab);
    return r.ok || r.status === 401;
  } catch {
    return false;
  }
}
export function signOut() {
  const grant = current;
  current = undefined;
  return grant ? revoke(grant.tab) : Promise.resolve(true);
}

async function startApproval(
  tab: string,
  upload: boolean,
  signal: AbortSignal,
): Promise<Approval> {
  const response = await request("connect", tab, { upload }, signal);
  if (!response.ok) throw Error("Could not start sign-in. Try again.");
  const { userCode, token } = await response.json();
  if (
    typeof userCode !== "string" ||
    !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(userCode) ||
    typeof token !== "string" ||
    token.length > 1024 ||
    !/^[\w-]+\.[\w-]+$/.test(token)
  )
    throw Error("Could not confirm this sign-in request.");
  return {
    code: userCode,
    page: SITE + "/library/keys/connect?request=" + encodeURIComponent(token),
  };
}

export async function signIn(
  show: (a: Approval) => void,
  signal: AbortSignal,
  upload: boolean,
) {
  const tab = crypto.randomUUID().replaceAll("-", "");
  const approval = await startApproval(tab, upload, signal);
  const deadline = Date.now() + 305_000;
  try {
    signal.throwIfAborted();
    show(approval);
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      signal.throwIfAborted();
      const check = await request("status", tab, {}, signal);
      if (check.status === 410) break;
      // Before approval there is no database row for this device code.
      if (check.status === 401) continue;
      if (!check.ok || (await check.json()).status !== "approved")
        throw Error("Could not confirm approval. Try signing in again.");
      const result = await request("account", tab, {}, signal);
      if (!result.ok) throw Error(AGAIN);
      const { name, write } = await result.json();
      if (
        typeof name !== "string" ||
        typeof write !== "boolean" ||
        (write && !upload)
      )
        throw Error(AGAIN);
      signal.throwIfAborted();
      const account: Account = { name, write };
      current = { tab, account };
      return account;
    }
    throw Error("The sign-in code expired. Start again for a new code.");
  } catch (e) {
    void revoke(tab);
    throw e;
  }
}

function transfer<T>(account: Account, op: string, args: unknown): Promise<T> {
  const grant = current;
  if (!grant || account !== grant.account) return Promise.reject(Error(AGAIN));
  return new Promise((resolve, reject) => {
    const worker = new Worker("/vault-transfer.js", { type: "module" });
    const stop = () => {
      clearTimeout(timer);
      worker.terminate();
    };
    const timer = setTimeout(() => {
      stop();
      reject(Error("Vault timed out. Try again."));
    }, 180_000);
    worker.onerror = () => {
      stop();
      reject(Error("Vault is unavailable."));
    };
    worker.onmessage = ({ data }) => {
      stop();
      if (current !== grant) return reject(Error(AGAIN));
      if (data.status === 401) current = undefined;
      if (data.error) reject(Error(data.error));
      else resolve(data.result);
    };
    worker.postMessage({ op, args, tab: grant.tab });
  });
}

export function owned(page: Page): Page {
  return {
    ...page,
    folders: page.folders.filter((f) => f.owner === null),
    entries: page.entries.filter(
      (e) =>
        typeof e.fileSha === "string" &&
        /^[a-f0-9]{64}$/.test(e.fileSha) &&
        Number.isSafeInteger(e.sizeBytes) &&
        e.sizeBytes > 0,
    ),
  };
}
export async function list(account: Account, folder?: Folder, more?: Page) {
  if (folder && folder.owner !== null)
    throw Error("Choose a folder in your Vault.");
  const next = owned(
    await transfer<Page>(account, "list", {
      folderId: folder?.folderId,
      folderCursor: more?.nextFolderCursor ?? undefined,
      entryCursor: more?.nextEntryCursor ?? undefined,
    }),
  );
  return more
    ? {
        ...next,
        folders: [...more.folders, ...next.folders],
        entries: [...more.entries, ...next.entries],
      }
    : next;
}
export function checkFile(name: string, bytes: number) {
  if (
    !/\.(wav|wave|flac|mp3)$/i.test(name) ||
    !Number.isSafeInteger(bytes) ||
    bytes <= 0
  )
    throw Error("Choose a WAV, MP3 or FLAC file.");
  if (bytes > MAX_BYTES)
    throw Error("The browser can open tracks up to 128 MB.");
}
export function download(account: Account, entry: Entry) {
  checkFile(entry.filename, entry.sizeBytes);
  return transfer<File>(account, "download", entry);
}
export async function upload(account: Account, file: File) {
  if (!account.write) throw Error("Sign in again and allow Upload audio.");
  checkFile(file.name, file.size);
  return transfer<{
    fileSha: string;
    entryId: string;
    folderId: string;
    existing?: boolean;
  }>(account, "upload", file);
}
