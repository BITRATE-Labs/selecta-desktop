import {
  createContext,
  useContext,
  useCallback,
  useMemo,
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
import { useShareMember, vaultAccount, sharingSession } from "./vault-state";
import { SelectaSignIn, type Status } from "./selecta-account";
import { useRemote } from "./selecta-people";
import { canOffer } from "./playable-sources";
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
  grantCopy,
  prepareCopy,
  requireAccount,
  type Copy,
} from "./track-sharing";
import "./share-track.css";

type Selection = { member: string | null; song: Song };
type Action = { signedIn: boolean; choose: (song: Song) => void };
const Picker = createContext<Action | null>(null);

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
  const owner = enabled ? member : undefined;
  const [picked, pick] = useState<Selection>();
  const action = useMemo<Action | null>(
    () =>
      owner === undefined
        ? null
        : {
            signedIn: owner !== null,
            choose: (song) => pick({ member: owner, song }),
          },
    [owner],
  );
  useEffect(() => {
    pick((current) => (current?.member === owner ? current : undefined));
  }, [owner]);
  const close = () => pick(undefined);
  const resume = useCallback((id: string) => {
    pick((current) =>
      current?.member === null ? { ...current, member: id } : current,
    );
  }, []);
  return (
    <Picker.Provider value={action}>
      {children}
      {picked &&
        picked.member === owner &&
        (owner === null ? (
          <SignIn song={picked.song} close={close} resume={resume} />
        ) : (
          <Share
            key={owner}
            member={owner}
            room={room}
            song={picked.song}
            close={close}
          />
        ))}
    </Picker.Provider>
  );
}

function Credit({ song }: { song: Song }) {
  const { title, artist } = creditOf(song);
  return (
    <div className="shareCredit">
      <b dir="auto">{title}</b>
      {artist && <small dir="auto">{artist}</small>}
    </div>
  );
}

function SignIn({
  song,
  close,
  resume,
}: {
  song: Song;
  close: () => void;
  resume: (member: string) => void;
}) {
  const [problem, warn] = useState("");
  const session = useRemote(
    true,
    false,
    () => send<Status>("selecta", { op: "session" }),
    () => {},
  );
  const state = session.data;
  const approved = useRef(false);
  useEffect(() => {
    if (!state || sharingSession(state).signInToShare) return;
    const { member, friendAccess } = sharingSession(state);
    if (approved.current && member && friendAccess === "edit") resume(member);
    vaultAccount(state);
  }, [state, resume]);
  return (
    <Pop title="Share track" closeId="close-share" close={close} scrollBody>
      <div className="shareTrack selecta" data-agent-secret="">
        <Credit song={song} />
        {session.problem ? (
          <div role="alert">
            {session.problem}{" "}
            <button onClick={session.reload}>Try again</button>
          </div>
        ) : state && sharingSession(state).signInToShare ? (
          <SelectaSignIn
            state={state}
            warn={warn}
            intro="Sign in to choose a friend. You’ll confirm before sharing."
            update={(next) => {
              approved.current = next.configured;
              session.put(next);
            }}
          />
        ) : (
          <div role="status">Checking account…</div>
        )}
        {problem && <div role="alert">{problem}</div>}
      </div>
    </Pop>
  );
}
export function ShareTrackButton({
  song,
  close,
}: {
  song: Song;
  close: () => void;
}) {
  const action = useContext(Picker);
  if (!action || !canOffer(song, action.signedIn)) return null;
  return (
    <button
      className="bare"
      data-id="share-track"
      type="button"
      onClick={() => {
        close();
        action.choose(song);
      }}
    >
      <Icon name="people" size={14} /> Share track…
    </button>
  );
}

function recipientLabels(people: Person[], current: Grant[]) {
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
  return recipientName;
}
type Props = { song: Song; member: string; room?: Room; close: () => void };
function useSharing({ song, member, room }: Props) {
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
    setPeople([]);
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

  const recipientName = useMemo(
    () => recipientLabels(people, current),
    [people, current],
  );
  const shared = useMemo(
    () => new Set(current.map((g) => g.memberId)),
    [current],
  );
  const pending = !!working;
  const dispatch = working === "Sharing…" || working === "Removing…";

  function clear() {
    pick(undefined);
    remove(undefined);
    warn("");
  }
  function refresh() {
    clear();
    retry(version + 1);
  }
  function revoke(removing: Grant) {
    void act("Removing…", async (ctx) => {
      await withdraw(ctx.ask, removing);
      setCurrent((rows) =>
        rows.filter((row) => row.shareId !== removing.shareId),
      );
      remove(undefined);
      tell("Download access removed.");
    });
  }
  function grant(picked: Recipient, copy: Copy) {
    void act(copy.entry ? "Sharing…" : "Uploading…", async (ctx) => {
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
          filename: creditOf(song).title,
        },
        ...rows,
      ]);
      tell("Shared with " + picked.displayName + ".");
      pick(undefined);
      type("");
    });
  }
  function showMore() {
    if (!cursor) return;
    void act("Checking access…", async (ctx) => {
      const response = await grants(ctx.ask, copy?.entry, cursor);
      setCurrent((rows) => [...rows, ...response.page]);
      more(response.cursor);
    });
  }
  return {
    problem,
    pending,
    dispatch,
    working,
    message,
    copy,
    refresh,
    clear,
    picked,
    removing,
    recipientName,
    shared,
    grant,
    revoke,
    query,
    type,
    lookup,
    current,
    cursor,
    showMore,
    people,
    chooseFriend: (person: Person) => {
      pick(friendRecipient(person));
      tell("");
    },
    chooseRemoval: (g: Grant) => {
      remove(g);
      tell("");
    },
  };
}
type Sharing = ReturnType<typeof useSharing>;

function Share(props: Props) {
  const state = useSharing(props);
  const { close, song, room } = props;
  const {
    dispatch,
    problem,
    pending,
    refresh,
    working,
    message,
    copy,
    picked,
    removing,
  } = state;
  return (
    <Pop
      title="Share track"
      closeId="close-share"
      dismissal={dispatch ? "locked" : "any"}
      close={close}
      scrollBody
    >
      <div className="shareTrack" data-agent-secret="">
        <Credit song={song} />
        {problem && (
          <div role="alert">
            {problem}{" "}
            {!pending && (
              <button type="button" onClick={refresh}>
                Refresh
              </button>
            )}
          </div>
        )}
        {(working || message || (!copy && !problem)) && (
          <div role="status">{working || message || "Checking Vault…"}</div>
        )}

        {picked || removing ? (
          <Confirm state={state} close={close} />
        ) : (
          <Recipients state={state} room={room} />
        )}
      </div>
    </Pop>
  );
}

function SendDownload({
  state,
  picked,
}: {
  state: Sharing;
  picked: Recipient;
}) {
  const { pending, copy, shared, grant } = state;
  const sent = shared.has(picked.memberId);
  return (
    <button
      className="primary"
      data-id="confirm-track-share"
      disabled={pending || !copy || sent}
      onClick={() => {
        if (copy) grant(picked, copy);
      }}
    >
      {sent
        ? "Already shared"
        : copy?.entry
          ? "Share download"
          : "Upload and share"}
    </button>
  );
}
function Confirm({ state, close }: { state: Sharing; close: () => void }) {
  const {
    picked,
    removing,
    recipientName,
    copy,
    dispatch,
    pending,
    clear,
    revoke,
  } = state;
  const confirm = picked || removing;
  if (!confirm) return null;
  return (
    <>
      <div className="shareCheck">
        <strong>
          {removing ? "Remove download access for" : "Share a download with"}{" "}
          <bdi>{recipientName(confirm.displayName, confirm.memberId)}</bdi>?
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
            else clear();
          }}
        >
          {pending ? "Cancel sharing" : "Back"}
        </button>
        {removing ? (
          <button
            className="dangerAction"
            data-id="revoke-track"
            disabled={pending}
            onClick={() => revoke(removing)}
          >
            Remove access
          </button>
        ) : (
          picked && <SendDownload state={state} picked={picked} />
        )}
      </div>
    </>
  );
}
function Recipients({ state, room }: { state: Sharing; room?: Room }) {
  const {
    query,
    people,
    current,
    pending,
    type,
    lookup,
    recipientName,
    chooseRemoval,
    cursor,
    showMore,
    shared,
    chooseFriend,
    copy,
    problem,
  } = state;
  const filter = query.trim().toLocaleLowerCase();
  const matching = (name: string) => name.toLocaleLowerCase().includes(filter);
  const friends = people.filter((p) => matching(p.name));

  const guests = roomContacts(room).filter((p) => matching(p.name));
  const link = filter.startsWith("https://trackselecta.com/friend/");

  return (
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
                onClick={() => chooseRemoval(g)}
              >
                Remove…
              </button>
            </div>
          ))}
        </section>
      )}
      {cursor && (
        <button disabled={pending} onClick={showMore}>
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
              onClick={() => chooseFriend(p)}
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
  );
}
