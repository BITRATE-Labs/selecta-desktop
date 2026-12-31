import { useState } from "react";
import { Empty, Failed } from "./empty";
import { send } from "./api";
import { PlaylistInvite } from "./playlist-invite";
import { askFriends, useRemote } from "./selecta-people";
import { readViewers, type Playlist, type Viewers } from "./selecta-data";

type Manage = {
  member: string;
  playlist: Playlist;
  refused: (error: unknown) => void;
  refresh: () => void;
};

export function Sharing({
  member,
  playlist,
  refused,
  refresh,
}: Omit<Manage, "member"> & { member?: string | null }) {
  const [expanded, change] = useState(false);
  if (
    !member ||
    member !== playlist.owner ||
    !playlist.canManage ||
    playlist.groupId
  )
    return null;
  return (
    <details
      data-agent-secret
      className="selShare"
      onToggle={(e) => change(e.currentTarget.open)}
    >
      <summary>Manage playlist access</summary>
      {expanded && (
        <PlaylistAccess
          key={playlist.id + "." + playlist.revision}
          {...{ member, playlist, refused, refresh }}
        />
      )}
    </details>
  );
}

export function PlaylistAccess({ member, playlist, refused, refresh }: Manage) {
  const [picked, choose] = useState("");
  const [busy, work] = useState(false);
  const [problem, warn] = useState("");
  const viewersPage = async (before?: Viewers) =>
    readViewers(
      await send("selecta", {
        op: "friend_viewers",
        member,
        crateId: playlist.id,
        cursor: before?.cursor,
      }),
      before,
    );
  const viewers = useRemote(true, false, () => viewersPage(), refused);
  const friends = useRemote(true, false, () => askFriends(member), refused);
  const allowed = new Set(viewers.data?.rows.map((row) => row.id));
  const choices = friends.data?.friends.filter(
    (person) => !allowed.has(person.id),
  );
  async function request(id?: string, share = false) {
    if (busy) return;
    work(true);
    warn("");
    try {
      if (!id) viewers.put(await viewersPage(viewers.data));
      else {
        await send("selecta", {
          op: "friend_grant",
          member,
          memberId: id,
          crateId: playlist.id,
          expectedRevision: playlist.revision,
          share,
        });
        refresh();
      }
    } catch (error) {
      warn(String(error));
      refused(error);
    } finally {
      work(false);
    }
  }

  if (!viewers.data)
    return viewers.problem ? (
      <Failed small problem={viewers.problem} retry={viewers.reload} />
    ) : (
      <Empty small state="busy" name="Checking access…" />
    );

  return (
    <>
      <p>
        Viewers can see track names and playlist order. This does not share your
        audio or notes.
      </p>
      <Recipients
        rows={viewers.data.rows}
        busy={busy}
        revoke={(id) => void request(id)}
      />
      {viewers.data.cursor ? (
        <button disabled={busy} onClick={() => void request()}>
          Load more
        </button>
      ) : (
        <div className="selLine">
          <select
            aria-label="Share with a friend"
            value={picked}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="">Choose a friend</option>
            {choices?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            data-id="share-viewer"
            disabled={busy || !picked}
            onClick={() => void request(picked, true)}
          >
            Share for viewing
          </button>
        </div>
      )}
      <PlaylistInvite {...{ playlist, member, busy, work, refused }} />
      {friends.problem && <small role="alert">{friends.problem}</small>}
      {problem && <small role="alert">{problem}</small>}
    </>
  );
}

function Recipients({
  rows,
  busy,
  revoke,
}: {
  rows: Viewers["rows"];
  busy: boolean;
  revoke: (id: string) => void;
}) {
  const [removing, remove] = useState("");
  return (
    <ul className="selHistory selPeople">
      {rows.map((row) => (
        <li key={row.id}>
          <span>
            {row.name}
            <small>{row.role === "viewer" ? "Can view" : "Can edit"}</small>
          </span>
          {removing === row.id ? (
            <>
              <button
                disabled={busy}
                className="dangerAction"
                onClick={() => revoke(row.id)}
              >
                Remove access
              </button>
              <button className="bare" onClick={() => remove("")}>
                Cancel
              </button>
            </>
          ) : (
            <button className="bare" onClick={() => remove(row.id)}>
              Remove…
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
