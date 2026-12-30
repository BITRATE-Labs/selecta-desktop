import { useSetting, setSetting } from "./settings-store";
import { LayerFields, LayerVisibility } from "./visual-layer-fields";
import { Icon } from "./icons";
import { Pop } from "./widgets";
import {
  useId,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import { LayoutExchange } from "./visual-layout-exchange";
import { LayoutLibrary } from "./visual-layout-library";
import { ListenerOption } from "./visual-stream";
import { streamLayout } from "./stream-layout";
import type { VisualDesk } from "./visuals-control";
import {
  browserVisualMedia,
  isVisualClip,
  isVisualImage,
} from "./visual-media";
import {
  DraftMonitor,
  StageMonitor,
  VisualLoading,
} from "./stage-live-monitor";
import { layersOf, type VisualScene } from "./visual-show";
import { camera } from "./webcam";
import { browserCapture } from "./visual-capture";
import {
  addMark,
  assignContent,
  editableLayout,
  layoutAfterEdit,
  snapDrag,
  duplicateLayers,
  editZones,
  isolate,
  moveLayer as reorder,
  pixels,
} from "./visual-geometry";
import "./visual-layout.css";

type Props = {
  desk: VisualDesk;
  effects: ReactNode;
  take: ReactNode;
  layout: VisualScene;
  onChange: (layout: VisualScene) => void;
  selected: string[];
  onSelect: (ids: string[]) => void;
  media: string[];
  base: string;
};

const kinds = [
  "Logo",
  "Clip",
  "Webcam",
  "Spout",
  "Waveform",
  "Track",
  "Playing",
  "Chrome",
] as const;
type LayerKind = (typeof kinds)[number];
function layerRect(kind: LayerKind, w: number, h: number) {
  switch (kind) {
    case "Chrome":
      return [w * 0.36, h * 0.405, w * 0.28, h * 0.19];
    case "Logo":
      return [w * 0.78, h * 0.05, w * 0.18, h * 0.16];
    case "Track":
      return [w * 0.04, h * 0.71, w * 0.44, h * 0.17];
    case "Playing":
      return [w * 0.035, h * 0.41, w * 0.26, h * 0.36];
    case "Webcam":
      return [w * 0.71, h * 0.05, w * 0.25, h * 0.25];
    case "Waveform":
      return [0, h * 0.9, w, h * 0.1];
    case "Clip":
    case "Spout":
      return [0, 0, w, h];
  }
}

function newLayer(
  kind: LayerKind,
  id: string,
  src: string | undefined,
  w: number,
  h: number,
) {
  const rect = layerRect(kind, w, h);
  return {
    id,
    rect,
    overlay: true,
    inset: 0,
    src,
    content:
      kind === "Logo"
        ? "image"
        : kind === "Track" || kind === "Playing"
          ? "deck"
          : kind.toLowerCase(),
    display:
      kind === "Playing" ? "playing" : kind === "Track" ? "track" : "standard",
    deck: "loudest",
    titles: "audible",
    blend: kind === "Clip" ? "screen" : "normal",
  };
}

function LayerOrder({
  zones,
  primary,
  moveLayer,
  remove,
}: {
  zones: VisualScene["zones"];
  primary: VisualScene["zones"][number];
  moveLayer: (delta: number) => void;
  remove?: () => void;
}) {
  return (
    <div className="layerTools">
      <button disabled={primary === zones[0]} onClick={() => moveLayer(-1)}>
        Backward
      </button>
      <button
        disabled={primary === zones[zones.length - 1]}
        onClick={() => moveLayer(1)}
      >
        Forward
      </button>
      {remove && (
        <button aria-keyshortcuts="Delete" onClick={remove}>
          Remove layer
        </button>
      )}
    </div>
  );
}

function RemoveLayers({
  ids,
  cancel,
  confirm,
}: {
  ids: string[];
  cancel: () => void;
  confirm: () => void;
}) {
  const details = useId();
  return (
    <div className="vlLayoutPrompt" onKeyDown={(e) => e.stopPropagation()}>
      <Pop
        title={ids.length === 1 ? "Remove layer?" : "Remove layers?"}
        close={cancel}
      >
        <p id={details}>
          Remove {ids.join(", ")} from Preview? Live output stays unchanged
          until Take.
        </p>
        <div className="line">
          <button
            type="button"
            ref={(node) => {
              if (node) node.autofocus = true;
            }}
            aria-describedby={details}
            onClick={cancel}
          >
            Cancel
          </button>
          <button
            type="button"
            className="vlDelete"
            aria-describedby={details}
            onClick={confirm}
          >
            Remove
          </button>
        </div>
      </Pop>
    </div>
  );
}

function LayerList({
  zones,
  ids,
  simple,
  select,
  toggle,
  change,
}: {
  zones: VisualScene["zones"];
  ids: string[];
  simple: boolean;
  select: (ids: string[]) => void;
  toggle: (id: string) => void;
  change: (id: string, patch: { bypassed?: boolean }) => void;
}) {
  const [multiple, setMultiple] = useState(false);
  const many = multiple && zones.length > 1;
  return (
    <div className="vlLayers">
      <h3>{simple ? "Layers · back to front" : "Surfaces"}</h3>
      {zones.length > 1 && (
        <button
          className="vlMultiple"
          type="button"
          aria-pressed={many}
          data-hint="Click rows to add or remove them from the selection. Shift-click also works."
          onClick={() => setMultiple(!many)}
        >
          Select multiple
        </button>
      )}
      {zones.map((z) => (
        <div key={z.id} className="vlItem">
          <button
            type="button"
            className="vlPick"
            aria-pressed={ids.includes(z.id)}
            data-hint={[z.id, z.src, z.mask && "Mask · " + z.mask]
              .filter(Boolean)
              .join(" · ")}
            onClick={(e) => {
              if (many || e.shiftKey || e.ctrlKey || e.metaKey) toggle(z.id);
              else select([z.id]);
            }}
          >
            <span>{z.id}</span>
            <small>{z.bypassed ? "Hidden" : z.content}</small>
          </button>
          <LayerVisibility layer={z} change={(patch) => change(z.id, patch)} />
        </div>
      ))}
    </div>
  );
}

function InspectorHeader({
  count,
  surface,
  base,
  test,
  defer,
  simple,
  zones,
  primary,
  duplicate,
  moveLayer,
  remove,
}: {
  count: number;
  surface: VisualScene;
  base: string;
  test: boolean;
  defer: boolean;
  simple: boolean;
  zones: VisualScene["zones"];
  primary: VisualScene["zones"][number];
  duplicate: () => void;
  moveLayer: (delta: number) => void;
  remove?: () => void;
}) {
  return (
    <>
      <h3>
        {count === 1 ? primary.id : count + (simple ? " layers" : " surfaces")}
      </h3>
      <div className="vlIsolated">
        {primary.bypassed ? (
          <div className="vlHiddenLayer">
            <Icon name="hide" size={24} />
            <span>{primary.id} hidden in Preview</span>
          </div>
        ) : defer && !test ? (
          <VisualLoading />
        ) : (
          <StageMonitor layout={surface} base={base} test={test} />
        )}
      </div>
      {(count > 1 || surface.zones.length > 1) && (
        <small>{surface.zones.length > 1 ? "Joined ring" : primary.id}</small>
      )}
      {simple && (
        <button
          className="vlDuplicate"
          data-hint="Duplicate selected layers (Ctrl+D)"
          onClick={duplicate}
        >
          Duplicate{count > 1 ? " " + count + " layers" : ""}
        </button>
      )}
      {simple && count === 1 && (
        <LayerOrder
          zones={zones}
          primary={primary}
          moveLayer={moveLayer}
          remove={remove}
        />
      )}
      {remove && count > 1 && (
        <button aria-keyshortcuts="Delete" onClick={remove}>
          Remove {count} layers
        </button>
      )}
    </>
  );
}

export function VisualLayout({
  desk,
  effects,
  take,
  layout: stored,
  onChange,
  selected,
  onSelect,
  media,
  base,
}: Props) {
  const [test, setTest] = useState(false);
  const [uv, setUV] = useState(false);
  const [error, setError] = useState("");
  const [primed, setPrimed] = useState(false);
  const [removing, askRemove] = useState<{
    layout: VisualScene;
    ids: string[];
  }>();
  const enabled = desk.library.data.logo?.mark !== false;
  const layout = useMemo(
    () => editableLayout(stored, enabled),
    [stored, enabled],
  );
  const snap = useSetting("visuals.snap");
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
  const zones = layersOf(layout);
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
  function select(next: string[]) {
    setError("");
    onSelect(next);
  }
  function toggle(id: string) {
    select(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  }
  function commit(change: () => VisualScene, undo = true) {
    try {
      const next = change();
      setError("");
      if (next === layout) return;
      const draft = layoutAfterEdit(stored, layout, next);
      if (undo) onChange(draft);
      else desk.patch({ draft }, false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  function patch(change: Parameters<typeof editZones>[2], undo = true) {
    commit(() => editZones(layout, ids, change), undo);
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
  const files = (kind: string) =>
    media.filter((name) =>
      kind === "clip" ? isVisualClip(name) : isVisualImage(name),
    );
  const missingClip = browserVisualMedia()
    ? "Import a WebM or MP4 clip first."
    : "Import a WebM clip first.";
  const simple = !layout.zones.some((z) => z.id === "dmx");
  function addLayer(kind: LayerKind, click: Event) {
    const src =
      kind === "Logo"
        ? files("image")[0]
        : kind === "Clip"
          ? files("clip")[0]
          : undefined;
    if (!src && (kind === "Logo" || kind === "Clip")) {
      setError(kind === "Logo" ? "Import a logo image first." : missingClip);
      return;
    }
    let n = 1;
    while (layout.zones.some((z) => z.id === kind + n)) n++;
    const id = kind + n;
    const layer = newLayer(kind, id, src, w, h);
    if (stored.zones.length >= 64) {
      setError("Remove a layer first.");
      return;
    }
    onChange({ ...stored, zones: [...stored.zones, layer] });
    select([id]);
    if (kind === "Webcam" && !browserCapture()) void camera.added(click);
  }
  function restoreMark() {
    const next = addMark(stored);
    onChange(next);
    select([next.zones.at(-1)!.id]);
  }
  function duplicate() {
    try {
      const source = picked.some((z) => z.content === "mark") ? layout : stored;
      const next = duplicateLayers(source, ids);
      onChange(next.layout);
      select(next.ids);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }
  const remove =
    simple &&
    ids.length > 0 &&
    ids.length < zones.length &&
    picked.every((z) => z.overlay === true)
      ? () => askRemove({ layout, ids })
      : undefined;
  function confirmRemove() {
    if (!removing || removing.layout !== layout) return;
    askRemove(undefined);
    const next = {
      ...layout,
      zones: layout.zones.filter((z) => !removing.ids.includes(z.id)),
    };
    commit(() => next);
    select([layersOf(next)[0].id]);
  }
  function selectContent(c: string, click: Event) {
    const asset = c === "clip" || c === "image";
    const src = asset ? files(c)[0] : undefined;
    if (asset && !src) {
      setError(
        c === "clip" ? missingClip : "Import a PNG or WebP image first.",
      );
      return;
    }
    commit(() => assignContent(layout, ids, c, src));
    if (c === "webcam" && !browserCapture()) void camera.added(click);
  }
  return (
    <div
      className="visualLayout"
      onKeyDown={(e) => {
        if (
          !simple ||
          !ids.length ||
          e.altKey ||
          e.shiftKey ||
          (e.target as HTMLElement).closest(
            "input,textarea,select,[contenteditable],dialog",
          )
        )
          return;
        const action =
          e.ctrlKey || e.metaKey
            ? e.key.toLowerCase() === "d" && duplicate
            : (e.key === "Delete" || e.key === "Backspace") && remove;
        if (!action) return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat && !drag.current) action();
      }}
    >
      <div className="vlList">
        {simple && (
          <button
            type="button"
            className="vlGroup"
            data-id="stream-layout"
            aria-pressed={!!layout.streamPreset}
            disabled={desk.pending}
            data-hint="Preview a visual with Now playing credits and waveforms"
            onClick={() => desk.selectScene(streamLayout)}
          >
            Stream layout
          </button>
        )}
        <LayerList
          key={"layers-" + desk.venue}
          zones={zones}
          ids={ids}
          simple={simple}
          select={select}
          toggle={toggle}
          change={(id, change) => commit(() => editZones(layout, [id], change))}
        />
        {simple && (
          <>
            <h3>Add layer</h3>
            <div className="layerTools">
              {!zones.some((z) => z.content === "mark") && (
                <button
                  disabled={stored.zones.length >= 64}
                  onClick={restoreMark}
                >
                  Selecta mark
                </button>
              )}
              {kinds.map((kind) =>
                (kind === "Spout" && browserVisualMedia()) ||
                (kind === "Chrome" &&
                  (browserVisualMedia() ||
                    !media.includes("chrome-logo.png"))) ? null : (
                  <button
                    key={kind}
                    data-hint={
                      kind === "Playing"
                        ? "Show playing tracks and DJ names in deck colors"
                        : undefined
                    }
                    onClick={(e) => addLayer(kind, e.nativeEvent)}
                  >
                    {kind === "Chrome"
                      ? "3D logo"
                      : kind === "Playing"
                        ? "Now playing"
                        : kind}
                  </button>
                ),
              )}
            </div>
          </>
        )}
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
        <LayoutLibrary key={desk.venue} desk={desk} />
        <LayoutExchange
          key={w}
          layout={stored}
          media={media}
          apply={onChange}
        />
        {removing?.layout === layout && (
          <RemoveLayers
            ids={removing.ids}
            cancel={() => askRemove(undefined)}
            confirm={confirmRemove}
          />
        )}
      </div>
      <div className="vlWork">
        <div className="vlRow">
          <h3>Packed frame</h3>
          <small>
            {w} × {h}
          </small>
          <button
            aria-pressed={snap}
            data-hint="Snap · Alt bypasses"
            onClick={() => setSetting("visuals.snap", !snap)}
          >
            Snap
          </button>
          <button aria-pressed={test} onClick={() => setTest(!test)}>
            Calibration
          </button>
          {take}
        </div>
        <div className="vlViewport">
          <div
            className="vlFrame"
            style={{
              aspectRatio: w / h,
              width: "min(100cqw, " + (100 * w) / h + "cqh)",
            }}
          >
            <div className="vlScene" hidden={test}>
              <DraftMonitor desk={desk} prepared={() => setPrimed(true)} />
            </div>
            {test && <StageMonitor layout={stored} base={base} test />}
            {(ghost ?? layout).zones.map((z) => {
              if (z.content === "badge" || z.bypassed) return null;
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
                  data-mark={z.content === "mark" || undefined}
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
        <ListenerOption desk={desk} />
        {error && <div role="alert">{error}</div>}
      </div>
      <div className="vlInspector" key={ids.join(",")}>
        {primary && surface ? (
          <>
            <InspectorHeader
              count={ids.length}
              surface={surface}
              defer={
                !primed &&
                surface.zones.some((zone) => zone.content === "shader")
              }
              base={base}
              test={test}
              simple={simple}
              zones={zones}
              primary={primary}
              duplicate={duplicate}
              moveLayer={(delta) =>
                commit(() => reorder(layout, primary, delta))
              }
              remove={remove}
            />
            <LayerFields
              picked={picked}
              size={layout.size}
              uv={uv}
              setUV={setUV}
              patch={patch}
              effects={effects}
              media={media}
              files={files}
              selectContent={selectContent}
            />
          </>
        ) : null}
      </div>
    </div>
  );
}
