import {
  memo,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { issue, letter, type Side, type Song } from "./api";
import { cueColor, cueText } from "./cue-art";
import type { DeckState } from "./deck-state";
import { useTextScale } from "./display";
import { Icon } from "./icons";
import { padPayload, type PadBank } from "./music";
import { padNames } from "./pad-banks";
import { shortcutFace, type ExtraBank } from "./pad-face";
import "./wide-pads.css";

const order: ExtraBank[] = ["hot", "jump", "loop", "key"];
const units = { hot: "", jump: "beats", loop: "beats", key: "semitones" };
type Props = {
  i: Side;
  main: PadBank;
  page: number;
  disabled: boolean;
  shifted: boolean;
  song?: Song;
  jumps: number[];
  id: string;
  rev: number;
  bpm: number;
  start: number;
  end: number;
  pitch?: number;
};

// Keep the pads out of the transport clock. Only changes to a pad face,
// permission or the target track should rebuild these buttons.
const Shortcuts = memo(function Shortcuts(props: Props) {
  const {
    i,
    main,
    page,
    disabled,
    shifted,
    song,
    jumps,
    id,
    rev,
    bpm,
    start,
    end,
    pitch,
  } = props;
  const host = useRef<HTMLDivElement>(null);
  const scale = useTextScale();
  const [count, setCount] = useState(0);
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const observer = new ResizeObserver(([{ contentRect }]) => {
      const width = contentRect.width / scale;
      setCount(width >= 715 ? 3 : width >= 475 ? 2 : width > 0 ? 1 : 0);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [scale]);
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
      {order
        .filter((bank) => bank !== main)
        .slice(0, count)
        .map((bank) => (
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
                const press = (shift: boolean) => {
                  if (!disabled)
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
                    style={
                      art
                        ? ({
                            "--color": cueColor(art.ink),
                            "--color-ink": cueText(art.ink),
                          } as CSSProperties)
                        : undefined
                    }
                    aria-label={"Deck " + letter(i) + " · " + hint}
                    aria-pressed={
                      bank === "loop" || bank === "key" ? selected : undefined
                    }
                    data-hint={hint}
                    data-id={"quick-" + bank + "-" + i + "-" + index}
                    disabled={disabled}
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
                    {art && <Icon name={art.icon} size={13} />}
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
        ))}
    </div>
  );
});

export function WidePads({ state }: { state: DeckState }) {
  const {
    props: { i, s, jumps, song },
    readOnly,
    d,
  } = state;
  return (
    <Shortcuts
      i={i}
      main={s.pads.banks[i]}
      page={s.pads.pages[i]}
      disabled={readOnly}
      shifted={s.pads.shift[i]}
      song={song}
      jumps={jumps}
      id={d.id}
      rev={d.rev}
      start={d.loop_in}
      end={d.loop_out}
      pitch={d.key_shift}
      bpm={d.marks.bpm}
    />
  );
}
