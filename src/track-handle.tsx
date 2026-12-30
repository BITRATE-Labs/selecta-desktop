import {
  createContext,
  useContext,
  useRef,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { Side, Song } from "./api";
import { creditOf } from "./display-credits";
import { startRowDrag } from "./row-drag";
import { grabTrack } from "./track-drag";
import { TrackName } from "./track-name";

export type TrackSelection = {
  deck?: Side;
  song: Song;
  at: { x: number; y: number };
};
export const OpenTrack = createContext<
  ((selection: TrackSelection) => void) | null
>(null);

/** A title, artist and any details form one target wherever a track appears. */
export function TrackHandle({
  song,
  deck,
  className,
  children,
  locked,
  load,
}: {
  song: Song;
  deck?: Side;
  className: string;
  children?: ReactNode;
  locked?: boolean;
  load?: (song: Song) => void;
}) {
  const open = useContext(OpenTrack);
  const moved = useRef(false);
  const { title, artist } = creditOf(song);
  const label = (
    <>
      <strong dir="auto">
        <TrackName song={song} />
      </strong>
      {artist && <span dir="auto">{artist}</span>}
      {children}
    </>
  );
  if (!open || locked || song.remote || song.unavailable)
    return <span className={className}>{label}</span>;
  const grab = (data: DataTransfer) => {
    moved.current = true;
    return grabTrack(data, song, deck === undefined ? undefined : { deck });
  };
  function show(e: MouseEvent<HTMLButtonElement>) {
    e.stopPropagation();
    e.preventDefault();
    if (moved.current && e.detail) return;
    if (load && e.type === "click") {
      if (e.detail <= 1) load(song);
      return;
    }
    const { left, bottom } = e.currentTarget.getBoundingClientRect();
    const at =
      e.clientX || e.clientY
        ? { x: e.clientX, y: e.clientY }
        : { x: left, y: bottom };
    open?.({ deck, song, at });
  }
  return (
    <button
      type="button"
      className={"bare " + className}
      draggable
      aria-label={`${load ? "Smart Load" : "Track options for"} ${title}${artist ? " by " + artist : ""}`}
      data-hint={
        load ? "Smart Load · Right-click for track options" : undefined
      }
      onPointerDown={(e) => {
        e.stopPropagation();
        moved.current = false;
        startRowDrag(e.nativeEvent, e.currentTarget, grab);
      }}
      onDragStart={(e) => {
        e.stopPropagation();
        grab(e.dataTransfer);
      }}
      onClick={show}
      onContextMenu={show}
    >
      {label}
    </button>
  );
}
