import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { send, type Song } from "./api";
import type { Room } from "./desk-snapshot";
import { creditOf } from "./display-credits";
import { Icon } from "./icons";
import { Pop } from "./pop";
import { readFriends, type Person } from "./selecta-data";
import { size } from "./selecta-vault";
import { useShareMember } from "./vault-state";
import {
  address,
  friendRecipient,
  grants,
  identify,
  roomContacts,
  withdraw,
  type Grant,
  type Contact,
  type Recipient,
  type AccountCall,
} from "./share-contacts";
import {
  canOffer,
  grantCopy,
  prepareCopy,
  requireAccount,
  type Copy,
} from "./track-sharing";
import "./share-track.css";

const Picker = createContext<((song: Song) => void) | null>(null);

export function TrackSharing({
  room,
  children,
  enabled,
}: {
  room?: Room;
  children: ReactNode;
  enabled: boolean;
}) {
  const member = useShareMember();
  const [picked, pick] = useState<{ member: string; song: Song }>();
  const owner = enabled ? member : undefined;
  useEffect(() => {
    pick(undefined);
  }, [owner]);
  return (
    <Picker.Provider
      value={owner ? (song) => pick({ member: owner, song }) : null}
    >
      {children}
      {picked && picked.member === owner && (
        <Share
          key={owner}
          member={owner}
          room={room}
          song={picked.song}
          close={() => pick(undefined)}
        />
      )}
    </Picker.Provider>
  );
}

export function ShareTrackButton({
  song,
  close,
}: {
  song: Song;
  close: () => void;
}) {
  const choose = useContext(Picker);
  if (!choose || !canOffer(song)) return null;
  return (
    <button
      className="bare"
      data-id="share-track"
      type="button"
      onClick={() => {
        close();
        choose(song);
      }}
    >
      <Icon name="people" size={14} /> Share track…
    </button>
  );
}

function Share({
  member,
  song,
  room,
  close,
}: {
  member: string;
  song: Song;
  room?: Room;
  close: () => void;
}) {
  const [people, setPeople] = useState<Person[]>([]);
  const [current, setCurrent] = useState<Grant[]>([]);
  const [cursor, more] = useState<string | null>(null);
  const [copy, found] = useState<Copy>();
  const [query, type] = useState("");
  const [picked, pick] = useState<Recipient>();
  const [removing, remove] = useState<Grant>();
  const [working, busy] = useState("");
  const [message, tell] = useState("");
  const [problem, warn] = useState("");
  const [version, retry] = useState(0);
  const latest = useRef(room);
  latest.current = room;
  const live = useRef<AbortController | null>(null);
  const locked = useRef(false);
  const { title, artist } = creditOf(song);
  const context = (signal: AbortSignal) => {
    const valid = () => requireAccount(member, signal);
    const ask: AccountCall = async <T,>(op: string, fields = {}) => {
      valid();
      const result = await send<T>("selecta", { op, member, ...fields });
      valid();
      return result;
    };
    return { valid, signal, ask, member, room: () => latest.current };
  };
  const failed = (error: unknown) =>
    warn(
      error instanceof Error
        ? error.message
        : "Check the connection and try again.",
    );
  useEffect(() => {
    const ctrl = new AbortController();
    live.current = ctrl;
    const ctx = context(ctrl.signal);
    warn("");
    found(undefined);
    setCurrent([]);
    more(null);
    void ctx
      .ask("friends")
      .then(readFriends)
      .then((f) => setPeople(f.friends))
      .catch(() => {
        if (!ctrl.signal.aborted) warn("Couldn’t refresh friends.");
      });
    void prepareCopy(ctx, song)
      .then(async (info) => {
        found(info);
        if (info.entry) {
          const response = await grants(ctx.ask, info.entry);
          setCurrent(response.page);
          more(response.cursor);
        }
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) failed(e);
      });
    return () => {
      ctrl.abort();
      live.current = null;
    };
    // The room is read again at dispatch. Playback snapshots don't restart the lookup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, member, song]);

  async function act(
    label: string,
    run: (ctx: ReturnType<typeof context>) => Promise<void>,
  ) {
    if (locked.current || !live.current) return;
    const ctrl = live.current;
    locked.current = true;
    busy(label);
    tell("");
    warn("");
    try {
      await run(context(ctrl.signal));
    } catch (e) {
      if (!ctrl.signal.aborted) failed(e);
    } finally {
      locked.current = false;
      busy("");
    }
  }
  function lookup(source: Contact | string) {
    void act("Checking account…", async (ctx) =>
      pick(await identify(ctx.ask, member, source)),
    );
  }
  const filter = query.trim().toLocaleLowerCase();
  const matching = (name: string) => name.toLocaleLowerCase().includes(filter);
  const friends = people.filter((p) => matching(p.name));
  const accounts = new Map<string, string>();
  for (const p of [
    ...people,
    ...current.map((g) => ({ name: g.displayName, id: g.memberId })),
  ]) {
    const key = p.name.trim().toLocaleLowerCase();
    if (!accounts.has(key)) accounts.set(key, p.id);
    else if (accounts.get(key) !== p.id) accounts.set(key, "");
  }
  const recipientName = (name: string, id: string) => {
    const known = accounts.get(name.trim().toLocaleLowerCase());
    return known == null || known === id ? name : address(name, id);
  };
  const guests = roomContacts(room).filter((p) => matching(p.name));
  const link = filter.startsWith("https://trackselecta.com/friend/");
  const confirm = picked || removing;
  const shared = new Set(current.map((g) => g.memberId));
  const pending = !!working;
  const dispatch = working === "Sharing…" || working === "Removing…";
  return (
    <Pop
      title="Share track"
      closeId="close-share"
      dismissal={dispatch ? "locked" : "any"}
      close={close}
      scrollBody
    >
      <div className="shareTrack" data-agent-secret="">
        <div className="shareCredit">
          <b dir="auto">{title}</b>
          {artist && <small dir="auto">{artist}</small>}
        </div>
        {problem && (
          <div role="alert">
            {problem}{" "}
            {!pending && (
              <button
                type="button"
                onClick={() => {
                  retry(version + 1);
                  pick(undefined);
                  remove(undefined);
                }}
              >
                Refresh
              </button>
            )}
          </div>
        )}
        {(working || message || (!copy && !problem)) && (
          <div role="status">{working || message || "Checking Vault…"}</div>
        )}
        {confirm ? (
          <>
            <div className="shareCheck">
              <strong>
                {removing
                  ? "Remove download access for"
                  : "Share a download with"}{" "}
                <bdi>
                  {recipientName(confirm.displayName, confirm.memberId)}
                </bdi>
                ?
              </strong>
              {picked?.contact && (
                <span>
                  In this room as <bdi>{picked.contact.name}</bdi>
                </span>
              )}
              {removing ? (
                <span>They can keep copies already downloaded.</span>
              ) : (
                <span>
                  {copy?.entry
                    ? "They can keep this file."
                    : "This uploads the file to your Vault first."}{" "}
                  {copy && size(copy.size)}
                </span>
              )}
            </div>
            <div className="shareControls">
              <button
                type="button"
                disabled={dispatch}
                onClick={() => {
                  if (pending) close();
                  else {
                    pick(undefined);
                    remove(undefined);
                    warn("");
                  }
                }}
              >
                {pending ? "Cancel sharing" : "Back"}
              </button>
              {removing ? (
                <button
                  className="dangerAction"
                  data-id="revoke-track"
                  disabled={pending}
                  onClick={() =>
                    void act("Removing…", async (ctx) => {
                      await withdraw(ctx.ask, removing);
                      setCurrent((rows) =>
                        rows.filter((row) => row.shareId !== removing.shareId),
                      );
                      remove(undefined);
                      tell("Download access removed.");
                    })
                  }
                >
                  Remove access
                </button>
              ) : (
                picked && (
                  <button
                    className="primary"
                    data-id="confirm-track-share"
                    disabled={pending || !copy || shared.has(picked.memberId)}
                    onClick={() => {
                      if (copy)
                        void act(
                          copy.entry ? "Sharing…" : "Uploading…",
                          async (ctx) => {
                            const result = await grantCopy(
                              {
                                ...ctx,
                                beforeSend: async () => {
                                  busy("Sharing…");
                                },
                              },
                              copy,
                              picked,
                            );
                            found({ ...copy, entry: result.entryId });
                            setCurrent((rows) => [
                              {
                                ...result,
                                memberId: picked.memberId,
                                displayName: picked.displayName,
                                filename: title,
                              },
                              ...rows,
                            ]);
                            tell("Shared with " + picked.displayName + ".");
                            pick(undefined);
                            type("");
                          },
                        );
                    }}
                  >
                    {shared.has(picked.memberId)
                      ? "Already shared"
                      : copy?.entry
                        ? "Share download"
                        : "Upload and share"}
                  </button>
                )
              )}
            </div>
          </>
        ) : (
          <>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (link) lookup(query);
              }}
            >
              <input
                aria-label="Find a friend or paste a friend link"
                placeholder="Find a friend or paste a friend link"
                disabled={pending}
                maxLength={300}
                value={query}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => type(e.target.value)}
              />
              {link && (
                <button type="submit" disabled={pending}>
                  Look up
                </button>
              )}
            </form>
            {current.length > 0 && (
              <section>
                <h3>Can download</h3>
                {current.map((g) => (
                  <div className="shareRow" key={g.shareId}>
                    <bdi>{recipientName(g.displayName, g.memberId)}</bdi>
                    <button
                      className="bare"
                      type="button"
                      disabled={pending}
                      onClick={() => {
                        remove(g);
                        tell("");
                      }}
                    >
                      Remove…
                    </button>
                  </div>
                ))}
              </section>
            )}
            {cursor && (
              <button
                disabled={pending}
                onClick={() =>
                  void act("Checking access…", async (ctx) => {
                    const response = await grants(ctx.ask, copy?.entry, cursor);
                    setCurrent((rows) => [...rows, ...response.page]);
                    more(response.cursor);
                  })
                }
              >
                More recipients
              </button>
            )}
            {!!guests.length && (
              <section>
                <h3>In this room</h3>
                {guests.map((p) => (
                  <button
                    type="button"
                    className="bare shareRow"
                    key={p.role}
                    data-id="share-dj"
                    disabled={pending}
                    onClick={() => lookup(p)}
                  >
                    <bdi>{p.name}</bdi>
                    <Icon name="arrow" size={14} />
                  </button>
                ))}
              </section>
            )}
            {!!friends.length && (
              <section>
                <h3>Friends</h3>
                {friends.map((p) => (
                  <button
                    type="button"
                    className="bare shareRow"
                    key={p.id}
                    data-id="share-friend"
                    disabled={pending || shared.has(p.id)}
                    onClick={() => {
                      pick(friendRecipient(p));
                      tell("");
                    }}
                  >
                    <bdi>{recipientName(p.name, p.id)}</bdi>
                    {shared.has(p.id) ? (
                      <small>Shared</small>
                    ) : (
                      <Icon name="arrow" size={14} />
                    )}
                  </button>
                ))}
              </section>
            )}
            {!link && !guests.length && !friends.length && !problem && copy && (
              <small>
                {filter
                  ? "No matches"
                  : "Paste a Selecta friend link to choose someone."}
              </small>
            )}
          </>
        )}
      </div>
    </Pop>
  );
}
