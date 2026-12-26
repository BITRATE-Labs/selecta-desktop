import { scenes } from "./shader/scenes";
import {
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import { LayoutExchange } from "./visual-layout-exchange";
import { StageMonitor } from "./stage-live-monitor";
import {
  passes,
  opacityBands,
  defaultOpacityDepth,
  blends,
  contents,
  styles,
  splits,
  washBands,
} from "./stage-layout";
import type { VisualScene } from "./visual-show";
import {
  assignContent,
  snapDrag,
  duplicateLayers,
  editZones,
  isolate,
  pixels,
  toUV,
} from "./visual-geometry";
import "./visual-layout.css";

const bandLabels = {
  off: "Off",
  bass: "Bass",
  mid: "Mids",
  high: "Highs",
  energy: "Full mix",
};

type Props = {
  effects: ReactNode;
  layout: VisualScene;
  onChange: (layout: VisualScene) => void;
  selected: string[];
  onSelect: (ids: string[]) => void;
  media: string[];
  base: string;
};

// Commit on blur, so typing a decimal or replacing a width is one undo step.
function Field({
  label,
  value,
  onCommit,
  numeric = false,
  maxLength,
}: {
  label: string;
  value: string | number;
  onCommit: (value: string) => void;
  numeric?: boolean;
  maxLength?: number;
}) {
  const display =
    typeof value === "number" ? String(+value.toFixed(10)) : value;
  return (
    <label>
      {label}
      <input
        key={display}
        type={numeric ? "number" : "text"}
        step={numeric ? "any" : undefined}
        maxLength={maxLength}
        defaultValue={display}
        onKeyDown={(e) => {
          if (e.key === "Escape") e.currentTarget.value = display;
          if (e.key === "Enter" || e.key === "Escape") {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
        onBlur={(e) => {
          const input = e.currentTarget;
          if (
            input.value !== display &&
            (!numeric || Number.isFinite(input.valueAsNumber))
          )
            onCommit(input.value);
          input.value = display;
        }}
      />
    </label>
  );
}

function Choice({
  label,
  value,
  options,
  onPick,
}: {
  label: string;
  value: string;
  options: readonly string[];
  onPick: (v: string) => void;
}) {
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => onPick(e.target.value)}>
        {!options.includes(value) && (
          <option disabled value={value}>
            {value || "Mixed"}
          </option>
        )}
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </label>
  );
}

export function VisualLayout({
  effects,
  layout,
  onChange,
  selected,
  onSelect,
  media,
  base,
}: Props) {
  const [test, setTest] = useState(false);
  const [uv, setUV] = useState(false);
  const [error, setError] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [snap, setSnap] = useState(() => {
    try {
      return localStorage.getItem("selecta-visual-snap") !== "off";
    } catch {
      return true;
    }
  });
  const [preview, setGhost] = useState<ReturnType<typeof snapDrag>>();
  const ghost = preview?.layout;
  const drag = useRef<{
    x: number;
    y: number;
    ids: string[];
    id: string;
    resize: boolean;
    origin: VisualScene;
    pointer: number;
  }>(null);
  const [w, h] = layout.size;
  const zones = layout.zones.filter((z) => z.id !== "dmx");
  const ids = selected.filter((id) => zones.some((z) => z.id === id));
  const picked = ids.map((id) => zones.find((z) => z.id === id)!);
  const primary = picked[0];
  const surface = useMemo(
    () => (primary ? isolate(layout, primary.id) : undefined),
    [layout, primary],
  );
  const groups = [
    ...new Set(zones.map((z) => String(z.group ?? "")).filter(Boolean)),
  ];
  const same = (key: string, fallback: string | number = "") => {
    const values = picked.map((z) => String(z[key] ?? fallback));
    return values.every((v) => v === values[0]) ? values[0] : "";
  };
  function select(next: string[]) {
    setError("");
    onSelect(next);
  }
  function toggle(id: string) {
    select(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  }
  function commit(change: () => VisualScene) {
    try {
      const next = change();
      setError("");
      if (next !== layout) onChange(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  function patch(change: Parameters<typeof editZones>[2]) {
    commit(() => editZones(layout, ids, change));
  }
  function start(e: PointerEvent<HTMLButtonElement>, id: string) {
    if (e.button !== 0 || !e.isPrimary) return;
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      toggle(id);
      return;
    }
    const active = ids.includes(id) ? ids : [id];
    if (active !== ids) select(active);
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      x: e.clientX,
      y: e.clientY,
      ids: active,
      id,
      resize:
        e.target !== e.currentTarget &&
        (e.target as HTMLElement).hasAttribute("data-resize"),
      origin: layout,
      pointer: e.pointerId,
    };
  }
  function move(e: PointerEvent<HTMLButtonElement>, done = false) {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    const frame = e.currentTarget.parentElement!.getBoundingClientRect();
    const deltaX = Math.round(((e.clientX - d.x) * w) / frame.width);
    const deltaY = Math.round(((e.clientY - d.y) * h) / frame.height);
    if (done) {
      drag.current = null;
      setGhost(undefined);
    }
    if (d.origin !== layout) return;
    if (!deltaX && !deltaY) {
      if (done && !d.resize && d.ids.length > 1) select([d.id]);
      setGhost(undefined);
      return;
    }
    try {
      const change = snapDrag(
        layout,
        d.ids,
        deltaX,
        deltaY,
        d.resize,
        snap && !e.altKey ? (6 * w) / frame.width : 0,
      );
      if (done) commit(() => change.layout);
      else setGhost(change);
    } catch (err) {
      setGhost(undefined);
      setError(String(err));
    }
  }
  const rect = primary ? pixels(primary, layout.size) : [];
  const coordinates =
    primary && uv ? (primary.uv ?? toUV(rect, layout.size)) : rect;
  const content = same("content");
  const files = (kind: string) =>
    media.filter((name) =>
      kind === "clip"
        ? /\.webm$/i.test(name)
        : /\.(png|webp|jpe?g)$/i.test(name),
    );
  const simple = !layout.zones.some((z) => z.id === "dmx");
  const stack = (primary?.stack ?? []) as string[];
  function addLayer(
    kind: "Logo" | "Waveform" | "Track" | "Clip" | "Badge" | "Chrome",
  ) {
    const src =
      kind === "Logo"
        ? files("image")[0]
        : kind === "Clip"
          ? files("clip")[0]
          : undefined;
    if (!src && (kind === "Logo" || kind === "Clip")) {
      setError(
        kind === "Logo"
          ? "Import a logo image first."
          : "Import a WebM clip first.",
      );
      return;
    }
    let n = 1;
    while (zones.some((z) => z.id === kind + n)) n++;
    const id = kind + n;
    const rect =
      kind === "Badge"
        ? [w * 0.79, h * 0.914, w * 0.19, h * 0.066]
        : kind === "Chrome"
          ? [w * 0.36, h * 0.405, w * 0.28, h * 0.19]
          : kind === "Logo"
            ? [w * 0.78, h * 0.05, w * 0.18, h * 0.16]
            : kind === "Track"
              ? [w * 0.04, h * 0.71, w * 0.44, h * 0.17]
              : kind === "Waveform"
                ? [0, h * 0.9, w, h * 0.1]
                : [0, 0, w, h];
    const layer = {
      id,
      rect,
      overlay: true,
      inset: 0,
      src,
      content:
        kind === "Logo"
          ? "image"
          : kind === "Track"
            ? "deck"
            : kind.toLowerCase(),
      display: kind === "Track" ? "track" : "standard",
      deck: "loudest",
      titles: "audible",
      blend: kind === "Clip" ? "screen" : "normal",
    };
    if (zones.length >= 64) {
      setError("Remove a layer first.");
      return;
    }
    onChange({ ...layout, zones: [...layout.zones, layer] });
    select([id]);
  }
  function duplicate() {
    try {
      const next = duplicateLayers(layout, ids);
      onChange(next.layout);
      select(next.ids);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }
  function moveLayer(delta: number) {
    const next = [...layout.zones],
      index = next.indexOf(primary);
    next.splice(index, 1);
    if (delta) next.splice(index + delta, 0, primary);
    onChange({ ...layout, zones: next });
    if (!delta) select([next[0].id]);
  }
  const option = (
    label: string,
    key: string,
    options: readonly string[],
    fallback: string,
  ) => (
    <Choice
      label={label}
      value={same(key, fallback)}
      options={options}
      onPick={(v) => patch({ [key]: v })}
    />
  );
  const number = (label: string, key: string, fallback: number) => (
    <Field
      label={label}
      numeric
      value={same(key, fallback)}
      onCommit={(v) => patch({ [key]: Number(v) })}
    />
  );
  return (
    <div
      className="visualLayout"
      onKeyDown={(e) => {
        if (
          simple &&
          ids.length &&
          (e.ctrlKey || e.metaKey) &&
          e.key.toLowerCase() === "d" &&
          !e.altKey &&
          !e.shiftKey &&
          !(e.target as HTMLElement).closest(
            "input,textarea,select,[contenteditable]",
          )
        ) {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat && !drag.current) duplicate();
        }
      }}
    >
      <div className="vlList">
        <LayoutExchange
          key={w}
          layout={layout}
          media={media}
          apply={(scene) => commit(() => scene)}
        />
        {simple && (
          <>
            <h3>Add layer</h3>
            <div className="layerTools">
              {(
                [
                  "Logo",
                  "Clip",
                  "Waveform",
                  "Track",
                  "Badge",
                  "Chrome",
                ] as const
              ).map((kind) =>
                kind === "Chrome" &&
                !media.includes("chrome-logo.png") ? null : (
                  <button key={kind} onClick={() => addLayer(kind)}>
                    {kind === "Badge"
                      ? "DJed with Selecta"
                      : kind === "Chrome"
                        ? "3D logo"
                        : kind}
                  </button>
                ),
              )}
            </div>
          </>
        )}
        <h3>{simple ? "Layers · back to front" : "Surfaces"}</h3>
        {zones.map((z) => (
          <div key={z.id} className="vlItem">
            <input
              aria-label={"Include " + z.id}
              type="checkbox"
              checked={ids.includes(z.id)}
              onChange={() => toggle(z.id)}
            />
            <button
              aria-pressed={ids.includes(z.id)}
              onClick={(e) => (e.shiftKey ? toggle(z.id) : select([z.id]))}
            >
              <span>{z.id}</span>
              <small>{z.content}</small>
            </button>
          </div>
        ))}
        {groups.length > 0 && <h3>Groups</h3>}
        {groups.map((group) => (
          <button
            key={group}
            className="vlGroup"
            onClick={() =>
              select(zones.filter((z) => z.group === group).map((z) => z.id))
            }
          >
            {group}
          </button>
        ))}
      </div>
      <div className="vlWork">
        <div className="vlRow">
          <h3>Packed frame</h3>
          <small>
            {w} × {h}
          </small>
          <button
            aria-pressed={snap}
            data-hint="Snap to edges and centers. Hold Alt to bypass."
            onClick={() => {
              setSnap(!snap);
              try {
                localStorage.setItem(
                  "selecta-visual-snap",
                  snap ? "off" : "on",
                );
              } catch {
                /* This session only. */
              }
            }}
          >
            Snap
          </button>
          <button aria-pressed={test} onClick={() => setTest(!test)}>
            Calibration
          </button>
        </div>
        <div className="vlViewport">
          <div
            className="vlFrame"
            style={{
              aspectRatio: w / h,
              width: "min(100cqw, " + (100 * w) / h + "cqh)",
            }}
          >
            <StageMonitor
              layout={layout}
              base={base}
              test={test}
              onReady={(_, message) => setPreviewError(message ?? "")}
            />
            {(ghost ?? layout).zones.map((z) => {
              const [x, y, rw, rh] = pixels(z, layout.size);
              const style = {
                left: (x / w) * 100 + "%",
                top: (y / h) * 100 + "%",
                width: (rw / w) * 100 + "%",
                height: (rh / h) * 100 + "%",
              };
              if (z.id === "dmx")
                return (
                  <span key={z.id} className="vlDMX" style={style}>
                    DMX · locked
                  </span>
                );
              return (
                <button
                  key={z.id}
                  className="vlZone"
                  style={style}
                  aria-label={"Edit " + z.id}
                  aria-pressed={ids.includes(z.id)}
                  onPointerDown={(e) => start(e, z.id)}
                  onPointerMove={(e) => move(e)}
                  onPointerUp={(e) => move(e, true)}
                  onLostPointerCapture={() => {
                    drag.current = null;
                    setGhost(undefined);
                  }}
                  onClick={(e) => {
                    if (e.detail === 0) select([z.id]);
                  }}
                >
                  <span style={y < 26 ? { top: 0, bottom: "auto" } : undefined}>
                    {z.id}
                  </span>
                  {ids.includes(z.id) && <i data-resize />}
                </button>
              );
            })}
            {preview?.guides.map((point, axis) =>
              point == null ? null : (
                <span
                  key={axis}
                  aria-hidden
                  className="vlGuide"
                  style={
                    axis === 0
                      ? {
                          left: (100 * point) / w + "%",
                          top: 0,
                          height: "100%",
                          width: 1,
                        }
                      : {
                          top: (100 * point) / h + "%",
                          left: 0,
                          width: "100%",
                          height: 1,
                        }
                  }
                />
              ),
            )}
          </div>
        </div>
        <small>
          Drag to move or use the corner to resize. Shift-click to select
          several. {snap && "Hold Alt to move freely."}
        </small>
        {previewError && <div role="alert">{previewError}</div>}
        {error && <div role="alert">{error}</div>}
      </div>
      <div className="vlInspector" key={ids.join(",")}>
        {primary && surface ? (
          <>
            <h3>{ids.length === 1 ? primary.id : ids.length + " surfaces"}</h3>
            <div className="vlIsolated">
              <StageMonitor layout={surface} base={base} test={test} />
            </div>
            <small>
              {surface.zones.length > 1 ? "Joined ring" : primary.id} · isolated
              preview
            </small>
            {simple && (
              <button
                className="vlDuplicate"
                data-hint="Duplicate selected layers (Ctrl+D)"
                onClick={duplicate}
              >
                Duplicate{ids.length > 1 ? " " + ids.length + " layers" : ""}
              </button>
            )}
            {simple && ids.length === 1 && (
              <div className="layerTools">
                <button
                  disabled={primary === zones[0]}
                  onClick={() => moveLayer(-1)}
                >
                  Backward
                </button>
                <button
                  disabled={primary === zones[zones.length - 1]}
                  onClick={() => moveLayer(1)}
                >
                  Forward
                </button>
                {primary.overlay === true && zones.length > 1 && (
                  <button onClick={() => moveLayer(0)}>Remove layer</button>
                )}
              </div>
            )}
            <Field
              label="Group"
              value={same("group")}
              maxLength={32}
              onCommit={(v) => patch({ group: v.trim() || undefined })}
            />
            {ids.length === 1 && (
              <>
                <div className="vlRow">
                  <button aria-pressed={!uv} onClick={() => setUV(false)}>
                    Pixels
                  </button>
                  <button aria-pressed={uv} onClick={() => setUV(true)}>
                    Unity UV
                  </button>
                </div>
                <div className="vlPair">
                  {(uv
                    ? ["U min", "V min", "U max", "V max"]
                    : ["X", "Y", "Width", "Height"]
                  ).map((label, i) => (
                    <Field
                      key={label}
                      label={label}
                      numeric
                      value={coordinates[i]}
                      onCommit={(v) => {
                        const next = coordinates.with(i, Number(v));
                        patch(uv ? { uv: next } : { rect: next });
                      }}
                    />
                  ))}
                </div>
              </>
            )}
            <div className="vlPair">
              {number("Rotation °", "rotate", 0)}
              {number("Inset px", "inset", 6)}
            </div>
            <div className="vlRow">
              {["h", "v"].map((axis) => (
                <button
                  key={axis}
                  aria-pressed={picked.every((z) =>
                    String(z.flip ?? "").includes(axis),
                  )}
                  onClick={() =>
                    patch((z) => {
                      const flip = String(z.flip ?? "");
                      return {
                        flip: flip.includes(axis)
                          ? flip.replace(axis, "")
                          : (flip + axis).replace("vh", "hv"),
                      };
                    })
                  }
                >
                  {axis === "h" ? "Flip horizontal" : "Flip vertical"}
                </button>
              ))}
            </div>
            <Choice
              label="Content"
              value={content}
              options={contents.filter(
                (c) =>
                  c !== "video" &&
                  (c !== "chrome" || media.includes("chrome-logo.png")) &&
                  (c !== "window" ||
                    (picked.length === 1 && primary.id === "laptop")),
              )}
              onPick={(c) => {
                const asset = c === "clip" || c === "image";
                const src = asset ? files(c)[0] : undefined;
                if (asset && !src) {
                  setError(
                    c === "clip"
                      ? "Import a WebM clip first."
                      : "Import a PNG or WebP image first.",
                  );
                  return;
                }
                commit(() => assignContent(layout, ids, c, src));
              }}
            />
            {(content === "image" || content === "clip") && (
              <Choice
                label="File"
                value={same("src")}
                options={files(content)}
                onPick={(src) => patch({ src })}
              />
            )}
            {picked.some(
              (z) => z.content === "clip" || z.content === "image",
            ) && effects}
            {ids.length === 1 && (
              <>
                {option("Blend", "blend", blends, "normal")}
                <label>
                  Opacity
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.01"
                    value={same("opacity", 1)}
                    onChange={(e) =>
                      patch({ opacity: e.currentTarget.valueAsNumber })
                    }
                  />
                </label>
                <label>
                  Opacity follows
                  <select
                    value={same("opacityBand", "off")}
                    onChange={(e) =>
                      patch({ opacityBand: e.currentTarget.value })
                    }
                  >
                    {opacityBands.map((band) => (
                      <option key={band} value={band}>
                        {bandLabels[band]}
                      </option>
                    ))}
                  </select>
                </label>
                {same("opacityBand", "off") !== "off" && (
                  <label>
                    Depth ·{" "}
                    {Math.round(
                      Number(same("opacityDepth", defaultOpacityDepth)) * 100,
                    )}
                    %
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.01"
                      value={same("opacityDepth", defaultOpacityDepth)}
                      onChange={(e) =>
                        patch({ opacityDepth: e.currentTarget.valueAsNumber })
                      }
                    />
                  </label>
                )}
                <Choice
                  label="Mask"
                  options={[
                    "None",
                    ...files("clip"),
                    ...files("image").filter((name) =>
                      /\.(png|webp)$/i.test(name),
                    ),
                  ]}
                  value={same("mask") || "None"}
                  onPick={(v) => patch({ mask: v === "None" ? undefined : v })}
                />
                {same("mask").endsWith(".webm") && (
                  <>
                    {(["maskFeather", "maskBias"] as const).map((key) => {
                      const value = same(key, 0);
                      return (
                        <label key={key}>
                          {key === "maskFeather" ? "Feather" : "Reveal"} ·{" "}
                          {value === ""
                            ? "Mixed"
                            : Math.round(Number(value) * 100) + "%"}
                          <input
                            type="range"
                            min={key === "maskFeather" ? 0 : -1}
                            max={1}
                            step={0.01}
                            value={value}
                            onChange={(e) =>
                              patch({ [key]: e.currentTarget.valueAsNumber })
                            }
                            onDoubleClick={() => patch({ [key]: 0 })}
                          />
                        </label>
                      );
                    })}
                    <label>
                      Invert mask
                      <input
                        type="checkbox"
                        checked={primary.invertMask === true}
                        onChange={(e) =>
                          patch({ invertMask: e.currentTarget.checked })
                        }
                      />
                    </label>
                  </>
                )}
                <h3>Effects</h3>
                {stack.map((pass, index) => (
                  <div className="layerTools" key={index}>
                    <span>{pass}</span>
                    <button
                      disabled={!index}
                      aria-label={"Move " + pass + " earlier"}
                      onClick={() => {
                        const next = [...stack];
                        next.splice(index, 1);
                        next.splice(index - 1, 0, pass);
                        patch({ stack: next });
                      }}
                    >
                      ↑
                    </button>
                    <button
                      aria-label={"Remove " + pass}
                      onClick={() =>
                        patch({ stack: stack.filter((_, i) => i !== index) })
                      }
                    >
                      ×
                    </button>
                  </div>
                ))}
                {stack.length < 6 && (
                  <Choice
                    label="Add effect"
                    value="Choose"
                    options={["Choose", ...passes]}
                    onPick={(pass) => {
                      if (pass !== "Choose") patch({ stack: [...stack, pass] });
                    }}
                  />
                )}
              </>
            )}
            {["deck", "waveform", "ring", "wash"].includes(content) && (
              <Choice
                label="Deck"
                value={same("deck", "loudest")}
                options={[
                  "loudest",
                  "loudest2",
                  ...Array.from({ length: 16 }, (_, i) => String(i + 1)),
                ]}
                onPick={(v) => patch({ deck: Number(v) || v })}
              />
            )}
            {(content === "deck" || content === "mirror") &&
              option("Display", "display", ["standard", "track"], "standard")}
            {(content === "deck" || content === "mirror") &&
              option(
                "Track titles",
                "titles",
                ["never", "audible", "always"],
                "audible",
              )}
            {["deck", "waveform"].includes(content) &&
              number("Beats", "beats", content === "deck" ? 8 : 16)}
            {content === "waveform" &&
              option("Scroll", "scroll", ["left", "down"], "left")}
            {content === "mirror" && option("View", "split", splits, "dj|vj")}
            {content === "shader" &&
              option(
                "Scene",
                "scene",
                ["auto", ...Object.keys(scenes)],
                "auto",
              )}
            {content === "wash" && option("Band", "band", washBands, "low")}
            {content === "spectrum" && number("Bars", "bands", 30)}
            {content === "show" && (
              <>
                {option("Style", "style", styles, "simple")}
                {number("Variant", "variant", 0)}
              </>
            )}
            {content === "text" && (
              <Field
                label="Text"
                value={same("text")}
                maxLength={80}
                onCommit={(text) => patch({ text })}
              />
            )}
            {content === "blank" && (
              <Field
                label="Color or transparent"
                value={same("color", "#000000")}
                onCommit={(color) => patch({ color })}
              />
            )}
            {content === "ring" && (
              <div className="vlPair">
                {number("Part (from 0)", "part", 0)}
                {number("Parts", "parts", 2)}
              </div>
            )}
          </>
        ) : (
          <small>Select a surface to edit it.</small>
        )}
      </div>
    </div>
  );
}
