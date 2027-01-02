import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import { issue, letter, type Side, type Song } from "./api";
import { useHotPads } from "./deck-cue-menu";
import type { DeckState } from "./deck-state";
import { useTextScale } from "./display";
import { Icon } from "./icons";
import {
  callMemory,
  MemoryQuick,
  useMemoryList,
  useMemoryTab,
} from "./memory-pads";
import type { Marker } from "./markers";
import { padPayload } from "./music";
import { extraBanks, padNames, type PadTab } from "./pad-banks";
import { shortcutFace } from "./pad-face";
import { usePadTabs } from "./pad-tabs";
import { useJumpHints } from "./navigation-hints";
import "./wide-pads.css";

const units = { hot: "", jump: "beats", loop: "beats", key: "semitones" };
type Props = {
  i: Side;
  main: PadTab;
  page: number;
  disabled: boolean;
  /** The track is still loading. A hot cue waits for it, as Play does. */
  waits: boolean;
  shifted: boolean;
  song?: Song;
  jumps: number[];
  id: string;
  rev: number;
  bpm: number;
  start: number;
  end: number;
  pitch?: number;
  playing: boolean;
  cues: Marker[];
  reached: number;
  call: (m: Marker) => void;
};

// Keep the pads out of the transport clock. Only changes to a pad face,
// permission or the target track should rebuild these buttons.
const Shortcuts = memo(function Shortcuts(props: Props) {
  const {
    i,
    main,
    page,
    disabled,
    waits,
    shifted,
    song,
    jumps,
    id,
    rev,
    bpm,
    start,
    end,
    pitch,
    playing,
    cues,
    reached,
    call,
  } = props;
  const host = useRef<HTMLDivElement>(null);
  const padProps = useHotPads(i, song, rev, disabled);
  const scale = useTextScale();
  const order = extraBanks(usePadTabs(), main);
  const enabled = order.length > 0;
  const [count, setCount] = useState(0);
  useJumpHints(
    i,
    !disabled && order.slice(0, count).includes("jump"),
    jumps,
    shifted,
  );
  useLayoutEffect(() => {
    if (!enabled) return;
    const element = host.current!;
    const observer = new ResizeObserver(([{ contentRect }]) => {
      const width = contentRect.width / scale;
      setCount(width >= 715 ? 3 : width >= 475 ? 2 : width > 0 ? 1 : 0);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [scale, enabled]);
  if (!enabled) return null;
  const d = {
    id,
    rev,
    marks: { bpm },
    loop_in: start,
    loop_out: end,
    key_shift: pitch,
  };
  return (
    <div className="widePads" ref={host}>
      {order.slice(0, count).map((bank) =>
        bank === "memory" ? (
          <MemoryQuick
            key={bank}
            i={i}
            d={{ id, rev, loop_in: start, loop_out: end, playing }}
            song={song}
            cues={cues}
            reached={reached}
            locked={disabled}
            call={call}
          />
        ) : (
          <div
            key={bank}
            className={"quickBank " + bank}
            data-pointer-group={"quick-" + bank}
            role="group"
            aria-label={padNames[bank] + " on deck " + letter(i)}
          >
            <div className="bankCaption">
              {padNames[bank]}
              <small>{units[bank]}</small>
            </div>
            <div className="bankKeys">
              {jumps.map((value, index) => {
                const { selected, hot, short, hint } = shortcutFace(
                  bank,
                  d,
                  song,
                  value,
                  index,
                  page,
                  shifted,
                );
                const art = hot?.look;
                const pad = padProps(hot);
                const off = disabled && !(waits && bank === "hot" && hot);
                const press = (shift: boolean) => {
                  if (!off)
                    issue("pad", {
                      ...padPayload(i, d, bank, index, page),
                      shortcut: true,
                      shift: shift || shifted,
                    });
                };
                return (
                  <button
                    key={index}
                    type="button"
                    className={hot || selected ? "assigned" : ""}
                    {...pad}
                    aria-label={"Deck " + letter(i) + " · " + hint}
                    aria-pressed={
                      bank === "loop" || bank === "key" ? selected : undefined
                    }
                    data-hint={hint}
                    data-id={"quick-" + bank + "-" + i + "-" + index}
                    disabled={off}
                    onPointerDown={(e) => {
                      if (e.button === 0 && e.isPrimary) press(e.shiftKey);
                    }}
                    onKeyDown={(e) => {
                      if (e.repeat && (e.key === "Enter" || e.key === " "))
                        e.preventDefault();
                    }}
                    onClick={(e) => {
                      if (!e.detail) press(e.shiftKey);
                    }}
                  >
                    {bank === "hot" && <small>{index + page * 8 + 1}</small>}
                    {art && art.icon !== "mark" && (
                      <Icon name={art.icon} size={13} />
                    )}
                    {short === "+" ? (
                      <Icon name="plus" size={11} />
                    ) : (
                      <span>{short}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ),
      )}
    </div>
  );
});

export function WidePads({ state }: { state: DeckState }) {
  const {
    props: { i, s, jumps, song },
    readOnly,
    mine,
    noStart,
    d,
  } = state;
  const memory = useMemoryTab(i);
  const latest = useRef({ s, song });
  useLayoutEffect(() => {
    latest.current = { s, song };
  });
  const call = useCallback(
    (m: Marker) => void callMemory(latest.current.s, i, latest.current.song, m),
    [i],
  );
  return (
    <Shortcuts
      i={i}
      main={memory ? "memory" : s.pads.banks[i]}
      page={s.pads.pages[i]}
      disabled={readOnly}
      waits={mine && !d.length && !noStart}
      shifted={s.pads.shift[i]}
      song={song}
      jumps={jumps}
      id={d.id}
      rev={d.rev}
      start={d.loop_in}
      end={d.loop_out}
      pitch={d.key_shift}
      bpm={d.marks.bpm}
      playing={d.playing}
      {...useMemoryList(song, d)}
      call={call}
    />
  );
}
