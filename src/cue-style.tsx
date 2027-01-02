import { useState } from "react";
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
import { Icon } from "./icons";
import { look, type Marker } from "./markers";
import { sign } from "./wave-markers";

/** The same sign as on the marker's flag in the waveform. */
export function CueSign({ art, text }: { art: CueArt; text?: string }) {
  return (
    <b
      className="cueSign"
      style={{ background: cueColor(art.ink), color: cueText(art.ink) }}
    >
      {text ?? <Icon name={art.icon} size={15} />}
    </b>
  );
}

export function MarkerName({
  name,
  marker: m,
  save,
  close,
}: {
  name: string;
  marker: Marker;
  save?: (name: string) => Promise<void>;
  close: () => void;
}) {
  const [draft, edit] = useState<string>();
  const [error, warn] = useState("");
  async function commit() {
    if (draft == null || draft === name || !save) return true;
    try {
      await save(draft);
      edit(undefined);
      return true;
    } catch (e) {
      warn(String(e));
    }
  }
  return (
    <>
      <label className="markerTitle">
        <CueSign art={look(m)} text={sign(m)} />
        <input
          aria-label="Name"
          placeholder="Name"
          maxLength={128}
          readOnly={!save}
          value={draft ?? name}
          onChange={(e) => {
            edit(e.target.value);
            warn("");
          }}
          onKeyDown={async (e) => {
            e.stopPropagation();
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") {
              e.preventDefault();
              if (draft == null) return close();
              edit(undefined);
              warn("");
            }
            if (e.key === "Enter") {
              e.preventDefault();
              if (await commit()) close();
            }
          }}
          onKeyUp={(e) => e.stopPropagation()}
          onBlur={() => void commit()}
        />
      </label>
      {error && <div role="alert">{error}</div>}
    </>
  );
}

export function InkChoice({
  ink,
  change,
}: {
  ink: CueArt["ink"];
  change: (ink: CueArt["ink"]) => void;
}) {
  return (
    <div className="markerInk" role="group" aria-label="Color">
      {(Object.keys(cueColors) as (keyof typeof cueColors)[]).map((key) => (
        <button
          key={key}
          type="button"
          aria-label={key}
          data-id={"ink-" + key}
          aria-pressed={ink === key}
          onClick={() => change(key)}
        >
          <i style={{ background: cueColors[key] }}>
            {ink === key && <Icon name="check" />}
          </i>
        </button>
      ))}
      <ChooseColor
        label="Cue"
        color={cueColor(ink)}
        selected={isHex(ink)}
        change={change}
      />
    </div>
  );
}

export function IconChoice({
  marker: m,
  place,
  apply,
}: {
  marker: Marker;
  place: boolean;
  apply: (art: CueArt) => void;
}) {
  const art = look(m);
  const own = sign(m);
  const signOf = (icon: CueArt["icon"]) =>
    sign({ ...m, look: { ...art, icon } });
  return (
    <div
      className="markerIcons"
      role="group"
      aria-label="Icon"
      style={{ color: cueColor(art.ink) }}
    >
      {(Object.keys(cuePaths) as CueArt["icon"][])
        // On a loop's pad the flag and the loop are both the number.
        .filter((icon) =>
          icon === "note" ? place : icon !== "loop" || !signOf(icon),
        )
        .map((icon) => (
          <button
            key={icon}
            type="button"
            aria-label={
              !signOf(icon)
                ? cueLabels[icon]
                : m.slot != null
                  ? "Pad number"
                  : "Triangle"
            }
            data-id={"icon-" + icon}
            aria-pressed={own ? signOf(icon) === own : art.icon === icon}
            onClick={() => apply({ ...art, icon })}
          >
            {signOf(icon) ?? <Icon name={icon} />}
          </button>
        ))}
    </div>
  );
}
