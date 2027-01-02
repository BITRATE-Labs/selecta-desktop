import { SpoutInput } from "./spout-controls";
import { browserVisualMedia, validMedia } from "./visual-media";
// The inspector edits the selection. The layout keeps the drag, undo and
// camera activation decisions, including the original click.
import { useRef, type ReactNode } from "react";
import { Icon } from "./icons";
import { scenes } from "./shader/scenes";
import {
  passes,
  opacityBands,
  defaultOpacityDepth,
  defaultWaveBackground,
  trackCardDefaults,
  blends,
  contents,
  styles,
  splits,
  washBands,
} from "./stage-layout";
import { layerName, type VisualScene } from "./visual-show";
import { CameraFields } from "./camera-controls";
import { pixels, toUV, type editZones } from "./visual-geometry";
const bandLabels = {
  off: "Off",
  bass: "Bass",
  mid: "Mids",
  high: "Highs",
  energy: "Full mix",
};

type Fields = {
  picked: VisualScene["zones"];
  size: VisualScene["size"];
  uv: boolean;
  setUV: (show: boolean) => void;
  patch: (change: Parameters<typeof editZones>[2], undo?: boolean) => void;
  effects: ReactNode;
  files: (kind: string) => string[];
  media: string[];
  selectContent: (content: string, click: Event) => void;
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
  onPick: (v: string, click: Event) => void;
}) {
  return (
    <label>
      {label}
      <select
        value={value}
        onChange={(e) => onPick(e.target.value, e.nativeEvent)}
      >
        {!options.includes(value) && (
          <option disabled value={value}>
            {value || "Mixed"}
          </option>
        )}
        {options.map((option) => (
          <option key={option} value={option}>
            {option === "spout"
              ? "Spout"
              : option === "last-track"
                ? "Last track ticker"
                : option === "starting-soon"
                  ? "Starting soon"
                  : option === "djs"
                    ? "DJs"
                    : option}
          </option>
        ))}
      </select>
    </label>
  );
}

function editors({ picked, patch }: Fields) {
  const same = (key: string, fallback: string | number = "") => {
    const first = String(picked[0][key] ?? fallback);
    for (let i = 1; i < picked.length; i++)
      if (String(picked[i][key] ?? fallback) !== first) return "";
    return first;
  };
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
  return {
    primary: picked[0],
    content: same("content"),
    same,
    option,
    number,
    patch,
  };
}

type Editors = ReturnType<typeof editors>;

function Position({
  picked,
  size,
  uv,
  setUV,
  editor,
}: { editor: Editors } & Pick<Fields, "picked" | "size" | "uv" | "setUV">) {
  const { primary, number, patch, same } = editor;
  const rect = pixels(primary, size);
  const coordinates = uv ? (primary.uv ?? toUV(rect, size)) : rect;
  return (
    <>
      <Field
        label="Group"
        value={same("group")}
        maxLength={32}
        onCommit={(v) => patch({ group: v.trim() || undefined })}
      />
      {picked.length === 1 && (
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
    </>
  );
}

function Source({
  editor,
  picked,
  effects,
  media,
  files,
  selectContent,
}: { editor: Editors } & Pick<
  Fields,
  "picked" | "effects" | "media" | "files" | "selectContent"
>) {
  const { primary, content, same, patch } = editor;
  if (picked.some((z) => z.content === "room-code")) return null;
  return (
    <>
      <Choice
        label="Content"
        value={content}
        options={contents.filter(
          (c) =>
            c !== "video" &&
            c !== "room-code" &&
            (c !== "spout" || !browserVisualMedia()) &&
            (c !== "mark" || content === "mark") &&
            (c !== "chrome" ||
              (!browserVisualMedia() && media.includes("chrome-logo.png"))) &&
            (c !== "window" ||
              (picked.length === 1 && primary.id === "laptop")),
        )}
        onPick={selectContent}
      />
      {(content === "image" || content === "clip") && (
        <Choice
          label="File"
          value={same("src")}
          options={files(content)}
          onPick={(src) => patch({ src })}
        />
      )}
      {content === "spout" && !browserVisualMedia() && <SpoutInput />}
      {content === "webcam" && (
        <CameraFields
          zone={primary}
          logos={files("image").filter((n) => !/\.jpe?g$/i.test(n))}
          patch={patch}
        />
      )}
      {picked.some((z) =>
        ["clip", "image", "webcam", "spout"].includes(z.content),
      ) && effects}
    </>
  );
}

/** The eye shows the current state. It never changes the selection or fader. */
export function LayerVisibility({
  layer,
  change,
}: {
  layer: VisualScene["zones"][number];
  change: (patch: { bypassed?: boolean }) => void;
}) {
  const hidden = layer.bypassed === true;
  const action = (hidden ? "Show" : "Hide") + " layer " + layerName(layer);
  return (
    <button
      type="button"
      className="layerEye"
      aria-label={action}
      data-hint={action + " in Preview"}
      data-hidden={hidden}
      onClick={() => change({ bypassed: hidden ? undefined : true })}
    >
      <Icon name={hidden ? "hide" : "unhide"} size={19} />
    </button>
  );
}

function PercentSlider({
  label,
  value,
  min = 0,
  max = 1,
  apply,
}: {
  label: string;
  value: number | "";
  min?: number;
  max?: number;
  apply: (amount: number, undo: boolean) => void;
}) {
  const dragging = useRef(false);
  const end = () => {
    dragging.current = false;
  };
  return (
    <label>
      {label} · {value === "" ? "Mixed" : Math.round(value * 100) + "%"}
      <input
        type="range"
        min={min}
        max={max}
        step="0.01"
        value={value}
        onChange={(e) => {
          apply(e.currentTarget.valueAsNumber, !dragging.current);
          dragging.current = e.currentTarget.matches(":active");
        }}
        onPointerUp={end}
        onPointerCancel={end}
        onBlur={end}
      />
    </label>
  );
}

/** Direct controls shared by the switcher and the layout inspector. */
export function LayerMixFields({
  layer,
  media,
  patch,
}: {
  layer: VisualScene["zones"][number];
  media: string[];
  patch: (
    change: Partial<VisualScene["zones"][number]>,
    undo?: boolean,
  ) => void;
}) {
  return (
    <>
      <Choice
        label="Blend"
        value={String(layer.blend ?? "normal")}
        options={blends}
        onPick={(blend) => patch({ blend })}
      />
      <PercentSlider
        label="Opacity"
        value={Number(layer.opacity ?? 1)}
        apply={(opacity, undo) => patch({ opacity }, undo)}
      />
      <Choice
        label="Mask"
        options={[
          "None",
          ...media.filter(
            (name) => validMedia(name) && /\.(webm|png|webp)$/.test(name),
          ),
        ]}
        value={String(layer.mask || "None")}
        onPick={(v) => patch({ mask: v === "None" ? undefined : v })}
      />
    </>
  );
}

function Compositing({ editor, media }: { editor: Editors; media: string[] }) {
  const { primary, patch, same } = editor;
  const stack = (primary.stack ?? []) as string[];
  return (
    <>
      <LayerMixFields layer={primary} media={media} patch={patch} />
      <label>
        Opacity follows
        <select
          value={same("opacityBand", "off")}
          onChange={(e) => patch({ opacityBand: e.currentTarget.value })}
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
          {Math.round(Number(same("opacityDepth", defaultOpacityDepth)) * 100)}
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
      {same("mask").endsWith(".webm") && (
        <>
          {(["maskFeather", "maskBias"] as const).map((key) => {
            const value = same(key, 0);
            return (
              <label key={key}>
                {key === "maskFeather" ? "Feather" : "Reveal"} ·{" "}
                {value === "" ? "Mixed" : Math.round(Number(value) * 100) + "%"}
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
              onChange={(e) => patch({ invertMask: e.currentTarget.checked })}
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
  );
}

const deckChoices = [
  "loudest",
  "loudest2",
  ...Array.from({ length: 16 }, (_, i) => String(i + 1)),
];

function DeckPicker({ same, patch }: Pick<Editors, "same" | "patch">) {
  return (
    <Choice
      label="Deck"
      value={same("deck", "loudest")}
      options={deckChoices}
      onPick={(v) => patch({ deck: Number(v) || v })}
    />
  );
}

function WaveOptions({ same, patch, option, number }: Editors) {
  const style = same("waveStyle", "standard");
  const names = same("trackNames", "false");
  const size = same("titleScale", trackCardDefaults.titleScale);
  const background = same(
    "waveBackground",
    style ? defaultWaveBackground(style) : "",
  );
  return (
    <>
      <label>
        Display
        <select
          value={style}
          onChange={(e) => patch({ waveStyle: e.target.value })}
        >
          {!style && (
            <option disabled value="">
              Mixed
            </option>
          )}
          <option value="standard">Standard</option>
          <option value="stream">Stream · one deck</option>
          <option value="mix">Stream · mix</option>
        </select>
      </label>
      <PercentSlider
        label="Background"
        value={background === "" ? "" : Number(background)}
        apply={(waveBackground, undo) => patch({ waveBackground }, undo)}
      />
      {style === "mix" && (
        <label>
          Alignment
          <select
            value={same("waveAlign", "center")}
            onChange={(e) => patch({ waveAlign: e.target.value })}
          >
            {!same("waveAlign", "center") && (
              <option disabled value="">
                Mixed
              </option>
            )}
            <option value="bottom">Bottom</option>
            <option value="center">Center</option>
            <option value="top">Top</option>
            <option value="fill">Fill</option>
          </select>
        </label>
      )}
      {(style === "stream" || style === "mix") && (
        <>
          <label>
            Track names
            <input
              type="checkbox"
              checked={names === "true"}
              onChange={(e) =>
                patch({
                  trackNames: e.currentTarget.checked,
                  titles: undefined,
                })
              }
            />
          </label>
          {names === "true" && (
            <PercentSlider
              label="Name size"
              value={size === "" ? "" : Number(size)}
              min={0.65}
              max={1.5}
              apply={(titleScale, undo) => patch({ titleScale }, undo)}
            />
          )}
        </>
      )}
      {style !== "mix" && <DeckPicker same={same} patch={patch} />}
      {number("Beats", "beats", 16)}
      {option("Scroll", "scroll", ["left", "down"], "left")}
    </>
  );
}

function CardOptions({
  same,
  patch,
  standard = false,
}: Pick<Editors, "same" | "patch"> & { standard?: boolean }) {
  const value = (key: "artSize" | "titleScale") => {
    const v = same(key, trackCardDefaults[key]);
    return v === "" ? "" : Number(v);
  };
  return (
    <>
      {!standard && (
        <PercentSlider
          label="Artwork width"
          value={value("artSize")}
          max={0.4}
          apply={(artSize, undo) => patch({ artSize }, undo)}
        />
      )}
      <PercentSlider
        label="Title size"
        value={value("titleScale")}
        min={0.65}
        max={1.5}
        apply={(titleScale, undo) => patch({ titleScale }, undo)}
      />
      <Choice
        label="Title lines"
        value={same("titleLines", trackCardDefaults.titleLines)}
        options={["1", "2", "3"]}
        onPick={(v) => patch({ titleLines: Number(v) })}
      />
      <button
        onClick={() =>
          patch(
            standard
              ? { titleScale: 1, titleLines: 2 }
              : { ...trackCardDefaults },
          )
        }
      >
        {standard ? "Reset title" : "Reset track card"}
      </button>
    </>
  );
}

function trackTitles(option: Editors["option"]) {
  return option(
    "Track titles",
    "titles",
    ["never", "audible", "always"],
    "audible",
  );
}

function MirrorOptions({ option, same, patch, number }: Editors) {
  const track = same("display") === "track";
  return (
    <>
      {option("Display", "display", ["standard", "track"], "standard")}
      {track && <CardOptions same={same} patch={patch} />}
      {(track || same("split") !== "vj") && trackTitles(option)}
      {track
        ? number("Beats", "beats", 16)
        : option("View", "split", splits, "dj|vj")}
    </>
  );
}

function DeckOptions({ content, option, same, patch, number }: Editors) {
  if (content === "ring" || content === "wash")
    return <DeckPicker same={same} patch={patch} />;
  if (content !== "deck") return null;
  const display = same("display");
  const playing = display === "playing";
  const track = display === "track";
  return (
    <>
      {!playing && <DeckPicker same={same} patch={patch} />}
      {option(
        "Display",
        "display",
        ["standard", "track", "playing"],
        "standard",
      )}
      {playing ? (
        <small>
          Playing decks show the current DJ, or the DJ who loaded the track.
          Private tracks stay hidden.
        </small>
      ) : (
        <CardOptions same={same} patch={patch} standard={!track} />
      )}
      {trackTitles(option)}
      {!playing && !track && number("Beats", "beats", 8)}
    </>
  );
}

function SceneOptions({ content, option, same, patch, number }: Editors) {
  return (
    <>
      {content === "shader" &&
        option("Scene", "scene", ["auto", ...Object.keys(scenes)], "auto")}
      {content === "wash" && option("Band", "band", washBands, "low")}
      {content === "spectrum" && number("Bars", "bands", 30)}
      {content === "show" && (
        <>
          {option("Style", "style", styles, "simple")}
          {number("Variant", "variant", 0)}
        </>
      )}
      {(content === "text" || content === "starting-soon") && (
        <Field
          label="Text"
          value={same(
            "text",
            content === "starting-soon" ? "Starting soon" : "",
          )}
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
  );
}

export function LayerFields(props: Fields) {
  const editor = editors(props);
  const { picked, uv, size, setUV, effects, media, files, selectContent } =
    props;
  return (
    <>
      <Position
        editor={editor}
        picked={picked}
        size={size}
        uv={uv}
        setUV={setUV}
      />
      <Source
        editor={editor}
        picked={picked}
        effects={effects}
        media={media}
        files={files}
        selectContent={selectContent}
      />
      {editor.content === "waveform" && <WaveOptions {...editor} />}
      {picked.length === 1 && <Compositing editor={editor} media={media} />}
      {editor.content === "mirror" ? (
        <MirrorOptions {...editor} />
      ) : (
        <DeckOptions {...editor} />
      )}
      <SceneOptions {...editor} />
    </>
  );
}
