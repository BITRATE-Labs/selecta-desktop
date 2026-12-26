import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  friendAction,
  friendsSnapshot,
  subscribeAccount,
  startLogin,
  pollLogin,
  signOut,
  type DeviceLogin,
  type FriendsState,
} from "./account";
import { Pop } from "./widgets";
import { send, type Room } from "./api";
import { djLink, publicCode } from "./room-link";
import "./friends.css";

const native = "__TAURI_INTERNALS__" in window;
const target = /^#friend=([a-zA-Z0-9_]{3,24})$/.exec(location.hash)?.[1] ?? "";
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
function count(state: FriendsState | null) {
  return state
    ? state.contacts.filter((c) => c.status === "incoming").length +
        state.invites.filter((i) => !i.sent).length
    : 0;
}

export function Friends({
  room,
  closeMenu,
  name,
}: {
  room?: Room;
  closeMenu: () => void;
  name: string;
}) {
  const state = useSyncExternalStore(subscribeAccount, friendsSnapshot);
  const [open, show] = useState(!!target);
  const [availableFor, setAvailableFor] = useState<string>();
  const [notice, tell] = useState("");
  const [offline, warn] = useState(false);
  const id = state?.me.id;
  const available = !!id && id === availableFor;
  const pending = count(state);
  useEffect(() => {
    if (!id) return;
    let disposed = false;
    const refresh = async () => {
      const previous = count(friendsSnapshot());
      try {
        await friendAction("state", { available });
        if (disposed) return;
        warn(false);
        if (count(friendsSnapshot()) > previous)
          tell("New friend request or invite");
      } catch {
        if (!disposed) warn(true);
      }
    };
    void refresh();
    const timer = setInterval(refresh, 25000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [id, available]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => tell(""), 4500);
    return () => clearTimeout(timer);
  }, [notice]);
  function enter() {
    closeMenu();
    show(true);
    tell("");
  }
  return (
    <>
      <button className="bare" data-id="friends" onClick={enter}>
        Friends{pending ? " · " + pending : ""}
      </button>
      {createPortal(
        <>
          {notice && !open && (
            <button className="friendToast" onClick={enter}>
              {notice}
            </button>
          )}
          {open && (
            <Pop title="Friends" close={() => show(false)} dismissOutside>
              <div className="friendsPanel">
                {state ? (
                  <Directory
                    key={state.me.id}
                    state={state}
                    room={room}
                    name={name}
                    available={available}
                    setAvailable={(value) =>
                      setAvailableFor(value ? id : undefined)
                    }
                    offline={offline}
                  />
                ) : (
                  <SignIn />
                )}
              </div>
            </Pop>
          )}
        </>,
        document.body,
      )}
    </>
  );
}

function SignIn() {
  const [login, begin] = useState<DeviceLogin>();
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  useEffect(() => {
    if (!login) return;
    const controller = new AbortController();
    const deadline = Date.now() + login.expires_in * 1000;
    let interval = Math.max(5, login.interval) * 1000;
    let timer: number;
    async function poll() {
      if (!login || controller.signal.aborted) return;
      try {
        if (Date.now() >= deadline)
          throw Error("This code expired. Start again.");
        const pending = await pollLogin(login.device_code, controller.signal);
        if (controller.signal.aborted || !pending) return;
        if (pending === "slow_down") interval += 5000;
        timer = window.setTimeout(poll, interval);
      } catch (e) {
        if (!controller.signal.aborted) {
          begin(undefined);
          warn(message(e));
        }
      }
    }
    timer = window.setTimeout(poll, interval);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [login]);
  return (
    <>
      <h3>{target ? "Add @" + target : "Play together again"}</h3>
      <p>
        Sign in to find DJs and exchange invites. You can keep mixing as a
        guest.
      </p>
      {login ? (
        <>
          <p>Enter this code in your browser</p>
          <strong className="friendCode">{login.user_code}</strong>
          <div className="friendActions">
            {native ? (
              <button
                className="primary"
                onClick={() =>
                  void send("open_friends", { action: "verify" }).catch((e) =>
                    warn(message(e)),
                  )
                }
              >
                Open sign-in
              </button>
            ) : (
              <a href={login.verification_uri} target="_blank" rel="noreferrer">
                Open sign-in
              </a>
            )}
            <button onClick={() => begin(undefined)}>Cancel</button>
          </div>
          <small>{login.verification_uri}</small>
        </>
      ) : (
        <button
          className="primary"
          disabled={busy}
          data-agent-secret
          onClick={async () => {
            wait(true);
            warn("");
            try {
              begin(await startLogin());
            } catch (e) {
              warn(message(e));
            } finally {
              wait(false);
            }
          }}
        >
          {busy ? "Connecting…" : "Sign in with Google or Discord"}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

type Props = {
  state: FriendsState;
  room?: Room;
  name: string;
  available: boolean;
  setAvailable: (on: boolean) => void;
  offline: boolean;
};
function Directory({
  state,
  room,
  name,
  available,
  setAvailable,
  offline,
}: Props) {
  const { me, contacts, invites } = state;
  const [display, edit] = useState(me.name || name);
  const [handle, choose] = useState(me.handle || "");
  const [find, search] = useState(target);
  const [busy, wait] = useState(false);
  const [notice, tell] = useState("");
  const [radio, listen] = useState("");
  const [changing, change] = useState(!me.handle);
  const [confirm, ask] = useState("");
  const code =
    room?.online &&
    room.public_id &&
    room.group?.settings &&
    (room.group.settings.listing ||
      room.group.settings.listed === "Listener code active")
      ? publicCode(room.public_id)
      : undefined;
  const link = room?.online && room.invite ? djLink(room.invite) : undefined;
  async function perform(fn: () => Promise<unknown>, ok = "") {
    wait(true);
    tell("");
    try {
      await fn();
      tell(ok);
      ask("");
    } catch (e) {
      tell(message(e));
    } finally {
      wait(false);
    }
  }
  const action = (op: string, h: string) =>
    void perform(() => friendAction(op, { handle: h }));
  return (
    <>
      <fieldset disabled={busy}>
        <div className="friendActions">
          <strong>{me.handle ? "@" + me.handle : "Choose a handle"}</strong>
          {me.handle && (
            <button onClick={() => change(!changing)}>
              {changing ? "Cancel" : "Edit name"}
            </button>
          )}
          <button
            className="bare"
            onClick={() => {
              setAvailable(false);
              void perform(signOut);
            }}
          >
            Sign out
          </button>
        </div>
        {offline && <p role="alert">Friends offline. Retrying…</p>}
        {changing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void perform(async () => {
                await friendAction("profile", { handle, name: display });
                change(false);
              });
            }}
          >
            {!me.handle && (
              <label>
                Permanent handle
                <input
                  required
                  minLength={3}
                  maxLength={24}
                  placeholder="Letters, numbers or underscores"
                  value={handle}
                  onChange={(e) => choose(e.target.value)}
                />
              </label>
            )}
            <label>
              Display name
              <input
                required
                maxLength={28}
                value={display}
                onChange={(e) => edit(e.target.value)}
              />
            </label>
            <button className="primary" type="submit">
              Save profile
            </button>
          </form>
        ) : (
          <>
            <div className="friendActions">
              <label>
                <input
                  type="checkbox"
                  checked={available}
                  onChange={(e) => setAvailable(e.target.checked)}
                />{" "}
                Available to play
              </label>
              <button
                onClick={() =>
                  void perform(
                    () =>
                      navigator.clipboard.writeText(
                        "https://selecta.basicbit.net/app#friend=" + me.handle,
                      ),
                    "Friend link copied",
                  )
                }
              >
                Copy friend link
              </button>
            </div>
            <form
              className="friendActions"
              onSubmit={(e) => {
                e.preventDefault();
                void perform(async () => {
                  await friendAction("request", {
                    handle: find.trim().replace(/^@/, ""),
                  });
                  search("");
                }, "Request sent");
              }}
            >
              <input
                required
                aria-label="Friend handle"
                placeholder="@handle"
                value={find}
                onChange={(e) => search(e.target.value)}
              />
              <button className="primary">Add friend</button>
            </form>
            {link && (
              <div className="friendActions">
                <button
                  onClick={() =>
                    void perform(
                      () => navigator.clipboard.writeText(link),
                      "DJ link copied",
                    )
                  }
                >
                  Copy DJ link
                </button>
                <small>Anyone with this link can DJ without approval.</small>
              </div>
            )}
            {invites
              .filter((i) => !i.sent)
              .map((i) => (
                <div className="friendRow" key={i.id}>
                  <strong>@{i.handle} invited you to listen</strong>
                  <button
                    className="primary"
                    onClick={() =>
                      void perform(async () => {
                        const value = await friendAction("redeem", {
                          id: i.id,
                        });
                        if (value && /^[A-Z0-9]{6}$/.test(value)) {
                          listen(value);
                          if (native)
                            await send("open_friends", {
                              action: "listen",
                              code: value,
                            });
                        }
                      })
                    }
                  >
                    Accept
                  </button>
                  <button
                    onClick={() =>
                      void perform(() => friendAction("dismiss", { id: i.id }))
                    }
                  >
                    Dismiss
                  </button>
                </div>
              ))}
            {radio &&
              (native ? (
                <button
                  onClick={() =>
                    void perform(() =>
                      send("open_friends", { action: "listen", code: radio }),
                    )
                  }
                >
                  Open radio · {radio}
                </button>
              ) : (
                <a
                  href={"https://selecta.basicbit.net/#listen=" + radio}
                  target="_blank"
                  rel="noreferrer"
                >
                  Listen in a new tab · {radio}
                </a>
              ))}
            {!contacts.length && (
              <p>
                Add a DJ by their exact handle or send them your friend link.
              </p>
            )}
            {contacts.map((c) => {
              const h = c.handle;
              const sent = invites.find((i) => i.sent && i.handle === h);
              return (
                <div key={h} className="friendRow">
                  <div>
                    <strong>{c.name}</strong>
                    <small>
                      @{h}
                      {c.available && !offline
                        ? " · Available"
                        : c.status === "outgoing"
                          ? " · Requested"
                          : c.status === "incoming"
                            ? " · Wants to play"
                            : c.status === "blocked"
                              ? " · Blocked"
                              : ""}
                    </small>
                  </div>
                  {c.status === "blocked" ? (
                    <button onClick={() => action("unblock", h)}>
                      Unblock
                    </button>
                  ) : (
                    <>
                      {c.status === "incoming" && (
                        <button
                          className="primary"
                          onClick={() => action("accept", h)}
                        >
                          Accept
                        </button>
                      )}
                      {c.status === "friend" &&
                        (sent ? (
                          <button
                            onClick={() =>
                              void perform(() =>
                                friendAction("cancel", { id: sent.id }),
                              )
                            }
                          >
                            Cancel invite
                          </button>
                        ) : (
                          <button
                            disabled={!code}
                            data-hint={
                              !code
                                ? "Start a room with a listener code first."
                                : undefined
                            }
                            onClick={() =>
                              void perform(
                                () =>
                                  friendAction("invite", { handle: h, code }),
                                "Listening invite sent",
                              )
                            }
                          >
                            Invite to listen
                          </button>
                        ))}
                      {confirm === h ? (
                        <>
                          <button onClick={() => action("remove", h)}>
                            Remove
                          </button>
                          <button
                            className="dangerAction"
                            onClick={() => action("block", h)}
                          >
                            Block
                          </button>
                          <button onClick={() => ask("")}>Cancel</button>
                          <small>
                            Saved devices and room access stay unchanged.
                          </small>
                        </>
                      ) : (
                        <button onClick={() => ask(h)}>Manage</button>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </>
        )}
      </fieldset>
      {notice && <p role="status">{notice}</p>}
    </>
  );
}
