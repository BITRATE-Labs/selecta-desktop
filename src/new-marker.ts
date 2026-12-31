import { useRef, type RefObject } from "react";
import { HZ, type Deck, type Marks, type Side } from "./api";
import { cursorFrame } from "./editor-time";
import { deckNow, type useCursor } from "./editor-wave";
import type { useMarkerSession } from "./marker-list";

// A key or a button drops a marker where the music is: the preview, else a
// playing deck, else the line.
export function useNewMarker({
  i,
  d,
  library,
  marks,
  beats,
  heard,
  location,
  session: { selection, select },
  page,
}: {
  i: Side;
  d: Deck;
  library: boolean;
  marks: Marks;
  beats: boolean;
  heard?: number | null;
  location: ReturnType<typeof useCursor>;
  session: ReturnType<typeof useMarkerSession>;
  page: RefObject<HTMLDivElement | null>;
}) {
  // The view goes on with the deck after a marker was dropped into it.
  const resume = useRef(false);
  const find = (id: string) =>
    page.current?.querySelector<HTMLElement>(`[data-id="${id}"]`);
  const live = !library && d.playing;
  function place(exact = false) {
    const at = heard ?? (live ? deckNow(i, d) : location.at);
    const beat = (60 * HZ) / marks.bpm;
    resume.current = location.following;
    location.move(
      beats && !exact && (heard != null || live)
        ? cursorFrame(at, marks.grid, beat, d.length, Infinity)
        : at,
    );
    select("new");
    find("marker-name")?.focus();
  }
  function done() {
    select(undefined);
    if (resume.current && live) location.follow();
    resume.current = false;
    find("editor-wave")?.focus({ preventScroll: true });
  }
  const adding = selection === "new";
  return {
    place,
    done,
    adding,
    here: heard ?? (live ? d.pos : location.at),
    focus: () => find("marker-name")?.focus({ preventScroll: true }),
  };
}
