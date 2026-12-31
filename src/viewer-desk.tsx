// The decks for someone who watches: what plays and the DJ's moves. The same parts split sideways on a wide window and down a tall one.
import {
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  blank,
  clock,
  cssSide,
  knownBpm,
  letter,
  roleName,
  sides,
  waveDeck,
  type Side,
  type Snapshot,
  type Song,
} from "./api";
import { ListenerActions, Reactions } from "./audience";
import { deckLoad } from "./deck-state";
import { DeskProviders } from "./desk-providers";
import { DjTiles } from "./dj-tiles";
import { labelled } from "./heard";
import { Icon, type Glyph } from "./icons";
import type { useLayout } from "./layout";
import { leaveRoom, useListenerVolume } from "./listen-desk";
import { ListenerVolume } from "./listener-volume";
import { chooseLinks, hasApp } from "./link-choice";
import { MixProvider } from "./mix-context";
import { displayKey, tempo } from "./music";
import { RoomPointers } from "./pointers";
import { sendReaction, useRoomFeed } from "./public-rooms";
import { publicCode } from "./room-link";
import { DeckReact, ReactionPicker } from "./reaction-picker";
import { roomDjs } from "./stage-djs";
import { showVrdexPictures } from "./vrdex-data";
import { Wave } from "./waves";
import { ChannelMeter, Logo, Meter } from "./widgets";
import { mapSplit, split, type Branch } from "./workspace-splits";
import "./viewer-desk.css";

type Songs = (Song | undefined)[];
type Tile = Side | "top" | "mixer" | "actions" | "empty";

/** One tree for every screen. Only the direction of the splits changes. */
export function viewerTree(wide: boolean, decks: Side[]) {
  const lanes = split<Tile>("decks", "y", decks.length ? decks : ["empty"]);
  const body: Branch<Tile> = split<Tile>(
    "body",
    wide ? "x" : "y",
    decks.length ? [lanes, "mixer"] : [lanes],
  );
  return split<Tile>("viewer", "y", ["top", body, "actions"]);
}

function watchSize(update: () => void) {
  window.addEventListener("resize", update);
  return () => window.removeEventListener("resize", update);
}
const isWide = () => innerWidth > innerHeight * 1.15;

function Lamp({
  on,
  id,
  icon,
  children,
}: {
  on: boolean;
  id: string;
  icon?: Glyph;
  children: ReactNode;
}) {
  return (
    <span className="viewerLamp" data-on={on || undefined} data-midi={id}>
      {icon && <Icon name={icon} size={15} />}
      {children}
    </span>
  );
}

function DeckPanel({
  s,
  i,
  songs,
  layout,
  dj,
}: {
  s: Snapshot;
  i: Side;
  songs: Songs;
  layout: ReturnType<typeof useLayout>["layout"];
  dj?: string;
}) {
  const { board } = s.view;
  const feed = useRoomFeed();
  const d = board.decks[i];
  const song = songs[i]?.id === d.id ? songs[i] : undefined;
  const { title, artist, secret } = labelled(song);
  const { transfer, error, preparing } = deckLoad(s, i);
  const side = cssSide(i);
  const speed = knownBpm(board, i);
  const pitch = speed ? (speed / d.marks.bpm - 1) * 100 : d.pitch;
  const loop = d.loop_out > d.loop_in;
  const beats = (d.loop_out - d.loop_in) / ((60 * 48000) / d.marks.bpm);
  const wave = {
    board,
    songs,
    song,
    i,
    transfer,
    error,
    preparing,
    d: waveDeck(d, transfer),
    view: layout,
    stems: s.stems?.decks[i],
    readonly: true,
  };
  return (
    <section
      className={"viewerDeck " + side}
      data-point={"deck" + i}
      data-playing={d.playing || undefined}
      aria-label={"Deck " + letter(i)}
    >
      <header>
        <b className="viewerNumber">{letter(i)}</b>
        <div className="viewerSong" data-secret={secret}>
          <strong dir="auto">{title}</strong>
          {artist && <bdi>{artist}</bdi>}
        </div>
        {dj && <bdi className="viewerDj">{dj}</bdi>}
        {!!speed && <span className="viewerBpm">{tempo(speed)}</span>}
        {song?.key && (
          <span className="viewerKey">
            {displayKey(song.key, layout.camelot, d.key_shift)}
          </span>
        )}
        <time>{d.length > 0 && "−" + clock(d.length - d.pos)}</time>
        {feed.settings?.deck_reactions && feed.settings.reactions && (
          <DeckReact side={i} deck={d} send={sendReaction} />
        )}
      </header>
      <Wave {...wave} />
      <Wave {...wave} overview role={s.room?.role} />
      <div className="viewerControls">
        <Lamp on={d.holding} id={side + ".hold"}>
          Cue
        </Lamp>
        <Lamp
          on={d.playing}
          id={side + ".play"}
          icon={d.playing ? "pause" : "play"}
        >
          Play
        </Lamp>
        <Lamp on={d.sync} id={side + ".sync"}>
          Sync
        </Lamp>
        <Lamp on={loop} id={side + ".loop"} icon="loop">
          {loop ? Math.round(beats * 100) / 100 : "Loop"}
        </Lamp>
        <Lamp on={d.lock} id={side + ".lock"}>
          Key
        </Lamp>
        <span className="viewerTempo" data-midi={side + ".pitch"}>
          {(pitch > 0 ? "+" : "") + pitch.toFixed(2) + "%"}
        </span>
      </div>
    </section>
  );
}

/** `turn` goes from 0 at the left stop to 1 at the right one. */
function Knob({ id, name, turn }: { id: string; name: string; turn: number }) {
  const at = Math.max(0, Math.min(1, turn));
  return (
    <span className="viewerKnob" data-midi={id}>
      <svg viewBox="0 0 40 40" aria-hidden="true">
        <circle cx="20" cy="20" r="17" />
        <path d="M20 20V5" transform={`rotate(${270 * at - 135} 20 20)`} />
      </svg>
      <small>{name}</small>
    </span>
  );
}

const knobs = [
  ["trim", "Trim"],
  ["high", "Hi"],
  ["mid", "Mid"],
  ["low", "Low"],
] as const;

function MixerPanel({ s, decks }: { s: Snapshot; decks: Side[] }) {
  const { board, levels } = s.view;
  const crossed = decks.some((i) => board.decks[i].assign);
  return (
    <section className="viewerMixer" data-point="mixer" aria-label="Mixer">
      <div className="viewerChannels">
        {decks.map((i) => {
          const d = board.decks[i];
          const side = cssSide(i);
          return (
            <div
              key={i}
              className={"viewerChannel " + side}
              data-point={"channel" + i}
            >
              <b>{letter(i)}</b>
              <div className="viewerKnobs">
                {knobs.map(([key, name]) => (
                  <Knob
                    key={key}
                    id={side + "." + key}
                    name={name}
                    turn={d[key] / 2}
                  />
                ))}
                <Knob id={side + ".color"} name="FX" turn={(d.color + 1) / 2} />
              </div>
              <div className="viewerGain">
                <span
                  className="viewerFader"
                  data-midi={side + ".fader"}
                  role="meter"
                  aria-label={"Channel " + letter(i) + " volume"}
                  aria-valuenow={Math.round(d.fader * 100)}
                  style={{ "--at": d.fader } as CSSProperties}
                >
                  <i />
                </span>
                <ChannelMeter s={s} i={i} />
              </div>
            </div>
          );
        })}
        <div className="viewerChannel viewerMaster">
          <b>Master</b>
          <Meter bus="master" v={levels.master} label="Master" />
        </div>
      </div>
      {crossed && (
        <span
          className="viewerCross"
          data-midi="mix.cross"
          role="meter"
          aria-label="Crossfader"
          aria-valuemin={-100}
          aria-valuenow={Math.round(board.cross * 100)}
          style={{ "--at": (board.cross + 1) / 2 } as CSSProperties}
        >
          <i />
        </span>
      )}
    </section>
  );
}

const nothing = new Set<string>();
function Top({ s, showPlayer }: { s: Snapshot; showPlayer: () => void }) {
  const { room } = s;
  const group = room?.group;
  const host = group?.people.find((p) => p.access === "owner");
  const online = !!group && !!room?.online;
  const code = room?.public_id && publicCode(room.public_id);
  return (
    <header className="viewerTop">
      <Logo />
      <span className="viewerLive" data-on={online || undefined} role="status">
        <i />
        {online ? "Live" : group ? "Reconnecting" : "Joining"}
      </span>
      <h1 dir="auto">
        {group?.settings?.listing || (host && roleName(host.role, group))}
      </h1>
      {hasApp(navigator) && code && (
        <button
          data-id="open-app"
          aria-label="Open in Selecta"
          onClick={() => {
            chooseLinks("app");
            location.assign("/" + code);
          }}
        >
          <Icon name="computer" size={17} />
          <span>Open in Selecta</span>
        </button>
      )}
      <button
        data-id="simple-view"
        aria-label="Audio only"
        onClick={showPlayer}
      >
        <Icon name="phones" size={17} />
        <span>Audio only</span>
      </button>
      <button data-id="leave-listening" aria-label="Leave" onClick={leaveRoom}>
        <Icon name="leave" size={17} />
        <span>Leave</span>
      </button>
    </header>
  );
}

function Actions() {
  const feed = useRoomFeed();
  const [volume, change] = useListenerVolume();
  return (
    <div className="viewerActions">
      {feed.live && feed.settings?.reactions && (
        <ReactionPicker send={sendReaction} />
      )}
      <Reactions compact />
      <ListenerActions />
      <ListenerVolume
        volume={volume}
        change={change}
        className="viewerVolume"
        speaker={<Icon name={volume ? "speaker" : "speakerOff"} size={18} />}
      />
    </div>
  );
}

export function ViewerDesk({
  s,
  songs,
  view: { layout, preset, style },
  showPlayer,
}: {
  s: Snapshot;
  songs: Songs;
  view: Pick<ReturnType<typeof useLayout>, "layout" | "preset" | "style">;
  showPlayer: () => void;
}) {
  const wide = useSyncExternalStore(watchSize, isWide);
  const { decks } = s.view.board;
  const loaded = sides.filter((i) => decks[i] && decks[i].id !== blank);
  const group = s.room?.group;
  const djs = group?.people.filter((p) => p.live && p.access !== "listener");
  const tile = (key: Tile): ReactNode => {
    if (typeof key === "number")
      return (
        <DeckPanel
          key={key}
          s={s}
          i={key}
          songs={songs}
          layout={layout}
          dj={
            decks[key].owner && djs && djs.length > 1
              ? roleName(decks[key].owner, group)
              : undefined
          }
        />
      );
    if (key === "top") return <Top key={key} s={s} showPlayer={showPlayer} />;
    if (key === "actions") return <Actions key={key} />;
    if (key === "mixer") return <MixerPanel key={key} s={s} decks={loaded} />;
    return (
      <div key={key} className="viewerEmpty">
        <DjTiles djs={roomDjs(group?.people ?? [], showVrdexPictures())} />
        <p>Waiting for music</p>
      </div>
    );
  };
  return (
    <DeskProviders s={s} preset={preset} shown={loaded}>
      <MixProvider
        board={s.view.board}
        levels={s.view.levels}
        audio={s.audio}
        songs={songs}
        played={nothing}
      >
        {mapSplit<Tile, ReactNode>(
          viewerTree(wide, loaded),
          tile,
          ({ key, axis }, children) => (
            <div
              key={key}
              className={key === "viewer" ? key : "viewer-" + key}
              data-axis={axis}
              data-point={key === "body" ? "desk" : undefined}
              data-count={key === "decks" ? loaded.length : undefined}
              role={key === "viewer" ? "main" : undefined}
              style={key === "viewer" ? style : undefined}
            >
              {children}
            </div>
          ),
        )}
        {group && !group.ended && <RoomPointers room={s.room!} viewer />}
      </MixProvider>
    </DeskProviders>
  );
}
