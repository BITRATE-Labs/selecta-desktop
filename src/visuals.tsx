import { registerVisualActions } from "./agent-app";
import { useState, useRef, useEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import { send } from "./api";
import {
  StageMonitor,
  useMonitorRate,
  setMonitorRate,
} from "./stage-live-monitor";
import { VisualLayout } from "./visual-layout";
import type { PreviewStats } from "./stage-resolution";
import { ObsConnect, StreamAlert, useVisualsStatus } from "./obs-connect";
import { VisualsNote, VisualsWord } from "./visuals-status";
import { pagesOpen, visualsName } from "./visuals-text";
import { rotation, scenes } from "./shader/scenes";
import { suits, TRAVELS } from "./shader/director";
import { defaultIntensity, parseLayout, visualEffects } from "./stage-layout";
import simple from "./stage-simple.json";
import orbit from "./stage-orbit.json";
import {
  agentScene,
  assign,
  withShader,
  applyEffects,
  footage,
  reactive,
  cueOf,
  shaderId,
  type EffectChange,
  autoCue,
  stillOnCue,
  chooseClip,
  loadVenue,
  sceneTargets,
  transitionMs,
  validMedia,
  type MusicCue,
  type Inventory,
  type Draft,
  type Program,
  type VisualScene,
  type Venue,
  type Tag,
} from "./visual-show";
import "./visuals.css";

type DeskShow = Draft & { program?: Program };
type Stage = { url?: string; clients?: number };
const builtIn = { simple, orbit } as unknown as Record<Venue, VisualScene>;
const label = { simple: "Full frame", orbit: "Orbit UVs" };
/** The director first, then every scene, as they are named in a cue. */
const shaders = ["+auto", ...Object.keys(scenes).map((id) => "+" + id)];
const nameOf = (cue: string) =>
  cue === "+auto" ? "Director" : (scenes[cue.slice(1)]?.name ?? cue);
/** Auto picks a scene by the part of the track it suits best. */
const shaderTags = Object.fromEntries(
  Object.keys(scenes).map((id) => ["+" + id, suits[id]?.[0] ?? "steady"]),
) as Record<string, Tag>;
// One small page draws every tile, in a row that matches the buttons on it.
const tiles: VisualScene = {
  name: "shader-tiles",
  size: [3840, Math.floor((3840 / shaders.length) * 0.5625)],
  background: "#090b0f",
  zones: shaders.map((cue, i) => ({
    id: cue.slice(1),
    rect: [
      Math.floor((3840 / shaders.length) * i) + 4,
      0,
      Math.floor(3840 / shaders.length) - 8,
      Math.floor((3840 / shaders.length) * 0.5625),
    ],
    inset: 0,
    content: "shader",
    scene: cue.slice(1),
  })),
};
const blank: Inventory = { media: [], layouts: {}, shows: {} };
const effectHints = {
  off: "Show the original footage and turn off flashes.",
  pulse: "Push in with the kick and drift with the mids.",
  prism: "Separate color channels on bright hits.",
  impact: "Pull in through a build and send a zoom echo out on the drop.",
};
function FootageEffects({
  draft,
  selected,
  change,
}: {
  draft: VisualScene;
  selected: string[];
  change: (values: EffectChange, undo?: boolean) => void;
}) {
  const dragging = useRef(false);
  const clips = footage(draft, selected),
    targets = reactive(draft, selected);
  const [first] = targets;
  if (!first)
    return (
      <small className="vjStatus">
        Select a clip, image or live shader to change its strength.
      </small>
    );
  const strength = (z: (typeof targets)[number]) =>
    Number(z.intensity ?? (z.content === "shader" ? 1 : defaultIntensity));
  const enabled = targets.some(
    (z) => z.content === "shader" || (z.effects ?? "off") !== "off",
  );
  const intensity = strength(first);
  const mixed = targets.some((z) => strength(z) !== intensity);
  const flashes = clips.every((z) => z.flashes === true);
  const someFlashes = clips.some((z) => z.flashes === true);
  return (
    <div className="vjEffects" role="group" aria-label="Audio-reactive effects">
      {clips.length > 0 && <span>Effects · {clips.length}</span>}
      {(clips.length ? visualEffects : []).map((effects) => (
        <button
          key={effects}
          data-hint={effectHints[effects]}
          aria-pressed={clips.every((z) => (z.effects ?? "off") === effects)}
          onClick={() => change({ effects })}
        >
          {effects[0].toUpperCase() + effects.slice(1)}
        </button>
      ))}
      <label>
        Intensity
        <input
          data-hint="How hard it hits. For live shaders, 100% is everything and lower is calmer."
          type="range"
          min={0}
          max={100}
          disabled={!enabled}
          value={Math.round(intensity * 100)}
          onChange={(e) => {
            change(
              { intensity: e.currentTarget.valueAsNumber / 100 },
              !dragging.current,
            );
            dragging.current = e.currentTarget.matches(":active");
          }}
          onPointerUp={() => {
            dragging.current = false;
          }}
          onPointerCancel={() => {
            dragging.current = false;
          }}
          onBlur={() => {
            dragging.current = false;
          }}
        />
        <span>{mixed ? "Mixed" : Math.round(intensity * 100) + "%"}</span>
      </label>
      {clips.length > 0 && (
        <button
          disabled={!enabled}
          aria-pressed={flashes ? true : someFlashes ? "mixed" : false}
          data-hint="Add brief highlights on strong downbeats or drops. May cause discomfort for photosensitive viewers."
          onClick={() => change({ flashes: !someFlashes })}
        >
          Beat highlights · {flashes ? "On" : someFlashes ? "Mixed" : "Off"}
        </button>
      )}
    </div>
  );
}
function privateDraft(s: DeskShow): Draft {
  const { draft, selected, banks, tags, bank } = s;
  return { draft, selected, banks, tags, bank };
}
function Thumb({ file, base }: { file: string; base: string }) {
  const src =
    base +
    (file.endsWith(".webm") ? "media/" : "image/") +
    encodeURIComponent(file);
  const [failed, fail] = useState(false);
  if (failed) return <em>Unavailable</em>;
  return file.endsWith(".webm") ? (
    <video
      muted
      preload="metadata"
      src={src + "#t=0.1"}
      onError={() => fail(true)}
    />
  ) : (
    <img loading="lazy" src={src} alt="" onError={() => fail(true)} />
  );
}

export function Visuals({
  monitorHost,
}: {
  monitorHost?: HTMLDivElement | null;
}) {
  const [dock, setDock] = useState(
    () => localStorage.getItem("selecta-program-dock") || "off",
  );
  function moveDock(side: string) {
    setDock(side);
    localStorage.setItem("selecta-program-dock", side);
  }
  const previewRate = useMonitorRate();
  const status = useVisualsStatus();
  const [open, display] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [stage, setStage] = useState<Stage>({});
  const [data, setData] = useState<Inventory>(blank);
  const [venue, changeVenue] = useState<Venue>(() =>
    localStorage.getItem("selecta-monitor-venue") === "orbit"
      ? "orbit"
      : "simple",
  );
  const [shows, setShows] = useState(() => ({
    simple: loadVenue("simple", blank, builtIn.simple),
    orbit: loadVenue("orbit", blank, builtIn.orbit),
  }));
  const [page, setPage] = useState<"switch" | "layout" | "obs">("switch");
  const [auto, setAuto] = useState(false);
  const [mode, setMode] = useState<"fade" | "cut">("fade");
  const [pending, setPending] = useState(false);
  const [measured, setMeasured] = useState<PreviewStats>();
  const [ready, setReady] = useState<string>();
  const [retry, retryPreview] = useState(0);
  const edits = useRef(0);
  const agentEdit = useRef<number | undefined>(undefined);
  const [error, warn] = useState("");
  const [mediaError, badMedia] = useState("");
  const [saved, setSaved] = useState(true);
  const [history, remember] = useState<VisualScene[]>([]);
  const [view, browse] = useState<"bank" | "all" | "shaders">("bank");
  const all = view === "all";
  const [relink, setRelink] = useState("");
  const music = useRef<MusicCue | undefined>(undefined);
  const queued = useRef<
    { layout: VisualScene; clock: MusicCue; at: number } | undefined
  >(undefined);
  const starting = useRef(false);
  const saving = useRef(false);
  const state = shows[venue],
    { draft, program, selected, banks, bank, tags } = state;
  const current = banks[bank];
  const playing = draft.zones.find((z) => selected.includes(z.id) && cueOf(z));
  const cued = playing && cueOf(playing);
  const file = cued && !shaderId(cued) ? cued : undefined;
  // What Next and Auto choose from. The director already changes by itself.
  const rack = view === "shaders" ? shaders.slice(1) : current.clips,
    turns = view === "shaders" ? rotation.map((id) => "+" + id) : rack;
  const cues = { ...shaderTags, ...tags };
  const base = stage.url ?? "";
  const laptop = draft.zones.find((z) => z.id === "laptop");
  const sharesWindow = (scene?: VisualScene) =>
    scene?.zones.some((z) => z.id === "laptop" && z.content === "window");
  const needsWindowTake = sharesWindow(draft) && !sharesWindow(program?.layout);
  const active = ready === JSON.stringify(draft) && !!base && !pending;
  const stopAuto = () => {
    setAuto(false);
    queued.current = undefined;
  };
  useEffect(() =>
    registerVisualActions(async (input, agentRequest) => {
      const revision = edits.current;
      const list = await send<Inventory>("visuals", { action: "list" });
      const initial = loaded
        ? shows
        : {
            simple: loadVenue("simple", list, builtIn.simple),
            orbit: loadVenue("orbit", list, builtIn.orbit),
          };
      if (!input) {
        const link = await send<Stage>("stage");
        return {
          enabled: !!link.url,
          clients: link.clients ?? 0,
          media: list.media,
          layouts: Object.entries(list.layouts).map(([name, layout]) => ({
            name,
            size: layout?.size,
          })),
          outputs: (["simple", "orbit"] as const).map((key) => ({
            venue: key,
            preview: initial[key].draft.name,
            program: list.shows[key]?.layout.name,
            revision: list.shows[key]?.revision ?? 0,
          })),
          saved,
          auto,
          monitor: dock,
        };
      }
      const {
        action,
        venue: target,
        name,
        layout,
        fadeMs,
      } = agentScene(input, list);
      if (
        pending ||
        saving.current ||
        starting.current ||
        revision !== edits.current
      )
        throw Error("Visuals are being edited");
      if (!saved && agentEdit.current !== revision)
        throw Error("Save the current draft before replacing it");
      if (
        input.revision !== undefined &&
        input.revision !== (list.shows[target]?.revision ?? 0)
      )
        throw Error("Program changed. Read visuals again");
      stopAuto();
      setPending(true);
      try {
        const link = await send<Stage>("stage", { enable: true, agentRequest });
        if (revision !== edits.current) throw Error("Draft changed");
        const next =
          action === "take"
            ? await send<Program>("visuals", {
                action: "take",
                venue: target,
                layout,
                fadeMs,
                agentRequest,
                expectedRevision: list.shows[target]?.revision ?? 0,
              })
            : initial[target].program;
        setStage(link);
        setData(list);
        setLoaded(true);
        if (revision === edits.current) {
          setShows({
            ...initial,
            [target]: {
              ...initial[target],
              draft: layout,
              selected: sceneTargets(layout),
              program: next,
            },
          });
          setSaved(
            JSON.stringify(list.library?.[target]?.draft) ===
              JSON.stringify(layout),
          );
          agentEdit.current = ++edits.current;
          remember([]);
          setReady(undefined);
          changeVenue(target);
        } else if (action === "take") {
          setShows((prev) => ({
            ...prev,
            [target]: { ...prev[target], program: next },
          }));
        }
        return {
          venue: target,
          action,
          name,
          program: next?.layout.name,
          revision: next?.revision ?? 0,
        };
      } finally {
        setPending(false);
      }
    }),
  );
  const start = useCallback(async () => {
    if (starting.current) return;
    starting.current = true;
    display(true);
    warn("");
    try {
      const link = await send<Stage>("stage", { enable: true });
      setStage(link);
      if (!loaded) {
        const list = await send<Inventory>("visuals", { action: "list" });
        setData(list);
        setShows({
          simple: loadVenue("simple", list, builtIn.simple),
          orbit: loadVenue("orbit", list, builtIn.orbit),
        });
        setLoaded(true);
        // Nothing imported yet, so show what is there to play with.
        if (!list.media.length) browse("shaders");
      }
    } catch (e) {
      warn(String(e));
    } finally {
      starting.current = false;
    }
  }, [loaded]);
  useEffect(() => {
    const show = () => void start();
    window.addEventListener("open-visuals", show);
    return () => window.removeEventListener("open-visuals", show);
  }, [start]);
  useEffect(() => {
    if (!loaded && dock === "off") return;
    let live = true;
    const read = () =>
      void send<Stage>("stage")
        .then((s) => {
          if (!live) return;
          setStage((old) =>
            old.url === s.url && old.clients === s.clients ? old : s,
          );
          if (!s.url) {
            setAuto(false);
            queued.current = undefined;
            setReady(undefined);
          }
        })
        .catch((e) => {
          if (live) warn(String(e));
        });
    read();
    const timer = setInterval(read, 2500);
    window.addEventListener("stage-change", read);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("stage-change", read);
    };
  }, [loaded, dock]);
  function patch(update: Partial<Draft>, undo = true) {
    if (update.draft && undo) remember((h) => [...h.slice(-29), draft]);
    setShows((s) => ({ ...s, [venue]: { ...s[venue], ...update } }));
    edits.current++;
    setSaved(false);
  }
  function edit(update: Partial<Draft>) {
    stopAuto();
    patch(update);
  }
  async function save() {
    if (saving.current) return;
    saving.current = true;
    const revision = edits.current;
    try {
      parseLayout(draft);
      await send("visuals", {
        action: "save",
        library: {
          simple: privateDraft(shows.simple),
          orbit: privateDraft(shows.orbit),
        },
      });
      if (revision === edits.current) setSaved(true);
      warn("");
    } catch (e) {
      warn(String(e));
    } finally {
      saving.current = false;
    }
  }
  function selectScene(layout: VisualScene) {
    try {
      parseLayout(layout);
      edit({ draft: layout, selected: sceneTargets(layout) });
      warn("");
    } catch (e) {
      warn(String(e));
    }
  }
  async function take(layout: VisualScene) {
    if (pending || !base || layout !== draft) return;
    setPending(true);
    warn("");
    try {
      parseLayout(layout);
      const snapshot = await send<Program>("visuals", {
        action: "take",
        venue,
        layout,
        fadeMs: transitionMs(
          mode,
          music.current?.playing ? music.current.bpm : 0,
        ),
      });
      setShows((s) => ({ ...s, [venue]: { ...s[venue], program: snapshot } }));
    } catch (e) {
      stopAuto();
      warn(String(e));
    } finally {
      setPending(false);
    }
  }
  function preview(name: string, automatic = false) {
    if (!selected.length) {
      warn("Select a surface first.");
      return;
    }
    if (!automatic) stopAuto();
    const next = assign(draft, selected, name);
    queued.current =
      automatic && music.current
        ? { layout: next, clock: music.current, at: performance.now() }
        : undefined;
    patch({ draft: next });
    warn("");
  }
  function next(tag?: Tag) {
    const name = chooseClip(turns, cued, cues, tag);
    if (name) preview(name, !!tag);
  }
  function onMusic(m: MusicCue) {
    const tag = autoCue(music.current, m);
    music.current = m;
    const pendingCue = queued.current;
    if (pendingCue) {
      if (!stillOnCue(pendingCue.clock, m, performance.now() - pendingCue.at))
        queued.current = undefined;
      else if (
        pendingCue.layout === draft &&
        auto &&
        active &&
        !needsWindowTake
      ) {
        queued.current = undefined;
        void take(draft);
      }
      return;
    }
    if (tag && auto && active && !needsWindowTake) next(tag);
  }
  function onReady(ok: boolean, message?: string) {
    setReady(ok ? JSON.stringify(draft) : undefined);
    badMedia(message ?? "");
    if (message) {
      stopAuto();
      return;
    }
  }
  function setClips(clips: string[]) {
    edit({ banks: banks.map((b, i) => (i === bank ? { ...b, clips } : b)) });
  }
  function changeLogo(change: Record<string, unknown>) {
    send<Inventory["logo"]>("visuals", { action: "logo", ...change }).then(
      (logo) => setData((d) => ({ ...d, logo })),
      (e) => warn(String(e)),
    );
  }
  async function addMedia() {
    stopAuto();
    warn("");
    try {
      const files = await send<string[]>("visuals", { action: "import" });
      if (!files.length) return;
      setData((d) => ({ ...d, media: [...new Set([...d.media, ...files])] }));
      setClips([...new Set([...current.clips, ...files])]);
      browse("bank");
    } catch (e) {
      warn(String(e));
    }
  }
  function replace(old: string, value: string) {
    if (!old || !validMedia(value)) return;
    const layout = assign(
      draft,
      draft.zones.filter((z) => z.src === old).map((z) => z.id),
      value,
    );
    edit({
      draft: layout,
      banks: banks.map((b) => ({
        ...b,
        clips: [...new Set(b.clips.map((c) => (c === old ? value : c)))],
      })),
    });
    setRelink("");
  }
  const effects = (
    <FootageEffects
      draft={draft}
      selected={selected}
      change={(values, undo) => {
        stopAuto();
        patch({ draft: applyEffects(draft, selected, values) }, undo);
      }}
    />
  );
  const groups = new Map<string, string[]>();
  groups.set("Visuals", sceneTargets(draft));
  for (const z of draft.zones) {
    if (z.id === "dmx") continue;
    const group =
      typeof z.group === "string" && z.group
        ? z.group
        : z.id.startsWith("tv-") && z.id !== "tv-front"
          ? "Pillars"
          : z.id.startsWith("deck-")
            ? "Decks"
            : z.id.startsWith("ring-")
              ? "Ring"
              : z.id === "tv-front"
                ? "Front"
                : z.id === "laptop"
                  ? "Laptop"
                  : "";
    if (group) groups.set(group, [...(groups.get(group) ?? []), z.id]);
  }
  const shared = shows.orbit.program;
  const stopSharing = shared && sharesWindow(shared.layout) && (
    <button
      className="vjStopWindow"
      disabled={pending}
      onClick={async () => {
        stopAuto();
        setPending(true);
        try {
          const layout = {
            ...shared.layout,
            zones: shared.layout.zones.map((z) =>
              z.id === "laptop"
                ? { ...z, content: "mirror", split: "dj", display: "standard" }
                : z,
            ),
          };
          const snapshot = await send<Program>("visuals", {
            action: "take",
            venue: "orbit",
            layout,
            fadeMs: 0,
          });
          setShows((s) => ({ ...s, orbit: { ...s.orbit, program: snapshot } }));
        } catch (e) {
          display(true);
          warn(String(e));
        } finally {
          setPending(false);
        }
      }}
    >
      Stop sharing window
    </button>
  );
  const controls = (
    <>
      <button
        type="button"
        disabled={!selected.length || !chooseClip(turns, cued, cues)}
        data-agent="visuals.next"
        onClick={() => next()}
        data-hint="Preview the next clip or shader"
      >
        Next
      </button>
      <button
        type="button"
        className="vjTake"
        disabled={!active}
        onClick={() => {
          stopAuto();
          void take(draft);
        }}
        data-hint="Send Preview to Program"
      >
        {needsWindowTake ? "Take & share window" : "Take"}
      </button>
      <button
        type="button"
        disabled={
          !auto &&
          (needsWindowTake || !active || rack.length < 2 || !selected.length)
        }
        aria-pressed={auto}
        data-hint="Take the next clip or shader every sixteen bars, by what the music does. Needs two or more clips and a playing master with a beat grid."
        onClick={() => (auto ? stopAuto() : setAuto(true))}
      >
        Auto
      </button>
    </>
  );
  const output = base && (program || !loaded) && (
    <iframe
      className="stageMonitor"
      aria-label="Program output"
      src={base + "?live=" + venue + "&monitor=1&fps=" + previewRate}
      tabIndex={-1}
      style={{
        width: "100%",
        height: "100%",
        border: 0,
        pointerEvents: "none",
      }}
    />
  );
  return (
    <>
      {!open &&
        monitorHost &&
        dock !== "off" &&
        output &&
        createPortal(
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
          monitorHost,
        )}
      <button
        className="bare"
        data-id="visuals"
        data-agent="visuals.open"
        aria-label={visualsName(status)}
        data-hint={visualsName(status)}
        data-state={status?.state ?? "off"}
        onClick={() => {
          if (open) return display(false);
          if (status?.state === "not-showing") setPage("obs");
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
      {!open && stopSharing}
      {loaded && !open && <div className="vjQuick">{controls}</div>}
      {(open || loaded) &&
        createPortal(
          <section
            className={"vjDesk" + (open ? "" : " vjHidden")}
            aria-label="Visuals workspace"
            aria-hidden={!open}
            inert={!open}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                display(false);
              }
              if (
                (e.target as HTMLElement).matches(
                  "input,select,textarea,button",
                ) &&
                (e.key === " " ||
                  e.key === "Enter" ||
                  (e.target as HTMLElement).matches("input,select,textarea"))
              )
                e.stopPropagation();
            }}
          >
            <div className="vjBar">
              <strong>Visuals</strong>
              {stopSharing}
              <select
                aria-label="Layout template"
                disabled={pending}
                value={venue}
                onChange={(e) => {
                  if (venue === e.target.value) return;
                  stopAuto();
                  music.current = undefined;
                  remember([]);
                  setReady(undefined);
                  setRelink("");
                  localStorage.setItem("selecta-monitor-venue", e.target.value);
                  changeVenue(e.target.value as Venue);
                }}
              >
                <option value="simple">Full frame</option>
                <option value="orbit">Orbit UVs</option>
              </select>
              {(["switch", "layout", "obs"] as const).map((p, i) => (
                <button
                  key={p}
                  data-agent={"visuals." + p}
                  aria-pressed={page === p}
                  onClick={() => {
                    if (p === "layout") stopAuto();
                    setPage(p);
                  }}
                >
                  {["Switcher", "Layout", "OBS"][i]}
                </button>
              ))}
              <select
                aria-label="Program beside stacked waveforms"
                value={dock}
                onChange={(e) => moveDock(e.target.value)}
                data-hint="Show Program beside stacked waveforms. Uses extra video decoding while visible."
              >
                <option value="off">Deck monitor off</option>
                <option value="left">Monitor left</option>
                <option value="right">Monitor right</option>
              </select>
              <select
                aria-label="Preview frame rate"
                value={previewRate}
                onChange={(e) => setMonitorRate(e.target.value)}
                data-hint="Affects the preview and deck monitor only. 60 fps uses more GPU."
              >
                <option value={30}>Preview 30 fps</option>
                <option value={60}>Preview 60 fps</option>
              </select>
              <span className="vjStatus">
                {base ? "Stage · " + pagesOpen(stage.clients) : "Stage off"}
              </span>
              {open && page !== "obs" && <StreamAlert />}
              <button
                disabled={!history.length}
                onClick={() => {
                  stopAuto();
                  patch({ draft: history.at(-1)! }, false);
                  remember((h) => h.slice(0, -1));
                }}
              >
                Undo
              </button>
              <button disabled={!loaded || saved} onClick={() => void save()}>
                {saved ? "Saved" : "Save draft"}
              </button>
              <button data-agent="visuals.close" onClick={() => display(false)}>
                Back to decks
              </button>
            </div>
            <div className="vjBar vjLimit">
              <button
                aria-pressed={data.limitFlashing !== false}
                aria-describedby="limit-flashing"
                disabled={!loaded}
                onClick={() => {
                  const on = data.limitFlashing === false;
                  send("visuals", { action: "limit", on }).then(
                    () => setData((d) => ({ ...d, limitFlashing: on })),
                    (e) => warn(String(e)),
                  );
                }}
              >
                Limit flashing · {data.limitFlashing !== false ? "On" : "Off"}
              </button>
              <span id="limit-flashing" className="vjStatus">
                {data.limitFlashing !== false
                  ? "At most three flashes a second and no strobing red."
                  : "Full strobes go out. Turn on for streams and mixed crowds."}
              </span>
            </div>
            {TRAVELS && loaded && (
              <div className="vjBar vjLimit" role="group" aria-label="Logo">
                <span>Logo in live shaders</span>
                {(["selecta", "yours", "both"] as const).map((use, i) => (
                  <button
                    key={use}
                    aria-pressed={(data.logo?.use ?? "selecta") === use}
                    data-hint={
                      [
                        "Scenes and transitions wear the Selecta mark.",
                        "Scenes and transitions wear your logo, in its own colours.",
                        "The two take turns, sixteen bars each.",
                      ][i]
                    }
                    onClick={() =>
                      changeLogo(
                        use === "selecta" || data.logo?.src
                          ? { use }
                          : { pick: true, use },
                      )
                    }
                  >
                    {["Selecta", "Yours", "Both"][i]}
                  </button>
                ))}
                {data.logo?.src && base && (
                  <img
                    className="vjLogo"
                    alt="Your logo"
                    src={base + "image/" + encodeURIComponent(data.logo.src)}
                  />
                )}
                <button onClick={() => changeLogo({ pick: true })}>
                  {data.logo?.src ? "Change logo" : "Choose your logo"}
                </button>
                {data.logo?.src && (
                  <button onClick={() => changeLogo({ remove: true })}>
                    Remove
                  </button>
                )}
                <span className="vjStatus" role="status">
                  {data.logo?.src &&
                  data.logo.use !== "selecta" &&
                  measured?.logoFault
                    ? measured.logoFault
                    : "PNG, WebP or SVG. A transparent background works best."}
                </span>
              </div>
            )}
            {measured?.standIn && ready && (
              <div className="vjWarning" role="status">
                The graphics card is not available. Live shaders show the
                standard show until it is.
              </div>
            )}
            {(error || mediaError) && (
              <div className="vjWarning" role="alert">
                {error || mediaError}{" "}
                <button
                  onClick={() => {
                    warn("");
                    badMedia("");
                    retryPreview((n) => n + 1);
                    void start();
                  }}
                >
                  Retry
                </button>
              </div>
            )}
            {!base && <button onClick={() => void start()}>Start Stage</button>}
            {loaded && base && (
              <>
                <div
                  className={
                    "vjSwitch" + (page !== "switch" ? " vjHidden" : "")
                  }
                  inert={page !== "switch"}
                >
                  <div className="vjScreens">
                    <div className="vjScreen">
                      <div>
                        <strong>
                          Preview{" "}
                          {measured != null && ready && (
                            <small
                              style={{
                                color:
                                  measured.rate < previewRate * 0.9 ||
                                  measured.gap > 100
                                    ? "var(--amber)"
                                    : "var(--muted)",
                              }}
                              data-hint={`Preview only. Longest gap between clip frames in the last 2 seconds: ${measured.gap} ms. Preview resolution: ${Math.round(measured.scale * 100)}%.`}
                            >
                              {measured.rate} fps
                              {measured.gap > 100 &&
                                ` · ${measured.gap} ms hold`}
                              {measured.scale < 1 &&
                                ` · ${Math.round(measured.scale * 100)}%`}
                            </small>
                          )}
                        </strong>
                        <span>
                          {ready === JSON.stringify(draft)
                            ? "Ready"
                            : mediaError
                              ? "Unavailable"
                              : "Loading"}
                        </span>
                      </div>
                      <div className="vjFrame">
                        <StageMonitor
                          key={venue + retry}
                          base={base}
                          layout={draft}
                          onRate={setMeasured}
                          onReady={onReady}
                          onMusic={onMusic}
                        />
                      </div>
                    </div>
                    <div className="vjScreen">
                      <div>
                        <strong>Program</strong>
                        <span>
                          {program
                            ? label[venue] + " · " + program.revision
                            : "Waiting for Take"}
                        </span>
                      </div>
                      <div className="vjFrame">
                        {open && page === "switch" && output}
                      </div>
                    </div>
                  </div>
                  <div className="vjBar">
                    {Array.from(groups).map(([name, ids]) => (
                      <button
                        key={name}
                        disabled={!ids.length}
                        aria-pressed={
                          ids.length === selected.length &&
                          ids.every((id) => selected.includes(id))
                        }
                        onClick={() => edit({ selected: ids })}
                      >
                        {name}
                      </button>
                    ))}
                    <span className="vjStatus">{selected.length} selected</span>
                    <select
                      aria-label="Transition"
                      value={mode}
                      onChange={(e) =>
                        setMode(e.target.value === "cut" ? "cut" : "fade")
                      }
                    >
                      <option value="cut">Cut</option>
                      <option value="fade">Fade · 1 beat</option>
                    </select>
                    {controls}
                  </div>
                  <div className="vjBar">{effects}</div>

                  <div className="vjBar">
                    <select
                      aria-label="Clip bank"
                      value={
                        view === "shaders" ? -2 : view === "all" ? -1 : bank
                      }
                      onChange={(e) => {
                        const n = Number(e.target.value);
                        browse(n === -2 ? "shaders" : n < 0 ? "all" : "bank");
                        stopAuto();
                        if (n >= 0) edit({ bank: n });
                      }}
                    >
                      <option value={-2}>Live shaders</option>
                      <option value={-1}>All media</option>
                      {banks.map((b, i) => (
                        <option value={i} key={i}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                    <button
                      onClick={() => {
                        edit({
                          bank: banks.length,
                          banks: [
                            ...banks,
                            { name: "Bank " + (banks.length + 1), clips: [] },
                          ],
                        });
                        browse("bank");
                      }}
                    >
                      + Bank
                    </button>
                    <button onClick={() => void addMedia()}>
                      Import media
                    </button>
                    {all && <span>Add to {current.name}</span>}
                    {file && (
                      <>
                        <select
                          aria-label="Clip cue"
                          value={tags[file] ?? "steady"}
                          onChange={(e) =>
                            edit({
                              tags: { ...tags, [file]: e.target.value as Tag },
                            })
                          }
                        >
                          <option value="steady">Steady</option>
                          <option value="build">Build</option>
                          <option value="drop">Drop</option>
                          <option value="breakdown">Breakdown</option>
                        </select>
                        <button onClick={() => setRelink(file)}>Relink</button>
                      </>
                    )}
                    {relink && (
                      <select
                        aria-label="Replace media"
                        value=""
                        onChange={(e) => replace(relink, e.target.value)}
                      >
                        <option value="">Replace {relink} with…</option>
                        {data.media.filter(validMedia).map((n) => (
                          <option key={n}>{n}</option>
                        ))}
                      </select>
                    )}
                    <span className="vjStatus" />
                    {venue === "orbit" && laptop && (
                      <select
                        aria-label="Laptop display"
                        data-hint="Shows the entire Selecta window, including the library and settings. Capture can slow the interface. Take to share."
                        value={
                          laptop.content === "window"
                            ? "window"
                            : laptop.content === "mirror"
                              ? laptop.display === "track"
                                ? "track"
                                : String(laptop.split ?? "dj|vj")
                              : "custom"
                        }
                        onChange={(e) => {
                          const mode = e.target.value;
                          edit({
                            draft: {
                              ...draft,
                              zones: draft.zones.map((z) =>
                                z.id !== "laptop"
                                  ? z
                                  : {
                                      ...z,
                                      content:
                                        mode === "window" ? "window" : "mirror",
                                      display:
                                        mode === "track" ? "track" : "standard",
                                      split:
                                        mode === "window" || mode === "track"
                                          ? "dj"
                                          : mode,
                                    },
                              ),
                            },
                          });
                        }}
                      >
                        <option disabled value="custom">
                          Laptop media
                        </option>
                        <option value="dj">DJ view</option>
                        <option value="vj">VJ view</option>
                        <option value="dj|vj">DJ + VJ</option>
                        <option value="track">Track list</option>
                        <option value="window">Selecta window</option>
                      </select>
                    )}
                    {venue === "orbit" && (
                      <button
                        data-hint="Preview titles, artwork and the loading DJ on the laptop and decks after each track is heard. Undo to restore."
                        onClick={() =>
                          edit({
                            draft: {
                              ...draft,
                              zones: draft.zones.map((z) =>
                                z.id === "laptop" || /^deck-[1-4]$/.test(z.id)
                                  ? {
                                      ...z,
                                      content:
                                        z.id === "laptop" ? "mirror" : "deck",
                                      display: "track",
                                      titles:
                                        z.titles === "never"
                                          ? "never"
                                          : "audible",
                                    }
                                  : z,
                              ),
                            },
                          })
                        }
                      >
                        Track cards
                      </button>
                    )}
                    <select
                      aria-label="Load layout"
                      value=""
                      onChange={(e) => {
                        const name = e.target.value;
                        if (name)
                          selectScene(
                            name === "default"
                              ? builtIn[venue]
                              : name.startsWith("+")
                                ? withShader(builtIn[venue], name.slice(1))
                                : data.layouts[name],
                          );
                      }}
                    >
                      <option value="">Load layout…</option>
                      <option value="default">{label[venue]} original</option>
                      <optgroup label="Live shaders">
                        {shaders.map((cue) => (
                          <option key={cue} value={cue}>
                            {nameOf(cue)}
                          </option>
                        ))}
                      </optgroup>
                      {Object.entries(data.layouts)
                        .filter(
                          ([, l]) =>
                            l?.size?.[0] === builtIn[venue].size[0] &&
                            l?.size?.[1] === builtIn[venue].size[1],
                        )
                        .map(([name]) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                    </select>
                  </div>
                  {view === "shaders" && (
                    <div
                      className="vjShaders"
                      style={{ aspectRatio: tiles.size.join("/") }}
                    >
                      {open && page === "switch" && (
                        <StageMonitor base={base} layout={tiles} />
                      )}
                      <div>
                        {shaders.map((cue) => (
                          <button
                            key={cue}
                            aria-pressed={cue === cued}
                            disabled={!selected.length}
                            data-hint={
                              cue === "+auto"
                                ? "Picks the scenes itself: a change on the phrase, the biggest looks for the drops."
                                : "Preview " + nameOf(cue)
                            }
                            onClick={() => preview(cue)}
                          >
                            <span>{nameOf(cue)}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {view !== "shaders" && (
                    <div className="vjBank">
                      {(all
                        ? data.media.filter(validMedia)
                        : current.clips
                      ).map((name) => (
                        <div key={name} className="vjTile">
                          <button
                            aria-pressed={name === file}
                            onClick={() => preview(name)}
                            disabled={!selected.length}
                            data-hint={name}
                          >
                            <Thumb file={name} base={base} />
                            <span>{name}</span>
                          </button>
                          <button
                            aria-label={
                              current.clips.includes(name)
                                ? "Remove from " + current.name
                                : "Add to " + current.name
                            }
                            data-hint={
                              current.clips.includes(name)
                                ? "Remove from " + current.name
                                : "Add to " + current.name
                            }
                            onClick={() =>
                              setClips(
                                current.clips.includes(name)
                                  ? current.clips.filter((n) => n !== name)
                                  : [...current.clips, name],
                              )
                            }
                          >
                            {current.clips.includes(name) ? "−" : "+"}
                          </button>
                        </div>
                      ))}
                      {!(all ? data.media : current.clips).length && (
                        <button
                          className="vjEmpty"
                          onClick={() =>
                            data.media.length ? browse("all") : void addMedia()
                          }
                        >
                          {data.media.length
                            ? "Choose from All media"
                            : "Import WebM, PNG or WebP"}
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {page === "layout" && (
                  <VisualLayout
                    effects={effects}
                    layout={draft}
                    base={base}
                    onChange={(layout) => edit({ draft: layout })}
                    selected={selected}
                    onSelect={(ids) => edit({ selected: ids })}
                    media={data.media.filter(validMedia)}
                  />
                )}
              </>
            )}
            {page === "obs" && (
              <div className="vjObs">
                <VisualsNote openSwitcher={() => setPage("switch")} />
                <ObsConnect venue={venue} />
              </div>
            )}
          </section>,
          document.body,
        )}
    </>
  );
}
