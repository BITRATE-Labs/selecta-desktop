import { useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Snapshot } from "./api";
import { publicListenerRoom } from "./stream-layout";
import { useStageDjs } from "./use-stage-djs";
import { useMonitorRate, setMonitorRate } from "./stage-live-monitor";
import { VisualLayout } from "./visual-layout";
import { ObsConnect, StreamAlert, useVisualsStatus } from "./obs-connect";
import { BroadcastButton, StreamControls } from "./streaming";
import { PerformancePrompt } from "./perform-live";
import { PerformanceSetup } from "./performance-setup";
import { browserStage } from "./stage-live-adapter";
import { Destinations } from "./destinations";
import { Icon } from "./icons";
import { VisualsWord } from "./visuals-status";
import { visualsName } from "./visuals-text";
import { MonitorPicker, showsProgram, WaveMonitor } from "./desk-monitor";
import { ProgramMonitor } from "./visual-outputs";
import { validMedia } from "./visual-show";
import { StopSpout } from "./spout-controls";
import { CameraButton, CameraProblem } from "./camera-controls";
import { browserCapture } from "./visual-capture";
import { sceneLayers } from "./visual-scenes";
import { useVisuals, type VisualDesk } from "./visuals-control";
import { VisualSwitcher } from "./visuals-switcher";
import { LightingPanel, useLighting } from "./lighting-panel";
import { VisualEffects } from "./visuals-effects";
import { VisualRecovery } from "./visual-recovery";
import "./visuals.css";

function useWorkspace(s: Snapshot) {
  const desk = useVisuals(publicListenerRoom(s));
  useStageDjs(s, !!desk.base);
  const previewRate = useMonitorRate();
  const lighting = useLighting(desk);
  const [page, setPage] = useState<"switch" | "layout" | "dmx">("switch");
  const [obs, showObs] = useState(false);
  const [stream, showStream] = useState(false);
  const streaming = () => {
    showObs(false);
    showStream(true);
  };
  return {
    desk,
    previewRate,
    lighting,
    page: page === "dmx" && desk.venue !== "orbit" ? ("switch" as const) : page,
    setPage,
    obs,
    showObs,
    stream,
    showStream,
    streaming,
  };
}

type Workspace = ReturnType<typeof useWorkspace>;

function StopSharing({ desk }: { desk: VisualDesk }) {
  if (browserCapture() || !desk.sharedWindow) return null;
  return (
    <button
      className="vjStopWindow"
      disabled={desk.pending}
      onClick={desk.stopSharing}
      aria-label="Stop sharing window"
      data-hint="Stop sharing window"
    >
      <Icon name="stopSharing" />
      <span>Stop sharing window</span>
    </button>
  );
}

function BrowserTake({
  desk,
  capture,
}: {
  desk: VisualDesk;
  capture: NonNullable<ReturnType<typeof browserCapture>>;
}) {
  const { active, draft, publish, stopAuto, warn } = desk;
  if (!desk.open) return null;
  const { present } = sceneLayers(draft);
  const window = present.has("window");
  const camera = present.has("webcam");
  return (
    <button
      key="capture"
      type="button"
      className="vjTake"
      data-agent-secret
      disabled={!active}
      onClick={(e) => {
        stopAuto();
        try {
          const grant = capture.authorize(e.nativeEvent, desk.venue, draft);
          void publish(draft, undefined, desk.venue, grant);
        } catch (error) {
          warn(
            error instanceof Error
              ? error.message
              : "Review Preview before Take.",
          );
        }
      }}
    >
      {window && camera
        ? "Take camera and window"
        : window
          ? "Take and share window"
          : "Take and show camera"}
    </button>
  );
}

function Take({ desk }: { desk: VisualDesk }) {
  const { active, auto, edited, draft, listener, publish, stopAuto, warn } =
    desk;
  if (!edited || (auto && !listener.pending)) return null;
  const capture = browserCapture();
  const { present } = sceneLayers(draft);
  if (capture && (present.has("webcam") || present.has("window")))
    return <BrowserTake desk={desk} capture={capture} />;
  const spout = desk.newSpout(draft);
  const webcam = desk.newWebcam(draft);
  return (
    <button
      type="button"
      className="vjTake"
      data-agent-secret={listener.pending || spout || undefined}
      disabled={!active}
      onClick={(e) => {
        stopAuto();
        if (listener.pending && !e.nativeEvent.isTrusted)
          return warn("Choose Take to update the room code.");
        if (spout && !e.nativeEvent.isTrusted)
          return warn("Choose Take to show the Spout input.");
        if (webcam && !e.nativeEvent.isTrusted)
          return warn("A webcam layer needs your own Take.");
        void publish(draft);
      }}
      data-hint="Send Preview to Program"
    >
      {desk.newWindow(draft)
        ? "Take & share window"
        : webcam
          ? "Take & show webcam"
          : spout
            ? "Take & show Spout"
            : "Take"}
    </button>
  );
}

function Controls({ desk }: { desk: VisualDesk }) {
  const { base, pending, selectedFile: file, next } = desk;
  const { rack } = desk.library;
  return (
    <>
      <button
        type="button"
        disabled={!base || pending || (!!file && rack.length < 2)}
        data-agent="visuals.next"
        onClick={() => next()}
        data-hint={
          file
            ? "Switch Program to the next clip now"
            : "Switch Program to the next visual now"
        }
      >
        {file ? "Next clip" : "Next visual"}
      </button>
      <Take desk={desk} />
    </>
  );
}

function Toolbar({ workspace }: { workspace: Workspace }) {
  const { desk, previewRate, page, setPage, obs, showObs, streaming } =
    workspace;
  const {
    open,
    display,
    loaded,
    venue,
    pending,
    stopAuto,
    pickVenue,
    canUndo,
    undo,
    saved,
    save,
  } = desk;
  return (
    <div className="vjBar">
      <button
        className="vjReturn"
        data-agent="visuals.close"
        onClick={() => display(false)}
      >
        <Icon name="back" /> Back to decks
      </button>
      <Destinations value={venue} disabled={pending} pick={pickVenue} />
      {(["switch", "layout"] as const).map((p, i) => (
        <button
          key={p}
          data-agent={"visuals." + p}
          aria-pressed={page === p}
          onClick={() => {
            if (p === "layout") stopAuto();
            setPage(p);
          }}
        >
          {["Switcher", "Layout"][i]}
        </button>
      ))}
      {venue === "orbit" && (
        <button
          data-agent-secret
          aria-label="Orbit DMX"
          aria-pressed={page === "dmx"}
          onClick={() => setPage("dmx")}
        >
          {workspace.lighting.on ? "DMX · On" : "DMX"}
        </button>
      )}
      <BroadcastButton open={streaming} />
      {!browserStage && (
        <div className="vjObsMenu">
          <button
            data-agent="visuals.obs"
            aria-expanded={obs}
            aria-pressed={obs}
            onClick={() => showObs(!obs)}
          >
            OBS
          </button>
          {obs && (
            <div className="vjObs">
              <ObsConnect venue={venue} />
            </div>
          )}
        </div>
      )}
      <MonitorPicker inVisuals />
      <select
        aria-label="Preview frame rate"
        value={previewRate}
        onChange={(e) => setMonitorRate(e.target.value)}
      >
        <option value={30}>Preview 30 fps</option>
        <option value={60}>Preview 60 fps</option>
      </select>
      <span className="vjStatus" />
      <CameraButton />
      <StopSpout />
      <StopSharing desk={desk} />
      {open && !obs && <StreamAlert />}
      <button disabled={!canUndo} onClick={undo}>
        Undo
      </button>
      <button disabled={!loaded || saved} onClick={() => void save()}>
        {saved ? "Saved" : "Save draft"}
      </button>
    </div>
  );
}

function Warnings({ desk }: { desk: VisualDesk }) {
  const capture = browserCapture();
  const { measured, told, ready, error, mediaError, retryMedia, base, start } =
    desk;
  return (
    <>
      {(measured?.standIn || told.standIn) && (
        <div className="vjWarning" role="status">
          No graphics card. Live shaders show the standard show.
        </div>
      )}
      {capture ? <capture.Panel draft={desk.draft} /> : <CameraProblem />}
      {told.error && (
        <div className="vjWarning" role="alert">
          {told.error}
        </div>
      )}
      {measured?.keyMissing && ready && (
        <div className="vjWarning" role="status">
          No graphics card. The green screen stays visible.
        </div>
      )}
      {(error || mediaError) && (
        <div className="vjWarning" role="alert">
          {error || mediaError} <button onClick={retryMedia}>Retry</button>
        </div>
      )}
      {!base && <button onClick={() => void start()}>Start Stage</button>}
    </>
  );
}

function Panels({
  workspace,
  output,
}: {
  workspace: Workspace;
  output: ReactNode;
}) {
  const { desk, previewRate, page } = workspace;
  const { base, loaded, draft, edit, selected } = desk;
  const { data } = desk.library;
  const media = useMemo(
    () => (page === "layout" ? data.media.filter(validMedia) : []),
    [page, data.media],
  );
  if (!loaded || !base) return null;
  return (
    <>
      <VisualSwitcher
        desk={desk}
        visible={page !== "layout"}
        lighting={
          page === "dmx" ? <LightingPanel {...workspace.lighting} /> : undefined
        }
        output={output}
        previewRate={previewRate}
        controls={<Controls desk={desk} />}
      />
      {page === "layout" && (
        <VisualLayout
          desk={desk}
          effects={<VisualEffects desk={desk} />}
          take={<Take desk={desk} />}
          layout={draft}
          base={base}
          onChange={(layout) => edit({ draft: layout })}
          selected={selected}
          onSelect={(ids) => edit({ selected: ids })}
          media={media}
        />
      )}
    </>
  );
}

function WorkspacePanel({
  workspace,
  output,
}: {
  workspace: Workspace;
  output: ReactNode;
}) {
  const { desk, obs, showObs } = workspace;
  const { open, display } = desk;
  return (
    <section
      className={"vjDesk" + (open ? "" : " vjHidden")}
      aria-label="Visuals workspace"
      aria-hidden={!open}
      inert={!open}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          if ((e.target as HTMLElement).closest("dialog")) return;
          if (obs) showObs(false);
          else display(false);
        }
        if (
          (e.target as HTMLElement).matches("input,select,textarea,button") &&
          (e.key === " " ||
            e.key === "Enter" ||
            (e.target as HTMLElement).matches("input,select,textarea"))
        )
          e.stopPropagation();
      }}
    >
      <Toolbar workspace={workspace} />
      <Warnings desk={desk} />
      <VisualRecovery page={workspace.page}>
        <Panels workspace={workspace} output={output} />
      </VisualRecovery>
    </section>
  );
}

function OpenVisuals({ workspace }: { workspace: Workspace }) {
  const { desk, showObs } = workspace;
  const { open, display, start } = desk;
  const status = useVisualsStatus();
  return (
    <button
      className="bare"
      data-id="visuals"
      data-agent="visuals.open"
      aria-label={open ? "Back to decks" : visualsName(status)}
      aria-description={open ? visualsName(status) : undefined}
      aria-expanded={open}
      data-hint={open ? "Back to decks" : visualsName(status)}
      data-state={status?.state ?? "off"}
      onClick={() => {
        if (open) return display(false);
        if (status?.state === "not-showing") showObs(true);
        void start();
      }}
    >
      {open ? (
        <Icon name="back" size={18} />
      ) : (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
        >
          <rect x="2" y="4" width="20" height="14" rx="2" />
          <path d="M8 21h8M4 13l3-3 3 3 4-6 3 5 3-2" />
        </svg>
      )}
      <span>Visuals</span>
      <VisualsWord status={status} />
    </button>
  );
}

function DeckMonitor({
  desk,
  output,
  host,
}: {
  desk: VisualDesk;
  output: ReactNode;
  host?: HTMLDivElement | null;
}) {
  const { open, dock, start } = desk;
  if (open || !host || !showsProgram(dock)) return null;
  return createPortal(
    <WaveMonitor>
      {output || (
        <button className="startMonitor" onClick={() => void start()}>
          Open Visuals
        </button>
      )}
    </WaveMonitor>,
    host,
  );
}

export function Visuals({
  monitorHost,
  s,
}: {
  monitorHost?: HTMLDivElement | null;
  s: Snapshot;
}) {
  const workspace = useWorkspace(s);
  const { desk, previewRate, streaming, stream, showStream } = workspace;
  const { open, loaded, base, program, venue, tell } = desk;
  const output = base && (program || !loaded) && (
    <ProgramMonitor
      base={base}
      venue={venue}
      fps={previewRate}
      layout={program?.layout}
      tell={tell}
    />
  );
  return (
    <>
      <PerformancePrompt />
      <PerformanceSetup desk={desk} />
      <DeckMonitor desk={desk} output={output} host={monitorHost} />
      <OpenVisuals workspace={workspace} />
      {!open && workspace.lighting.on && (
        <button
          className="vjStopWindow"
          onClick={workspace.lighting.session.stop}
        >
          Stop DMX
        </button>
      )}
      {!open && <BroadcastButton compact open={streaming} />}
      {stream &&
        createPortal(
          <StreamControls venue={venue} close={() => showStream(false)} />,
          document.body,
        )}
      {!open && (
        <>
          <CameraButton />
          <StopSpout />
          <StopSharing desk={desk} />
          {loaded && (
            <div className="vjQuick">
              <Controls desk={desk} />
            </div>
          )}
        </>
      )}
      {(open || loaded) &&
        createPortal(
          <WorkspacePanel workspace={workspace} output={output} />,
          document.body,
        )}
    </>
  );
}
