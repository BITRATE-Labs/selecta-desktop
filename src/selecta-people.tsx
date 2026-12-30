import { useEffect, useRef, useState, type ReactNode } from "react";
import { send } from "./api";
import { Icon } from "./icons";
import { FriendSharing } from "./friend-sharing";
import { refreshFriends } from "./friend-client";
import {
  readFriends,
  SelectaError,
  type Person,
  type Request,
} from "./selecta-data";

const every = 25_000;
export type Remote<T> = {
  /** Undefined while loading. */
  data: T | undefined;
  problem: string;
  put: (next: T) => void;
  reload: () => void;
};
/** Something on the service, read once and again while `watch` is on. */
export function useRemote<T>(
  on: boolean,
  watch: boolean,
  ask: () => Promise<T>,
  refused: (error: unknown) => void,
): Remote<T> {
  const [data, set] = useState<T>();
  const [problem, warn] = useState("");
  const [round, again] = useState(0);
  const latest = useRef(0);
  const calls = useRef({ ask, refused });
  calls.current = { ask, refused };
  useEffect(() => {
    if (!on) set(undefined);
  }, [on]);
  useEffect(() => {
    if (!on) return;
    const load = () => {
      const mine = ++latest.current;
      calls.current.ask().then(
        (next) => {
          if (mine !== latest.current) return;
          warn("");
          set(next);
        },
        (error) => {
          if (mine !== latest.current) return;
          warn(error instanceof SelectaError ? error.message : String(error));
          calls.current.refused(error);
        },
      );
    };
    load();
    const turn = latest;
    const timer = watch ? window.setInterval(load, every) : 0;
    return () => {
      ++turn.current;
      clearInterval(timer);
    };
  }, [on, watch, round]);
  return {
    data,
    problem,
    put: (next) => {
      ++latest.current;
      warn("");
      set(next);
    },
    reload: () => again((n) => n + 1),
  };
}
export const askFriends = async (member: string) =>
  readFriends(await send<unknown>("selecta", { op: "friends", member }));

function Nothing<T>({
  from,
  children,
}: {
  from: Remote<T>;
  children: (data: T) => ReactNode;
}) {
  if (from.data) return children(from.data);
  return (
    <div className="selEmpty">
      <Icon name="people" size={30} />
      {from.problem ? (
        <>
          <p role="alert">{from.problem}</p>
          <button onClick={from.reload}>Try again</button>
        </>
      ) : (
        <b role="status">Loading…</b>
      )}
    </div>
  );
}
function useAct(refused: (error: unknown) => void) {
  const [busy, work] = useState(false);
  const [problem, warn] = useState("");
  const [done, say] = useState("");
  async function act(fn: () => Promise<unknown>, ok = "") {
    if (busy) return;
    work(true);
    warn("");
    say("");
    try {
      const said = await fn();
      say(typeof said === "string" ? said : ok);
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e));
      refused(e);
    } finally {
      work(false);
    }
  }
  const words = (
    <>
      {problem && (
        <p role="alert" className="selBad">
          {problem}
        </p>
      )}
      {done && (
        <p role="status" className="accent">
          {done}
        </p>
      )}
    </>
  );
  return { busy, act, words };
}

type Panel = { member: string; refused: (error: unknown) => void };

export function FriendsPanel({
  member,
  refused,
  playlists,
  close,
}: Panel & { playlists: (friend: Person) => void; close: () => void }) {
  const [access, showAccess] = useState(false);
  const friends = useRemote(true, true, () => askFriends(member), refused);
  const [code, paste] = useState("");
  const [leaving, ask] = useState("");
  const { busy, act, words } = useAct(refused);
  const change = (request: Record<string, unknown>, ok?: string) =>
    act(async () => {
      friends.put(
        readFriends(await send<unknown>("selecta", { ...request, member })),
      );
      ask("");
      if (request.op === "friend_request") paste("");
      void refreshFriends();
    }, ok);
  const row = (p: Request, incoming: boolean) => (
    <li key={p.request}>
      <span>
        <b>{p.name}</b>
        <small>{incoming ? "Wants to be friends" : "Waiting for them"}</small>
      </span>
      {incoming && (
        <>
          <button
            className="primary"
            disabled={busy}
            onClick={() =>
              void change(
                { op: "friend_accept", requestId: p.request },
                p.name + " is now your friend.",
              )
            }
          >
            Accept
          </button>
          <button
            className="bare"
            disabled={busy}
            onClick={() =>
              void change({ op: "friend_decline", requestId: p.request })
            }
          >
            Decline
          </button>
        </>
      )}
    </li>
  );
  if (access)
    return <FriendSharing back={() => showAccess(false)} close={close} />;
  return (
    <Nothing from={friends}>
      {(state) => (
        <>
          <form
            className="selLine"
            data-agent-secret
            onSubmit={(e) => {
              e.preventDefault();
              void change({ op: "friend_request", code }, "Request sent.");
            }}
          >
            <input
              className="grow"
              data-agent-secret
              data-id="friend-link"
              aria-label="Friend link"
              placeholder="Paste a friend’s link"
              autoComplete="off"
              spellCheck={false}
              maxLength={300}
              value={code}
              onChange={(e) => paste(e.target.value)}
            />
            <button
              className="primary"
              data-id="friend-add"
              disabled={busy || !code.trim()}
            >
              Add friend
            </button>
            <button
              type="button"
              data-id="friend-vault"
              onClick={() => showAccess(true)}
            >
              Vault access
            </button>
            {state.link ? (
              <button
                type="button"
                data-id="friend-copy"
                onClick={() =>
                  void act(
                    () =>
                      navigator.clipboard.writeText(
                        "https://trackselecta.com/friend/" + state.link,
                      ),
                    "Your friend link is copied.",
                  )
                }
              >
                <Icon name="copy" size={15} /> Copy my link
              </button>
            ) : (
              <button
                type="button"
                data-id="friend-make"
                data-hint="Opens your profile on trackselecta.com"
                onClick={() =>
                  void act(() => send("selecta", { op: "profile" }))
                }
              >
                <Icon name="outbound" size={15} /> Make my link
              </button>
            )}
          </form>
          {words}
          {friends.problem && <small role="status">{friends.problem}</small>}
          <ul className="selHistory selPeople" tabIndex={0}>
            {state.incoming.map((p) => row(p, true))}
            {state.friends.map((p) => (
              <li key={p.id}>
                <span>
                  <b>{p.name}</b>
                  {leaving === p.id ? (
                    <small>
                      Playlists you shared stay shared. Manage access on each
                      playlist.
                    </small>
                  ) : (
                    p.about && <small>{p.about}</small>
                  )}
                </span>
                {leaving === p.id ? (
                  <>
                    <button
                      className="dangerAction"
                      disabled={busy}
                      onClick={() =>
                        void change({ op: "friend_remove", memberId: p.id })
                      }
                    >
                      Remove friend
                    </button>
                    <button className="bare" onClick={() => ask("")}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <>
                    <button disabled={busy} onClick={() => playlists(p)}>
                      <Icon name="playlist" size={15} /> Shared playlists
                    </button>
                    <button
                      className="bare"
                      aria-label={"Remove " + p.name}
                      onClick={() => ask(p.id)}
                    >
                      Remove…
                    </button>
                  </>
                )}
              </li>
            ))}
            {state.outgoing.map((p) => row(p, false))}
            {!state.friends.length &&
              !state.incoming.length &&
              !state.outgoing.length && <li>No friends yet</li>}
          </ul>
        </>
      )}
    </Nothing>
  );
}
