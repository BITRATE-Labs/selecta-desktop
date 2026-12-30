// The website approves a short code, never a password entered into the desk.
// The tab identifier lives only here. The Worker holds the account credentials
// in a sealed HttpOnly cookie that also needs this identifier.
export type Approval = { code: string; page: string };
export type LoginChoice = {
  method: "google" | "email";
  flow: "sign-in" | "sign-up";
};
export type Account = {
  name: string;
  write: boolean;
  sync?: "read" | "edit";
  friends?: "read" | "edit";
};
export type Folder = { folderId: string; name: string; owner: string | null };
export type Entry = {
  entryId: string;
  fileId?: string;
  credit?: {
    title?: string;
    artist?: string;
    musicalKey?: string;
    bpm?: number;
  };
  purchase?: { title?: string; artist?: string };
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
  sync: boolean,
  choice?: LoginChoice,
): Promise<Approval> {
  const response = await request(
    "connect",
    tab,
    sync ? { upload, sync } : { upload },
    signal,
  ).catch(() => {
    signal.throwIfAborted();
    throw Error(
      "Selecta Cloud didn’t respond. Check your connection and try again.",
    );
  });
  if (!response.ok) {
    if (response.status === 429)
      throw Error("Too many sign-in requests. Wait a minute and try again.");
    if (response.status === 403)
      throw Error("Open Selecta in its own tab to sign in.");
    if (response.status === 503)
      throw Error("This DJ app isn’t set up for Selecta Cloud.");
    throw Error("Selecta Cloud couldn’t start sign-in. Try again in a moment.");
  }
  const { userCode, token } = await response.json();
  if (
    typeof userCode !== "string" ||
    !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(userCode) ||
    typeof token !== "string" ||
    token.length > 1024 ||
    !/^[\w-]+\.[\w-]+$/.test(token)
  )
    throw Error("Could not confirm this sign-in request.");
  const page = new URL(choice ? "/connect" : "/library/keys/connect", SITE);
  if (choice) {
    page.searchParams.set("method", choice.method);
    page.searchParams.set("flow", choice.flow);
  }
  page.hash = "request=" + encodeURIComponent(token);
  return { code: userCode, page: page.href };
}

export async function signIn(
  show: (a: Approval) => void,
  signal: AbortSignal,
  upload: boolean,
  sync = false,
  choice?: LoginChoice,
) {
  const tab = crypto.randomUUID().replaceAll("-", "");
  const approval = await startApproval(tab, upload, signal, sync, choice);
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
      const { name, write, sync: granted, friends } = await result.json();
      if (
        typeof name !== "string" ||
        typeof write !== "boolean" ||
        (write && !upload) ||
        (friends !== undefined &&
          (!sync ||
            !["read", "edit"].includes(friends) ||
            (friends === "edit" && !write))) ||
        (granted !== undefined &&
          (!sync || !["read", "edit"].includes(granted)))
      )
        throw Error(AGAIN);
      signal.throwIfAborted();
      const account: Account = {
        name,
        write,
        sync: granted,
        ...(friends && { friends }),
      };
      current = { tab, account };
      return account;
    }
    throw Error("The sign-in code expired. Start again for a new code.");
  } catch (e) {
    void revoke(tab);
    throw e;
  }
}

export type CloudAction =
  | "friend-room-list"
  | "friend-room-update"
  | "friend-room-identify"
  | "friend-room-request"
  | "friend-state"
  | "friend-set"
  | "friend-list"
  | "friend-match"
  | "list"
  | "playlists"
  | "playlist"
  | "create"
  | "edit"
  | "trash"
  | "preparation"
  | "sources"
  | "save-preparation";
export class CloudError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
// Metadata uses the same tab-bound session as Vault transfers. An expired or
// replaced account must never finish installing its rows in a different desk.
export async function libraryRequest<T>(
  account: Account,
  action: CloudAction,
  args: object,
): Promise<T> {
  const response = await approvedRequest(account, action, args);
  const value = await response.json();
  if (current?.account !== account) throw Error(AGAIN);
  return value;
}
export async function approvedRequest(
  account: Account,
  action: CloudAction | "friend-play",
  args: object,
) {
  const grant = current;
  if (
    !grant ||
    grant.account !== account ||
    !(action.startsWith("friend-") ? account.friends : account.sync)
  )
    throw Error(AGAIN);
  const response = await request(action, grant.tab, args);
  if (current !== grant) throw Error(AGAIN);
  if (!response.ok) {
    if (response.status === 401) current = undefined;
    const messages: Record<number, string> = {
      401: AGAIN,
      403: "This sign-in doesn’t allow that change.",
      404: "This item is no longer available.",
      409: "This changed on another device. Your edits are still here.",
      413: "Too much data to sync in one change.",
      429: "Selecta Cloud is busy. Try again shortly.",
    };
    throw new CloudError(
      response.status,
      messages[response.status] ?? "Couldn’t sync with Selecta. Try again.",
    );
  }
  return response;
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
