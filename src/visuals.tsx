import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useMonitorRate, setMonitorRate } from "./stage-live-monitor";
import { VisualLayout } from "./visual-layout";
import { ObsConnect, StreamAlert, useVisualsStatus } from "./obs-connect";
import { BroadcastButton, StreamPanel } from "./streaming";
import { Destinations } from "./destinations";
import { VisualsWord } from "./visuals-status";
import { visualsName } from "./visuals-text";
import { ProgramMonitor } from "./visual-outputs";
import { validMedia } from "./visual-show";
import { CameraButton, CameraProblem } from "./camera-controls";
import { useVisuals, type VisualDesk } from "./visuals-control";
import { VisualSwitcher } from "./visuals-switcher";
import { VisualEffects } from "./visuals-effects";
import "./visuals.css";

function useWorkspace() {
  const desk = useVisuals();
  const previewRate = useMonitorRate();
  const [page, setPage] = useState<"switch" | "layout">("switch");
  const [obs, showObs] = useState(false);
  const [stream, showStream] = useState(false);
  const streaming = () => {
    showObs(false);
    showStream(true);
  };
  return {
    desk,
    previewRate,
    page,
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
  if (!desk.sharedWindow) return null;
  return (
    <button
      className="vjStopWindow"
      disabled={desk.pending}
      onClick={desk.stopSharing}
    >
      Stop sharing window
    </button>
  );
}

function Take({ desk }: { desk: VisualDesk }) {
  const {
    active,
    auto,
    edited,
    draft,
    newWindow,
    newWebcam,
    publish,
    stopAuto,
    warn,
  } = desk;
  if (!edited || auto) return null;
  return (
    <button
      type="button"
      className="vjTake"
      disabled={!active}
      onClick={(e) => {
        stopAuto();
        if (newWebcam(draft) && !e.nativeEvent.isTrusted)
          return warn("A webcam layer needs your own Take.");
        void publish(draft);
      }}
      data-hint="Send Preview to Program"
    >
      {newWindow(draft)
        ? "Take & share window"
        : newWebcam(draft)
          ? "Take & show webcam"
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
        data-hint="Show the next one now"
      >
        Next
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
    dock,
    moveDock,
    canUndo,
    undo,
    saved,
    save,
  } = desk;
  return (
    <div className="vjBar">
      <strong>Visuals</strong>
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
      <BroadcastButton open={streaming} />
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
      <select
        aria-label="Program beside stacked waveforms"
        value={dock}
        onChange={(e) => moveDock(e.target.value)}
      >
        <option value="off">Deck monitor off</option>
        <option value="left">Monitor left</option>
        <option value="right">Monitor right</option>
      </select>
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
      <StopSharing desk={desk} />
      {open && !obs && <StreamAlert />}
      <button disabled={!canUndo} onClick={undo}>
        Undo
      </button>
      <button disabled={!loaded || saved} onClick={() => void save()}>
        {saved ? "Saved" : "Save draft"}
      </button>
      <button data-agent="visuals.close" onClick={() => display(false)}>
        Back to decks
      </button>
    </div>
  );
}

function Warnings({ desk }: { desk: VisualDesk }) {
  const { measured, told, ready, error, mediaError, retryMedia, base, start } =
    desk;
  return (
    <>
      {(measured?.standIn || told.standIn) && (
        <div className="vjWarning" role="status">
          No graphics card. Live shaders show the standard show.
        </div>
      )}
      <CameraProblem />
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
  if (!loaded || !base) return null;
  return (
    <>
      <VisualSwitcher
        desk={desk}
        visible={page === "switch"}
        output={output}
        previewRate={previewRate}
        controls={<Controls desk={desk} />}
      />
      {page === "layout" && (
        <VisualLayout
          effects={<VisualEffects desk={desk} />}
          take={<Take desk={desk} />}
          layout={draft}
          base={base}
          onChange={(layout) => edit({ draft: layout })}
          selected={selected}
          onSelect={(ids) => edit({ selected: ids })}
          media={data.media.filter(validMedia)}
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
      <Panels workspace={workspace} output={output} />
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
      aria-label={visualsName(status)}
      data-hint={visualsName(status)}
      data-state={status?.state ?? "off"}
      onClick={() => {
        if (open) return display(false);
        if (status?.state === "not-showing") showObs(true);
        void start();
      }}
    >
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
  const { open, dock, moveDock } = desk;
  if (open || !host || dock === "off" || !output) return null;
  return createPortal(
    <div className={"deckProgram " + dock}>
      {output}
      <div>
        <button
          aria-label="Swap monitor side"
          onClick={() => moveDock(dock === "left" ? "right" : "left")}
        >
          &#8644;
        </button>
        <button aria-label="Hide monitor" onClick={() => moveDock("off")}>
          &times;
        </button>
      </div>
    </div>,
    host,
  );
}

export function Visuals({
  monitorHost,
}: {
  monitorHost?: HTMLDivElement | null;
}) {
  const workspace = useWorkspace();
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
      <DeckMonitor desk={desk} output={output} host={monitorHost} />
      <OpenVisuals workspace={workspace} />
      {!open && <BroadcastButton compact open={streaming} />}
      {stream &&
        createPortal(
          <StreamPanel venue={venue} close={() => showStream(false)} />,
          document.body,
        )}
      {!open && <CameraButton />}
      {!open && <StopSharing desk={desk} />}
      {loaded && !open && (
        <div className="vjQuick">
          <Controls desk={desk} />
        </div>
      )}
      {(open || loaded) &&
        createPortal(
          <WorkspacePanel workspace={workspace} output={output} />,
          document.body,
        )}
    </>
  );
}
