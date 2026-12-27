// The tiles in Visuals: every visual with its picture, its place in the
// Director's choice and what it does now, and small pictures of layouts.
import { useState } from "react";
import { paces, type Direction } from "./shader/director";
import { enabled, scenes } from "./shader/scenes";
import type { OnScreen } from "./shader/stage";
import { cueOf, type VisualScene } from "./visual-show";
import { pixels } from "./visual-geometry";

/** Made by Scripts/visual-pictures.mjs, by the name of the scene. */
export const pictures = Object.fromEntries(
  Object.entries(
    import.meta.glob<string>("./shader/pictures/*.webp", {
      ...{ eager: true, query: "?url", import: "default" },
    }),
  ).map(([path, url]) => [/([^/]+)\.webp$/.exec(path)![1], url]),
);

export function Thumb({ file, base }: { file: string; base: string }) {
  const src =
    base +
    (file.endsWith(".webm") ? "media/" : "image/") +
    encodeURIComponent(file);
  const [failed, fail] = useState(false);
  if (failed) return <em>Unavailable</em>;
  return file.endsWith(".webm") ? (
    <video
      muted
      preload="metadata"
      src={src + "#t=0.1"}
      onError={() => fail(true)}
    />
  ) : (
    <img loading="lazy" src={src} alt="" onError={() => fail(true)} />
  );
}

/** A layout as it is, drawn small from the pictures of what is in it. */
export function LayoutPicture({
  layout,
  base,
  scene = "lens",
}: {
  layout: VisualScene;
  base: string;
  scene?: string;
}) {
  const [w, h] = layout.size;
  return (
    <span className="vjLook" style={{ aspectRatio: w + "/" + h }}>
      {layout.zones.map((z) => {
        const [x, y, zw, zh] = pixels(z, layout.size);
        const cue = cueOf(z),
          id = z.content === "shader" ? cue!.slice(1) : "show";
        const still = pictures[id === "auto" ? scene : id];
        const drawn = ["shader", "show", "ring"].includes(z.content);
        return (
          <i
            key={z.id}
            style={{
              left: (100 * x) / w + "%",
              top: (100 * y) / h + "%",
              width: (100 * zw) / w + "%",
              height: (100 * zh) / h + "%",
              opacity: Number(z.opacity ?? 1),
              background:
                z.content === "blank" ? String(z.color ?? "#000") : undefined,
            }}
          >
            {drawn ? (
              <img src={still} alt="" />
            ) : (
              cue &&
              ["clip", "image"].includes(z.content) && (
                <Thumb file={cue} base={base} />
              )
            )}
          </i>
        );
      })}
    </span>
  );
}

export function Director({
  direction,
  every,
  screen,
  disabled,
  pace,
  show,
  use,
}: {
  direction: Direction;
  /** What it does now: a visual or a clip put there by hand never changes. */
  every: number;
  screen?: Partial<OnScreen>;
  disabled: boolean;
  pace: (every: number) => void;
  show: (id: string) => void;
  use: (id: string, on: boolean) => void;
}) {
  const ids = enabled(direction.uses);
  return (
    <>
      <div className="vjRow" role="group" aria-label="Director">
        <strong>Director</strong>
        <div className="vjPaces">
          {paces.map((n) => (
            <button
              key={n}
              aria-pressed={n === every}
              aria-label={n ? n + " bars" : "Off"}
              data-agent={"visuals.every-" + (n || "off")}
              disabled={disabled}
              onClick={() => pace(n)}
            >
              {n || "Off"}
            </button>
          ))}
        </div>
        <span>bars</span>
      </div>
      <div className="vjVisuals" role="group" aria-label="Visuals">
        {Object.keys(scenes).map((id) => {
          const on = ids.includes(id),
            { name } = scenes[id],
            state =
              id === screen?.scene
                ? "On screen"
                : id === screen?.next && every
                  ? "Next"
                  : "";
          return (
            <div key={id} className="vjTile">
              <button
                aria-pressed={id === screen?.scene}
                data-agent={"visuals.show-" + id}
                disabled={disabled}
                onClick={() => show(id)}
              >
                <img src={pictures[id]} alt="" />
                <span>{name}</span>
                {state && <small>{state}</small>}
              </button>
              <button
                role="switch"
                aria-checked={on}
                aria-label={"Director · " + name}
                data-hint={"Director · " + (on ? "On" : "Off")}
                disabled={disabled || (on && ids.length < 2)}
                onClick={() => use(id, !on)}
              />
            </div>
          );
        })}
      </div>
    </>
  );
}
