import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useVisibleSides } from "./deck-count";
import {
  CloneButtons,
  cloneBlocked,
  cloneBusy,
  ejectWays,
  resetHint,
} from "./deck-header";
import { useRoomView } from "./deck-presentation";
import { deckState, type DeckState, type StripProps } from "./deck-state";
import { Icon } from "./icons";
import { Flyout } from "./library-menus";
import { PingRow } from "./ping";
import { tempoLocked } from "./pickup-rules";
import { sendCut, sendReaction, useRoomFeed } from "./public-rooms";
import { ReactionBar } from "./reaction-picker";
import type { Song } from "./api";

export type DeckSlots = { lead: ReactNode; deckAction: ReactNode };

function Row({
  id,
  icon,
  children,
  hint,
  run,
}: {
  id: string;
  icon: ComponentProps<typeof Icon>["name"];
  children: ReactNode;
  hint?: string;
  run: (e: MouseEvent) => void;
}) {
  return (
    <button
      type="button"
      className="bare"
      data-id={id}
      data-hint={hint}
      onClick={run}
    >
      <Icon name={icon} size={14} />
      {children}
    </button>
  );
}

function EjectRow({ state, close }: { state: DeckState; close: () => void }) {
  const [asked, ask] = useState(false);
  const { d, empty, name, go, props } = state;
  const { ejectBlocked, ejectKey, ejectNow } = ejectWays(state);
  if (empty || ejectBlocked || props.s.review || d.owner !== props.s.room?.role)
    return null;
  return (
    <Row
      id="menu-eject"
      icon="eject"
      run={(e) => {
        if (ejectKey && !asked && !e.shiftKey) return ask(true);
        close();
        if (d.playing) ejectNow();
        else go("unload");
      }}
    >
      {asked && ejectKey ? "Stop & eject " + name : "Eject"}
    </Row>
  );
}

/** The one menu of a deck, from anywhere on its title bar and from its name on
 * the wide waveform. */
export function DeckMenu({
  strip,
  at,
  close,
  arrange,
  track,
}: {
  strip: StripProps;
  at: { x: number; y: number };
  close: () => void;
  arrange: () => void;
  track: (song: Song, slots: DeckSlots) => ReactNode;
}) {
  const state = deckState(strip);
  const { d, empty, name, readOnly } = state;
  const { s, i, song, edit } = strip;
  const { live, settings, access } = useRoomFeed();
  const density = useRoomView();
  const sides = useVisibleSides();
  const locked = tempoLocked(d, i);
  const free = sides.some((j) => j !== i && !cloneBlocked(state, j));
  // Never act on a track that took the place of the one picked.
  const loaded = d.id + "/" + d.rev;
  const opened = useRef(loaded);
  useEffect(() => {
    if (opened.current !== loaded) close();
  }, [loaded, close]);
  // The first button is a reaction. A stray Space must not send it.
  useEffect(
    () => document.querySelector<HTMLElement>("dialog.libraryMenu")?.focus(),
    [],
  );
  // The room takes a reaction or a cut only while that track plays.
  const heard = !!s.room?.group && live && !s.review && d.playing && settings;
  const target = { side: i, id: d.id, rev: d.rev };
  const then = (run: () => void) => () => {
    close();
    run();
  };
  const slots: DeckSlots = {
    lead: heard && settings.reactions && settings.deck_reactions && (
      <ReactionBar
        label={"React to deck " + name}
        send={(kind) => then(() => void sendReaction(kind, target))()}
      />
    ),
    deckAction: (
      <div className="deckRows">
        <PingRow at={at} close={close} />
        {heard && settings.annotations && access !== "listener" && (
          <Row
            id="react-cut"
            icon="cut"
            hint="Tell the other DJs. Playback continues."
            run={then(() => sendCut(target))}
          >
            I’ll cut deck {name}
          </Row>
        )}
        <EjectRow state={state} close={close} />
        {!cloneBusy(state) && free && (
          <div className="deckPick" role="group" aria-label="Clone to">
            <Icon name="copy" size={14} />
            <span>Clone to</span>
            <CloneButtons state={state} sides={sides} done={close} />
          </div>
        )}
        {!readOnly && !empty && !d.no_tempo && (
          <Row
            id="menu-tempo-reset"
            icon={locked ? "check" : "reset"}
            hint={resetHint(d, locked)}
            run={then(() => state.go("tempo_lock", locked ? 0 : 1))}
          >
            Tempo reset
          </Row>
        )}
        {!readOnly && !song?.remote && (
          <Row id="menu-grid" icon="mark" run={then(edit)}>
            Grid, cues &amp; loops…
          </Row>
        )}
        {!!(density.others & (1 << i)) && (
          <Row
            id="toggle-deck-controls"
            icon="down"
            run={then(() => density.toggle(i))}
          >
            {density.folded & (1 << i) ? "Expand" : "Collapse"} deck {name}
          </Row>
        )}
        <Row id="menu-deck-layout" icon="settings" run={then(arrange)}>
          Deck layout…
        </Row>
      </div>
    ),
  };
  if (song && !empty) return track(song, slots);
  return (
    <Flyout at={at} label={"Deck " + name} close={close}>
      <div className="trackOptions">
        {slots.lead}
        <strong>Deck {name}</strong>
        {slots.deckAction}
      </div>
    </Flyout>
  );
}
