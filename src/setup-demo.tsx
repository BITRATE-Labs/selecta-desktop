import type { CSSProperties } from "react";
import { Icon } from "./icons";
import type { StartChoice } from "./start-choice";
import "./setup-demo.css";

// A silent illustration. The two lanes have different rhythms and a common
// downbeat at 3/4 of the display. Draw each band with a single SVG path.
function peaks(lane: number, core: boolean) {
  const bars = [];
  for (let i = 0; i < 128; i++) {
    const hit = Math.exp(-(i % (lane ? 8 : 16)) * 0.32);
    const grain = Math.abs(Math.sin(i * 73.4 + lane * 17));
    const level = i >= 96 ? 1 : 0.65 + 0.24 * Math.cos(i / 14 + lane);
    const h = Math.round(level * (3 + 12 * hit + (core ? 3 : 10) * grain));
    bars.push(`M${2 * i + 1} ${26 - h}v${2 * h}`);
  }
  return bars.join("");
}
const signals = [0, 1].map((lane) => [peaks(lane, false), peaks(lane, true)]);
const beats = Array.from({ length: 8 }, (_, i) => `M${i * 32} 0v52`).join("");
function Wave({ second = false }: { second?: boolean }) {
  const [edge, core] = signals[Number(second)];
  return (
    <svg viewBox="0 0 256 52" preserveAspectRatio="none" fill="none">
      <path d={beats} stroke="#354252" />
      <path
        d={edge}
        stroke={second ? "#ffce84" : "#8ae6ff"}
        strokeWidth="1.6"
      />
      <path
        d={core}
        stroke={second ? "#f18235" : "#3088f8"}
        strokeWidth="1.8"
      />
    </svg>
  );
}

function AlignedTracks() {
  return (
    <span className="setupTracks">
      <span className="setupLane">
        <Wave />
        <i className="setupMarker" />
      </span>
      <span className="setupLane">
        <Wave second />
        <i className="setupMarker" />
      </span>
    </span>
  );
}

function TransportPreview({ mode }: { mode: "snap" | "cue" | "controller" }) {
  const snap = mode === "snap";
  return (
    <span className="setupTransport">
      <span className={"setupKey " + mode}>
        {snap ? <Icon name="smartSnap" /> : "CUE"}
      </span>
      <span className={snap ? "setupKey play running" : "setupKey play"}>
        <Icon name="play" fill />
      </span>
    </span>
  );
}

export function DeckDemo({ snap }: { snap: boolean }) {
  return (
    <span className="setupDemo" aria-hidden="true">
      <TransportPreview mode={snap ? "snap" : "cue"} />
      {snap ? (
        <AlignedTracks />
      ) : (
        <span className="setupLane setupParked">
          <Wave />
          <i className="setupMarker" />
          <span className="setupCueFlag">CUE</span>
        </span>
      )}
    </span>
  );
}

export function CueDemo({ snap }: { snap: boolean }) {
  return (
    <span className="setupDemo" aria-hidden="true">
      <TransportPreview mode="controller" />
      {snap ? (
        <AlignedTracks />
      ) : (
        <span className="setupLane preview">
          <Wave second />
          <i className="setupMarker" />
          <svg
            className="setupReturn"
            viewBox="0 0 100 18"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d="M2 2H90a7 7 0 0 1 0 14H3l6-6" />
          </svg>
          <i className="setupNeedle" />
        </span>
      )}
    </span>
  );
}

export function SyncDemo() {
  return (
    <div className="setupSync">
      <div aria-hidden="true">
        <span>Master</span>
        <b>128 BPM</b>
        <span>Sync</span>
        <b>124 → 128 BPM</b>
      </div>
      <p>
        <strong>Play</strong> starts or pauses the track. <strong>Sync</strong>{" "}
        matches the master deck’s tempo and lines up the beats on Play.
      </p>
    </div>
  );
}

const positions = {
  beginning: 0,
  cue: 8,
  memory: 17,
  two: 25,
  one: 50,
  drop: 75,
};
export function LoadingDemo({
  mode,
  start,
  mute,
}: StartChoice & { mute: boolean }) {
  const live = mode === "auto";
  const status = live
    ? mute
      ? "Plays muted"
      : "Plays in sync"
    : "Waits for Play";
  return (
    <div className="setupDemo setupLoading">
      <div
        className="setupLane"
        aria-hidden="true"
        style={{ "--start": positions[start] + "%" } as CSSProperties}
      >
        <Wave />
        <span className="setupDrop">
          <b>Drop</b>
        </span>
        <i className="setupMarker" />
        {live && <i className="setupNeedle" key={start} />}
      </div>
      <strong role="status">
        <Icon
          name={live ? (mute ? "speakerOff" : "play") : "pause"}
          fill={!mute || !live}
        />
        {status}
      </strong>
    </div>
  );
}
