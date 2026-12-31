import type { ReactNode } from "react";
import { clock, type PhraseMarker, type Song } from "./api";
import { cueColor, cueText } from "./cue-art";
import type { MoveScope } from "./anatomy-edits";
import { Icon } from "./icons";
import { look, onPad } from "./markers";

/** A time with a step to either side. */
export function Stepper({
  at,
  step,
  label = "",
  id,
}: {
  at?: number | null;
  step: (beats: number, fine: boolean) => void;
  /** What moves, when it is not the line itself. */
  label?: string;
  id?: string;
}) {
  return (
    <div className="stepGrid">
      {([-1, 1] as const).map((way) => {
        const name = label
          ? label + (way < 0 ? " earlier" : " later")
          : (way < 0 ? "Previous" : "Next") + " beat";
        return (
          <button
            key={way}
            type="button"
            aria-label={name}
            data-hint={name + " · Shift for a bar · Ctrl for 1 ms"}
            onClick={(e) => step(way * (e.shiftKey ? 4 : 1), e.ctrlKey)}
          >
            <Icon name="arrow" reverse={way < 0} />
          </button>
        );
      })}
      <time data-id={id}>{at == null ? "None" : clock(at, true)}</time>
    </div>
  );
}

export function Choices<T extends string>({
  label,
  name,
  options,
  value,
  choose,
  disabled = () => false,
}: {
  label: string;
  /** Starts the id of each button. */
  name: string;
  options: Readonly<Partial<Record<T, string>>>;
  value?: T;
  choose: (value: T) => void;
  disabled?: (value: T) => boolean;
}) {
  return (
    <div className="markerChoice" role="group" aria-label={label}>
      {(Object.keys(options) as T[]).map((key) => (
        <button
          key={key}
          type="button"
          data-id={name + "-" + key}
          aria-pressed={value === key}
          disabled={disabled(key)}
          onClick={() => {
            if (value !== key) choose(key);
          }}
        >
          {options[key]}
        </button>
      ))}
    </div>
  );
}

export function PadChoice({
  song,
  pad,
  assign,
}: {
  song: Song;
  pad?: number | null;
  assign?: (pad: number) => void;
}) {
  const slots = [0, 1, 2, 3, 4, 5, 6, 7];
  if (pad != null && pad > 7) slots.push(pad);
  return (
    <div className="markerPads" role="group" aria-label="Pad">
      {slots.map((slot) => {
        const current = onPad(song, slot);
        const ink = current && look(current).ink;
        const color = ink && cueColor(ink);
        const chosen = pad === slot;
        const label = "Pad " + (slot + 1);
        return (
          <button
            key={slot}
            type="button"
            data-id={"assign-" + slot}
            aria-label={label}
            data-hint={current?.name || label}
            disabled={!assign || (pad != null && pad > 7)}
            aria-pressed={chosen}
            style={
              chosen && ink
                ? { background: color, color: cueText(ink) }
                : { borderBottomColor: color }
            }
            onClick={() => {
              if (!chosen) assign?.(slot);
            }}
          >
            {slot + 1}
          </button>
        );
      })}
    </div>
  );
}

export function MarkerRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="markerRow">
      <span>{label}</span>
      {children}
    </div>
  );
}

export function DropControls({
  phrase: p,
  primary,
  removeBass,
  moveBass,
  makePrimary,
}: {
  phrase: PhraseMarker;
  primary: boolean;
  removeBass: () => void;
  moveBass: (beats: number, fine: boolean) => void;
  makePrimary: () => void;
}) {
  return (
    <>
      <MarkerRow label="Bass">
        <Stepper at={p.bass_at} label="Bass" step={moveBass} />
        {p.bass_at != null && (
          <button type="button" data-agent-confirm onClick={removeBass}>
            Clear bass
          </button>
        )}
      </MarkerRow>
      <button type="button" disabled={primary} onClick={makePrimary}>
        {primary ? "Primary" : "Make primary"}
      </button>
    </>
  );
}

export function ScopeChoice({
  scope,
  setScope,
}: {
  scope: MoveScope;
  setScope: (value: MoveScope) => void;
}) {
  return (
    <select
      aria-label="Move scope"
      value={scope}
      onChange={(e) => setScope(e.target.value as MoveScope)}
    >
      <option value="one">This marker</option>
      <option value="following">Following markers</option>
      <option value="all">Entire track</option>
    </select>
  );
}
