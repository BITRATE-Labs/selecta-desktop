import { useState } from "react";
import type { Deck } from "./api";
import type { useCursor } from "./editor-wave";
import {
  centerSelection,
  keepInView,
  outside,
  reveal,
  zoomAround,
  type AudioWindow,
} from "./visible-audio";

type Cursor = ReturnType<typeof useCursor>;
type WindowState = { view: AudioWindow; spot: Cursor["spot"] };

// Pick the initial window in frames. Subsequent tempo edits leave it still.
function firstWindow(at: number, beat: number, length: number) {
  const span = Math.max(1, Math.round(Math.min(length, beat * 32)));
  return centerSelection({ start: 0, span }, at, length);
}

function follow(
  seen: WindowState,
  cursor: Cursor,
  at: number,
  d: Deck,
): AudioWindow {
  const { view, spot } = seen;
  // A fresh selection, including a second click on the same marker, reveals
  // it once. Merely scrolling through the track has no effect on that choice.
  if (spot && spot === cursor.spot) return view;
  const ahead = cursor.following && d.playing ? view.span >> 1 : 0;
  const start = reveal(view, at, d.length, cursor.end);
  return {
    start: keepInView(start, view.span, at, d.length, ahead),
    span: view.span,
  };
}

export function useEditorWindow(
  d: Deck,
  cursor: Cursor,
  at: number,
  beat: number,
) {
  const { length } = d;
  const minimum = Math.min(length, Math.max(1, Math.round(beat)));
  const [seen, show] = useState<WindowState>(() => ({
    view: firstWindow(at, beat, length),
    spot: cursor.spot,
  }));
  const view = follow(seen, cursor, at, d);
  if (seen.spot !== cursor.spot || seen.view.start !== view.start)
    show({ view, spot: cursor.spot });
  const away = outside(view, at);

  function changeView(next: AudioWindow) {
    // A manual pan detaches a moving playhead at the frame the DJ saw.
    // An existing selection, including the end of a loop, never moves.
    const spot = cursor.spot ?? cursor.move(at);
    show({ view: next, spot });
  }
  function changeZoom(steps: number) {
    // The toolbar and keyboard use the chosen point when visible. Once the
    // user has panned elsewhere they operate on the new centre instead.
    const anchor = away ? 0.5 : (at - view.start) / view.span;
    const next = zoomAround(
      view,
      length,
      minimum,
      view.span * 2 ** -steps,
      anchor,
    );
    if (next !== view) show({ view: next, spot: cursor.spot });
  }
  function findSelection() {
    show({
      view: centerSelection(view, at, length, cursor.end),
      spot: cursor.spot,
    });
  }
  return { view, minimum, changeView, changeZoom, away, findSelection };
}
