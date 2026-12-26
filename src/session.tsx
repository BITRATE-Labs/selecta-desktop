import { isComputer } from "./computer-rows";
import { computerLoad } from "./computers";
import { SaveStartupRoom } from "./startup-room";
import { useVisibleSides } from "./deck-count";
import { laneCount } from "./deck-coverage";
import { VoicePanel } from "./voice";
import { guestPreview } from "./guest-preview";
import { mayCloseRoom, roomInterruption } from "./room-control";
import {
  desktopInvite,
  djLink,
  deskInvite,
  listenerLink,
  roomLink,
  pastedCode,
  publicCode,
  resolvePublic,
} from "./room-link";
import { roomDefaults, rememberRoom } from "./room-preferences";
import { PointerToggle } from "./pointers";
import { resolveRow, rowSource } from "./rekordbox";
import { useState, useEffect, useRef } from "react";
import {
  type Library,
  type Role,
  type Snapshot,
  type Song,
  type Side,
  type Room,
  type RoomGroup,
  send,
  complain,
  issue,
  roleName,
  clock,
  letter,
  cssSide,
} from "./api";
import { useStopFirst } from "./stop-first";
import { Pop } from "./widgets";
import { Icon } from "./icons";
import { Pending, RoomPeople } from "./room-people";
import { getVrdexProfile } from "./vrdex-data";
import { djName, nameLimit } from "./shell-rules";
import {
  joinedWith,
  listPublicRooms,
  startWith,
  type Listing,
} from "./public-rooms";
import {
  NameStep,
  PublicRooms,
  StartOptions,
  saveName,
  savedName,
} from "./welcome";
import { RoomAudience } from "./audience";
import "./session.css";

type Ask = {
  song: Song;
  i: Side;
  invite: string;
  before: number;
  emptyOnly?: boolean;
  smart?: boolean;
  replace?: { before: number; mute: boolean };
  epoch?: number;
  startMuted?: boolean;
  startAtZero?: boolean;
  catchFader?: boolean;
};
export function ConfirmShare({
  s,
  reload,
}: {
  s: Snapshot;
  reload: () => Promise<void>;
}) {
  const [unlock, setUnlock] = useState<Ask>();
  const [ask, set] = useState<Ask>();
  const [checked, mark] = useState<{
    step: Ask;
    edit?: string;
    problem?: string;
  }>();
  useEffect(() => {
    if (ask?.epoch === undefined) return;
    let stale = false;
    void resolveRow(ask.song.id, ask.epoch).then(
      (row) => {
        if (!stale) mark({ step: ask, edit: row.id });
      },
      (problem) => {
        if (!stale) mark({ step: ask, problem: String(problem) });
      },
    );
    return () => {
      stale = true;
    };
  }, [ask]);
  useEffect(() => {
    function open(event: Event) {
      set((prompt) => prompt ?? (event as CustomEvent<Ask>).detail);
    }
    window.addEventListener("share-edit", open);
    return () => window.removeEventListener("share-edit", open);
  }, []);
  const roomKey = s.room?.invite;
  useEffect(
    () => set((prompt) => (prompt?.invite === roomKey ? prompt : undefined)),
    [roomKey],
  );
  if (!ask || s.room?.invite !== ask.invite) return null;
  const { song, i } = ask;
  const exact =
    ask.epoch === undefined
      ? song.id
      : checked?.step === ask
        ? checked.edit
        : undefined;
  const close = () => set(undefined);
  return (
    <Pop title="Load in this room?" close={close}>
      <p>
        <strong>{song.title}</strong> · Deck {letter(i)}
      </p>
      <p>
        Anyone in the room can hear and record this track, including people who
        join while it’s loaded.
      </p>
      {song.privateTrack && (
        <label className="check">
          <input
            type="checkbox"
            data-id="remove-track-lock"
            checked={unlock === ask}
            onChange={(e) => setUnlock(e.target.checked ? ask : undefined)}
          />
          Remove this track’s private lock in my library
        </label>
      )}
      {song.privateList && (
        <p>
          This track is in a private playlist. Future room loads will still ask
          first.
        </p>
      )}
      {!exact && (
        <p role="status">
          {(checked?.step === ask && checked.problem) ||
            "Checking the local file…"}
        </p>
      )}
      <div className="roomButtons">
        <button data-id="keep-private" onClick={close}>
          Cancel
        </button>
        <button
          data-id="share-once"
          disabled={!s.room.online || !exact}
          className="primary"
          onClick={() => {
            if (!exact) return;
            close();
            const load = async () => {
              if (isComputer(song.id)) {
                await computerLoad(song, {
                  side: i,
                  before: ask.before,
                  emptyOnly: ask.emptyOnly,
                  smart: ask.smart,
                  muteOnLoad: ask.startMuted,
                  catch: ask.catchFader,
                  allowRoom: ask.invite,
                });
                return;
              }
              if (rowSource(song.id)) {
                await send("pick_native", {
                  side: i,
                  key: song.id,
                  epoch: ask.epoch,
                  before: ask.before,
                  emptyOnly: ask.emptyOnly,
                  smart: ask.smart,
                  replace: !!ask.replace,
                  muteOnLoad: ask.replace?.mute || ask.startMuted,
                  startAtZero: ask.startAtZero,
                  catch: ask.catchFader,
                  allowEdit: exact,
                  allowRoom: ask.invite,
                });
                return;
              }
              await send("control", {
                catch: ask.catchFader,
                allowRoom: ask.invite,
                allowEdit: song.id,
                change: {
                  side: i,
                  op: "select",
                  id: song.id,
                  empty_only: ask.emptyOnly,
                  smart_before: ask.smart ? ask.before : undefined,
                  replace_before: ask.replace?.before,
                  mute_on_load: ask.replace?.mute || ask.startMuted,
                  start_at_zero: ask.startAtZero,
                },
              });
              window.dispatchEvent(new Event("desk-changed"));
            };
            void load()
              .then(async () => {
                if (unlock !== ask) return;
                await send("privacy", { id: exact, private: false });
                await reload();
              })
              .catch(complain);
          }}
        >
          {unlock === ask ? "Unlock and load" : "Share once and load"}
        </button>
      </div>
    </Pop>
  );
}
function Invite({ room }: { room: Room }) {
  const [copied, copy] = useState(""),
    [manual, show] = useState("");
  const [failedCopy, copyFailed] = useState(false);
  async function share(value: string) {
    copyFailed(false);
    try {
      await navigator.clipboard.writeText(value);
      copy(value);
      show("");
    } catch {
      if (value === invitation) {
        show("");
        copy("");
        copyFailed(true);
      } else show(value);
    }
  }
  const invitation = djLink(room.invite);
  const settings = room.group?.settings;
  const owner = room.group?.people.find(
    (p) => p.role === room.role && p.access === "owner",
  );
  const status = settings?.listed ?? "";
  const pending = status === "Starting listener code";
  const hidden = status === "Listener code active";
  const failed = status.startsWith("Listener code failed");
  const offer =
    owner && settings?.listing === null && status === "Listener code off";
  const id = !pending && !failed && room.public_id;
  const code = id && publicCode(id);
  const link = id && roomLink(id);
  const radio = id && listenerLink(id);
  const changeCode = (enabled: boolean) =>
    void issue("manage", {
      change: {
        action: "listener_code",
        name: enabled
          ? djName(roomDefaults().name) || owner?.name || "Room"
          : null,
      },
    });
  useEffect(() => {
    if (!copied) return;
    const stop = window.setTimeout(() => copy(""), 2200);
    return () => window.clearTimeout(stop);
  }, [copied]);
  function button(
    text: string,
    value: string,
    id: string,
    hint: string,
    style = "",
  ) {
    return (
      <button
        className={"inviteButton " + style}
        data-id={id}
        disabled={!room.online}
        data-hint={hint}
        onClick={() => void share(value)}
      >
        <Icon name={copied === value ? "check" : "copy"} size={16} />
        {copied === value ? "Copied" : text}
      </button>
    );
  }
  if (!invitation && !link && !offer && !pending && !failed) return null;
  return (
    <div className="roomInvite">
      {offer && (
        <button
          className="inviteButton primaryLink"
          data-id="enable-room-code"
          disabled={!room.online}
          data-hint="Anyone with the code can listen. This room stays off the public list."
          onClick={() => changeCode(true)}
        >
          Create room code
        </button>
      )}
      {pending && <span role="status">Creating room code…</span>}
      {failed && <span role="alert">{status}</span>}
      {link && code && radio && (
        <>
          {button(
            "Copy link",
            link,
            "copy-link",
            "Guests open the decks as listeners.",
            "primaryLink",
          )}
          <div className="codeGroup">
            <code className="roomCode">{code}</code>
            {button("Copy code", code, "copy-invite", "Join as a listener")}
          </div>
          {button(
            "Radio link",
            radio,
            "copy-listener",
            "Listen without the deck controls",
            "listenerInvite",
          )}
        </>
      )}
      {owner && (hidden || pending || failed) && (
        <button
          className="inviteButton"
          // Even as Cancel it turns the code off for everyone.
          data-agent-confirm
          onClick={() => changeCode(false)}
          data-hint="Stops new code lookups. Current listeners stay connected."
        >
          {hidden ? "Disable code" : failed ? "Dismiss" : "Cancel"}
        </button>
      )}
      {invitation &&
        button(
          "Copy DJ link",
          invitation,
          "copy-dj-link",
          "Anyone with this link can join as a DJ without approval.",
        )}
      {failedCopy && (
        <span role="alert">Allow clipboard access to copy the DJ link.</span>
      )}
      {manual && (
        <label className="manualInvite">
          Press Ctrl+C to copy
          <input
            readOnly
            aria-label="Copy invitation"
            autoFocus
            onFocus={(e) => e.target.select()}
            value={manual}
            onBlur={() => show("")}
          />
        </label>
      )}
    </div>
  );
}
function RoomHeader({ r, g }: Group) {
  const n = g.people.filter((p) => p.live && p.access !== "listener").length;
  return (
    <div className="roomHeading">
      <span className="roomEmblem">
        <Icon name="people" size={24} />
      </span>
      <div>
        <h2>B2B room</h2>
        <div className="roomHealth">
          <span data-online={r.online}>
            <i />
            {g.phase}
          </span>
          {n > 0 && (
            <span>
              {n} {n === 1 ? "DJ" : "DJs"}
            </span>
          )}
        </div>
      </div>
      {g.network.minor >= 5 && <PointerToggle />}
    </div>
  );
}
type Group = { g: RoomGroup; r: Room };
function DeckActivity({ g, s }: { g: RoomGroup; s: Snapshot }) {
  const interruption = roomInterruption(s.room);
  const visible = useVisibleSides();
  const count = laneCount(
    visible.length,
    g.decks.flatMap((d, i) => (d || s.view.board.decks[i]?.owner ? [i] : [])),
  );
  return (
    <section className="sharedDecks">
      <div className="roomSubhead">
        <h3>Decks</h3>
      </div>
      {g.decks.slice(0, count).map((d, i) => {
        const playing = s.view.board.decks[i].playing;
        const source = d ? roleName(d.source, g) : "";
        const state = !d
          ? "Empty"
          : interruption
            ? interruption
            : d.failed
              ? "Unavailable"
              : d.waiting
                ? "Buffering"
                : d.incomplete
                  ? "Partial"
                  : playing
                    ? "Playing"
                    : "Ready";
        const info =
          d &&
          (d.failed
            ? "Ask " + source + " to reload this track"
            : d.waiting && d.waiting_on.length
              ? "Waiting for " +
                d.waiting_on.map((a) => roleName(a, g)).join(", ")
              : d.incomplete
                ? "Source offline"
                : d.artist || source);
        const extent =
          d &&
          (d.prepared === d.pages && d.pages
            ? "Fully shared"
            : "Buffered " +
              clock(d.available[0]) +
              " to " +
              clock(d.available[1]));
        return (
          <div
            key={i}
            className={"sharingTrack " + cssSide(i)}
            data-hint={extent || undefined}
          >
            <span className="deckToken" aria-label={"Deck " + letter(i)}>
              {letter(i)}
            </span>
            {d ? (
              <div className="sharedTrackInfo">
                <div>
                  <strong data-hint-clip>{d.title || "Untitled"}</strong>
                  <span className="shareState" data-state={state}>
                    {state === "Playing" ? (
                      <Icon name="play" size={11} fill />
                    ) : state === "Ready" ? (
                      <Icon name="check" size={12} />
                    ) : null}
                    {state}
                  </span>
                </div>
                <small>{info}</small>
                <span className="supply" aria-label={extent || undefined}>
                  {!!d.frames && !d.failed && (
                    <>
                      <i
                        style={{
                          left: (100 * d.available[0]) / d.frames + "%",
                          width:
                            (100 * (d.available[1] - d.available[0])) /
                              d.frames +
                            "%",
                        }}
                      />
                      <b style={{ left: (100 * d.focus) / d.frames + "%" }} />
                    </>
                  )}
                </span>
              </div>
            ) : (
              <span className="noTrack">Empty</span>
            )}
          </div>
        );
      })}
    </section>
  );
}
function Details({ g, r }: Group) {
  const name = (a: Role) => roleName(a, g);
  return (
    <details className="connection">
      <summary>
        <Icon name="signal" size={15} />
        Connection details
        {(!!g.during_play || !!g.misses) && (
          <b className="amber">Audio interrupted</b>
        )}
        <Icon name="down" size={13} />
      </summary>
      <div className="techStats">
        <div>
          <span>Room leader</span>
          <b>
            {g.timing.hosted
              ? "Hosted by Selecta"
              : g.timing.leader
                ? name(g.timing.leader)
                : "Connecting"}
          </b>
        </div>
        <div>
          <span>Room protocol</span>
          <b data-id="room-network">
            {g.network.major}.{g.network.minor}
          </b>
        </div>
        <div>
          <span>Buffer</span>
          <b data-id="playout">{r.lead_ms} ms buffer</b>
        </div>
        <div>
          <span>Sent</span>
          <b>{(g.sent / 1048576).toFixed(1)} MB</b>
        </div>
        <div>
          <span>Received</span>
          <b>{(g.received / 1048576).toFixed(1)} MB</b>
        </div>
      </div>
      <div className="latency">
        {g.people.map((p) => (
          <span key={p.role}>
            {name(p.role)} · {p.connected ? p.rtt_ms + " ms" : "Offline"} · App{" "}
            {p.build.app}
            {p.profile && (
              <small className="sharedProfile">
                vrdex.net/{p.profile.slug}
              </small>
            )}
          </span>
        ))}
      </div>
      {!!g.transfers.length && (
        <div className="transfers">
          <b>Recent transfers</b>
          {g.transfers.map((t) => (
            <small key={t.to}>
              {name(t.source)} → {name(t.to)} · {t.title} ·{" "}
              {clock(t.from_frame)} {t.speculative ? " · preview" : ""}
            </small>
          ))}
        </div>
      )}
      {!!(g.gaps || g.misses || r.reconnects) && (
        <p className="roomHint">
          {[
            g.gaps
              ? Math.round(g.held / 48) +
                " ms waiting for timing (" +
                Math.round(g.during_play / 48) +
                " ms during playback)"
              : "",
            g.misses ? g.misses + " missing samples" : "",
            g.recovered
              ? "Caught up by " +
                Math.round(g.recovered / 48) +
                " ms. The mix kept those frames even though this output missed them."
              : "",
            r.reconnects
              ? r.reconnects + " reconnect" + (r.reconnects === 1 ? "" : "s")
              : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
    </details>
  );
}
function Activity({ g, r, s }: Group & { s: Snapshot }) {
  return (
    <div className="inRoom">
      <Pending r={r} g={g} />
      <div className="liveRoom">
        <RoomPeople s={s} r={r} g={g} />
        <DeckActivity g={g} s={s} />
      </div>
      <VoicePanel s={s} />
      <Details g={g} r={r} />
    </div>
  );
}
async function resolveInvite(code: string) {
  const input = pastedCode(code).trim();
  const short = /^[a-z0-9]{6}$/i.test(input);
  if (!short && !/^[a-f0-9]{64}$/.test(input)) return input;
  const match = resolvePublic(
    await listPublicRooms(short ? input.toUpperCase() : undefined),
    input,
  );
  if (!match || !match.invite.startsWith("listen/"))
    throw Error("Room unavailable. Check the code or ask for a new link.");
  if (match.problem) throw Error(match.problem);
  return match.invite;
}
function InvitePreview({
  code,
  s,
  close,
}: {
  code: string;
  s: Snapshot;
  close: () => void;
}) {
  const [nickname, rename] = useState("");
  const [volume, level] = useState(0.5);
  const [error, warn] = useState("");
  const [connection, setConnection] = useState(0);
  const [requested, request] = useState(false);
  const [guest] = useState(
    () =>
      "Guest " +
      crypto.getRandomValues(new Uint16Array(1))[0].toString(36).toUpperCase(),
  );
  const connected = useRef("");
  const active = useRef(false);
  const [preview] = useState(() =>
    guestPreview(() => resolveInvite(code), send),
  );
  const cancelled = useRef(false);
  const currentVolume = useRef(volume);
  const room = s.room?.group;
  const title =
    room?.settings?.listing ||
    room?.people.find((p) => p.access === "owner")?.name ||
    "Live room";
  const enter = async (who: string) => {
    if (active.current) return;
    active.current = true;
    warn("");
    setConnection(1);
    try {
      const invite = await preview.enter(who, () => currentVolume.current);
      if (!invite || cancelled.current) return;
      joinedWith(invite.startsWith("listen/") ? invite : "");
      connected.current = who;
      setConnection(2);
    } catch (err) {
      setConnection(0);
      request(false);
      warn(
        /needs a newer app/i.test(String(err))
          ? "This browser version is too old for the room. Reload the page or open the latest Selecta for Windows."
          : String(err),
      );
    } finally {
      active.current = false;
    }
  };
  const initial = useRef(() => void enter(guest));
  useEffect(() => {
    const timer = setTimeout(initial.current, 0);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (cancelled.current || !requested || connection !== 2) return;
    const chosen = djName(nickname) || guest;
    if (chosen === connected.current) {
      if (chosen !== guest) saveName(chosen);
      close();
    } else void enter(chosen);
  });
  const leave = async () => {
    if (cancelled.current) return;
    cancelled.current = true;
    try {
      await preview.cancel();
      close();
    } catch (err) {
      cancelled.current = false;
      request(false);
      warn(String(err));
    }
  };
  return (
    <Pop title={title} close={leave}>
      <form
        className="invitePreview"
        onSubmit={(e) => {
          e.preventDefault();
          request(true);
          if (connection === 0) void enter(djName(nickname) || guest);
        }}
      >
        <label>
          Volume{" "}
          <input
            aria-label="Room volume"
            type="range"
            min="0"
            max="1"
            step=".01"
            value={volume}
            onChange={(e) => {
              const value = +e.target.value;
              currentVolume.current = value;
              level(value);
              void issue("speakers", { value }, "speakers");
            }}
          />
        </label>
        <input
          type="text"
          aria-label="Nickname"
          autoComplete="off"
          placeholder="Nickname (optional)"
          maxLength={nameLimit}
          value={nickname}
          onChange={(e) => rename(e.target.value)}
        />
        {error && <p role="alert">{error}</p>}
        <button
          type="submit"
          data-id="watch-live"
          className="primary"
          disabled={requested}
        >
          {requested ? "Joining…" : error ? "Try again" : "Join room"}
        </button>
        {desktopInvite(code) && (
          <a className="openDesktop" href={desktopInvite(code)}>
            Open in Selecta for Windows
          </a>
        )}
        <a href="/download" target="_blank" rel="noreferrer">
          Download for Windows
        </a>
      </form>
    </Pop>
  );
}
export function RoomSetup({
  s,
  close,
  lib,
}: {
  s: Snapshot;
  lib: Library;
  close: () => void;
}) {
  const r = s.room!;
  const localTrial = !!lib.qa && !lib.qa.startsWith("internet-");
  const [direct] = useState(() => deskInvite(location.hash));
  const [invite, token] = useState(() => deskInvite(location.hash) ?? "");
  const [profile] = useState(getVrdexProfile);
  const [shareProfile, share] = useState(!!profile);
  const [name, rename] = useState(savedName);
  // Welcome with the big name field once. Lab runs keep the original form.
  const [step, go] = useState<"name" | "rooms">(
    name || lib.qa || invite ? "rooms" : "name",
  );
  const [after, then] = useState<"room" | "join">();
  const [listing, list] = useState<Listing>(roomDefaults);
  const [pending, setPending] = useState<{
    cmd: string;
    code: string;
    who: string;
    listen: boolean;
    decks: ([string, number] | null)[];
  }>();
  const [bring, setBring] = useState(false);
  const [err, warn] = useState(""),
    [busy, working] = useState(false),
    [confirmLeave, confirm] = useState(false);
  const [closing, setClosing] = useState<number>();
  const [sentClose, setSentClose] = useState(false);
  const canClose = mayCloseRoom(r);
  const confirmClose =
    canClose && closing !== undefined && closing === r.group?.timing.generation;
  useEffect(() => {
    if (!confirmClose) {
      setClosing(undefined);
      setSentClose(false);
      return;
    }
    if (!sentClose) return;
    const timer = window.setTimeout(() => {
      setSentClose(false);
      warn(
        "Room closure hasn’t been confirmed. Check the connection before trying again.",
      );
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [confirmClose, sentClose]);
  async function closeRoom() {
    if (!confirmClose || sentClose) return;
    setSentClose(true);
    warn("");
    try {
      await send("manage", {
        change: { action: "close_room", generation: closing },
      });
    } catch (e) {
      setSentClose(false);
      warn(String(e));
    }
  }
  // The website can't start a room (web/PARITY.md); it says why. Selecta
  // for Windows defines no such function.
  const browserOnly = (
    globalThis as { selectaUnavailable?: (item: string) => string | undefined }
  ).selectaUnavailable?.("start-room");
  const hosted = !!(globalThis as { selectaHosted?: boolean }).selectaHosted;
  const cantStart = hosted ? undefined : browserOnly;
  const [tab, select] = useState<"room" | "join">(
    cantStart || invite ? "join" : "room",
  );
  useEffect(() => {
    if (deskInvite(location.hash))
      history.replaceState(null, "", location.pathname);
  }, []);
  const [buffer, setBuffer] = useState("standard");
  const [joining, setJoining] = useState(false);
  const attempt = useRef(0);
  // A live microphone is the only thing the room itself asks to turn off.
  const [prompt, stopFirst] = useStopFirst(s, "inputs");
  function cancel() {
    if (attempt.current) void send("cancel_room", { attempt: attempt.current });
    attempt.current = 0;
    close();
  }
  useEffect(() => {
    if (joining && r.online && r.group) close();
  }, [joining, r.online, r.group, close]);
  const tracks = !!pending?.decks.some(Boolean);
  const partial = r.group?.decks.some(
    (d) => d && d.source === r.role && (!d.pages || d.prepared < d.pages),
  );
  async function enter(
    cmd: string,
    code = invite,
    who = name,
    listen = false,
    confirmed?: typeof pending,
  ) {
    if (busy) return;
    // Playing needs a name. Listening to a public room doesn't.
    if (
      (cmd === "room" || cmd === "join") &&
      !listen &&
      !(cmd === "join" && /^[a-z0-9]{6}$/i.test(pastedCode(code).trim())) &&
      !djName(who) &&
      !lib.qa
    ) {
      then(cmd);
      go("name");
      return;
    }
    if (
      cmd === "offline" &&
      !r.group?.ended &&
      ((s.record && !s.recordings?.automatic) ||
        partial ||
        s.view.board.decks.some((d) => d.playing) ||
        (r.group?.timing.leader === r.role && r.group.people.length > 1)) &&
      !confirmLeave
    ) {
      confirm(true);
      return;
    }
    if (
      !confirmed &&
      (cmd === "room" || cmd === "join") &&
      (s.view.board.decks.some((d) => d.length) ||
        (s.record && !s.recordings?.automatic))
    ) {
      setBring(false);
      setPending({
        cmd,
        code,
        who,
        listen,
        decks: s.view.board.decks.map((d) => (d.length ? [d.id, d.rev] : null)),
      });
      return;
    }
    setPending(undefined);
    working(true);
    warn("");
    try {
      if (cmd !== "offline" && !localTrial) attempt.current = Date.now();
      if (cmd === "join") {
        const current = attempt.current;
        code = await resolveInvite(code);
        if (current !== attempt.current) return;
      }
      const request = {
        attempt: attempt.current,
        replaceDecks: confirmed?.decks,
        bringTracks: cmd === "room" && !!confirmed && bring,
        playout: !localTrial
          ? undefined
          : buffer === "short"
            ? "Short"
            : buffer === "extra"
              ? "Extra"
              : "Standard",
        invite: code.trim(),
        name: djName(who),
        profile:
          shareProfile && (cmd === "join" || cmd === "room") ? profile : null,
        endShared: cmd === "offline" && (confirmLeave || !!r.group?.ended),
      };
      const task = cmd === "room" ? "start a room" : "join the room";
      if (!(await stopFirst(task, () => send(cmd, request)))) return;
      // Listing and settings are room commands, sent once the owner is live.
      if (cmd === "room") startWith(listing);
      if (cmd === "join") joinedWith(code.startsWith("listen/") ? code : "");
      if (djName(who)) saveName(djName(who));
      if (cmd === "join") setJoining(true);
      if (cmd === "offline") close();
    } catch (e) {
      warn(String(e));
    } finally {
      attempt.current = 0;
      working(false);
    }
  }
  if (direct && browserOnly)
    return <InvitePreview code={direct} s={s} close={close} />;
  return (
    <Pop
      title="B2B room"
      dismissOutside={
        !busy &&
        !joining &&
        !pending &&
        !confirmLeave &&
        !confirmClose &&
        step !== "name" &&
        (!invite || r.role !== "solo") &&
        (r.role !== "solo" || name === savedName())
      }
      heading={
        r.group && !r.group.ended ? <RoomHeader r={r} g={r.group} /> : undefined
      }
      close={step === "name" && after ? () => go("rooms") : cancel}
    >
      {prompt}
      {r.group && !r.group.ended && r.invite && (
        <Invite key={r.invite} room={r} />
      )}
      {r.role === "solo" && step === "name" ? (
        <NameStep
          lead={
            after === "room"
              ? "Choose a name before you start a room."
              : after === "join"
                ? "Choose a name before you join."
                : "Welcome to B2B"
          }
          skip={after ? undefined : () => go("rooms")}
          back={after ? () => go("rooms") : undefined}
          done={(next) => {
            rename(next);
            go("rooms");
            then(undefined);
            if (after) void enter(after, invite, next);
          }}
        />
      ) : r.role === "solo" && pending ? (
        <section className="roomSetup">
          <h3>
            {pending.cmd === "room" ? "Start a room?" : "Join this room?"}
          </h3>
          <div role="alert">
            {tracks && (
              <p>
                {bring
                  ? "Playback will stop. These tracks will load paused on the same decks and their audio will be shared with the room."
                  : "This will stop and unload all of your tracks."}
              </p>
            )}
            {s.record && (
              <p>
                {s.recordings?.automatic
                  ? "Selecta’s recording of your set will be saved in Recordings."
                  : "The recording you started will be finished and saved in Recordings."}
              </p>
            )}
          </div>
          {pending.cmd === "room" && !browserOnly && tracks && (
            <fieldset className="startOptions">
              <label className="check">
                <input
                  data-id="bring-tracks"
                  type="checkbox"
                  checked={bring}
                  onChange={(e) => setBring(e.target.checked)}
                />
                Bring tracks into room
              </label>
            </fieldset>
          )}
          <div className="roomButtons">
            <button autoFocus onClick={() => setPending(undefined)}>
              Cancel
            </button>
            <button
              className="primary"
              data-id="confirm-room-switch"
              onClick={() =>
                void enter(
                  pending.cmd,
                  pending.code,
                  pending.who,
                  pending.listen,
                  pending,
                )
              }
            >
              {pending.cmd === "room" ? "Start room" : "Join room"}
            </button>
          </div>
        </section>
      ) : r.role === "solo" ? (
        <form
          className="roomSetup roomStart"
          onSubmit={(event) => {
            event.preventDefault();
            void enter(tab);
          }}
        >
          <input
            className="nameLine"
            data-id="dj-name"
            aria-label="DJ name"
            placeholder="Add your DJ name"
            autoComplete="nickname"
            spellCheck={false}
            maxLength={nameLimit}
            value={name}
            disabled={busy}
            onChange={(e) => rename(e.target.value)}
          />
          <div className="roomTabs" role="group" aria-label="Room">
            {(["room", "join"] as const).map((x) => (
              <button
                key={x}
                type="button"
                disabled={busy || (x === "room" && !!cantStart)}
                data-room-tab={x}
                autoFocus={x === tab}
                aria-pressed={tab === x}
                onClick={() => {
                  warn("");
                  select(x);
                }}
              >
                {x === "room" ? "Start a room" : "Join with a code"}
              </button>
            ))}
          </div>
          {cantStart && <p className="roomHint">{cantStart}</p>}
          {tab === "room" && (
            <StartOptions
              value={listing}
              change={(next) => {
                list(next);
                rememberRoom(next);
              }}
              disabled={busy}
            />
          )}
          {tab === "room" && !browserOnly && (
            <SaveStartupRoom listing={listing} name={name} />
          )}
          {tab === "room" && hosted && (
            <p className="roomHint">
              Selecta’s server processes shared tracks in memory.
            </p>
          )}
          {tab === "join" && (
            <label>
              Room code
              <input
                disabled={busy}
                data-id="enter-invite"
                className="codeEntry"
                placeholder="Paste a link or enter a code"
                autoComplete="off"
                spellCheck={false}
                maxLength={256}
                value={invite}
                autoFocus
                onChange={(e) => {
                  warn("");
                  token(pastedCode(e.target.value));
                }}
                required
              />
            </label>
          )}
          {profile && (
            <label className="attachProfile">
              <input
                data-id="share-profile"
                type="checkbox"
                checked={shareProfile}
                onChange={(e) => share(e.target.checked)}
              />
              <span>Share vrdex.net/{profile.slug}</span>
            </label>
          )}
          {localTrial && tab === "room" && (
            <select
              hidden
              aria-label="Test buffer"
              data-id="room-buffer"
              value={buffer}
              onChange={(e) => setBuffer(e.target.value)}
            >
              <option value="standard">20 ms</option>
              <option value="short">12 ms</option>
              <option value="extra">40 ms</option>
            </select>
          )}
          <p className="roomHint">
            {tab === "room"
              ? "Guests can listen and ask to play."
              : "Use the six-character room code or a direct DJ invite."}
          </p>
          <div className="roomButtons">
            <button
              className="primary"
              type="submit"
              disabled={busy || (tab === "join" && !invite.trim())}
              data-id="enter-room"
            >
              <Icon name={tab === "join" ? "people" : "plus"} size={16} />
              {busy
                ? tab === "join"
                  ? "Joining…"
                  : "Starting…"
                : tab === "join"
                  ? "Join room"
                  : hosted
                    ? "Start hosted room"
                    : "Start room"}
            </button>
          </div>
          <PublicRooms
            busy={busy}
            join={(room) => void enter("join", room.invite, name, true)}
          />
        </form>
      ) : (
        <>
          {r.group?.ended ? (
            <div className="roomEnded">
              <h3>
                {r.group.ended === "full" ? "Room is full" : r.group.phase}
              </h3>
              {s.record && <p>Your recording will be saved in Recordings.</p>}
              <p>
                {r.group.ended === "expired"
                  ? "To join another session, ask for a new invite."
                  : r.group.ended === "update_app"
                    ? "Check for updates before joining again."
                    : r.group.ended === "update_room"
                      ? "Ask the leader to update and make a new room."
                      : r.group.ended === "incompatible"
                        ? "Ask for a fresh invite."
                        : r.group.ended === "full"
                          ? "A room holds eight listeners. Try again later."
                          : "Your connection has ended."}
              </p>
            </div>
          ) : r.group ? (
            <Activity g={r.group} r={r} s={s} />
          ) : (
            <>
              <h3>{r.online ? "Connected" : "Waiting for a friend…"}</h3>
              {r.invite && <Invite room={r} />}
            </>
          )}
          {!r.group?.ended && <RoomAudience />}
          {confirmLeave && !r.group?.ended && (
            <div className="leaveCheck">
              <h3>{s.record ? "Save and leave?" : "Leave the room?"}</h3>
              {s.record && (
                <p>
                  {s.recordings?.automatic
                    ? "Selecta’s recording of your set"
                    : "The recording you started"}{" "}
                  will be saved in Recordings on this computer.
                </p>
              )}
              {r.group?.timing.leader === r.role &&
                r.group.people.length > 1 && (
                  <p>
                    {r.group.timing.generation
                      ? "Your computer keeps time. Pass leadership before you quit the app."
                      : "Keep this computer on or pass leadership to a friend first."}
                  </p>
                )}
              <p>
                {!r.group
                  ? "This will disconnect your friend."
                  : partial
                    ? "You’re still sending audio. Leaving now could pause that deck for everyone."
                    : "Other DJs can take over your decks."}
              </p>
            </div>
          )}
          {confirmClose && (
            <div className="leaveCheck" role="alert">
              <h3>Close the room for everyone?</h3>
              <p>
                Playback stops for all DJs and listeners. Room codes and invite
                links will stop working.
              </p>
              {s.record && (
                <p>Your recording ends here and is saved in Recordings.</p>
              )}
            </div>
          )}
          {r.group?.ended ? (
            <div className="roomButtons">
              <button
                className="primary"
                data-id="leave-room"
                disabled={busy}
                onClick={() => enter("offline")}
              >
                Back to decks
              </button>
            </div>
          ) : confirmClose ? (
            <div className="roomButtons actionBar">
              <button
                className="bare"
                disabled={sentClose}
                onClick={() => {
                  setClosing(undefined);
                  warn("");
                }}
              >
                Keep room open
              </button>
              <button
                className="dangerAction"
                data-id="confirm-close-room"
                disabled={sentClose}
                onClick={closeRoom}
              >
                {sentClose ? "Closing…" : "Close for everyone"}
              </button>
            </div>
          ) : (
            <div className="roomButtons actionBar">
              {!confirmLeave && canClose && (
                <button
                  className="bare roomDanger"
                  data-id="close-room"
                  disabled={busy}
                  onClick={() => {
                    warn("");
                    setClosing(r.group!.timing.generation);
                  }}
                >
                  Close room…
                </button>
              )}
              {confirmLeave && (
                <button
                  className="bare"
                  data-id="stay-room"
                  onClick={() => confirm(false)}
                >
                  Stay in room
                </button>
              )}
              <button
                data-id="leave-room"
                disabled={busy}
                className={confirmLeave ? "dangerAction" : "bare roomDanger"}
                onClick={() => enter("offline")}
              >
                <Icon name="leave" size={16} />
                {busy
                  ? "Leaving…"
                  : confirmLeave && s.record
                    ? "Save and leave"
                    : "Leave room"}
              </button>
              {!confirmLeave && (
                <button
                  className="primary"
                  data-id="back-decks"
                  onClick={close}
                >
                  Back to decks
                </button>
              )}
            </div>
          )}
        </>
      )}
      {err && (
        <p className="bad" role="alert">
          {err}
        </p>
      )}
    </Pop>
  );
}
