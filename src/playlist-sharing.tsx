import { useEffect, useRef, useState } from "react";
import { send } from "./api";
import { SelectaSignIn, type Status } from "./selecta-account";
import { readPlaylist } from "./selecta-data";
import { useRemote } from "./selecta-people";
import { PlaylistAccess } from "./selecta-share";
import { readLibrary, shareable, sync, useSync } from "./selecta-sync";

export function PlaylistSharing({ scope }: { scope: string }) {
  const [expanded, show] = useState(false);
  return (
    <details
      data-agent-secret
      className="selShare shareInAccount"
      onToggle={(e) => show(e.currentTarget.open)}
    >
      <summary>Share with a friend or invite by link</summary>
      {expanded && <Account scope={scope} />}
    </details>
  );
}

function Account({ scope }: { scope: string }) {
  const [problem, warn] = useState("");
  const status = useRemote(
    true,
    false,
    () => send<Status>("selecta", { op: "session" }),
    () => {},
  );
  const account = status.data;
  if (!account)
    return status.problem ? (
      <p role="alert">
        {status.problem} <button onClick={status.reload}>Try again</button>
      </p>
    ) : (
      <p role="status">Checking account…</p>
    );
  if (account.lab)
    return <p>Account sharing is unavailable in a test profile.</p>;
  if (!account.configured || !account.member)
    return (
      <>
        <SelectaSignIn state={account} update={status.put} warn={warn} />
        {problem && <p role="alert">{problem}</p>}
      </>
    );
  return (
    <OwnedPlaylist key={account.member} scope={scope} member={account.member} />
  );
}

async function linked(scope: string, member: string) {
  const lib = await readLibrary();
  if (!shareable(lib).some((list) => list.key === scope))
    throw new Error("Choose an unlocked playlist.");
  const id = lib.catalog?.selecta_links?.[scope]?.source;
  if (!id) return null;
  const p = readPlaylist(
    await send("selecta", { op: "get", crateId: id, member }),
    id,
  );
  if (p.owner !== member || p.groupId || !p.canManage)
    throw new Error("Only the playlist owner can invite viewers.");
  return p;
}

function OwnedPlaylist({ scope, member }: { scope: string; member: string }) {
  const remote = useRemote(
    true,
    false,
    () => linked(scope, member),
    () => {},
  );
  const [error, warn] = useState("");
  const [preparing, start] = useState(false);
  const syncState = useSync();
  const current = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => current.current?.abort(), []);
  async function prepare() {
    if (current.current) return;
    const job = (current.current = new AbortController());
    start(true);
    warn("");
    try {
      await sync(
        () => window.dispatchEvent(new Event("vault-library")),
        [scope],
        {
          member,
          signal: job.signal,
          createEmpty: true,
        },
      );
      job.signal.throwIfAborted();
      const playlist = await linked(scope, member);
      if (!playlist)
        throw new Error(
          "Sync a playlist with available tracks or start with an empty one.",
        );
      remote.put(playlist);
    } catch (e) {
      if (!job.signal.aborted) warn(e instanceof Error ? e.message : String(e));
    } finally {
      current.current = undefined;
      start(false);
    }
  }
  if (remote.problem)
    return (
      <p role="alert">
        {remote.problem} <button onClick={remote.reload}>Try again</button>
      </p>
    );
  if (remote.data === undefined) return <p role="status">Checking playlist…</p>;
  if (!remote.data)
    return (
      <>
        <p>
          Sync this playlist first. Available tracks will upload to your private
          Vault. Viewers get the tracklist.
        </p>
        <div className="selLine">
          <button
            data-id="sync-to-share"
            disabled={preparing || syncState.running}
            onClick={() => void prepare()}
          >
            Sync playlist
          </button>
          {syncState.running && <small role="status">{syncState.text}</small>}
          {error && <small role="alert">{error}</small>}
        </div>
      </>
    );
  return (
    <PlaylistAccess
      key={remote.data.id + "." + remote.data.revision}
      member={member}
      playlist={remote.data}
      refused={() => {}}
      refresh={remote.reload}
    />
  );
}
