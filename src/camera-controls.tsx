import { ChooseColor } from "./choose-color";
import { readHex } from "./color-value";
// The webcam's controls. data-agent-secret keeps every one of them out of an
// agent's reach: only the DJ turns a camera on.
import { useEffect, useState } from "react";
import { words } from "./camera";
import { shapes } from "./stage-layout";
import {
  hasWebcam,
  type Program,
  type Venue,
  type VisualScene,
} from "./visual-show";
import { camera, useCamera } from "./webcam";
import { browserCapture } from "./visual-capture";
import "./camera-controls.css";

let begun = false;
/** Keeps the camera on no longer than a picture has a webcam layer. */
export function useCameraNeed(
  loaded: boolean,
  shows: Record<Venue, { draft: VisualScene; program?: Program }>,
) {
  const venues = [shows.simple, shows.orbit];
  const live = venues.some((v) => hasWebcam(v.program?.layout));
  const needed = live || venues.some((v) => hasWebcam(v.draft));
  useEffect(() => {
    if (begun || browserCapture()) return;
    begun = true;
    void camera.begin().catch(() => {
      /* No desk behind this window. The camera stays off. */
    });
  }, []);
  useEffect(() => {
    if (!loaded || browserCapture()) return;
    camera.live(live);
    camera.needed(needed);
  }, [loaded, live, needed]);
}

/** The sign that a camera is on, and the way to turn it off, everywhere. */
export function CameraButton() {
  const capture = browserCapture();
  if (capture) return <capture.Stop />;
  return <DesktopCameraButton />;
}
function DesktopCameraButton() {
  const { wanted, live } = useCamera();
  return wanted || live ? <Sign key={String(wanted)} /> : null;
}
function Sign() {
  const { status, wanted, live } = useCamera();
  const [since] = useState(() => performance.now());
  return (
    // No span round it: a narrow header hides those.
    <button
      type="button"
      data-agent-secret
      className={"cameraButton" + (wanted ? " on" : "")}
      data-hint={wanted ? words[status] : "Program has a webcam layer"}
      onClick={(e) => {
        if (wanted) void camera.turnOff();
        // It just appeared under the pointer: that click was for Visuals.
        else if (e.timeStamp - since > 1000) void camera.turnOn(e.nativeEvent);
      }}
    >
      {wanted
        ? (status === "on" || status === "covered"
            ? live
              ? "Camera live"
              : "Camera on"
            : "Camera waiting") + " · Turn off"
        : "Camera off · Go live"}
    </button>
  );
}

/** What stops the camera, where the DJ sees it from every page of Visuals. */
export function CameraProblem() {
  const { status, wanted } = useCamera();
  if (!wanted || status === "on" || status === "opening") return null;
  return (
    <div className="vjWarning" role="status" data-agent-secret>
      {words[status]}{" "}
      {status === "blocked" && (
        <button type="button" onClick={(e) => camera.settings(e.nativeEvent)}>
          Open camera settings
        </button>
      )}
    </div>
  );
}

const names = {
  full: "Full",
  rounded: "Rounded",
  round: "Round",
  logo: "Logo",
};
const slides = [
  ["zoom", "Zoom", 1, 4, 1],
  ["panX", "Left/right", -1, 1, 0],
  ["panY", "Up/down", -1, 1, 0],
  ["border", "Border", 0, 0.1, 0],
  ["glow", "Glow", 0, 1, 0],
  ["keyStrength", "Strength", 0, 1, 0.4],
] as const;

type Zone = VisualScene["zones"][number];
function CameraDevice() {
  const { status, wanted, live, camera: chosen, cameras, start } = useCamera();
  return (
    <div data-agent-secret>
      <label>
        Camera
        <select
          value={chosen}
          onChange={(e) =>
            void camera.pick(e.currentTarget.value, e.nativeEvent)
          }
        >
          <option value="">Default camera</option>
          {chosen && !cameras.some((c) => c.id === chosen) && (
            <option value={chosen}>Last used camera</option>
          )}
          {cameras.map((c, i) => (
            <option key={c.id} value={c.id}>
              {c.name || "Camera " + (i + 1)}
            </option>
          ))}
        </select>
      </label>
      <span role="status" className={status === "on" ? "good" : ""}>
        {status === "on" && live ? "Camera live" : words[status]}
      </span>
      <div className="vlRow">
        {/* Two buttons, so a key never presses the one that took its place. */}
        {wanted && status !== "blocked" ? (
          <button key="off" type="button" onClick={() => void camera.turnOff()}>
            Turn off
          </button>
        ) : (
          <button
            key="on"
            type="button"
            onClick={(e) => void camera.turnOn(e.nativeEvent)}
          >
            {wanted ? "Try again" : live ? "Go live" : "Turn on"}
          </button>
        )}
      </div>
      <label className="cameraCheck">
        <input
          type="checkbox"
          checked={start}
          onChange={(e) =>
            void camera.startsItself(e.currentTarget.checked, e.nativeEvent)
          }
        />
        Turn on when Selecta starts, if Program shows it
      </label>
    </div>
  );
}
export function CameraFields({
  zone,
  logos,
  patch,
}: {
  zone: Zone;
  logos: string[];
  patch: (change: Partial<Zone>) => void;
}) {
  const [note, setNote] = useState("");
  const shape = String(zone.shape ?? "full");
  const color = String(zone.borderColor ?? "selecta");
  const custom = color.startsWith("#");
  const backdrop = String(zone.key ?? "");
  const slider = ([key, label, min, max, normal]: (typeof slides)[number]) => {
    const value = Number(zone[key] ?? normal);
    return (
      <label key={key}>
        <span>
          {label}
          <output>
            {key === "zoom"
              ? value.toFixed(1) + "×"
              : Math.round((value / max) * 100) + "%"}
          </output>
        </span>
        <input
          type="range"
          min={min}
          max={max}
          step={0.01 * max}
          value={value}
          data-hint="Double-click to reset"
          onChange={(e) => patch({ [key]: e.currentTarget.valueAsNumber })}
          onDoubleClick={() => patch({ [key]: normal })}
        />
      </label>
    );
  };
  return (
    <div className="cameraFields">
      {!browserCapture() && <CameraDevice />}
      <div className="vlRow" role="group" aria-label="Shape">
        {shapes.map((s) => (
          <button
            type="button"
            key={s}
            aria-pressed={shape === s}
            onClick={() => {
              if (s === "logo" && !logos.length)
                return setNote("Import a PNG or WebP logo first.");
              setNote("");
              patch({
                shape: s,
                src: s === "logo" ? (zone.src ?? logos[0]) : undefined,
              });
            }}
          >
            {names[s]}
          </button>
        ))}
      </div>
      {note && <small role="alert">{note}</small>}
      {shape === "logo" && (
        <label>
          Logo
          <select
            value={String(zone.src ?? "")}
            onChange={(e) => patch({ src: e.currentTarget.value })}
          >
            {logos.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
      )}
      <div className="vlPair">{slides.slice(0, 3).map(slider)}</div>
      <label className="cameraCheck">
        <input
          type="checkbox"
          checked={zone.mirror === true}
          onChange={(e) => patch({ mirror: e.currentTarget.checked })}
        />
        Mirror the camera
      </label>
      <div className="vlPair">{slides.slice(3, 5).map(slider)}</div>
      {!!(zone.border || zone.glow) && (
        <div className="vlPair">
          <label>
            Color
            <select
              value={custom ? "custom" : color}
              onChange={(e) => {
                const pick = e.currentTarget.value;
                patch({ borderColor: pick === "custom" ? "#ffffff" : pick });
              }}
            >
              <option value="selecta">Selecta</option>
              <option value="deck">Playing deck</option>
              <option value="custom">Custom</option>
            </select>
          </label>
          {custom && (
            <label>
              Custom color
              <ChooseColor
                label="Border"
                expanded
                color={readHex(color) ?? "#ffffff"}
                change={(borderColor) => patch({ borderColor })}
              />
            </label>
          )}
        </div>
      )}
      <label className="cameraCheck">
        <input
          type="checkbox"
          checked={!!backdrop}
          onChange={(e) =>
            patch({ key: e.currentTarget.checked ? "#00b140" : undefined })
          }
        />
        Green screen
      </label>
      {backdrop && (
        <div className="vlPair">
          <label>
            Backdrop color
            <ChooseColor
              label="Backdrop"
              expanded
              color={readHex(backdrop) ?? "#00b140"}
              change={(key) => patch({ key })}
            />
          </label>
          {slider(slides[5])}
        </div>
      )}
    </div>
  );
}
