import { PointerToggle } from "./pointers";
import { resolveRow, rowSource } from "./rekordbox";
import { useState, useEffect } from "react";
import {
  type Library,
  type Role,
  type Snapshot,
  type Song,
  type Side,
  type Room,
  type RoomGroup,
  send,
  issue,
  roleName,
  clock,
  letter,
  cssSide,
} from "./api";
import { Pop } from "./widgets";
import { Icon } from "./icons";
import { Pending, RoomPeople } from "./room-people";
import { getVrdexProfile } from "./vrdex-data";
import "./session.css";

type Ask = {
  song: Song;
  i: Side;
  invite: string;
  before: number;
  emptyOnly?: boolean;
  epoch?: number;
};
export function ConfirmShare({ s }: { s: Snapshot }) {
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
    <Pop title="Share this private track?" close={close}>
      <p>
        <strong>{song.title}</strong> · Deck {letter(i)}
      </p>
      <p>
        This sends audio to the room, including DJs who join while it’s loaded.
        Anyone in the room can record it. Your private lock stays on for future
        loads.
      </p>
      {!exact && (
        <p role="status">
          {(checked?.step === ask && checked.problem) ||
            "Checking the local file…"}
        </p>
      )}
      <div className="roomButtons">
        <button data-id="keep-private" onClick={close}>
          Keep private
        </button>
        <button
          data-id="share-once"
          disabled={!s.room.online || !exact}
          className="primary"
          onClick={() => {
            close();
            if (rowSource(song.id)) {
              void issue("pick_native", {
                side: i,
                key: song.id,
                epoch: ask.epoch,
                before: ask.before,
                emptyOnly: ask.emptyOnly,
                allowEdit: exact,
                allowRoom: ask.invite,
              });
              return;
            }
            void issue("control", {
              allowRoom: ask.invite,
              allowEdit: song.id,
              change: {
                side: i,
                op: "select",
                id: song.id,
                empty_only: ask.emptyOnly,
              },
            });
          }}
        >
          Share and load
        </button>
      </div>
    </Pop>
  );
}
function Invite({ room }: { room: Room }) {
  const [copied, copy] = useState(false),
    [manual, show] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const stop = window.setTimeout(() => copy(false), 2200);
    return () => window.clearTimeout(stop);
  }, [copied]);
  return (
    <div className="roomInvite">
      <button
        className="inviteButton"
        disabled={!room.invite || (!!room.group && !room.online)}
        data-id="copy-invite"
        title="Copy a private invitation"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(room.invite);
            copy(true);
            show(false);
          } catch {
            show(true);
          }
        }}
      >
        <Icon name={copied ? "check" : "link"} size={16} />
        <span aria-live="polite">{copied ? "Copied" : "Copy invite"}</span>
      </button>
      {manual && (
        <label className="manualInvite">
          Press Ctrl+C to copy the selected invite
          <input
            readOnly
            aria-label="Select invite to copy"
            autoFocus
            onFocus={(e) => e.target.select()}
            value={room.invite}
            onBlur={() => show(false)}
          />
        </label>
      )}
    </div>
  );
}
function RoomHeader({ r, g }: Group) {
  const n = g.people.filter((p) => p.live).length;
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
      <Invite key={r.invite} room={r} />
    </div>
  );
}
type Group = { g: RoomGroup; r: Room };
function DeckActivity({ g, s }: { g: RoomGroup; s: Snapshot }) {
  return (
    <section className="sharedDecks">
      <div className="roomSubhead">
        <h3>Decks</h3>
      </div>
      {g.decks.map((d, i) => {
        const playing = s.view.board.decks[i].playing;
        const source = d ? roleName(d.source, g) : "";
        const state = !d
          ? "Empty"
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
            title={
              d
                ? [d.title, d.artist, "From " + source, extent]
                    .filter(Boolean)
                    .join(" · ")
                : "No track loaded"
            }
          >
            <span className="deckToken" aria-label={"Deck " + letter(i)}>
              {letter(i)}
            </span>
            {d ? (
              <div className="sharedTrackInfo">
                <div>
                  <strong>{d.title || "Untitled"}</strong>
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
          <span>Clock</span>
          <b>{g.clock}</b>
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
              <small
                className="sharedProfile"
                title="Public link chosen by this DJ"
              >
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
      <Details g={g} r={r} />
    </div>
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
  const [ip, address] = useState("127.0.0.1"),
    [addresses, setAddresses] = useState<string[]>([]);
  const [invite, token] = useState("");
  const [profile] = useState(getVrdexProfile);
  const [shareProfile, share] = useState(!!profile);
  const [name, rename] = useState(
    () => localStorage.getItem("selecta-room-name") || "",
  );
  const [err, warn] = useState(""),
    [busy, working] = useState(false),
    [confirmLeave, confirm] = useState(false);
  const [tab, select] = useState<"room" | "join" | "host">("room");
  const [buffer, setBuffer] = useState("standard");
  useEffect(() => {
    if (r.role !== "solo" || lib.qa) return;
    let valid = true;
    send<string[]>("room_addresses")
      .then((options) => {
        if (valid) {
          setAddresses(options);
          address((value) =>
            value === "127.0.0.1" ? options[0] || value : value,
          );
        }
      })
      .catch(() => {});
    return () => {
      valid = false;
    };
  }, [lib.qa, r.role]);
  const partial = r.group?.decks.some(
    (d) => d && d.source === r.role && (!d.pages || d.prepared < d.pages),
  );
  async function enter(cmd: string) {
    if (busy) return;
    if (
      cmd === "offline" &&
      !r.group?.ended &&
      (s.record ||
        partial ||
        s.view.board.decks.some((d) => d.playing) ||
        (r.group?.timing.leader === r.role && r.group.people.length > 1)) &&
      !confirmLeave
    ) {
      confirm(true);
      return;
    }
    working(true);
    warn("");
    try {
      if (cmd === "offline" && (confirmLeave || r.group?.ended) && s.record)
        await send("stop");
      await send(cmd, {
        ip: ip.trim(),
        playout:
          buffer === "short"
            ? "Short"
            : buffer === "extra"
              ? "Extra"
              : "Standard",
        invite: invite.trim(),
        name: name.trim(),
        profile:
          shareProfile && (cmd === "join" || cmd === "room") ? profile : null,
        endShared: cmd === "offline" && (confirmLeave || !!r.group?.ended),
      });
      try {
        localStorage.setItem("selecta-room-name", name.trim());
      } catch {
        /* optional */
      }
      if (cmd !== "room" && cmd !== "host") close();
    } catch (e) {
      warn(String(e));
    } finally {
      working(false);
    }
  }
  const legacy =
    tab === "host" || (tab === "join" && invite.trim().startsWith("selecta1/"));
  return (
    <Pop
      title="B2B room"
      heading={
        r.group && !r.group.ended ? <RoomHeader r={r} g={r.group} /> : undefined
      }
      close={close}
    >
      {r.role === "solo" ? (
        <div className="roomSetup">
          <div className="roomTabs">
            {(["room", "join", "host"] as const).map((x, i) => (
              <button
                key={x}
                data-room-tab={x}
                aria-pressed={tab === x}
                onClick={() => {
                  warn("");
                  select(x);
                }}
              >
                {["Create room", "Join", "Matching files"][i]}
              </button>
            ))}
          </div>
          {!legacy && (
            <label>
              DJ name
              <input
                placeholder="Optional"
                maxLength={28}
                value={name}
                data-id="dj-name"
                onChange={(e) => rename(e.target.value)}
              />
            </label>
          )}
          {!legacy && profile && (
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
          {tab === "join" ? (
            <label>
              Private invitation
              <input
                data-id="enter-invite"
                type="password"
                placeholder="Paste your invite"
                value={invite}
                onChange={(e) => token(e.target.value)}
              />
            </label>
          ) : (
            <div className="row">
              <label>
                Private IPv4 of this computer
                <input
                  data-id="bind-address"
                  value={ip}
                  list="lan-list"
                  onChange={(e) => address(e.target.value)}
                />
                <datalist id="lan-list">
                  {addresses.map((a) => (
                    <option value={a} key={a} />
                  ))}
                </datalist>
              </label>
              {tab === "room" && (
                <label>
                  Room buffer
                  <select
                    data-id="room-buffer"
                    value={buffer}
                    onChange={(e) => setBuffer(e.target.value)}
                  >
                    <option value="standard">Standard · 20 ms</option>
                    <option value="short">Short · 12 ms</option>
                    <option value="extra">Extra · 40 ms</option>
                  </select>
                </label>
              )}
            </div>
          )}
          {tab === "room" && buffer === "short" && (
            <p className="roomHint">
              Short responds faster on a stable link. Late messages can pause
              the sound. Use Standard for a busy room.
            </p>
          )}
          {tab === "room" && buffer === "extra" && (
            <p className="roomHint">
              Extra gives everyone more time to absorb delays while streaming or
              using VR. Controls respond about 20 ms later.
            </p>
          )}
          {legacy ? (
            <p>
              Two DJs with matching local files. Only controls and timing travel
              between computers.
            </p>
          ) : (
            <>
              <p>
                Bring your own tracks. The room shares deck audio and any
                enabled library previews. Your headphones stay private.
              </p>
            </>
          )}
          {tab !== "join" && (
            <p className="roomHint">
              {ip.startsWith("127.")
                ? "Only apps on this PC can join. Choose a LAN address to invite another computer."
                : tab === "room"
                  ? "You’ll lead first. To switch computers, pass leadership in People."
                  : "Keep this app open while a friend is connected."}
            </p>
          )}
          <div className="roomButtons">
            <button
              className="primary"
              disabled={busy || !(tab === "join" ? invite.trim() : ip.trim())}
              data-id="enter-room"
              onClick={() => enter(tab)}
            >
              {busy
                ? "Opening…"
                : tab === "join"
                  ? "Join room"
                  : "Create invite"}
            </button>
          </div>
        </div>
      ) : (
        <>
          {r.group?.ended ? (
            <div className="roomEnded">
              <h3>{r.group.phase}</h3>
              {s.record && <p>This computer will save your recording.</p>}
              <p>
                {r.group.ended === "expired"
                  ? "Ask someone in the room for a new invite."
                  : r.group.ended === "update_app"
                    ? "Check for updates before joining again."
                    : r.group.ended === "update_room"
                      ? "Ask the leader to update and make a new room."
                      : r.group.ended === "incompatible"
                        ? "Ask for a fresh invite."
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
          {confirmLeave && !r.group?.ended && (
            <div className="leaveCheck">
              <h3>{s.record ? "Save and leave?" : "Leave the room?"}</h3>
              {s.record && (
                <p>
                  Your{" "}
                  {s.record[1] && s.record[2]
                    ? "recording and replay"
                    : s.record[1]
                      ? "replay"
                      : "recording"}{" "}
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
          {r.group?.ended ? (
            <div className="roomButtons">
              <button
                className="primary"
                data-id="leave-room"
                disabled={busy}
                onClick={() => enter("offline")}
              >
                {s.record
                  ? "Save and return to practice"
                  : "Return to practice"}
              </button>
            </div>
          ) : (
            <div className="roomButtons actionBar">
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
