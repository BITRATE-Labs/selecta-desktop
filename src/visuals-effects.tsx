import { useRef } from "react";
import { defaultIntensity, visualEffects } from "./stage-layout";
import {
  applyEffects,
  footage,
  reactive,
  type EffectChange,
  type VisualScene,
} from "./visual-show";
import type { VisualDesk } from "./visuals-control";

function FootageEffects({
  draft,
  selected,
  change,
  done,
}: {
  draft: VisualScene;
  selected: string[];
  change: (values: EffectChange, undo?: boolean) => void;
  /** The slider is let go. */
  done?: () => void;
}) {
  const dragging = useRef(false);
  const clips = footage(draft, selected),
    targets = reactive(draft, selected);
  const [first] = targets;
  if (!first) return null;
  const strength = (z: (typeof targets)[number]) =>
    Number(z.intensity ?? (z.content === "shader" ? 1 : defaultIntensity));
  const enabled = targets.some(
    (z) => z.content === "shader" || (z.effects ?? "off") !== "off",
  );
  const intensity = strength(first);
  const mixed = targets.some((z) => strength(z) !== intensity);
  const flashes = clips.every((z) => z.flashes === true);
  const someFlashes = clips.some((z) => z.flashes === true);
  return (
    <div className="vjEffects" role="group" aria-label="Audio-reactive effects">
      {clips.length > 0 && <span>Effects · {clips.length}</span>}
      {(clips.length ? visualEffects : []).map((effects) => (
        <button
          key={effects}
          aria-pressed={clips.every((z) => (z.effects ?? "off") === effects)}
          onClick={() => change({ effects })}
        >
          {effects[0].toUpperCase() + effects.slice(1)}
        </button>
      ))}
      <label>
        Intensity
        <input
          type="range"
          min={0}
          max={100}
          disabled={!enabled}
          value={Math.round(intensity * 100)}
          onChange={(e) => {
            change(
              { intensity: e.currentTarget.valueAsNumber / 100 },
              !dragging.current,
            );
            dragging.current = e.currentTarget.matches(":active");
          }}
          onPointerUp={() => {
            dragging.current = false;
            done?.();
          }}
          onKeyUp={done}
          onPointerCancel={() => {
            dragging.current = false;
          }}
          onBlur={() => {
            dragging.current = false;
          }}
        />
        <span>{mixed ? "Mixed" : Math.round(intensity * 100) + "%"}</span>
      </label>
      {clips.length > 0 && (
        <button
          disabled={!enabled}
          aria-pressed={flashes ? true : someFlashes ? "mixed" : false}
          data-hint="May cause discomfort for photosensitive viewers"
          onClick={() => change({ flashes: !someFlashes })}
        >
          Beat highlights · {flashes ? "On" : someFlashes ? "Mixed" : "Off"}
        </button>
      )}
    </div>
  );
}

/** `now` is for the picture itself, as its tiles are. */
export function VisualEffects({
  desk,
  now = false,
  ids = desk.selected,
}: {
  desk: VisualDesk;
  now?: boolean;
  ids?: string[];
}) {
  const { draft, go, patch, stopAuto, live, take } = desk;
  return (
    <FootageEffects
      draft={draft}
      selected={ids}
      change={(values, undo) => {
        if (now && values.intensity === undefined)
          return go((s) => applyEffects(s, ids, values));
        stopAuto();
        patch({ draft: applyEffects(draft, ids, values) }, undo);
      }}
      done={
        now
          ? () => {
              const { intensity } = reactive(draft, ids)[0] ?? {};
              if (intensity === reactive(live, ids)[0]?.intensity) return;
              const values = { intensity } as EffectChange;
              take(applyEffects(live, ids, values), "cut");
            }
          : undefined
      }
    />
  );
}
