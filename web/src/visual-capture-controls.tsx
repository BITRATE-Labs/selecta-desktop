import { useState, useSyncExternalStore } from "react";
import {
  captureKinds,
  hasCapture,
  installVisualCapture,
  type CaptureKind,
} from "../../src/visual-capture";
import type { VisualScene } from "../../src/visual-show";
import { capture } from "./visual-capture";

const names = { webcam: "Camera", window: "Window" };

function CaptureStop() {
  useSyncExternalStore(capture.watch, capture.revision);
  return (
    <>
      {captureKinds.map((kind) => {
        const status = capture.status(kind);
        if (status === "off" || status === "error") return null;
        const phase = status === "opening" ? "waiting" : status;
        return (
          <button
            type="button"
            key={kind}
            className="cameraButton on"
            data-agent-secret
            onClick={() => capture.stop(kind)}
          >
            {names[kind]} {phase} · Stop
          </button>
        );
      })}
    </>
  );
}

function SourceButton({ kind }: { kind: CaptureKind }) {
  const state = capture.status(kind);
  const [notice, setNotice] = useState("");
  if (state === "opening")
    return (
      <span role="status">
        Waiting for {names[kind].toLowerCase()} permission…
      </span>
    );
  const selected = state === "preview" || state === "live";
  if (selected && kind === "webcam") return null;
  const action = selected
    ? "Change window"
    : kind === "window"
      ? "Choose window"
      : "Start camera";
  return (
    <>
      <button
        key={action}
        type="button"
        data-agent-secret
        onClick={(e) => {
          if (!e.nativeEvent.isTrusted) return;
          setNotice("");
          void capture.start(kind, e.nativeEvent).catch(() => {
            setNotice("Click again to preview this source.");
          });
        }}
      >
        {action}
      </button>
      {state === "error" && <span role="alert">{capture.error(kind)}</span>}
      {notice && <span role="alert">{notice}</span>}
    </>
  );
}

function CapturePanel({ draft }: { draft: VisualScene }) {
  useSyncExternalStore(capture.watch, capture.revision);
  const kinds = captureKinds.filter((kind) => hasCapture(draft, kind));
  if (!kinds.length) return null;
  const sharing = kinds.every((kind) => capture.status(kind) === "live");
  return (
    <div className="vjWarning" data-agent-secret>
      {kinds.map((kind) => (
        <SourceButton kind={kind} key={kind} />
      ))}
      {sharing ? (
        <span>Video only. Stop sharing at the top of Visuals.</span>
      ) : (
        <span>
          {kinds.includes("window")
            ? "Choose a single app window. Check Preview for private information before Take."
            : "Check the camera in Preview before Take. No microphone audio."}
        </span>
      )}
    </div>
  );
}

export function installCaptureControls() {
  const uninstall = installVisualCapture({
    Panel: CapturePanel,
    Stop: CaptureStop,
    watch: capture.watch,
    revision: capture.revision,
    preview: capture.preview,
    ready: capture.ready,
    live: capture.live,
    authorize: capture.authorize,
  });
  window.addEventListener("pagehide", capture.suspend);
  return () => {
    window.removeEventListener("pagehide", capture.suspend);
    capture.close();
    uninstall();
  };
}
