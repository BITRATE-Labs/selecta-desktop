import { useState, type ReactNode } from "react";
import type { Song } from "./api";
import {
  cuePaths,
  cueLabels,
  cueColors,
  cueColor,
  cueText,
  type CueArt,
} from "./cue-art";
import { ChooseColor } from "./choose-color";
import { isHex } from "./color-value";
import { look, onPad } from "./markers";
import { Icon } from "./icons";

export function MarkerName({
  name,
  art,
  pin,
  save,
  close,
}: {
  name: string;
  art?: CueArt;
  pin?: ReactNode;
  save?: (name: string) => Promise<void>;
  close: () => void;
}) {
  const [draft, edit] = useState<string>();
  const [error, warn] = useState("");
  return (
    <>
      <div className="markerTitle">
        <label>
          Name
          <span>
            {art ? (
              <i style={{ color: cueColor(art.ink) }}>
                <Icon name={art.icon} />
              </i>
            ) : (
              <i>{pin}</i>
            )}
            <input
              aria-label="Name"
              maxLength={128}
              readOnly={!save}
              value={draft ?? name}
              onChange={(e) => {
                edit(e.target.value);
                warn("");
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Escape") {
                  e.preventDefault();
                  edit(undefined);
                  warn("");
                }
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
              }}
              onKeyUp={(e) => e.stopPropagation()}
              onBlur={async () => {
                if (draft == null || draft === name || !save) return;
                try {
                  await save(draft);
                  edit(undefined);
                } catch (e) {
                  warn(String(e));
                }
              }}
            />
          </span>
        </label>
        <button className="bare" aria-label="Close marker" onClick={close}>
          <Icon name="close" />
        </button>
      </div>
      {error && <div role="alert">{error}</div>}
    </>
  );
}

export function Assignment({
  song,
  memory,
  pad,
  changeMemory,
  assign,
}: {
  song: Song;
  memory: boolean;
  pad?: number | null;
  changeMemory?: (value: boolean) => void;
  assign?: (pad: number | null) => void;
}) {
  const slots: (number | null)[] = [null, 0, 1, 2, 3, 4, 5, 6, 7];
  if (pad != null && pad > 7) slots.push(pad);
  return (
    <>
      <label className="markerMemory">
        Memory cue
        <input
          type="checkbox"
          checked={memory}
          disabled={!changeMemory}
          onChange={(e) => changeMemory?.(e.target.checked)}
        />
      </label>
      <div className="markerRow markerPads" role="group" aria-label="Pad">
        <span>Pad</span>
        {slots.map((slot) => {
          const current = slot == null ? undefined : onPad(song, slot);
          const color = current && cueColor(look(current).ink);
          const chosen = (pad ?? null) === slot;
          const label = slot == null ? "None" : "Pad " + (slot + 1);
          return (
            <button
              key={label}
              data-id={"assign-" + (slot ?? "none")}
              aria-label={label}
              data-hint={current?.name || label}
              disabled={!assign || (pad != null && pad > 7)}
              aria-pressed={chosen}
              style={
                chosen && color
                  ? { background: color, color: cueText(look(current).ink) }
                  : { borderBottomColor: color }
              }
              onClick={() => {
                if (!chosen) assign?.(slot);
              }}
            >
              {slot == null ? "None" : slot + 1}
            </button>
          );
        })}
      </div>
    </>
  );
}

export function CueStyle({
  value,
  place,
  hover,
  apply,
  show,
}: {
  value: CueArt;
  place: boolean;
  hover: boolean;
  apply: (art: CueArt) => void;
  show: (hover: boolean) => void;
}) {
  return (
    <>
      <div className="markerInk" role="group" aria-label="Color">
        {(Object.keys(cueColors) as (keyof typeof cueColors)[]).map((ink) => (
          <button
            key={ink}
            aria-label={ink}
            data-id={"ink-" + ink}
            aria-pressed={value.ink === ink}
            onClick={() => apply({ ...value, ink })}
          >
            <i style={{ background: cueColors[ink] }}>
              {value.ink === ink && <Icon name="check" />}
            </i>
          </button>
        ))}
        <ChooseColor
          label="Cue"
          color={cueColor(value.ink)}
          selected={isHex(value.ink)}
          change={(ink) => apply({ ...value, ink })}
        />
      </div>
      <div
        className="markerIcons"
        role="group"
        aria-label="Icon"
        style={{ color: cueColor(value.ink) }}
      >
        {(Object.keys(cuePaths) as CueArt["icon"][])
          .filter((icon) => place || icon !== "note")
          .map((icon) => (
            <button
              key={icon}
              aria-label={cueLabels[icon]}
              data-id={"icon-" + icon}
              aria-pressed={value.icon === icon}
              onClick={() => apply({ ...value, icon })}
            >
              <Icon name={icon} />
            </button>
          ))}
      </div>
      <div className="markerRow markerShow" role="group" aria-label="Show">
        <span>Show</span>
        <button aria-pressed={!hover} onClick={() => show(false)}>
          Always
        </button>
        <button aria-pressed={hover} onClick={() => show(true)}>
          On hover
        </button>
      </div>
    </>
  );
}
