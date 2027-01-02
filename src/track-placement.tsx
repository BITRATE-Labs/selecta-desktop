import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { complain, letter, type Side, type Song } from "./api";
import { downloadable } from "./beatport-data";
import { TrackName } from "./track-name";
import type { PaneView } from "./library-pane-model";
import { clearBrowseFilters } from "./library-state";
import { writable } from "./master-playlist";
import { addTracks } from "./track-selection";
import { canContribute, contribute } from "./collaborative-playlist";
import type { StripProps } from "./deck-state";
import { hasFiles } from "./explorer";
import { acceptsTrack, musicType } from "./track-drag";
import "./track-placement.css";

type Placement = {
  song: Song;
  cancel: () => void;
  load: (side: Side, paused: boolean) => void;
};
const PlacementContext = createContext<Placement | undefined>(undefined);
const StartPlacement = createContext<((song: Song) => void) | undefined>(
  undefined,
);
export const usePlacement = () => useContext(StartPlacement);

/** A track chosen in Search stays in hand until one destination is chosen. */
export function PlacementHost({
  children,
  load,
  busy,
  room,
}: {
  children: ReactNode;
  load: (side: Side, song: Song, gesture: "drop" | "paused") => unknown;
  busy: boolean;
  room?: string;
}) {
  const [held, set] = useState<{ song: Song; room?: string }>();
  const start = useCallback((song: Song) => set({ song, room }), [room]);
  // The browser account dialog lives in a separate React root. Close the
  // account before offering the usual deck, mixer and waveform targets.
  useEffect(() => {
    const place = (event: Event) => {
      const row = (event as CustomEvent<Song>).detail;
      if (row?.friendPlay) start(row);
    };
    window.addEventListener("place-friend-track", place);
    return () => window.removeEventListener("place-friend-track", place);
  }, [start]);
  const cancel = useCallback(() => set(undefined), []);
  const song = held?.song;
  const active = useMemo<Placement | undefined>(
    () =>
      song && {
        song,
        cancel,
        load: (side, paused) => {
          cancel();
          load(side, song, paused ? "paused" : "drop");
        },
      },
    [song, cancel, load],
  );

  if (held && (busy || held.room !== room)) cancel();
  useEffect(() => {
    if (!song) return;
    const end = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      cancel();
    };
    window.addEventListener("keydown", end, true);
    window.addEventListener("contextmenu", end, true);
    return () => {
      window.removeEventListener("keydown", end, true);
      window.removeEventListener("contextmenu", end, true);
    };
  }, [song, cancel]);

  return (
    <StartPlacement.Provider value={start}>
      <PlacementContext.Provider value={active}>
        {children}
        {song && (
          <div
            className="placingTrack"
            role="group"
            aria-label="Track destination"
          >
            <div role="status">
              <span>Choose a destination</span>
              <b>
                <TrackName song={song} />
              </b>
            </div>
            <button
              type="button"
              className="bare"
              onClick={cancel}
              data-id="cancel-placement"
            >
              Cancel <kbd>Esc</kbd>
            </button>
          </div>
        )}
      </PlacementContext.Provider>
    </StartPlacement.Provider>
  );
}

type Zone = "wave" | "deck" | "channel";
export type DropDeck = Pick<StripProps, "i" | "canLoad" | "load" | "dropFiles">;
type Drag = React.DragEvent<HTMLElement>;

// Match by logical deck even when the mixer or waves have been reordered.
// Only touch the three targets on entry and exit, never on every dragover.
function highlight(
  source: HTMLElement,
  side: Side,
  active: boolean,
  mode: "track" | "place",
) {
  const flag = "data-" + mode + "-hover";
  if (source.hasAttribute(flag) === active) return;
  const peers = source.ownerDocument.querySelectorAll(
    `[data-${mode}-side="${side}"]`,
  );
  for (const peer of peers) peer.toggleAttribute(flag, active);
  // A target can become locked mid-drag and lose its side attribute.
  if (!active) source.removeAttribute(flag);
}

export function deckTarget(
  { i, canLoad, load, dropFiles }: DropDeck,
  locked: boolean,
  zone: Zone,
) {
  function onDragOver(e: Drag) {
    const data = e.dataTransfer;
    const files = hasFiles(data);
    const accepted = !locked && (files ? canLoad : acceptsTrack(data, i));
    highlight(e.currentTarget, i, accepted && canLoad, "track");
    if (locked) {
      data.dropEffect = "none";
      // Claim locked file drops so the window importer leaves them alone.
      if (files) e.preventDefault();
    } else if (accepted) {
      // A temporarily busy deck can still explain a refused library drop.
      e.preventDefault();
      data.dropEffect = "copy";
    }
  }
  function onDragLeave(e: Drag) {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null))
      highlight(e.currentTarget, i, false, "track");
  }
  function onDrop(e: Drag) {
    highlight(e.currentTarget, i, false, "track");
    const data = e.dataTransfer;
    if (!acceptsTrack(data, i)) return;
    e.preventDefault();
    if (locked) return;
    if (hasFiles(data)) dropFiles(i, data, canLoad, !e.altKey);
    else load(i, data.getData(musicType), !e.altKey, data);
  }
  return {
    handlers: {
      "data-track-side": canLoad && !locked ? i : undefined,
      onDragOver,
      onDragLeave,
      onDrop,
    },
    destination: canLoad && !locked && <DeckDestination side={i} zone={zone} />,
  };
}

const location = { deck: "", wave: " from waveform", channel: " from mixer" };

function DeckDestination({ side, zone }: { side: Side; zone: Zone }) {
  const target = useContext(PlacementContext);
  if (!target) return null;
  if (target.song.unavailable && !downloadable(target.song)) return null;
  const number = letter(side);
  return (
    <button
      type="button"
      className="trackDestination"
      data-place={`${zone}-${side}`}
      data-place-side={side}
      onPointerEnter={(e) => highlight(e.currentTarget, side, true, "place")}
      onPointerLeave={(e) => highlight(e.currentTarget, side, false, "place")}
      onFocus={(e) => highlight(e.currentTarget, side, true, "place")}
      onBlur={(e) => highlight(e.currentTarget, side, false, "place")}
      aria-label={`Load on deck ${number}${location[zone]}`}
      onClick={(e) => target.load(side, e.altKey)}
    >
      <span>{zone === "channel" ? number : "Load " + number}</span>
    </button>
  );
}

function locate(view: PaneView, song: Song) {
  const at = view.tracks.rows.findIndex((t) => t.id === song.id);
  if (at >= 0) {
    view.settings.select(song.id, at);
    return;
  }
  const catalog = view.props.catalog;
  const inAll = catalog.pick("all").some((t) => t.id === song.id);
  view.settings.update({
    ...clearBrowseFilters,
    search: "",
    source: inAll ? "all" : "local",
    selected: song.id,
    occurrence: undefined,
    sort: { by: "title", desc: false },
  });
}

export function PaneDestination({ view }: { view: PaneView }) {
  const target = useContext(PlacementContext);
  if (!target || target.song.friendPlay) return null;
  const { playlist, remote } = view.source;
  const { song, cancel } = target;
  const own = playlist && writable(playlist) ? playlist : undefined;
  const other = remote && canContribute(remote, [song]) ? remote : undefined;
  const index = view.props.number;
  const name = own?.name ?? other?.title;
  const label = name ? "Add to " + name : "Show in pane " + (index + 1);
  const choose = () => {
    cancel();
    if (own) void addTracks(own, [song]).catch(complain);
    else if (other) void contribute(other, [song]).catch(complain);
    else locate(view, song);
  };
  return (
    <button
      type="button"
      className="trackDestination"
      data-place={"pane-" + index}
      onClick={choose}
    >
      <span>{label}</span>
    </button>
  );
}
