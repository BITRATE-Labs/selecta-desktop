import { useState } from "react";
import {
  cuePaths,
  cueLabels,
  cueColors,
  cueColor,
  type CueArt,
} from "./cue-art";
import { ChooseColor } from "./choose-color";
import { isHex } from "./color-value";
import { Icon } from "./icons";

export function MarkerName({
  name,
  art,
  save,
  close,
}: {
  name: string;
  art: CueArt;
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
        <i style={{ color: cueColor(art.ink) }}>
          <Icon name={art.icon} />
        </i>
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
  value,
  place,
  apply,
}: {
  value: CueArt;
  place: boolean;
  apply: (art: CueArt) => void;
}) {
  return (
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
            type="button"
            aria-label={cueLabels[icon]}
            data-id={"icon-" + icon}
            aria-pressed={value.icon === icon}
            onClick={() => apply({ ...value, icon })}
          >
            <Icon name={icon} />
          </button>
        ))}
    </div>
  );
}
