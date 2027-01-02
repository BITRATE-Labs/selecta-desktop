import {
  useState,
  useEffect,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import {
  profileOf,
  profilesVersion,
  proveProfiles,
  watchProfiles,
} from "./dj-profiles";
import { contacts } from "./room-social-session";
import { ContactChoice, AddFriend } from "./room-social";
import { displayName, djColor, nickname } from "./room-identity";
import { djName, nameLimit } from "./shell-rules";
import { chooseDjColor, respond } from "./public-rooms";
import { ChooseColor } from "./choose-color";
import { hues } from "./room-colors";
import { swatchInk, type Hex } from "./color-value";
import { showVrdexPictures, watchDjProfile } from "./vrdex-data";
import {
  type Person,
  type Role,
  type Room,
  type RoomGroup,
  type Snapshot,
  roleName,
  letter,
  cssSide,
  send,
  issue,
} from "./api";
import { Icon, type Glyph } from "./icons";
import { inVoice, useVoice } from "./voice-store";

type LiveRoom = { r: Room; g: RoomGroup };
type Command =
  "grant" | "revoke" | "transfer" | "remove" | "propose" | "offer" | "never";
export type Choice = {
  id: Command;
  icon: Glyph;
  label: string;
  prompt: string;
  info?: string;
  accept: string;
  danger?: boolean;
};

const never = (name: string): Choice => ({
  id: "never",
  icon: "shield",
  label: "Never let ask to DJ…",
  prompt: "Never let " + name + " ask to DJ?",
  accept: "Never",
  danger: true,
});

function choices(r: Room, g: RoomGroup, person: Person): Choice[] {
  const current = g.people.find((p) => p.role === r.role);
  if (!r.online || !current?.live) return [];
  const own = current.access === "owner",
    self = person.role === r.role;
  const mod = current.access === "moderator";
  const name = roleName(person.role, g);
  const entries: Choice[] = [];
  const live = person.live && person.connected;
  const { leader, proposal } = g.timing;
  // Admission is a separate action on the roster.
  if (person.access === "listener") {
    if (self || !live) return [];
    if (own || mod || g.timing.leader === r.role) entries.push(never(name));
    if (own || mod)
      entries.push({
        id: "remove",
        icon: "remove",
        label: "Remove from room…",
        prompt: "Remove " + name + "?",
        info: "They can join again.",
        accept: "Remove listener",
        danger: true,
      });
    return entries;
  }
  if (current.access === "listener") return [];
  if (
    live &&
    !self &&
    !proposal &&
    !g.timing.hosted &&
    !g.ballot &&
    (leader === r.role || (!leader && own))
  )
    entries.push({
      id: "offer",
      icon: "clock",
      label: "Pass leadership",
      prompt: "Ask " + name + " to lead?",
      accept: "Send offer",
    });
  if (self) return entries;
  if (own && live) {
    entries.push(
      person.access === "member"
        ? {
            id: "grant",
            icon: "shield",
            label: "Make moderator",
            prompt: "Make " + name + " a moderator?",
            info: "They can remove people.",
            accept: "Make moderator",
          }
        : {
            id: "revoke",
            icon: "shield",
            label: "Remove moderator role",
            prompt: "Remove moderator role?",
            accept: "Remove role",
          },
    );
    entries.push({
      id: "transfer",
      icon: "crown",
      label: "Transfer ownership",
      prompt: "Make " + name + " the owner?",
      info: "Only the new owner can give it back.",
      accept: "Transfer ownership",
    });
  }
  if (person.access !== "owner") {
    if (
      !g.ballot &&
      !proposal &&
      live &&
      g.people.filter((p) => p.live && p.access !== "listener").length >= 3
    )
      entries.push({
        id: "propose",
        icon: "ballot",
        label: "Start a removal vote",
        prompt: "Vote to remove " + name + "?",
        info: "More than half must agree in 45 s. The room code changes.",
        accept: "Start vote",
        danger: true,
      });
    if (own || (mod && person.access === "member"))
      entries.push({
        id: "remove",
        icon: "remove",
        label: "Remove from room…",
        prompt: "Remove " + name + "?",
        info: "The room code changes.",
        accept: "Remove DJ",
        danger: true,
      });
  }
  return entries;
}

// The title bar can reuse a portrait from the profile or People panel.
// Joining a room must never trigger a picture lookup for each participant.
const portraits = new Map<string, string>();
const portraitChange = new EventTarget();

export function Avatar({
  person: p,
  cachedOnly = false,
  roster,
}: {
  person: Pick<Person, "name" | "role" | "profile" | "contact" | "color">;
  cachedOnly?: boolean;
  roster?: Person[];
}) {
  const [pictures, setPictures] = useState(showVrdexPictures);
  useEffect(() => {
    const update = () => {
      const enabled = showVrdexPictures();
      if (!enabled) portraits.clear();
      setPictures(enabled);
    };
    return watchDjProfile(update);
  }, []);
  const [portrait, load] = useState<{
    src: string;
    id: string;
    slug: string;
  }>();
  useSyncExternalStore(watchProfiles, profilesVersion);
  const profile = profileOf(p);
  const id = profile?.id,
    slug = profile?.slug;
  useEffect(() => {
    if (!pictures || !id || !slug) return;
    const key = JSON.stringify([id, slug]);
    if (cachedOnly) {
      const refresh = () => {
        const src = portraits.get(key);
        if (src) load({ src, id, slug });
      };
      refresh();
      portraitChange.addEventListener(key, refresh);
      return () => portraitChange.removeEventListener(key, refresh);
    }
    let mounted = true;
    const known = portraits.get(key);
    if (known) {
      load({ src: known, id, slug });
      return;
    }
    send<string>("vrdex_picture", { id, slug })
      .then((src) => {
        if (!mounted || !src) return;
        load({ src, id, slug });
        portraits.set(key, src);
        if (portraits.size > 64)
          portraits.delete(portraits.keys().next().value!);
        portraitChange.dispatchEvent(new Event(key));
      })
      .catch(() => {
        /* Initials work offline. */
      });
    return () => {
      mounted = false;
    };
  }, [pictures, id, slug, cachedOnly]);
  const image =
    pictures && portrait && portrait.id === id && portrait.slug === slug
      ? portrait.src
      : null;
  const name = displayName(p, roster).trim();
  const number = p.role.startsWith("dj-") ? p.role.slice(3) : "";
  const initials = name
    ? name
        .split(/\s+/u)
        .slice(0, 2)
        .map((s) => Array.from(s)[0])
        .join("")
        .toUpperCase()
    : number;
  return (
    <span
      aria-hidden="true"
      className="djAvatar"
      data-custom-color={p.color ? "" : undefined}
      data-hue={number ? Number(number) % 6 : undefined}
      style={
        p.color
          ? ({
              "--hue": djColor(p),
              "--initial": swatchInk(djColor(p)),
            } as CSSProperties)
          : undefined
      }
    >
      {image ? (
        <img src={image} alt="" onError={() => load(undefined)} />
      ) : (
        initials
      )}
    </span>
  );
}
/** Everyone in voice chat comes first. voice.css lights the one who speaks,
 * and gives a hidden one the last place until they stop. */
export function RoomFaces({ DJs, group }: { DJs: Person[]; group: RoomGroup }) {
  useVoice();
  const faces = [
    ...DJs.filter((p) => inVoice(p.role)),
    ...DJs.filter((p) => !inVoice(p.role)),
  ];
  return (
    <span className="roomFaces" aria-hidden="true">
      {faces.map((p) => (
        <span
          key={p.role}
          data-voice={p.role}
          data-hint={roleName(p.role, group)}
        >
          <Avatar
            person={p}
            roster={group.people}
            cachedOnly={!inVoice(p.role)}
          />
        </span>
      ))}
    </span>
  );
}
function Tags({ p, g }: { p: Person; g: RoomGroup }) {
  return (
    <span className="djBadges">
      {p.access === "owner" && (
        <span className="badgeOwner">
          <Icon name="crown" size={14} />
          Owner
        </span>
      )}
      {p.access === "moderator" && (
        <span className="badgeMod">
          <Icon name="shield" size={14} />
          Moderator
        </span>
      )}
      {p.access === "listener" && (
        <span className="badgeMod">
          <Icon name="people" size={14} />
          Listener
        </span>
      )}
      {p.role === g.timing.leader && (
        <span className="badgeLead">
          <Icon name="clock" size={14} />
          Leader
        </span>
      )}
    </span>
  );
}
function apply(r: Role, p: Person, cmd: Command) {
  const target = p.role;
  if (cmd === "offer")
    return issue("lead", { change: { action: "offer", target } });
  if (target === r) return;
  if (cmd === "never") return respond(target, false, true);
  return issue("manage", {
    change: { action: cmd, target, expected: p.access },
  });
}

export function Pending({ r, g }: LiveRoom) {
  const { leader, proposal: p } = g.timing;
  const b = g.ballot;
  const me = g.people.find((x) => x.role === r.role);
  const [hosting, confirm] = useState(false);
  const canHost = !(
    globalThis as { selectaUnavailable?: (item: string) => string | undefined }
  ).selectaUnavailable?.("start-room");
  const name = (who: Role) => roleName(who, g);
  const lead = (action: string) =>
    issue("lead", { change: { action, id: p?.id } });
  const vote = (yes: boolean) =>
    issue("manage", { change: { action: "vote", poll: b?.id, yes } });
  if (!r.online) return null;
  if (b)
    return (
      <div data-id="vote-in-progress" className="roomRequest" role="status">
        <Icon name="ballot" size={22} />
        <div>
          <b>Remove {name(b.target)}?</b>
          <small>
            {b.yes} of {b.needed} votes · {b.seconds} s
            {b.choice !== null
              ? " · You voted " + (b.choice ? "yes" : "no")
              : !b.eligible
                ? " · You can’t vote in this poll"
                : ""}
          </small>
        </div>
        {b.eligible && b.choice === null && (
          <>
            <button
              data-id="vote-no"
              data-agent="room.vote.no"
              onClick={() => vote(false)}
            >
              Keep
            </button>
            <button
              className="dangerAction"
              data-id="vote-yes"
              data-agent="room.vote.yes"
              onClick={() => vote(true)}
            >
              Remove
            </button>
          </>
        )}
      </div>
    );
  if (p) {
    const target = p.target === r.role,
      asked = p.step === "offered",
      mine = p.from === r.role;
    return (
      <div className="roomRequest" role="status" data-id="handoff-request">
        <Icon name="clock" size={21} />
        <div>
          <b>
            {asked
              ? target
                ? name(p.from) + " wants you to lead"
                : "Waiting for " + name(p.target)
              : "Passing leadership to " + name(p.target)}
          </b>
          {asked && target && (
            <small>
              {canHost
                ? "Keep Selecta open while you lead."
                : "Only DJs using Selecta for Windows can lead."}
            </small>
          )}
        </div>
        {target && asked ? (
          <>
            <button
              data-id="decline-lead"
              data-agent="room.lead.decline"
              onClick={() => lead("decline")}
            >
              Decline
            </button>
            {canHost && (
              <button
                data-id="accept-lead"
                data-agent="room.lead.accept"
                className="primary"
                onClick={() => lead("accept")}
              >
                Accept
              </button>
            )}
          </>
        ) : (mine || target) && p.step !== "switching" ? (
          <button
            data-id="cancel-lead"
            data-agent="room.lead.cancel"
            onClick={() => lead("cancel")}
          >
            Cancel
          </button>
        ) : null}
      </div>
    );
  }
  if (!g.timing.hosted && !leader && me?.live && me.access !== "listener")
    return (
      <div className="roomRequest" role="status">
        <Icon name="clock" size={22} />
        <div>
          <b>The room needs a leader</b>
          {(!canHost || hosting) && (
            <small>
              {canHost
                ? "Keep Selecta open while you lead."
                : "Ask a DJ using Selecta for Windows to take over."}
            </small>
          )}
        </div>
        {canHost && (
          <>
            {hosting && <button onClick={() => confirm(false)}>Cancel</button>}
            <button
              className="primary"
              data-id="lead-here"
              data-agent="room.lead.here"
              onClick={() => (hosting ? lead("host_here") : confirm(true))}
            >
              {hosting ? "Confirm takeover" : "Lead here"}
            </button>
          </>
        )}
      </div>
    );
  return null;
}

function deckAccess(
  owner: boolean,
  me: boolean,
  g: RoomGroup,
  p: Person,
  done?: () => void,
) {
  if (!owner || me || !p.live || !p.connected || !p.name) return null;
  const granted = g.settings?.deck_grants?.includes(p.role);
  const listener = p.access === "listener";
  if (granted === undefined || (!listener && g.settings?.open_control))
    return null;
  return (
    <button
      className={done ? "bare" : "deckAccess"}
      data-id={"deck-access-" + p.role}
      aria-pressed={listener ? undefined : granted}
      data-hint={
        granted
          ? "Limit this DJ to assigned decks"
          : "Let this person mix on every deck in this room"
      }
      onClick={() => {
        void issue("manage", {
          change: {
            action: "deck_access",
            target: p.role,
            enabled: !granted,
          },
        });
        done?.();
      }}
    >
      {done && <Icon name="mix" size={17} />}
      {listener ? "Make DJ" : "All decks"}
    </button>
  );
}

function Nickname({
  person,
  g,
  back,
  focus,
}: {
  person: Person;
  g: RoomGroup;
  back: () => void;
  focus?: boolean;
}) {
  const shown = displayName(person, g.people);
  const set = shown !== person.name;
  const [draft, edit] = useState(set ? shown : "");
  function save(value: string) {
    nickname(person, g.people, value);
    back();
  }
  return (
    <form
      className="roomIdentity"
      data-agent-secret
      onSubmit={(e) => {
        e.preventDefault();
        save(draft);
      }}
    >
      <label htmlFor="room-nickname">Nickname</label>
      {!focus && <small>Only you see this name in this room.</small>}
      <div>
        <input
          id="room-nickname"
          data-id="room-nickname"
          autoFocus={focus}
          data-agent-secret
          dir="auto"
          autoComplete="off"
          placeholder={person.name}
          value={draft}
          onChange={(e) =>
            edit(Array.from(e.target.value).slice(0, nameLimit).join(""))
          }
        />
        {set && (
          <button
            type="button"
            className="bare"
            data-id="nickname-reset"
            onClick={() => save("")}
          >
            Reset
          </button>
        )}
        <button
          type="submit"
          className="primary"
          data-id="nickname-save"
          disabled={!djName(draft) || djName(draft) === shown}
        >
          Save
        </button>
      </div>
    </form>
  );
}

function MyColor({ person }: { person: Person }) {
  const color = djColor(person);
  const pick = (hex: Hex) => void chooseDjColor(hex);
  return (
    <div className="roomIdentity">
      <strong>My DJ color</strong>
      <small>Shown on your avatar, cursor, messages and drawings.</small>
      <div className="swatches" role="group" aria-label="DJ color">
        {Object.entries(hues).map(([name, value]) => (
          <button
            type="button"
            key={name}
            data-hint={name}
            aria-label={name}
            aria-pressed={color === value}
            style={{ background: value }}
            onClick={() => pick(value as Hex)}
          >
            {color === value && <Icon name="check" size={14} />}
          </button>
        ))}
        <ChooseColor
          label="DJ"
          color={color}
          change={pick}
          selected={!!person.color && !Object.values(hues).includes(color)}
        />
        <button
          type="button"
          className="bare"
          data-id="dj-color-reset"
          disabled={!person.color}
          onClick={() => void chooseDjColor(null)}
        >
          Reset
        </button>
      </div>
    </div>
  );
}

/** What this DJ can do with someone else, in the people list and in chat. */
export function PersonOptions({
  r,
  g,
  person,
  back,
  pick,
  chat,
}: LiveRoom & {
  person: Person;
  back: () => void;
  pick: (action: Choice) => void;
  /** The short menu on a name in chat. They may have left. */
  chat?: boolean;
}) {
  const [naming, rename] = useState(!chat);
  const me = g.people.find((p) => p.role === r.role);
  const present = g.people.some((p) => p.role === person.role);
  const actions = (present ? choices(r, g, person) : []).filter(
    (a) => !chat || ["grant", "revoke", "remove", "never"].includes(a.id),
  );
  if (chat && naming)
    return <Nickname focus person={person} g={g} back={back} />;
  return (
    <>
      {person.contact && (
        <AddFriend
          key={person.contact}
          card={person.contact}
          name={person.name}
        />
      )}
      {chat ? (
        <button
          type="button"
          className="bare"
          data-id="chat-nickname"
          onClick={() => rename(true)}
        >
          <Icon name="pencil" size={17} />
          Nickname
        </button>
      ) : (
        <Nickname key={person.role} person={person} g={g} back={back} />
      )}
      {chat &&
        present &&
        person.access === "listener" &&
        deckAccess(
          !!r.online && me?.access === "owner",
          false,
          g,
          person,
          back,
        )}
      {actions.map((a) => (
        <Act key={a.id} action={a} pick={pick} />
      ))}
    </>
  );
}

function Act({
  action: a,
  pick,
}: {
  action: Choice;
  pick: (a: Choice) => void;
}) {
  return (
    <button
      data-command={a.id}
      className={"bare " + (a.danger ? "roomDanger" : "")}
      onClick={() => pick(a)}
    >
      <Icon name={a.icon} size={17} />
      {a.label}
    </button>
  );
}

export function ConfirmAction({
  action,
  person,
  me,
  titled,
  cancel,
  done,
}: {
  action: Choice;
  person: Person;
  me: Role;
  /** A window around it already asks. */
  titled?: boolean;
  cancel: () => void;
  done: () => void;
}) {
  return (
    <div className="confirmDJ">
      {!titled && <h3>{action.prompt}</h3>}
      {action.info && <p>{action.info}</p>}
      <div className="roomButtons">
        <button onClick={cancel}>Cancel</button>
        <button
          className={action.danger ? "dangerAction" : "primary"}
          data-id={"confirm-" + action.id}
          onClick={() => {
            void apply(me, person, action.id);
            done();
          }}
        >
          {action.accept}
        </button>
      </div>
    </div>
  );
}

export function RoomPeople({ s, g, r }: LiveRoom & { s: Snapshot }) {
  useVoice();
  const { request } = useSyncExternalStore(contacts.subscribe, contacts.get);
  useEffect(() => {
    if (showVrdexPictures()) proveProfiles(r, request);
  }, [r, request]);
  const [focus, select] = useState<Role>();
  const [confirm, pick] = useState<Command>();
  const [filter, search] = useState("");
  const current = g.people.find((p) => p.role === focus);
  const actions = current ? choices(r, g, current) : [];
  const canColor = (p: Person) =>
    p.role === r.role &&
    r.online &&
    p.live &&
    p.access !== "listener" &&
    g.settings?.dj_colors;
  const action = actions.find((a) => a.id === confirm);
  const name = (who: Role) => roleName(who, g);
  const back = () => {
    select(undefined);
    pick(undefined);
  };
  if (
    current &&
    (current.role !== r.role || canColor(current) || actions.length)
  )
    return (
      <section className="manageDJ" aria-label={"Manage " + name(current.role)}>
        <button className="bare roomBack" data-id="all-djs" onClick={back}>
          <Icon name="back" size={15} />
          All DJs
        </button>
        <div className="focusDJ">
          <Avatar person={current} roster={g.people} />
          <div>
            <strong data-hint-clip>{name(current.role)}</strong>
            {displayName(current, g.people) !== current.name && (
              <small className="actualDjName" dir="auto">
                {current.name}
              </small>
            )}
            <Tags p={current} g={g} />
          </div>
        </div>
        {action ? (
          <ConfirmAction
            action={action}
            person={current}
            me={r.role}
            cancel={() => pick(undefined)}
            done={back}
          />
        ) : (
          <div className="djOptions">
            {current.role !== r.role ? (
              <PersonOptions
                r={r}
                g={g}
                person={current}
                back={back}
                pick={(a) => pick(a.id)}
              />
            ) : (
              <>
                {g.settings?.friend_cards && current.access !== "listener" && (
                  <ContactChoice />
                )}
                {canColor(current) && <MyColor person={current} />}
                {actions.map((a) => (
                  <Act key={a.id} action={a} pick={() => pick(a.id)} />
                ))}
              </>
            )}
          </div>
        )}
      </section>
    );
  // Anonymous listeners are only counted, under Audience.
  const owner =
    r.online &&
    g.people.some(
      (p) => p.role === r.role && p.live && p.connected && p.access === "owner",
    );
  const shown = g.people.filter((p) => p.access !== "listener" || p.name);
  const filtered = shown.filter(
    (p) =>
      shown.length <= 7 ||
      [name(p.role), p.name].some((label) =>
        label.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()),
      ),
  );
  return (
    <section className="roomRoster">
      <div className="roomSubhead">
        <h3>People</h3>
      </div>
      {shown.length > 7 && (
        <input
          type="search"
          value={filter}
          onChange={(e) => search(e.target.value)}
          aria-label="Search DJs"
          placeholder="Find a DJ"
        />
      )}
      <div className="people">
        {filtered.map((p) => {
          const me = p.role === r.role,
            allowed = !me || canColor(p) || choices(r, g, p).length > 0;
          const slots = g.settings?.split_decks?.[p.role];
          const wanted = s.midi_channels?.preferred.length ?? 2;
          const decks =
            slots ??
            s.view.board.decks.flatMap((d, i) =>
              d.owner === p.role ? [i] : [],
            );
          return (
            <div
              key={p.role}
              className="person"
              data-dj={p.role}
              data-access={p.access}
              data-leader={g.timing.leader === p.role || undefined}
            >
              <span data-voice={p.role}>
                <Avatar person={p} roster={g.people} />
              </span>
              <div className="djDetails">
                <div className="djName">
                  <b data-hint-clip>{name(p.role)}</b>
                  {displayName(p, g.people) !== p.name && (
                    <small className="actualDjName" data-hint-clip dir="auto">
                      {p.name}
                    </small>
                  )}
                  {me && <small>You</small>}
                  {inVoice(p.role) && (
                    <span
                      role="img"
                      aria-label="In voice chat"
                      data-hint="In voice chat"
                    >
                      <Icon name="phones" size={13} />
                    </span>
                  )}
                </div>
                {!p.live ? (
                  <small className="amber">
                    {p.connected ? "Joining…" : "Reconnecting…"}
                  </small>
                ) : (
                  <Tags p={p} g={g} />
                )}
                {me && slots && slots.length < wanted && (
                  <small className="amber" data-id="deck-capacity">
                    {slots.length} of {wanted} decks available. Controller
                    mapping unchanged.
                  </small>
                )}
              </div>
              <div
                className="djDecks"
                data-hint={
                  g.settings?.split_decks ? "Assigned decks" : undefined
                }
              >
                {decks.map((i) => (
                  <span key={i} className={cssSide(i)}>
                    {letter(i)}
                  </span>
                ))}
              </div>
              {deckAccess(owner, me, g, p)}
              {allowed ? (
                <button
                  className="bare moreDJ"
                  data-manage={p.role}
                  aria-label={
                    me ? "My DJ color" : "Actions for " + name(p.role)
                  }
                  data-hint={me ? "My DJ color" : "Nickname and actions"}
                  onClick={() => {
                    select(p.role);
                    pick(undefined);
                  }}
                >
                  {me ? (
                    <i
                      className="myDjColor"
                      style={{ background: djColor(p) }}
                    />
                  ) : (
                    <Icon name="dots" size={19} />
                  )}
                </button>
              ) : (
                <span className="moreDJ" />
              )}
            </div>
          );
        })}
        {!filtered.length && (
          <p className="roomHint">No DJs match this name.</p>
        )}
      </div>
    </section>
  );
}
