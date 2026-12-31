import { useEffect, useState, useSyncExternalStore } from "react";
import { Empty } from "./empty";
import { periodicCheck } from "./activity";
import { Icon } from "./icons";
import { contacts } from "./room-social-session";
import type { FriendRoom } from "./room-contact";
import { openFriends, refreshCircle } from "./friend-circle";

const useContacts = () =>
  useSyncExternalStore(contacts.subscribe, contacts.get);
function SignIn({ action }: { action: string }) {
  return (
    <button
      type="button"
      className="bare roomSignIn"
      onClick={() => openFriends()}
    >
      <Icon name="people" size={16} /> Sign in to {action}
    </button>
  );
}

export function InviteFriends({
  checked,
  change,
}: {
  checked: boolean;
  change: (next: boolean) => void;
}) {
  const { edit } = useContacts();
  if (!edit) return null;
  return (
    <label
      className="check"
      data-hint="Friends can find this room and listen. Anyone with the listener link can also tune in."
    >
      <input
        data-id="start-friends"
        type="checkbox"
        checked={checked}
        onChange={(e) => change(e.target.checked)}
      />
      Show this room to friends
    </label>
  );
}

export function LiveFriends({
  name,
  status,
}: {
  name: string;
  status: string;
}) {
  const { edit, title, failed, shown } = useContacts();
  if (
    !status.startsWith("Listener code") &&
    status !== "Starting listener code"
  )
    return null;
  if (!edit) return <SignIn action="show this room to friends" />;
  const active = status === "Listener code active";
  return (
    <>
      <InviteFriends
        checked={!!title}
        change={(enable) =>
          void contacts.discover(enable ? name || "Room" : undefined, active)
        }
      />
      {title && (
        <small className="roomHint" role="status">
          {failed || status.startsWith("Listener code failed")
            ? "Friends can’t see this room yet."
            : !shown || !active
              ? "Connecting…"
              : "Friends can listen. Anyone with the listener link can also tune in."}
        </small>
      )}
    </>
  );
}

export function ContactChoice() {
  const { edit, accepting } = useContacts();
  if (!edit) return <SignIn action="receive friend requests" />;
  return (
    <label className="check">
      <input
        type="checkbox"
        checked={accepting}
        onChange={(e) => contacts.allow(e.target.checked)}
      />
      Allow friend requests from DJs
    </label>
  );
}

type Identity = {
  displayName: string;
  memberId: string;
  state: "self" | "new" | "incoming" | "sent" | "friend";
};
/** One press, unless the account has another name than the DJ in the room. */
export function AddFriend({ card, name }: { card: string; name: string }) {
  const { request, edit } = useContacts();
  const [result, show] = useState<{
    identity: Identity;
    request: typeof request;
  }>();
  const [busy, wait] = useState(false);
  const [error, warn] = useState(false);
  if (!request || !edit) return <SignIn action="add a friend" />;
  const person = result?.request === request ? result.identity : undefined;
  const run = async (sure: boolean) => {
    if (busy || request !== contacts.get().request) return;
    warn(false);
    wait(true);
    try {
      const identity =
        person ?? (await request<Identity>("identify", { card }));
      const { displayName, memberId, state } = identity;
      if (state !== "new" || (!sure && displayName !== name))
        return show({ identity, request });
      await request("request", { card, memberId });
      void refreshCircle();
      show({ identity: { ...identity, state: "sent" }, request });
    } catch {
      warn(true);
      show(undefined);
    } finally {
      wait(false);
    }
  };
  if (!person)
    return (
      <>
        <button
          type="button"
          className="bare"
          data-id="add-dj-friend"
          disabled={busy}
          onClick={() => void run(false)}
        >
          <Icon name="people" size={17} />
          Add friend
        </button>
        {error && (
          <small role="alert">
            Couldn’t reach this DJ’s account. Try again.
          </small>
        )}
      </>
    );
  if (person.state === "self") return <small>Your account</small>;
  if (person.state === "incoming")
    return (
      <button type="button" onClick={() => openFriends()}>
        View request from {person.displayName}
      </button>
    );
  if (person.state !== "new")
    return (
      <small role="status">
        {person.state === "sent" ? "Request sent to" : "Friends with"}{" "}
        {person.displayName}
      </small>
    );
  return (
    <div className="confirmDJ">
      <h3>
        Send a friend request to <bdi>{person.displayName}</bdi>?
      </h3>
      <div className="roomButtons">
        <button type="button" disabled={busy} onClick={() => show(undefined)}>
          Cancel
        </button>
        <button
          type="button"
          className="primary"
          data-id="send-friend-request"
          disabled={busy}
          onClick={() => void run(true)}
        >
          Send request
        </button>
      </div>
    </div>
  );
}

export function FriendRooms({
  busy,
  join,
}: {
  busy: boolean;
  join: (code: string) => void;
}) {
  const { request } = useContacts();
  const [result, show] = useState<{
    request: typeof request;
    list?: FriendRoom[];
  }>();
  useEffect(() => {
    if (!request) return;
    let live = true,
      loading = false;
    const read = async () => {
      if (loading) return;
      loading = true;
      try {
        const list = await request<FriendRoom[]>("list", {});
        if (live) show({ request, list });
      } catch {
        if (live) show({ request });
      } finally {
        loading = false;
      }
    };
    void read();
    const stop = periodicCheck(20000, read, { visibleOnly: true });
    return () => {
      live = false;
      stop();
    };
  }, [request]);
  const rows = result && result.request === request ? result : undefined;
  return (
    <section className="friendRooms" aria-labelledby="friends-playing">
      <h3 id="friends-playing">Friends</h3>
      {!request ? (
        <SignIn action="see friends’ rooms" />
      ) : !rows ? (
        <Empty small state="busy" name="Looking for friends’ rooms…" />
      ) : !rows.list ? (
        <Empty small state="failed" name="Friends’ rooms unavailable" />
      ) : !rows.list.length ? (
        <Empty small icon="people" name="No friends’ rooms right now" />
      ) : (
        <ul data-id="friend-room-list">
          {rows.list.map((r) => (
            <li key={r.code}>
              <b className="roomInitial" aria-hidden="true">
                {Array.from(r.displayName)[0]?.toUpperCase()}
              </b>
              <span>
                <strong data-hint-clip>{r.title}</strong>
                <span>
                  <bdi>{r.displayName}</bdi> · {r.djs}{" "}
                  {r.djs === 1 ? "DJ" : "DJs"} · {r.listeners} listening
                </span>
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => join(r.code)}
                aria-label={"Listen to " + r.title}
              >
                Listen
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
