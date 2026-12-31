import { localStorage } from "./window-storage.ts";
import { useSetting } from "./settings-store";
import { showsProgram } from "./desk-monitor";
import { registerVisualActions } from "./agent-app";
import { combo } from "./keyboard-bindings";
import { onProfileStorageFlush } from "./profile-storage";
import {
  useState,
  useRef,
  useEffect,
  useMemo,
  useCallback,
  useSyncExternalStore,
} from "react";
import { send } from "./api";
import type { PreviewStats } from "./stage-resolution";
import { builtIn, destinationName as label } from "./destinations";
import type { Told } from "./visual-outputs";
import { usual } from "./shader/director";
import { enabled } from "./shader/scenes";
import { parseLayout } from "./stage-layout";
import { streamLayout } from "./stream-layout";
import { sceneControls, sceneLayers } from "./visual-scenes";
import { useSoloCredit, useVisualRoom } from "./visual-room";
import {
  mutateLayouts,
  noLayouts,
  readLayouts,
  recallLayout,
  type LayoutEdit,
  type SavedLayouts,
  type SavedLayout,
} from "./visual-layout-store";
import {
  agentScene,
  assign,
  cueOf,
  shaderId,
  surfacesOf,
  autoCue,
  stillOnCue,
  chooseClip,
  introducesCapture,
  layersOf,
  loadVenue,
  sceneTargets,
  transitionMs,
  type TakeMode,
  validMedia,
  type MusicCue,
  type Inventory,
  type Draft,
  type Program,
  type VisualScene,
  type Venue,
  type Tag,
} from "./visual-show";
import { useCameraNeed } from "./camera-controls";
import { browserCapture, hasCapture } from "./visual-capture";
import { browserStage } from "./stage-live-adapter";

type DeskShow = Draft & { program?: Program };
const noCapture = () => () => {};
const inactive = () => 0;
function useCaptureState(
  open: boolean,
  venue: Venue,
  draft: VisualScene,
  program?: Program,
) {
  const host = browserCapture();
  const live = program?.layout;
  const changes = useMemo(() => {
    const { present } = sceneLayers(draft);
    return {
      window: present.has("window") && introducesCapture(draft, live, "window"),
      webcam: present.has("webcam") && introducesCapture(draft, live, "webcam"),
      spout: present.has("spout") && introducesCapture(draft, live, "spout"),
    };
  }, [draft, live]);
  useSyncExternalStore(host?.watch ?? noCapture, host?.revision ?? inactive);
  useEffect(() => {
    host?.preview(open ? draft : undefined);
  }, [host, draft, open]);
  useEffect(() => () => host?.preview(), [host]);
  return {
    host,
    introduces: (scene: VisualScene, kind: keyof typeof changes) =>
      scene === draft ? changes[kind] : introducesCapture(scene, live, kind),
    ready: !host || host.ready(draft),
    pending:
      !!host &&
      hasCapture(draft) &&
      !host.live(draft, venue, program?.revision),
  };
}

function usePreviewState(
  { draft, program }: DeskShow,
  ready: string | undefined,
  base: string,
  pending: boolean,
  capture: ReturnType<typeof useCaptureState>,
  listenerPending: boolean,
) {
  const liveLayout = program?.layout;
  const signature = useMemo(() => JSON.stringify(draft), [draft]);
  const liveSignature = useMemo(() => JSON.stringify(liveLayout), [liveLayout]);
  const active = ready === signature && !!base && !pending && capture.ready;
  // A new grant still requires Take when the layout itself has not changed.
  const edited =
    signature !== liveSignature || capture.pending || listenerPending;
  return {
    signature,
    liveSignature,
    active,
    edited,
    live: liveLayout ?? draft,
  };
}
type Stage = { url?: string; clients?: number };
const blank: Inventory = { media: [], layouts: {}, shows: {} };
function privateDraft(s: DeskShow): Draft {
  const { draft, selected, banks, tags, bank } = s;
  return { draft, selected, banks, tags, bank };
}

function readShows(list: Inventory) {
  return {
    simple: loadVenue("simple", list, builtIn.simple),
    orbit: loadVenue("orbit", list, builtIn.orbit),
  };
}

function screenGroup({ group, id }: VisualScene["zones"][number]) {
  if (typeof group === "string" && group) return group;
  if (id === "tv-front") return "Front";
  if (id.startsWith("tv-")) return "Pillars";
  if (id.startsWith("deck-")) return "Decks";
  if (id.startsWith("ring-")) return "Ring";
  return id === "laptop" ? "Laptop" : "";
}

function groupScreens(draft: VisualScene) {
  const groups = new Map<string, string[]>();
  groups.set("Visuals", sceneTargets(draft));
  for (const z of layersOf(draft)) {
    const group = screenGroup(z);
    if (group) groups.set(group, [...(groups.get(group) ?? []), z.id]);
  }
  return groups;
}

function matchingLayouts(layouts: Inventory["layouts"], venue: Venue) {
  const choices: [string, VisualScene][] = [
    [label[venue], builtIn[venue]],
    ...Object.entries(layouts).filter(
      ([, l]) => String(l?.size) === String(builtIn[venue].size),
    ),
  ];
  return choices.map(([name, layout]) => ({
    name,
    layout,
    signature: JSON.stringify(layout),
  }));
}

function visibleScene(live: VisualScene, selected: string[], venue: Venue) {
  const showing = surfacesOf(live, selected, venue).map(
      (id) => cueOf(live.zones.find((z) => z.id === id)!) ?? "",
    ),
    pinned = showing.map(shaderId).find((id) => id && id !== "auto"),
    follows = showing.includes("+auto"),
    file = showing.find((cue) => cue && !shaderId(cue)),
    laptop = live.zones.find((z) => z.id === "laptop");
  return { showing, pinned, follows, file, laptop };
}

/** One controller for the deck monitor, the switcher and the private layout editor. */
export function useVisuals(listenerRoom?: string) {
  const dock = useSetting("visuals.dock");
  const monitor = showsProgram(dock);
  const [open, display] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [stage, setStage] = useState<Stage>({});
  const [data, setData] = useState<Inventory>(blank);
  const [venue, changeVenue] = useState<Venue>(() =>
    localStorage.getItem("selecta-monitor-venue") === "orbit"
      ? "orbit"
      : "simple",
  );
  const [shows, setShows] = useState(() => readShows(blank));
  const [auto, setAuto] = useState(false);
  const [pending, setPending] = useState(false);
  const [measured, setMeasured] = useState<PreviewStats>();
  const [told, tell] = useState<Told>({});
  const [ready, setReady] = useState<string>();
  const [retry, retryPreview] = useState(0);
  const edits = useRef(0);
  const agentEdit = useRef<number | undefined>(undefined);
  const [error, warn] = useState("");
  const [mediaError, badMedia] = useState("");
  const [saved, setSaved] = useState(true);
  const [history, remember] = useState<Pick<Draft, "draft" | "selected">[]>([]);
  const [pickedLayout, pickLayout] = useState<Partial<Record<Venue, string>>>(
    {},
  );
  const writingLayout = useRef(false);
  const latestLayouts = useRef(noLayouts);
  const [tab, browse] = useState<"bank" | "all" | "layouts" | "laptop">(
    "layouts",
  );
  const view = tab === "laptop" && venue !== "orbit" ? "layouts" : tab,
    all = view === "all",
    clips = all || view === "bank";
  const [relink, setRelink] = useState("");
  const music = useRef<MusicCue | undefined>(undefined);
  const queued = useRef<
    { layout: VisualScene; clock: MusicCue; at: number } | undefined
  >(undefined);
  const starting = useRef(false);
  const taking = useRef<Promise<unknown>>(Promise.resolve());
  const last = useRef<VisualScene | undefined>(undefined);
  const saving = useRef(false);
  const state = shows[venue],
    { draft, program, selected, banks, bank, tags } = state;
  const current = banks[bank];
  const mode: TakeMode = draft.sceneMix?.takeBeats ?? "fade";
  const rack = current.clips;
  const base = stage.url ?? "";
  const capture = useCaptureState(open, venue, draft, program);
  const { listener, needsRoomTake, commitRoom } = useVisualRoom(
    shows,
    venue,
    listenerRoom,
    loaded,
    pending,
    warn,
  );
  useSoloCredit(loaded, base, open ? draft : undefined, shows);
  const orbit = shows.orbit.program?.layout;
  // Showing the window or the DJ's face starts with the DJ's own Take.
  const newWindow = (scene: VisualScene) => capture.introduces(scene, "window"),
    newWebcam = (scene: VisualScene) => capture.introduces(scene, "webcam"),
    newSpout = (scene: VisualScene) => capture.introduces(scene, "spout"),
    needsOwnTake = (scene: VisualScene) =>
      listener.pending ||
      needsRoomTake(scene) ||
      (venue === "simple" &&
        !!scene.streamPreset &&
        !program?.layout.streamPreset) ||
      newSpout(scene) ||
      (capture.host ? hasCapture(scene) : newWindow(scene) || newWebcam(scene));
  useCameraNeed(loaded, shows);
  const { signature, liveSignature, active, edited, live } = usePreviewState(
    state,
    ready,
    base,
    pending,
    capture,
    listener.pending,
  );
  const direction = data.director ?? usual;
  const { showing, pinned, follows, file, laptop } = useMemo(
    () => visibleScene(live, selected, venue),
    [live, selected, venue],
  );
  const screen = follows ? told.onScreen : { scene: pinned };
  const groups = useMemo(() => groupScreens(draft), [draft]);
  const whole = useMemo(() => {
    if (venue === "simple") return true;
    const chosen = new Set(selected);
    return groups.get("Visuals")!.every((id) => chosen.has(id));
  }, [venue, groups, selected]);
  const layouts = useMemo(
    () => matchingLayouts(data.layouts, venue),
    [data.layouts, venue],
  );
  const savedLayouts = useMemo(() => {
    try {
      return {
        ...readLayouts(data.savedLayouts),
        error: data.savedLayoutsError,
      };
    } catch {
      return { ...noLayouts, error: "Cannot read the scenes." };
    }
  }, [data.savedLayouts, data.savedLayoutsError]);
  useEffect(() => {
    latestLayouts.current = savedLayouts;
  }, [savedLayouts]);
  const named = useMemo(
    () => savedLayouts.items.filter((item) => item.venue === venue),
    [savedLayouts.items, venue],
  );
  const chosenLayout = named.find((item) => item.id === pickedLayout[venue]);
  const activeLayout = useMemo(
    () =>
      chosenLayout && JSON.stringify(chosenLayout.layout) === signature
        ? chosenLayout.id
        : undefined,
    [chosenLayout, signature],
  );
  // Equal to Program, whichever way it got there.
  const liveLayout = useMemo(
    () => named.find((s) => JSON.stringify(s.layout) === liveSignature)?.id,
    [named, liveSignature],
  );
  const stopAuto = () => {
    setAuto(false);
    queued.current = undefined;
  };

  async function report(list: Inventory, initial: typeof shows) {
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

  function checkEdit(revision: number, expected: unknown, live?: Program) {
    if (
      pending ||
      saving.current ||
      writingLayout.current ||
      starting.current ||
      revision !== edits.current
    )
      throw Error("Visuals are being edited");
    if (!saved && agentEdit.current !== revision)
      throw Error("Save the current draft before replacing it");
    if (expected !== undefined && expected !== (live?.revision ?? 0))
      throw Error("Program changed. Read visuals again");
  }

  useEffect(() =>
    registerVisualActions(async (input, agentRequest) => {
      const revision = edits.current;
      const list = await send<Inventory>("visuals", { action: "list" });
      const initial = loaded ? shows : readShows(list);
      if (!input) return report(list, initial);
      const {
        action,
        venue: target,
        name,
        layout,
        fadeMs,
      } = agentScene(input, list);
      checkEdit(revision, input.revision, list.shows[target]);
      stopAuto();
      setPending(true);
      try {
        const link = await send<Stage>("stage", { enable: true, agentRequest });
        if (revision !== edits.current) throw Error("Draft changed");
        const next =
          action === "take"
            ? {
                ...(await send<Program>("visuals", {
                  action: "take",
                  venue: target,
                  layout,
                  fadeMs,
                  agentRequest,
                  expectedRevision: list.shows[target]?.revision ?? 0,
                })),
                layout,
              }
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

  // Other tabs may edit the list. Refreshing it must not touch this draft,
  // the current Program, or a newer response to a local save.
  const refreshLayouts = useCallback(async () => {
    const latest = await send<Inventory>("visuals", { action: "list" });
    setData((d) => {
      if (
        !latest.savedLayoutsError &&
        !d.savedLayoutsError &&
        (latest.savedLayouts?.revision ?? 0) <= (d.savedLayouts?.revision ?? 0)
      )
        return d;
      return {
        ...d,
        savedLayouts: latest.savedLayouts,
        savedLayoutsError: latest.savedLayoutsError,
      };
    });
  }, []);
  useEffect(() => {
    if (!browserStage || !loaded || !open) return;
    const refresh = () => void refreshLayouts().catch(() => {});
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [loaded, open, refreshLayouts]);

  const load = useCallback(async () => {
    if (starting.current) return true;
    starting.current = true;
    warn("");
    try {
      const link = await send<Stage>("stage", { enable: true });
      setStage(link);
      if (!loaded) {
        const list = await send<Inventory>("visuals", { action: "list" });
        setData(list);
        setShows(readShows(list));
        setLoaded(true);
      } else if (browserStage) {
        await refreshLayouts();
      }
      return true;
    } catch (e) {
      warn(String(e));
      return false;
    } finally {
      starting.current = false;
    }
  }, [loaded, refreshLayouts]);
  const start = useCallback(() => {
    display(true);
    return load();
  }, [load]);
  useEffect(() => {
    const show = () => void start();
    window.addEventListener("open-visuals", show);
    return () => window.removeEventListener("open-visuals", show);
  }, [start]);
  useEffect(() => {
    const watching = loaded || monitor;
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
    if (watching) read();
    const timer =
      browserStage || !watching ? undefined : setInterval(read, 2500);
    window.addEventListener("stage-change", read);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("stage-change", read);
    };
  }, [loaded, monitor]);
  function patch(update: Partial<Draft>, undo = true, to = venue) {
    if (update.draft && undo) {
      const { draft, selected } = shows[to];
      remember((h) => [...h.slice(-29), { draft, selected }]);
    }
    setShows((s) => ({ ...s, [to]: { ...s[to], ...update } }));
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
  useEffect(() => {
    if (saved && !pending) return;
    return onProfileStorageFlush(() => {
      throw Error(
        pending
          ? "Wait for Visuals to finish."
          : "Save the draft in Visuals before switching profiles.",
      );
    });
  }, [saved, pending]);
  // What is live needs no saving by hand. A draft that differs is private.
  useEffect(() => {
    if (loaded && !saved && !edited && !pending) void save();
  });
  function chooseLayout(id: string) {
    pickLayout((choices) => ({ ...choices, [venue]: id }));
  }

  function recall(item: SavedLayout) {
    if (pending) return;
    try {
      const preview = recallLayout(item, venue);
      warn("");
      chooseLayout(item.id);
      edit(preview);
      return preview.draft;
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e));
    }
  }

  /** On air at once, by its place in the list. A scene that would show a
   * webcam or a window waits in Preview for the DJ's own Take. */
  function showScene(position: number) {
    const item = named[position - 1];
    const layout = item && recall(item);
    if (layout) take(layout, layout.sceneMix?.takeBeats ?? "fade");
  }
  useEffect(() => {
    if (!loaded) return;
    const press = (e: KeyboardEvent) => {
      const digit = /^Shift\+Digit([1-9])$/.exec(combo(e))?.[1];
      if (
        !digit ||
        e.repeat ||
        e.defaultPrevented ||
        (e.target as Element).closest?.(
          "input,textarea,select,[contenteditable],dialog",
        ) ||
        document.querySelector("dialog:modal")
      )
        return;
      e.preventDefault();
      showScene(Number(digit));
    };
    // The same scenes on a pad: visuals.scene-1 and on.
    const pad = (e: Event) => {
      const [, position] =
        /^visuals\.scene-(\d+)$/.exec((e as CustomEvent<string>).detail) ?? [];
      if (position) showScene(Number(position));
    };
    window.addEventListener("keydown", press);
    window.addEventListener("visual-action", pad);
    return () => {
      window.removeEventListener("keydown", press);
      window.removeEventListener("visual-action", pad);
    };
  });

  /** Answers with the ID of what it changed or made. */
  async function changeLayout(edit: LayoutEdit) {
    if (writingLayout.current)
      throw Error("Saving a scene. Try again shortly.");
    // Undo may come long after the list it was offered on.
    const list = latestLayouts.current;
    const expectedRevision = list.revision;
    const request = { action: "layout", venue, expectedRevision, ...edit };
    // The store checks again against its own revision while it is locked.
    mutateLayouts(list, request, data.layouts);
    writingLayout.current = true;
    try {
      const next = await send<SavedLayouts>("visuals", request);
      if (next?.revision !== expectedRevision + 1 || !Array.isArray(next.items))
        throw Error("Could not verify the saved scene.");
      readLayouts(next);
      setData((d) =>
        (d.savedLayouts?.revision ?? 0) > next.revision
          ? d
          : { ...d, savedLayouts: next, savedLayoutsError: undefined },
      );
      return "id" in edit ? edit.id : "layout-" + next.revision;
    } catch (error) {
      await refreshLayouts().catch(() => {});
      throw error;
    } finally {
      writingLayout.current = false;
    }
  }

  function selectScene(layout: VisualScene) {
    if (layout === streamLayout) {
      if (pending || venue !== "simple") return;
      chooseLayout("");
      edit({
        draft: {
          ...layout,
          sceneMix: draft.sceneMix,
          deck_colors: draft.deck_colors,
        },
        selected: [layout.zones[0].id],
      });
      return;
    }
    go(() => layout);
    patch({ selected: sceneTargets(layout) }, false);
  }
  const air = (to: Venue, program?: Program) =>
    setShows((s) => ({ ...s, [to]: { ...s[to], program } }));
  /** One after the other. A quick second click builds on the first, so it
   * cannot bring back a webcam or window that is just leaving. */
  function publish(
    layout: VisualScene,
    fade: TakeMode = mode,
    to = venue,
    captureTake?: object,
  ) {
    const { program: before } = shows[to];
    last.current = layout;
    setPending(true);
    air(to, { revision: 0, fadeMs: 0, ...before, layout });
    const done = taking.current.then(() =>
      put(layout, fade, to, before, captureTake),
    );
    taking.current = done;
    return done;
  }
  /** Every way to the screen but the Take button. */
  function take(layout: VisualScene, fade: TakeMode = mode) {
    if (base && !needsOwnTake(layout)) void publish(layout, fade);
  }
  async function takePreview(
    layout: VisualScene,
    fade: TakeMode = mode,
    to = venue,
    grant?: object,
  ) {
    const applied = await publish(layout, fade, to, grant);
    if (applied && last.current === layout) {
      await commitRoom(to, layout, applied.revision);
    }
    return !!applied;
  }
  async function put(
    layout: VisualScene,
    fade: TakeMode,
    venue: Venue,
    before?: Program,
    captureTake?: object,
  ) {
    warn("");
    try {
      parseLayout(layout);
      const snapshot = await send<Program>("visuals", {
        action: "take",
        venue,
        layout,
        ...(captureTake && { captureTake }),
        fadeMs: transitionMs(
          fade,
          music.current?.playing ? music.current.bpm : 0,
        ),
      });
      // The desk answers in its own order. That is no edit.
      if (last.current === layout) air(venue, { ...snapshot, layout });
      return snapshot;
    } catch (e) {
      air(venue, before);
      stopAuto();
      warn(String(e));
      return false;
    } finally {
      if (last.current === layout) setPending(false);
    }
  }
  /** On screen now. What is still being edited in Layout stays there. */
  function go(
    change: (scene: VisualScene) => VisualScene,
    fade: TakeMode = program
      ? (program.layout.sceneMix?.takeBeats ?? "fade")
      : mode,
  ) {
    stopAuto();
    warn("");
    try {
      const next = edited && program ? change(program.layout) : change(draft);
      parseLayout(next);
      patch({ draft: edited && program ? change(draft) : next });
      take(next, fade);
    } catch (e) {
      warn(String(e));
    }
  }
  const cue = (name: string) =>
    go((s) => assign(s, surfacesOf(s, selected, venue), name));
  function direct(change: Partial<typeof direction>) {
    setData(({ director: d = usual, ...rest }) => ({
      ...rest,
      director: { ...d, ...change, uses: { ...d.uses, ...change.uses } },
    }));
    send("visuals", { action: "director", ...change }).catch((e) =>
      warn(String(e)),
    );
  }
  /** One screen of many keeps the visual it is given. Else the Director has it
   * from here. */
  function show(scene: string) {
    if (!whole) return cue("+" + scene);
    direct({ scene });
    if (showing.some((cue) => cue !== "+auto")) cue("+auto");
  }
  /** The Director gets the picture back, unless a screen already follows it. */
  function follow() {
    const { follows } = visibleScene(live, sceneTargets(live), venue);
    if (!follows)
      go((s) => assign(s, surfacesOf(s, sceneTargets(s), venue), "+auto"));
  }
  // What a pad asks while a clip or a visual chosen by hand is on: only the
  // window can replace that. It waits until the visuals are read.
  const asked = useRef("");
  useEffect(() => {
    const run = () => {
      const action = asked.current;
      if (!action || !loaded || pending) return;
      asked.current = "";
      if (action === "visuals.next") next();
      else follow();
    };
    const ask = (e: Event) => {
      const action = (e as CustomEvent<string>).detail;
      if (action.startsWith("visuals.scene-")) return;
      asked.current = action;
      if (loaded) run();
      else void load().then((ok) => ok || (asked.current = ""));
    };
    run();
    window.addEventListener("visual-action", ask);
    return () => window.removeEventListener("visual-action", ask);
  });
  function pace(every: number) {
    const scene = screen?.scene,
      starts = whole && !follows;
    direct({ every, ...(whole && (!every || starts) && scene && { scene }) });
    if (every && starts) cue("+auto");
  }
  function next(tag?: Tag) {
    if (tag) {
      const name = chooseClip(rack, file, tags, tag);
      if (!name || !music.current) return;
      const layout = assign(draft, selected, name);
      queued.current = {
        ...{ layout, clock: music.current, at: performance.now() },
      };
      patch({ draft: layout });
      warn("");
    } else if (file) {
      const name = chooseClip(rack, file, tags);
      if (name) cue(name);
    } else {
      const ids = enabled(direction.uses),
        at = ids.indexOf(screen?.scene ?? "");
      show(told.onScreen?.next || ids[(at + 1) % ids.length]);
    }
  }
  function onMusic(m: MusicCue) {
    const tag = autoCue(music.current, m);
    music.current = m;
    const pendingCue = queued.current;
    if (pendingCue) {
      if (!stillOnCue(pendingCue.clock, m, performance.now() - pendingCue.at))
        queued.current = undefined;
      else if (pendingCue.layout === draft && auto && active) {
        queued.current = undefined;
        take(draft);
      }
      return;
    }
    if (tag && auto && active && !needsOwnTake(draft)) next(tag);
  }
  function onReady(ok: boolean, message?: string) {
    setReady(ok ? signature : undefined);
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

  function pickVenue(next: Venue) {
    if (next === venue) return;
    stopAuto();
    music.current = undefined;
    remember([]);
    setReady(undefined);
    setRelink("");
    localStorage.setItem("selecta-monitor-venue", next);
    changeVenue(next);
  }

  function stopSharing() {
    const shared = shows.orbit.program;
    if (!shared) return;
    stopAuto();
    const zones = shared.layout.zones.map((z) =>
      z.id === "laptop"
        ? { ...z, content: "mirror", split: "dj", display: "standard" }
        : z,
    );
    void publish({ ...shared.layout, zones }, "cut", "orbit").then(
      (stopped) => stopped || display(true),
    );
  }

  function undo() {
    stopAuto();
    patch(history.at(-1)!, false);
    remember((h) => h.slice(0, -1));
  }
  function retryMedia() {
    warn("");
    badMedia("");
    retryPreview((n) => n + 1);
    void start();
  }
  function resizeLogo(size: number) {
    setData((d) => ({ ...d, logo: { ...d.logo!, size } }));
  }

  return {
    dock,
    open,
    display,
    start,
    loaded,
    base,
    venue,
    pickVenue,
    sharedWindow: orbit && sceneLayers(orbit).sharesWindow,
    stopSharing,
    saved,
    save,
    canUndo: history.length > 0,
    undo,
    error,
    mediaError,
    retryMedia,
    program,
    live,
    draft,
    signature,
    liveSignature,
    edited,
    selected,
    edit,
    patch,
    go,
    take,
    selectedFile: file,
    selectScene,
    cue,
    auto,
    stopAuto,
    setAuto,
    pending,
    active,
    needsOwnTake,
    newWebcam,
    newSpout,
    newWindow,
    listener,
    scene: sceneControls(
      draft,
      data.logo,
      listener,
      (next) => edit({ draft: next }),
      stopAuto,
      warn,
    ),
    publish: takePreview,
    warn,
    next,
    ready,
    retry,
    onReady,
    onMusic,
    measured,
    setMeasured,
    tell,
    told,
    groups,
    whole,
    follows,
    library: {
      data,
      view,
      all,
      clips,
      banks,
      bank,
      current,
      rack,
      tags,
      relink,
      setRelink,
      setClips,
      browse,
      addMedia,
      replace,
      laptop,
      layouts,
      named,
      layoutError: savedLayouts.error,
      chosenLayout,
      activeLayout,
      liveLayout,
      chooseLayout,
      recall,
      changeLayout,
    },
    director: { direction, screen, show, pace, direct, changeLogo, resizeLogo },
  };
}

export type VisualDesk = ReturnType<typeof useVisuals>;
