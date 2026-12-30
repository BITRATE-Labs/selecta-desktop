import { RoomThemeChoice } from "./room-theme";
import { useVisibleSides } from "./deck-count";
import { laneCount } from "./deck-coverage";
import { VoicePanel } from "./voice";
import { roomInterruption } from "./room-control";
import { ClearAllDrawings } from "./room-chat";
import { PointerMenu } from "./pointers";
import {
  type Role,
  type Room,
  type RoomGroup,
  type Snapshot,
  roleName,
  clock,
  letter,
  cssSide,
} from "./api";
import { Icon } from "./icons";
import { Pending, RoomPeople } from "./room-people";
import { PersonalLibrary } from "./room-library";
import { RoomAudience } from "./audience";
import { RoomHistory } from "./room-history";

export function RoomHeader({ r, g }: Group) {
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
      <div className="roomHeadingTools">
        <ClearAllDrawings
          group={g}
          me={g.people.find((person) => person.role === r.role)}
        />
        <PointerMenu room={r} />
      </div>
    </div>
  );
}
type Group = { g: RoomGroup; r: Room };
type SharedDeck = NonNullable<RoomGroup["decks"][number]>;

function deckStatus(d: SharedDeck, playing: boolean) {
  if (d.failed) return "Unavailable";
  if (d.waiting) return "Buffering";
  if (d.incomplete) return "Partial";
  return playing ? "Playing" : "Ready";
}

function sourceInfo(d: SharedDeck, g: RoomGroup) {
  const source = roleName(d.source, g);
  if (d.failed) return "Ask " + source + " to reload this track";
  if (d.waiting && d.waiting_on.length)
    return "Waiting for " + d.waiting_on.map((a) => roleName(a, g)).join(", ");
  return d.incomplete ? "Source offline" : d.artist || source;
}
function sharedExtent(d: SharedDeck) {
  return d.prepared === d.pages && d.pages
    ? "Fully shared"
    : "Buffered " + clock(d.available[0]) + " to " + clock(d.available[1]);
}
function DeckActivity({ g, s }: { g: RoomGroup; s: Snapshot }) {
  const interruption = roomInterruption(s.room);
  const visible = useVisibleSides();
  const count = laneCount(
    visible.length,
    g.decks.flatMap((d, i) => (d || s.view.board.decks[i]?.owner ? [i] : [])),
  );
  const lanes = g.decks.slice(0, count);
  const empty = lanes.flatMap((d, i) => (d ? [] : [i]));
  return (
    <section className="sharedDecks">
      <div className="roomSubhead">
        <h3>Decks</h3>
      </div>
      <div className="roomDeckList">
        {lanes.map((d, i) => {
          if (!d) return null;
          const playing = s.view.board.decks[i].playing;
          const state = interruption || deckStatus(d, playing);
          const info = sourceInfo(d, g);
          const extent = sharedExtent(d);
          return (
            <div
              key={i}
              className={"sharingTrack " + cssSide(i)}
              data-hint={extent || undefined}
            >
              <span className="deckToken" aria-label={"Deck " + letter(i)}>
                {letter(i)}
              </span>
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
            </div>
          );
        })}
        {!!empty.length && (
          <div className="sharingTrack emptyDecks">
            <span className="noTrack">Empty</span>
            {empty.map((i) => (
              <span
                key={i}
                className={"deckToken " + cssSide(i)}
                aria-label={"Deck " + letter(i)}
              >
                {letter(i)}
              </span>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function gapSummary(g: RoomGroup, r: Room) {
  if (!(g.gaps || g.misses || g.recovered || r.reconnects)) return null;
  return (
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
          ? Math.round(g.recovered / 48) +
            " ms skipped on this output to catch up"
          : "",
        r.reconnects
          ? r.reconnects + " reconnect" + (r.reconnects === 1 ? "" : "s")
          : "",
      ]
        .filter(Boolean)
        .join(" · ")}
    </p>
  );
}

function Details({ g, r }: Group) {
  const name = (a: Role) => roleName(a, g);
  return (
    <details className="roomSection connection">
      <summary>
        <Icon name="signal" size={15} />
        Connection details
        {g.waiting_for_timing ? (
          <b className="amber">Waiting for room timing</b>
        ) : g.during_play || g.misses || g.recovered ? (
          <b className="amber">Earlier audio gap</b>
        ) : null}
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
      {gapSummary(g, r)}
    </details>
  );
}
export function Activity({ g, r, s }: Group & { s: Snapshot }) {
  return (
    <div className="inRoom">
      <Pending r={r} g={g} />
      <div className="liveRoom">
        <div>
          <RoomPeople s={s} r={r} g={g} />
          <RoomThemeChoice />
          <PersonalLibrary />
        </div>
        <DeckActivity g={g} s={s} />
      </div>
      <VoicePanel s={s} />
      <RoomAudience />
      <RoomHistory visits={g.visits} />
      <Details g={g} r={r} />
    </div>
  );
}
