import { useState } from "react";
import { scenes } from "./shader/scenes";
import { editZones, moveLayer } from "./visual-geometry";
import { LayerMixFields, LayerVisibility } from "./visual-layer-fields";
import { layerName, layersOf, type VisualScene } from "./visual-show";
import type { VisualDesk } from "./visuals-control";
import "./visual-mixer.css";

type Layer = VisualScene["zones"][number];

export function hasMix(layout: VisualScene) {
  const all = layersOf(layout);
  return (
    all.length > 1 ||
    all.some(
      (z) =>
        z.mask ||
        z.bypassed ||
        Number(z.opacity ?? 1) < 1 ||
        (z.opacityBand ?? "off") !== "off" ||
        (z.blend ?? "normal") !== "normal",
    )
  );
}

function source(z: Layer, current?: string) {
  if (z.content === "shader") {
    const id = String(z.scene ?? "auto");
    const name =
      id === "auto" ? current && scenes[current]?.name : scenes[id]?.name;
    return name ? "Shader · " + name : "Shader · Director";
  }
  if (z.content === "last-track") return "Ticker";
  if (z.content === "starting-soon") return "Text";
  if (z.content === "djs") return "Names";
  if (z.content === "room-code") return z.join ? "OpenDex" : "Watch";
  const kind = z.content[0].toUpperCase() + z.content.slice(1);
  return z.content === "clip" || z.content === "image"
    ? kind + " · " + z.src
    : kind;
}

function level(z: Layer) {
  if (z.bypassed) return "Hidden";
  const band =
    z.opacityBand && z.opacityBand !== "off" ? " · " + z.opacityBand : "";
  return (
    String(z.blend ?? "normal") +
    " · " +
    Math.round(Number(z.opacity ?? 1) * 100) +
    "%" +
    band
  );
}

/** Focus here edits the mix only. Changing it must not retarget the Director
 * or the clips scheduled to start on the next phrase. */
export function LayerMixer({ desk }: { desk: VisualDesk }) {
  const { draft, edit, stopAuto, patch, warn } = desk;
  const [focus, select] = useState("");
  const layers = layersOf(draft).reverse();
  const picked =
    layers.find((z) => z.id === focus) ??
    layers.find((z) => !z.bypassed && z.opacity !== 0) ??
    layers[0];
  function update(layer: Layer, change: Partial<Layer>, undo = true) {
    try {
      const layout = editZones(draft, [layer.id], change);
      stopAuto();
      patch({ draft: layout }, undo);
    } catch (error) {
      warn(error instanceof Error ? error.message : String(error));
    }
  }
  const move = (delta: number) => {
    select(picked.id);
    edit({ draft: moveLayer(draft, picked, delta) });
  };
  return (
    <section className="vjMix" aria-label="Preview layers">
      <div className="vjMixHeader">
        <strong>Preview layers</strong>
        <span>Front first</span>
        {layers.length > 1 && (
          <>
            <button disabled={picked === layers[0]} onClick={() => move(1)}>
              ↑ Forward
            </button>
            <button
              disabled={picked === layers.at(-1)}
              onClick={() => move(-1)}
            >
              ↓ Backward
            </button>
          </>
        )}
      </div>
      <ol>
        {layers.map((z) => {
          const description = source(z, desk.told.onScreen?.scene);
          const mask = z.mask ? "Mask · " + z.mask : "";
          return (
            <li key={z.id}>
              <button
                aria-pressed={picked === z}
                onClick={() => select(z.id)}
                data-hint={[layerName(z), description, mask]
                  .filter(Boolean)
                  .join(" · ")}
              >
                <b>{layerName(z)}</b>
                <span>
                  {description}
                  {mask && <small>{mask}</small>}
                </span>
                <span>{level(z)}</span>
              </button>
              <LayerVisibility layer={z} change={(patch) => update(z, patch)} />
            </li>
          );
        })}
      </ol>
      <div
        className="vjMixFields"
        role="group"
        aria-label={"Mix " + layerName(picked)}
      >
        <LayerMixFields
          key={picked.id}
          layer={picked}
          media={desk.library.data.media}
          patch={(change, undo) => update(picked, change, undo)}
        />
      </div>
    </section>
  );
}
