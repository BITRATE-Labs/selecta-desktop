import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { complain, send } from "./api";
import {
  useBroadcastActive,
  useBroadcastName,
  useBroadcastState,
} from "./broadcast";
import { Icon } from "./icons";
import {
  linkName,
  ObsConnect,
  useObsLink,
  useVisualOutput,
} from "./obs-connect";
import { selectPerformance, streamPolicy, type Policy } from "./perform-live";
import {
  nextStep,
  setupSteps,
  type Facts,
  type Step,
  type StepId,
} from "./performance-steps";
import {
  askToGoLive,
  closePerformanceSetup,
  pendingStreamName,
  performanceSetup,
  watchPendingStream,
} from "./performance-stream";
import { browserStage } from "./stage-live-adapter";
import { streamName } from "./stream-services";
import { StreamControls } from "./streaming";
import { LayoutPicture } from "./visual-tiles";
import type { Inventory, Program } from "./visual-show";
import type { VisualDesk } from "./visuals-control";
import { Pop } from "./widgets";
import "./performance-setup.css";

const names = {
  visuals: "Visuals",
  stream: "Stream",
  outputs: "OBS and Spout",
} satisfies Record<StepId, string>;
const actions = {
  visuals: ["Choose visuals", "Change"],
  stream: ["Set up stream", "Open"],
  outputs: ["Connect", "Open"],
} satisfies Record<StepId, [string, string]>;

/** The scene on Program, read without starting anything. */
function useScene({ venue }: VisualDesk) {
  const [scene, set] = useState<Program | null>();
  useEffect(() => {
    let here = true;
    void send<Inventory | null>("visuals", { action: "list" }).then(
      (list) => {
        if (!here) return;
        const { simple, orbit } = list?.shows ?? {};
        set(
          (venue === "orbit" ? (orbit ?? simple) : (simple ?? orbit)) ?? null,
        );
      },
      () => here && set(null),
    );
    return () => {
      here = false;
    };
  }, [venue]);
  return scene;
}

function useStreamPolicy() {
  const [policy, set] = useState<Policy | null | undefined>(
    browserStage ? null : undefined,
  );
  useEffect(() => {
    if (browserStage) return;
    let here = true;
    void streamPolicy().then(
      (next) => here && set(next),
      (error) => {
        if (here) set(null);
        complain(error);
      },
    );
    return () => {
      here = false;
    };
  }, []);
  return [policy, set] as const;
}

function useFacts(scene?: Program | null, policy?: Policy | null): Facts {
  const queued = useSyncExternalStore(watchPendingStream, pendingStreamName);
  const live = useBroadcastName();
  const state = useBroadcastState();
  const link = useObsLink();
  const output = useVisualOutput();
  return {
    scene: scene?.layout.name,
    stream:
      live ?? queued ?? (policy?.profile && streamName(policy.profile)) ?? "",
    live: state === "live",
    obs: link && link.state !== "missing" ? linkName[link.state] : "",
    inObs: !!link?.added.length,
    spout: !!output?.always.length,
    browser: !!browserStage,
  };
}

const modes = { ask: "Ask", always: "Automatic", off: "Off" } as const;
function GoLiveMode({
  policy,
  change,
}: {
  policy: Policy;
  change: (next: Policy) => void;
}) {
  const [busy, work] = useState(false);
  async function choose(mode: Policy["mode"], click: Event) {
    if (busy || !click.isTrusted || !policy.profile) return;
    work(true);
    try {
      change(await selectPerformance(policy.profile.id, mode, policy.revision));
    } catch (error) {
      complain(error);
    } finally {
      work(false);
    }
  }
  return (
    <div className="performMode" role="group" aria-label="Go live">
      <span>Go live</span>
      {(Object.keys(modes) as Policy["mode"][]).map((mode) => (
        <button
          key={mode}
          type="button"
          data-id={"perform-live-" + mode}
          aria-pressed={policy.mode === mode}
          disabled={busy}
          onClick={(e) => void choose(mode, e.nativeEvent)}
        >
          {modes[mode]}
        </button>
      ))}
    </div>
  );
}

/** The same picture on its way: on Program, in a player, in OBS. */
function Art({ id, picture }: { id: StepId; picture: ReactNode }) {
  return (
    <span className="performArt" data-art={id} aria-hidden="true">
      {id === "outputs" && (
        <span className="performSources">
          <i />
          <i />
          <i />
        </span>
      )}
      {picture}
      {id === "stream" && (
        <span className="performPlayer">
          <Icon name="play" size={12} fill />
          <i />
        </span>
      )}
    </span>
  );
}

function Card({
  step: { id, value, done },
  next,
  picture,
  open,
  children,
}: {
  step: Step;
  next: boolean;
  picture: ReactNode;
  open: () => void;
  children?: ReactNode;
}) {
  return (
    <li className="performCard" data-done={done} data-next={next}>
      <button type="button" data-id={"perform-" + id} onClick={open}>
        <Art id={id} picture={picture} />
        <strong>{names[id]}</strong>
        <span className="performState">
          {done && <Icon name="check" size={16} />}
          {value}
        </span>
        <b>
          {actions[id][done ? 1 : 0]}
          <Icon name="arrow" size={16} />
        </b>
      </button>
      {children}
    </li>
  );
}

function Cards({
  desk,
  open,
}: {
  desk: VisualDesk;
  open: (id: StepId) => void;
}) {
  const scene = useScene(desk);
  const [policy, change] = useStreamPolicy();
  const facts = useFacts(scene, policy);
  const live = useBroadcastActive();
  const known = scene !== undefined && policy !== undefined;
  const steps = setupSteps(facts);
  const next = known ? nextStep(steps) : undefined;
  const ready = !live && facts.stream && policy?.mode !== "off";
  const picture = (
    <LayoutPicture layout={scene?.layout ?? desk.draft} base={desk.base} />
  );
  return (
    <Pop
      title="Performance setup"
      dismissal="explicit"
      close={closePerformanceSetup}
    >
      <div className="performSetup" data-known={known} data-ready={!!ready}>
        <ol>
          {steps.map((step) => (
            <Card
              key={step.id}
              step={step}
              next={step.id === next}
              picture={picture}
              open={() => open(step.id)}
            >
              {step.id === "stream" && policy?.profile && !live && (
                <GoLiveMode policy={policy} change={change} />
              )}
            </Card>
          ))}
        </ol>
        <div className="performActions">
          <button
            type="button"
            className={next || ready ? "" : "primary"}
            data-id="perform-close"
            onClick={closePerformanceSetup}
          >
            {next ? "Later" : "Done"}
          </button>
          {ready && (
            <button
              type="button"
              className="primary"
              data-id="perform-go-live"
              onClick={() => void askToGoLive().catch(complain)}
            >
              Go live…
            </button>
          )}
        </div>
      </div>
    </Pop>
  );
}

/** Each card opens the panel that is there for it, and closing leads back. */
function Setup({ desk }: { desk: VisualDesk }) {
  const [tool, open] = useState<StepId>();
  const back = () => open(undefined);
  if (tool === "visuals" && desk.open) return null;
  if (tool === "stream")
    return <StreamControls venue={desk.venue} close={back} />;
  if (tool === "outputs")
    return (
      <Pop title={names.outputs} close={back}>
        <ObsConnect venue={desk.venue} />
      </Pop>
    );
  return (
    <Cards
      desk={desk}
      open={(id) => {
        open(id);
        if (id === "visuals") void desk.start();
      }}
    />
  );
}

export function PerformanceSetup({ desk }: { desk: VisualDesk }) {
  const shown = useSyncExternalStore(watchPendingStream, performanceSetup);
  return shown && createPortal(<Setup desk={desk} />, document.body);
}
