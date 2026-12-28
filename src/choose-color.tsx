import { useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import {
  hsv,
  readHex,
  rgb,
  swatchInk,
  type Hex,
  type HSV,
} from "./color-value";
import { Icon } from "./icons";
import { Pop } from "./pop";

type Props = {
  label: string;
  color: Hex;
  change: (color: Hex) => void;
};

function ColorDialog({
  color,
  label,
  change,
  close,
}: Props & { close: () => void }) {
  const [tone, set] = useState(() => hsv(color));
  const [text, enter] = useState(color as string);
  const hex = readHex(text);
  function type(value: string) {
    enter(value);
    const parsed = readHex(value);
    if (parsed) set(hsv(parsed, tone.h));
  }
  function update(part: Partial<HSV>) {
    const next = { ...tone, ...part };
    set(next);
    enter(rgb(next));
  }
  function drag(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const pct = (part: number) => Math.max(0, Math.min(100, part * 100));
    update({
      s: pct((e.clientX - box.left) / box.width),
      v: pct((box.bottom - e.clientY) / box.height),
    });
  }
  function channel(key: keyof HSV, name: string) {
    const max = key === "h" ? 360 : 100;
    return (
      <label>
        {name}
        <input
          type="number"
          min={0}
          max={max}
          value={Math.round(tone[key])}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) =>
            update({
              [key]: Math.max(0, Math.min(max, Number(e.currentTarget.value))),
            })
          }
        />
      </label>
    );
  }
  return (
    <Pop title={label + " color"} close={close}>
      <form
        className="chooseColor"
        onSubmit={(e) => {
          e.stopPropagation();
          e.preventDefault();
          if (hex) {
            change(hex);
            close();
          }
        }}
      >
        <div
          className="satField"
          aria-hidden="true"
          style={{ backgroundColor: "hsl(" + tone.h + " 100% 50%)" }}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            drag(e);
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) drag(e);
          }}
        >
          <i
            style={{
              left: tone.s + "%",
              top: 100 - tone.v + "%",
              background: rgb(tone),
            }}
          />
        </div>
        <input
          type="range"
          className="hueStrip"
          aria-label="Hue slider"
          min={0}
          max={360}
          value={tone.h}
          onChange={(e) => update({ h: e.currentTarget.valueAsNumber })}
        />
        <div className="colorValues">
          <label>
            Hex
            <input
              aria-invalid={!hex}
              spellCheck={false}
              autoComplete="off"
              value={text}
              maxLength={9}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => type(e.currentTarget.value)}
            />
          </label>
          {channel("h", "Hue")}
          {channel("s", "Saturation")}
          {channel("v", "Value")}
        </div>
        {!hex && <p role="alert">Use three or six hex digits, like #39dce2.</p>}
        <div className="colorActions">
          <button
            type="button"
            className="firstColor"
            style={{ background: color }}
            aria-label="Restore original color"
            data-hint="Original color"
            onClick={() => type(color)}
          />
          <label
            className="systemColor"
            style={{ background: rgb(tone) }}
            data-hint="Open system color picker"
          >
            <Icon name="dots" size={16} />
            <input
              type="color"
              aria-label="System color picker"
              value={rgb(tone)}
              onChange={(e) => type(e.currentTarget.value)}
            />
          </label>
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!hex}>
            Apply
          </button>
        </div>
      </form>
    </Pop>
  );
}

export function ChooseColor({
  label,
  color,
  change,
  selected = false,
  expanded = false,
}: Props & { selected?: boolean; expanded?: boolean }) {
  const [open, show] = useState(false);
  return (
    <>
      <button
        type="button"
        className={"chooseSwatch" + (expanded ? " showHex" : "")}
        aria-label={label + " custom color"}
        data-hint={"Custom color · " + color}
        aria-haspopup="dialog"
        aria-pressed={expanded ? undefined : selected}
        onClick={() => show(true)}
      >
        <i
          style={
            selected || expanded
              ? { background: color, color: swatchInk(color) }
              : undefined
          }
        >
          {!expanded && <Icon name={selected ? "check" : "plus"} size={13} />}
        </i>
        {expanded && color}
      </button>
      {open &&
        createPortal(
          <ColorDialog
            color={color}
            label={label}
            change={change}
            close={() => show(false)}
          />,
          document.body,
        )}
    </>
  );
}
