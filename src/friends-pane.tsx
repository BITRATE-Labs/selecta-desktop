// Friends, beside the library: who is here, who asks, and what they share.
import {
  useCallback,
  useEffect,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { send } from "./api";
import { here as pointOf, type Point } from "./crate";
import { Empty, Failed } from "./empty";
import {
  addFriend,
  changeCircle,
  circleState,
  closeFriends,
  openFriends,
  refreshCircle,
  said,
  useCircle,
} from "./friend-circle";
import {
  changeAccess,
  sharesVault,
  shareVault,
  useFriendVault,
} from "./friend-client";
import { FriendFace } from "./friend-face";
import { friendSource } from "./friend-library";
import { Icon, type Glyph } from "./icons";
import { Flyout } from "./library-menus";
import { openSharedBy, SelectaSignIn, type Status } from "./selecta-account";
import { AllowMore } from "./selecta-allow";
import type { Circle, Friend, Known, Person } from "./selecta-data";
import { useVault, vaultAccount } from "./vault-state";
import "./friends-pane.css";

const friendScopes = ["friends:read", "friends:write"];
const day = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
});
const people = (count: number, one: string, many = one + "s") =>
  count + " " + (count === 1 ? one : many);

function whereabouts(friend: Friend) {
  const { here, room, played } = friend;
  if (room)
    return [
      room.title,
      people(room.djs, "DJ"),
      room.listeners && room.listeners + " listening",
    ]
      .filter(Boolean)
      .join(" · ");
  if (here) return here === "playing" ? "Playing" : "Online";
  return played ? "Played together " + day.format(played) : "Offline";
}
const rank = (f: Friend) =>
  f.room ? 0 : f.here === "playing" ? 1 : f.here ? 2 : 3;
/** Rooms first, then who plays, who is online and whom this DJ played with. */
export const byPresence = (friends: Friend[]) =>
  [...friends].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (rank(a) === 3 ? (b.played ?? 0) - (a.played ?? 0) : 0) ||
      a.name.localeCompare(b.name),
  );

function PersonRow({
  person,
  note,
  here,
  id,
  menu,
  children,
}: {
  person: Known;
  note?: ReactNode;
  here?: Friend["here"];
  id: string;
  menu?: (at: Point) => void;
  children?: ReactNode;
}) {
  return (
    <li
      data-friend={person.id}
      data-id={id}
      data-here={here}
      onContextMenu={menu && ((e) => menu(pointOf(e)))}
    >
      <FriendFace person={person} />
      <span className="friendName">
        <b dir="auto" data-hint-clip>
          {person.name}
        </b>
        {note && <small data-hint-clip>{note}</small>}
      </span>
      {children}
    </li>
  );
}

function Group({
  name,
  count,
  children,
}: {
  name: string;
  count: number;
  children: ReactNode;
}) {
  if (!count) return null;
  return (
    <section>
      <h3>
        {name} <small>{count}</small>
      </h3>
      <ul>{children}</ul>
    </section>
  );
}

/** Buttons wait for the answer, and a refusal stays until the next press. */
function useAct() {
  const [busy, work] = useState(false);
  const [problem, warn] = useState("");
  const act = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    work(true);
    warn("");
    try {
      await fn();
    } catch (error) {
      warn(said(error));
    } finally {
      work(false);
    }
  };
  return { busy, problem, warn, act };
}
type Act = ReturnType<typeof useAct>;

function AddField({
  act: { busy, act },
  text,
  type,
  link,
}: {
  act: Act;
  text: string;
  type: (text: string) => void;
  link: string | null;
}) {
  const [answer, say] = useState<{ text: string; choices?: Known[] }>();
  const [copied, copy] = useState(false);
  const add = (memberId?: string) =>
    act(async () => {
      say(undefined);
      const { added, choices } = await addFriend({ text, memberId });
      if (added) {
        type("");
        say({
          text: added.friend
            ? added.name + " is your friend"
            : "Request sent to " + added.name,
        });
      } else if (choices?.length) say({ text: "Several DJs", choices });
      else say({ text: "No DJ with this name" });
    });
  const share = () =>
    act(async () => {
      let code = link;
      if (!code) {
        await changeCircle("link");
        code = circleState().circle?.link ?? null;
      }
      await navigator.clipboard.writeText(
        "https://trackselecta.com/friend/" + code,
      );
      copy(true);
      window.setTimeout(() => copy(false), 2500);
    });
  return (
    <>
      <form
        className="friendAdd"
        data-agent-secret
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) void add();
        }}
      >
        <input
          data-id="friend-name"
          data-agent-secret
          aria-label="DJ name, link or code"
          placeholder="DJ name, link or code"
          autoComplete="off"
          spellCheck={false}
          maxLength={300}
          value={text}
          onChange={(e) => {
            say(undefined);
            type(e.target.value);
          }}
        />
        <button
          className="primary"
          data-id="friend-add"
          disabled={busy || !text.trim()}
        >
          Add
        </button>
        <button
          type="button"
          data-id="friend-copy"
          aria-label="Copy my friend link"
          data-hint={copied ? "Copied" : "Copy my friend link"}
          disabled={busy}
          onClick={() => void share()}
        >
          <Icon name={copied ? "check" : "link"} size={16} />
        </button>
        <CloseButton />
      </form>
      <p className="friendAnswer" role="status">
        {copied ? "Link copied" : answer?.text}
      </p>
      {answer?.choices && (
        <ul className="friendChoices">
          {answer.choices.map((person) => (
            <PersonRow
              key={person.id}
              id="friend-choice"
              person={person}
              note={person.about}
            >
              <button disabled={busy} onClick={() => void add(person.id)}>
                Add
              </button>
            </PersonRow>
          ))}
        </ul>
      )}
    </>
  );
}

type Menu = { friend: Friend; at: Point; sure?: "remove" | "block" };
function FriendMenu({
  menu: { friend, at, sure },
  ask,
  close,
  act,
  openLibrary,
}: {
  menu: Menu;
  ask: (sure: Menu["sure"]) => void;
  close: () => void;
  act: Act;
  openLibrary?: () => void;
}) {
  const { value, session } = useFriendVault();
  const access = value?.friends.find((f) => f.memberId === friend.id);
  const run = (fn: () => Promise<unknown>) => {
    close();
    void act.act(fn);
  };
  const item = (
    id: string,
    icon: Glyph,
    name: string,
    go: () => void,
    danger = false,
  ) => (
    <button
      type="button"
      data-id={id}
      className={"bare" + (danger ? " roomDanger" : "")}
      onClick={go}
    >
      <Icon name={icon} size={17} />
      {name}
    </button>
  );
  if (sure)
    return (
      <Flyout at={at} label={friend.name} close={close}>
        <div className="djOptions friendMenu">
          <div className="confirmDJ">
            <h3>
              {sure === "block" ? "Block" : "Remove"} <bdi>{friend.name}</bdi>?
            </h3>
            <div className="roomButtons">
              <button onClick={close}>Cancel</button>
              <button
                className="dangerAction"
                data-id="friend-confirm"
                onClick={() =>
                  run(() => changeCircle(sure, { memberId: friend.id }))
                }
              >
                {sure === "block" ? "Block" : "Remove"}
              </button>
            </div>
          </div>
        </div>
      </Flyout>
    );
  const shared = access && access.mode !== "off";
  return (
    <Flyout at={at} label={friend.name} close={close}>
      <div className="djOptions friendMenu">
        <strong dir="auto">{friend.name}</strong>
        {openLibrary &&
          item("friend-open", "library", "Open library", () => {
            close();
            openLibrary();
          })}
        {item("friend-playlists", "playlist", "Shared playlists", () => {
          close();
          openSharedBy(friend);
        })}
        {access &&
          session?.edit &&
          (shared || value?.all !== "off") &&
          item(
            "friend-share",
            shared ? "check" : "song",
            "Can play my tracks",
            () =>
              run(() =>
                changeAccess({
                  memberId: friend.id,
                  mode: shared ? "off" : null,
                }),
              ),
          )}
        {item("friend-remove", "remove", "Remove…", () => ask("remove"), true)}
        {item("friend-block", "hide", "Block…", () => ask("block"), true)}
      </div>
    </Flyout>
  );
}

/** Tracks for everybody at once, and whether friends see this DJ at all. */
function Switches({ circle, act }: { circle: Circle; act: Act }) {
  const { value, session } = useFriendVault();
  const row = (
    id: string,
    name: string,
    on: boolean,
    change: () => Promise<unknown>,
  ) => (
    <button
      type="button"
      role="switch"
      data-id={id}
      aria-checked={on}
      disabled={act.busy}
      onClick={() => void act.act(change)}
    >
      {name}
      <span aria-hidden="true">{on ? "On" : "Off"}</span>
    </button>
  );
  const shares = sharesVault(value);
  return (
    <div className="friendSwitches">
      {value &&
        session?.edit &&
        row("friend-tracks", "Friends can play my tracks", shares, () =>
          shareVault(!shares),
        )}
      {row("friend-offline", "Appear offline", circle.hidden, () =>
        changeCircle("appear", { hidden: !circle.hidden }),
      )}
    </div>
  );
}

function Requests({ circle, act }: { circle: Circle; act: Act }) {
  const answer = (op: string, requestId: string) =>
    void act.act(() => changeCircle(op, { requestId }));
  return (
    <Group name="Requests" count={circle.incoming.length}>
      {circle.incoming.map((p) => (
        <PersonRow key={p.request} id="friend-incoming" person={p}>
          <button
            className="primary"
            data-id="friend-accept"
            disabled={act.busy}
            onClick={() => answer("accept", p.request)}
          >
            Accept
          </button>
          <button
            data-id="friend-decline"
            disabled={act.busy}
            onClick={() => answer("decline", p.request)}
          >
            Decline
          </button>
        </PersonRow>
      ))}
    </Group>
  );
}

function Strangers({ circle, act }: { circle: Circle; act: Act }) {
  const run = (fn: () => Promise<unknown>) => void act.act(fn);
  return (
    <>
      <Group name="Sent" count={circle.outgoing.length}>
        {circle.outgoing.map((p) => (
          <PersonRow key={p.request} id="friend-outgoing" person={p}>
            <button
              data-id="friend-cancel"
              disabled={act.busy}
              onClick={() =>
                run(() => changeCircle("cancel", { requestId: p.request }))
              }
            >
              Cancel
            </button>
          </PersonRow>
        ))}
      </Group>
      <Group name="Played with" count={circle.met.length}>
        {circle.met.map((p) => (
          <PersonRow
            key={p.id}
            id="friend-met"
            person={p}
            note={day.format(p.played)}
          >
            <button
              data-id="friend-add-met"
              disabled={act.busy}
              onClick={() => run(() => addFriend({ memberId: p.id }))}
            >
              Add friend
            </button>
          </PersonRow>
        ))}
      </Group>
      <Group name="Blocked" count={circle.blocked.length}>
        {circle.blocked.map((p: Person) => (
          <PersonRow key={p.id} id="friend-blocked" person={p}>
            <button
              disabled={act.busy}
              onClick={() =>
                run(() => changeCircle("unblock", { memberId: p.id }))
              }
            >
              Unblock
            </button>
          </PersonRow>
        ))}
      </Group>
    </>
  );
}

type Desk = {
  listen: (code: string) => void;
  openLibrary: (source: string) => void;
};
function People({ circle, desk }: { circle: Circle; desk: Desk }) {
  const act = useAct();
  const { value } = useFriendVault();
  const [text, type] = useState("");
  const [menu, open] = useState<Menu>();
  const close = useCallback(() => open(undefined), []);
  const find = text.trim().toLocaleLowerCase();
  const matching = circle.friends.filter((f) =>
    f.name.toLocaleLowerCase().includes(find),
  );
  const friends = byPresence(matching.length ? matching : circle.friends);
  const library = (friend: Friend) => {
    const access = value?.friends.find((f) => f.memberId === friend.id);
    return access?.incoming === "browse" && access.tracks
      ? () => desk.openLibrary(friendSource(friend.id))
      : undefined;
  };
  const empty = !(
    circle.friends.length ||
    circle.incoming.length ||
    circle.outgoing.length ||
    circle.met.length
  );
  return (
    <>
      <AddField act={act} text={text} type={type} link={circle.link} />
      {act.problem && (
        <p role="alert" className="friendProblem">
          {act.problem}
        </p>
      )}
      <div className="friendList" tabIndex={-1}>
        {empty && <Empty icon="people" name="No friends yet" />}
        <Requests circle={circle} act={act} />
        <Group name="Friends" count={circle.friends.length}>
          {friends.map((friend) => {
            const browse = library(friend);
            const more = (at: Point) => open({ friend, at });
            return (
              <PersonRow
                key={friend.id}
                id="friend"
                person={friend}
                here={friend.here}
                note={whereabouts(friend)}
                menu={more}
              >
                {friend.room && (
                  <button
                    data-id="friend-listen"
                    onClick={() => desk.listen(friend.room!.code)}
                  >
                    Listen
                  </button>
                )}
                {browse && (
                  <button
                    className="bare"
                    data-id="friend-library"
                    aria-label={"Library of " + friend.name}
                    data-hint="Open library"
                    onClick={browse}
                  >
                    <Icon name="library" size={17} />
                  </button>
                )}
                <button
                  className="bare"
                  data-id="friend-more"
                  aria-label={"Actions for " + friend.name}
                  data-hint="More"
                  onClick={(e: MouseEvent<HTMLElement>) => {
                    const { left, bottom } =
                      e.currentTarget.getBoundingClientRect();
                    more({ x: left, y: bottom + 4 });
                  }}
                >
                  <Icon name="dots" size={17} />
                </button>
              </PersonRow>
            );
          })}
        </Group>
        <Strangers circle={circle} act={act} />
      </div>
      <Switches circle={circle} act={act} />
      {menu && (
        <FriendMenu
          menu={menu}
          ask={(sure) => open({ ...menu, sure })}
          close={close}
          act={act}
          openLibrary={library(menu.friend)}
        />
      )}
    </>
  );
}

const CloseButton = () => (
  <button
    type="button"
    className="bare"
    data-id="friends-close"
    aria-label="Close friends"
    onClick={closeFriends}
  >
    <Icon name="close" size={15} />
  </button>
);

function SignedOut() {
  const { member } = useVault();
  const [state, update] = useState<Status>();
  const [problem, warn] = useState("");
  useEffect(() => {
    let mounted = true;
    send<Status>("selecta", { op: "session" }).then(
      (next) => mounted && update(next),
      (error) => mounted && warn(said(error)),
    );
    return () => {
      mounted = false;
    };
  }, [member]);
  useEffect(() => {
    if (state) vaultAccount(state);
  }, [state]);
  if (!state)
    return problem ? (
      <Failed problem={problem} retry={() => void refreshCircle()} />
    ) : (
      <Empty state="busy" name="Loading friends…" />
    );
  if (!state.configured)
    return (
      <SelectaSignIn
        plain
        state={state}
        update={update}
        warn={warn}
        problem={problem}
      />
    );
  return (
    <>
      <AllowMore
        name="No access to your friends"
        scopes={friendScopes}
        done={update}
        warn={warn}
      />
      {problem && <p role="alert">{problem}</p>}
    </>
  );
}

export function FriendsPane({
  host,
  ...desk
}: Desk & { host?: HTMLElement | null }) {
  const { open, member, edit, circle, problem } = useCircle();
  if (!open || !host) return null;
  return createPortal(
    <aside className="friendsPane" aria-label="Friends" data-id="friends-pane">
      {!member || !edit ? (
        <>
          <header>
            <h2>Friends</h2>
            <CloseButton />
          </header>
          <SignedOut />
        </>
      ) : circle ? (
        <>
          {problem && (
            <p role="status" className="friendProblem">
              {problem}
            </p>
          )}
          <People key={member} circle={circle} desk={desk} />
        </>
      ) : problem ? (
        <Failed problem={problem} retry={() => void refreshCircle()} />
      ) : (
        <Empty state="busy" name="Loading friends…" />
      )}
    </aside>,
    host,
  );
}

/** The switch of the list, at the library it opens beside. */
export function FriendsButton() {
  const { open, circle } = useCircle();
  const here = circle?.friends.filter((f) => f.here || f.room).length ?? 0;
  const waiting = circle?.incoming.length ?? 0;
  return (
    <button
      type="button"
      className="bare friendsButton"
      data-id="toggleFriends"
      aria-label={
        "Friends" +
        (here ? " · " + here + " here" : "") +
        (waiting ? " · " + people(waiting, "request") : "")
      }
      aria-pressed={open}
      data-hint={open ? "Hide friends" : "Show friends"}
      onClick={() => (open ? closeFriends() : openFriends())}
    >
      <Icon name="people" />
      <span>Friends</span>
      {here > 0 && <small>{here}</small>}
      {waiting > 0 && <b className="friendsWaiting">{waiting}</b>}
    </button>
  );
}
