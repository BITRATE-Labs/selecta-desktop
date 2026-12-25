import { registerPrefs, runAgentRequest } from "./agent-app";
import { applyPendingLabel } from "./session-label";
import { DeskAnalytics, analyticsConfigured } from "./analytics-ui";
import { StartupRoom } from "./startup-room";
import { ControllerAudio } from "./controller-audio";
import { PerformanceClock, usePerformanceTimer } from "./performance-clock";
import { VoiceDock } from "./voice";
import { SharingHost, openSharing } from "./sharing";
import {
  changeChoices,
  targets,
  useChoices,
  setMapped,
  isLocked,
} from "./control-choices";
import { PhysicalContext, usePhysicalState } from "./physical";
import { controlKey } from "./pickup-rules";
import { desktopSetup, FirstRun, finishSetup, setupHistory } from "./first-run";
import { offerSetup } from "./first-run-rules";
import "./upgrade-preferences";
import { RoomToast } from "./room-toast";
import { rememberSimple, simpleWanted, Visit } from "./heard";
import { ListenDesk } from "./listen-desk";
import { deskInvite } from "./room-link";
import { MixHistory, loadedPick, queueKey } from "./smart-load";
import { useAutoMix } from "./use-auto-mix";
import {
  deckOrder,
  deckPairs,
  shortcutSide,
  visibleDeckCount,
} from "./deck-order";
import { DeskProviders } from "./desk-providers";
import { RoomPointers } from "./pointers";
import { AgentFlashes } from "./agent-flash";
import { useAnalysis } from "./use-phrases";
import { useDropAlign, armDrop } from "./use-drop-align";
import { Visuals } from "./visuals";
import { reconnectObs, StreamAlert } from "./obs-connect";
import {
  Suspense,
  lazy,
  useState,
  useRef,
  useEffect,
  useCallback,
  useMemo,
  useLayoutEffect,
} from "react";
import { createRoot } from "react-dom/client";
import {
  type Song,
  songMap,
  HZ,
  settingsChanged,
  hasInputs,
  timeLabel,
  sides,
  blank,
  cssSide,
  type Side,
  type Snapshot,
  type Review,
  type Library,
  act,
  bpm,
  db,
  send,
  complain,
  roomNotice,
  clock,
  issue,
  letter,
  roleName,
  roomTrack,
  waveDeck,
  mayUse,
  external,
  listening,
} from "./api";
import { SampleEditor, OpenSampler, type SampleStart } from "./sample-editor";
import { DeskRefresh } from "./desk-view";
import { followMotion, painted, wakeMotion } from "./motion";
import { QuickFind } from "./quick-find";
import { Logo, pointOut, Pop } from "./widgets";
import { MusicFolders } from "./music-folders";
import {
  LiveFlag,
  useRecordingFormat,
  useAutoRecording,
  useSessionLabels,
  RecordingSettings,
  RecordingMode,
  minutesLeft,
  RecordStopped,
} from "./recordings";
import { Icon } from "./icons";
import { RoomSetup, ConfirmShare } from "./session";
import { ControlHeatmap } from "./control-heatmap";
import { Usage } from "./usage";
import { Diagnostics } from "./diagnostics";
import { Updates, useUpdateCheck } from "./updates";
import { Vrdex } from "./vrdex";
import { OpenBeatport, type EntryPoint } from "./beatport";

import { Selecta } from "./selecta";
import { Headset } from "./headset";
import { useTextSize, TextSize, TextScale } from "./display";
import { PlayheadGrip, Wave } from "./waves";
import { gridBrowse } from "./grid-review";
import { Strip, Zoom, loadError, owned } from "./deck";
import { hasFiles, useExplorer } from "./explorer";
import { sharedOrigin } from "./shared-browser";
import { isComputer } from "./computer-rows";
import { ComputerCopies } from "./my-computers";
import { acceptsTrack, musicType } from "./track-drag";
import { LinkRecording } from "./link-recording";
import { providerReference, deckTrack, recoveryDeck } from "./deck-drop";
import {
  layoutTab,
  Settings,
  type Found,
  type SettingsSection,
} from "./settings";
import { browserMusic } from "./browser-music";
import { Mixer } from "./mixer";
import {
  LayoutPanel,
  presetNames,
  presets,
  presetDefaults,
  type Preset,
  useLayout,
  type Pane,
  type View,
  prefRows,
} from "./layout";
import { AlignmentProvider } from "./align-wave";
import { Browser, type BrowserApi, splitNames, splits } from "./library";
import {
  beatsText,
  reconcilePlays,
  standardJumps,
  alternateJumps,
} from "./music";
import { JumpSetup } from "./pads";
import { Edit } from "./track-editor";
import { browse } from "./rekordbox";
import { providers } from "./music";
import { LinkedLibraries, readLinked } from "./linked-libraries";
import { SourceSetup, readSource, readFolder, FolderSetup } from "./source";
import { MenuBar } from "./menus";
import { developmentMenu, loadFeatures, on } from "./flags";
import {
  AudioSetup,
  Learn,
  Takes,
  Help,
  load,
  canLoad,
  canRequestLoad,
  loadBlock,
  firstFreeDeck,
} from "./panels";
import { LibraryDivider } from "./library-resize";
import { Timeline } from "./review";
import "./style.css";
import "./controller.css";
import "./display.css";
import { DeckHints } from "./deck-hints";
import "./deck-tools.css";
import { LearnDecks } from "./midi-learn";
import "./midi-learn.css";
import { Caption, ProfileControl } from "./caption";
import { RoomFaces } from "./room-people";
import { ReactionMenu, Reactions } from "./audience";
import { rejoining, roomSnapshot } from "./public-rooms";
import { TrayPrompt } from "./tray-prompt";
import { changeScale, waveLimit } from "./visible-audio";
import { useWaveZoom } from "./wave-gesture";
import { ClipEditor } from "./clip-editor";

type Panel =
  | "link-recording"
  | "quick-find"
  | "setup"
  | "xml"
  | "linked-libraries"
  | "folders"
  | "music"
  | "jumps"
  | `cues${Side}`
  | `edit${Side}`
  | "audio"
  | "master"
  | "phones"
  | "room"
  | "midi"
  | "mapping"
  | "takes"
  | "clip"
  | "help"
  | "text"
  | "headset"
  | "heatmap"
  | "usage"
  | "diagnostics"
  | "updates"
  | "vrdex"
  | "beatport"
  | "selecta"
  | "";
const Beatport = lazy(() =>
  import("./beatport-panel").then((m) => ({ default: m.Beatport })),
);

import { BufferHints } from "./buffer-hint-feed";
import { MixProvider, MarkMix } from "./mix-context";
import { useEnrichment } from "./enrichment";
import { DropPreviewProvider } from "./drop-preview";
import { SessionPlays, withAliases } from "./session-plays";
import { TrackOptions, ListEdit } from "./library-parts";
import { TagReview, OpenTags } from "./tag-review";
import { applyTags, readTags, linkedTags, type LocalTags } from "./local-tags";
function App() {
  const [trackMenu, showTrackMenu] = useState<{
    song: Song;
    at: { x: number; y: number };
  }>();
  const [newList, setNewList] = useState<string>();
  const [s, set] = useState<Snapshot>(),
    [rawLibrary, library] = useState<Library>({
      songs: [],
      demos: [],
      links: [],
      root: "",
      qa: "",
    });
  const [tags, setTags] = useState<Map<string, LocalTags>>(() => {
    try {
      return readTags(localStorage);
    } catch {
      return new Map();
    }
  });
  const enriched = useEnrichment(rawLibrary);
  const lib = useMemo(() => {
    if (!tags.size) return enriched;
    const edits = linkedTags(
      tags,
      enriched.catalog?.native_ids,
      songMap(enriched.songs),
    );
    return {
      ...enriched,
      songs: enriched.songs.map((song) => applyTags(song, edits)),
    };
  }, [enriched, tags]);
  const [reference, linkRecording] = useState<Song>();
  const [tagSelection, reviewTags] = useState<Song[]>([]);
  const [priorSetup] = useState(setupHistory);
  const [setupStep, stepSetup] = useState<1 | 2>(1);
  const returnSetup = useRef(false);
  const [checkedSetup, checkSetup] = useState(false);
  const [incomingRoom, setIncomingRoom] = useState("");
  useEffect(() => {
    function receive() {
      const code = deskInvite(location.hash);
      if (code) setIncomingRoom(code);
    }
    window.addEventListener("hashchange", receive);
    return () => window.removeEventListener("hashchange", receive);
  }, []);
  const [simple, setSimple] = useState(() => simpleWanted());
  const [visit] = useState(() => new Visit());
  // A six-character room link always joins as a listener.
  const [invited] = useState(() => deskInvite(location.hash)?.length === 6);
  const [modal, show] = useState<Panel>(() =>
      deskInvite(location.hash) ? "room" : "",
    ),
    [notice, say] = useState(""),
    [crashed, crash] = useState(false),
    [meta, history] = useState<Review>();
  useEffect(() => {
    if (!incomingRoom || modal) return;
    show("room");
    setIncomingRoom("");
  }, [incomingRoom, modal]);
  useEffect(() => {
    send<boolean>("log", { action: "crashed" }).then((last) => {
      crash(last);
      window.setTimeout(() => crash(false), 20000);
    }, complain);
  }, []);
  const [entryPoint, selectBeatport] = useState<EntryPoint>({});
  const openBeatport = useCallback((request: EntryPoint = {}) => {
    selectBeatport(request);
    show("beatport");
  }, []);
  const [busy, doing] = useState("");
  const recording = useRecordingFormat();
  const performanceTimer = usePerformanceTimer(recording.performance, s);
  const automatic = recording.automatic && !lib.qa;
  useSessionLabels(lib.qa ? undefined : s, recording.performance);
  useAutoRecording(
    s,
    automatic,
    recording.format,
    busy === "Opening replay" || (modal === "room" && s?.room?.role === "solo"),
  );
  const previousSpeakers = useRef(1);
  const [menu, menuOpen] = useState(false);
  const {
    view: mode,
    layout,
    patch,
    selectView,
    style,
    preset,
    selectPreset,
    setPrefs,
  } = useLayout(!!s?.review);
  // Agents read and set window preferences as `view.<key>`, through the
  // same state as the menus, so the screen and its saved copy move together.
  useEffect(
    () =>
      registerPrefs({
        read: () => prefRows(layout, mode, preset),
        write: setPrefs,
      }),
    [layout, mode, preset, setPrefs],
  );
  const shownCount = s
    ? visibleDeckCount(
        layout.deckCount,
        s.view.board.decks.map(
          (d, i) =>
            d.id !== blank ||
            !!s.checking?.[i] ||
            !!s.copying?.[i] ||
            (s.plan?.decks[i]?.id ?? blank) !== blank ||
            external(s.audio, i as Side),
        ),
      )
    : layout.deckCount;
  const shown = useMemo(() => sides.slice(0, shownCount), [shownCount]);
  const pairOptions = useMemo(() => deckPairs(shown), [shown]);
  const maximumZoom = waveLimit(
    Math.max(
      0,
      ...(s?.view.board.decks.map(
        (d) => (d.length * d.marks.bpm) / (60 * 48000),
      ) ?? []),
    ),
  );
  useWaveZoom(layout, patch, maximumZoom);
  const textSize = useTextSize();
  const [customize, preferences] = useState<Pane>();
  const [settings, setSettings] = useState<SettingsSection>();
  const [settingAt, aimSetting] = useState<string>();
  const openSettings = () => {
    if (customize)
      document
        .querySelector<HTMLButtonElement>('[data-id="viewPrefs"]')
        ?.focus();
    preferences(undefined);
    aimSetting(undefined);
    setSettings("general");
  };
  const [pairKey, pickPair] = useState("0,1");
  const [sample, editSample] = useState<SampleStart>();
  const [jumpPage, editPage] = useState(0);
  const pair = pairOptions.find((p) => p.join() === pairKey) ?? pairOptions[0],
    pairLabel = pair.map(letter).join(" + ");
  const openXml = useCallback(() => show("xml"), []);
  const openMusic = useCallback(() => show("music"), []);
  const closePrefs = useCallback(() => preferences(undefined), []);
  const q = (i: Side) => !!s?.pads.quant[i] && !s?.review;
  const reviewing = !!s?.review;
  useEffect(() => {
    if (!reviewing)
      issue("midi_view", { reset: !layout.quantize, classic: !layout.camelot });
  }, [layout.quantize, layout.camelot, reviewing]);
  const navigate = useRef<(x: Snapshot) => void>(() => {});
  const [monitorHost, setMonitorHost] = useState<HTMLDivElement | null>(null);
  const browser = useRef<BrowserApi>(null);
  const [headDraft, setHeadDraft] = useState<number>();
  const headPercent = headDraft ?? layout.playhead;
  const [layoutSlot, setLayoutSlot] = useState<HTMLDivElement | null>(null);
  const latest = useRef(s);
  const byId = songMap(lib.songs);
  const autoMix = useAutoMix(s, lib, shown);
  const analyzed = useAnalysis(s, byId);
  const {
    live: liveLoad,
    assisted,
    mute: muteLoad,
    firstAtZero,
  } = useChoices();
  const prepareLoad = liveLoad || assisted || firstAtZero;
  const physical = usePhysicalState(s?.midi_positions, targets(s));
  useLayoutEffect(() => setMapped(s), [s]);
  const dropped = useDropAlign(s, analyzed, autoMix.on || !prepareLoad);
  const [mixHistory] = useState(() => new MixHistory());
  const [sessionPlays] = useState(() => new SessionPlays());
  const [played, setPlayed] = useState(sessionPlays.ids);
  const playedRows = useMemo(
    () => withAliases(played, lib.catalog?.native_ids),
    [played, lib.catalog?.native_ids],
  );
  const [replace, askReplace] = useState<{
    side: Side;
    song: Song;
    before: number;
    id: string;
    invite?: string;
    align?: boolean;
  }>();
  useEffect(() => {
    if (!replace) return;
    const cancel = () => askReplace(undefined);
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    };
    window.addEventListener("keydown", escape, true);
    const timer = window.setTimeout(cancel, 10000);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", escape, true);
    };
  }, [replace]);
  const smartPicks = useRef(
    new Map<
      Side,
      { id: string; before: number; until: number; queue: boolean }
    >(),
  );
  useLayoutEffect(() => {
    latest.current = s;
    if (replace) {
      const d = s && (s.plan ?? s.view.board).decks[replace.side];
      if (
        !s ||
        s.review ||
        !d?.playing ||
        d.id !== replace.id ||
        d.rev !== replace.before ||
        s.room?.invite !== replace.invite ||
        !canRequestLoad(d, s) ||
        s.checking?.[replace.side] ||
        external(s.audio, replace.side)
      )
        askReplace(undefined);
    }
    if (s && !s.review) {
      mixHistory.observe(s.view.board, s.view.at);
      for (const [side, request] of smartPicks.current) {
        const deck = s.view.board.decks[side];
        if (performance.now() > request.until) {
          smartPicks.current.delete(side);
          continue;
        }
        if (!loadedPick(request, deck)) continue;
        smartPicks.current.delete(side);
        if (request.queue)
          void send("playlist", {
            action: "remove_at",
            key: queueKey,
            index: 0,
            id: request.id,
          }).catch(complain);
        const target = document.querySelector<HTMLElement>(
          '.deck[data-point="deck' + side + '"]',
        );
        if (!target) continue;
        const glow = document.createElement("span");
        glow.className = "smartPickGlow";
        glow.ariaHidden = "true";
        target.append(glow);
        const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
        const pulse = glow.animate(
          { opacity: reduced ? [0.6, 0.6] : [0, 0.85, 0] },
          { duration: reduced ? 350 : 680, easing: "ease-out" },
        );
        pulse.onfinish = pulse.oncancel = () => glow.remove();
      }
    } else smartPicks.current.clear();
    painted();
  }, [s, mixHistory, replace]);
  const put = useCallback(
    (
      requested: Side | undefined,
      t?: Song,
      gesture?: "double" | "shift" | "queue" | "drop" | "paused",
    ) => {
      const now = latest.current;
      if (gesture === "shift" && !now?.deck_settings.smart_load) return;
      if (
        t?.unavailable &&
        providerReference(t.id) &&
        !now?.review &&
        !browserMusic.selectaFiles
      ) {
        linkRecording(t);
        show("link-recording");
        return;
      }
      if (t?.unavailable && t.beatport && !now?.review) {
        openBeatport({ track: t.beatport.id, deck: requested });
        return;
      }
      if (t?.unavailable) {
        complain(t.title + " · " + t.unavailable);
        return;
      }
      if (!now || !t || now.review) return;
      const elsewhere = !!sharedOrigin(t) || isComputer(t.id);
      const align = prepareLoad && gesture !== "paused" && !elsewhere;
      if (requested !== undefined) {
        const d = (now.plan ?? now.view.board).decks[requested];
        if (
          !canRequestLoad(d, now) ||
          now.checking?.[requested] ||
          external(now.audio, requested)
        ) {
          complain(loadBlock(d, now, requested) || "Deck unavailable");
          return;
        }
        if (d.playing && elsewhere) {
          complain(
            isComputer(t.id)
              ? "Pause this deck before loading a track from another computer"
              : "Pause this deck before loading a shared track",
          );
          return;
        }
        if (d.playing) {
          askReplace({
            align,
            side: requested,
            song: t,
            before: d.rev,
            id: d.id,
            invite: now.room?.invite,
          });
          return true;
        }
      }
      askReplace(undefined);
      const queue = gesture === "queue";
      if (
        queue &&
        [...smartPicks.current.values()].some(
          (p) => p.queue && p.until > performance.now(),
        )
      )
        return;
      const free = requested ?? firstFreeDeck(now, shown);
      const smart =
        free === undefined && gesture && now.deck_settings.smart_load;
      const board = now.view.board,
        plan = now.plan ?? board;
      const i =
        free ??
        (smart && now.room?.online
          ? mixHistory.choose(
              board,
              plan,
              (n) =>
                shown.includes(n) &&
                !now.checking?.[n] &&
                !external(now.audio, n) &&
                mayUse(board.decks[n], now) &&
                mayUse(plan.decks[n], now),
              now.room.role === "solo" ||
                now.room.group?.settings?.open_control != null,
            )
          : undefined);
      if (i === undefined) {
        if (smart || queue)
          complain("No deck is safe to replace. Pause a deck and try again.");
        return;
      }
      const pick = {
        id: t.id,
        before: board.decks[i].rev,
        until: performance.now() + 12000,
        queue,
      };
      if (
        gesture &&
        requested === undefined &&
        (now.deck_settings.smart_load || queue)
      )
        smartPicks.current.set(i, pick);
      else smartPicks.current.delete(i);
      dropped.current.delete(i);
      const pending = align ? armDrop(dropped.current, i, t, now) : undefined;
      // A smart double-click starts silent; the controller fader catches at zero.
      const silent =
        gesture === "double" &&
        requested === undefined &&
        now.deck_settings.smart_load;
      load(
        i,
        t,
        now,
        requested === undefined && !smart,
        !!smart,
        undefined,
        pending?.mute || silent,
        pending?.start === "beginning" &&
          pending.leader == null &&
          now.room?.role === "solo",
        silent,
      )
        .then((id) => {
          if (pending && typeof id === "string") pending.id = id;
        })
        .catch((error) => {
          if (dropped.current.get(i) === pending) dropped.current.delete(i);
          if (smartPicks.current.get(i) === pick) smartPicks.current.delete(i);
          complain(error);
        });
      return true;
    },
    [openBeatport, mixHistory, dropped, prepareLoad, shown],
  );
  const dropFiles = useExplorer(latest, put, canRequestLoad);
  const close = useCallback(() => {
    show(returnSetup.current ? "setup" : "");
    returnSetup.current = false;
  }, []);
  function changeLive(value: boolean) {
    dropped.current.clear();
    changeChoices({ live: value });
  }
  const loadFromBeatport = useCallback(
    (song: Song) => {
      const deck = recoveryDeck(entryPoint, song.beatport?.id);
      if (deck !== undefined && !shown.includes(deck)) {
        complain("That deck is hidden. Choose a visible deck.");
        return;
      }
      if (put(deck, song)) close();
    },
    [entryPoint, shown, put, close],
  );
  const timer = useRef(0),
    last = useRef(0),
    launched = useRef(false);
  const loadExample = useCallback(() => {
    const state = latest.current;
    if (!state || state.review) return;
    for (const i of [0, 1] as Side[])
      if (canLoad((state.plan || state.view.board).decks[i], state))
        put(i, byId.get(lib.demos[i]), "paused");
  }, [lib.demos, byId, put]);
  const recallPair = useCallback(
    (n: number) => {
      void issue("recall", { n, pair });
    },
    [pair],
  );
  const request = useRef(0);
  const [readingLibrary, setReadingLibrary] = useState(true);
  const [audioSettled, settleAudio] = useState(false);
  const libraryRef = useRef(rawLibrary);
  useLayoutEffect(() => {
    libraryRef.current = rawLibrary;
  }, [rawLibrary]);
  const reload = useCallback(async () => {
    const serial = ++request.current;
    setReadingLibrary(true);
    try {
      const base = libraryRef.current;
      const response = await send<
        | Library
        | { generation: number; placement: { key: string; ids: string[] } }
      >("library", base.catalog ? { since: base.generation } : {});
      if (serial !== request.current) return;
      if (
        "placement" in response &&
        base.catalog &&
        base.generation !== undefined &&
        response.generation === base.generation + 1 &&
        base.catalog.playlists.some((l) => l.key === response.placement.key) &&
        response.placement.ids.every((id) => songMap(base.songs).has(id))
      ) {
        library((prev) => ({
          ...prev,
          generation: response.generation,
          catalog: {
            ...base.catalog!,
            playlists: base.catalog!.playlists.map((l) =>
              l.key === response.placement.key
                ? { ...l, ids: response.placement.ids }
                : l,
            ),
          },
        }));
        return;
      }
      const data =
        "placement" in response ? await send<Library>("library") : response;
      if (serial === request.current) {
        const visible = await browse(data);
        if (serial === request.current)
          library(reconcilePlays(visible, latest.current?.recent ?? []));
      }
    } catch (err) {
      complain(err);
    } finally {
      if (serial === request.current) setReadingLibrary(false);
    }
  }, []);
  useEffect(() => {
    if (checkedSetup || !s || readingLibrary || lib.generation == null) return;
    checkSetup(true);
    if (
      offerSetup({
        ...priorSetup,
        desktop: desktopSetup,
        invite: !!deskInvite(location.hash),
        qa: !!lib.qa,
        active: !!(
          modal ||
          s.room?.group ||
          s.review ||
          s.record ||
          s.view.board.decks.some((d) => d.playing)
        ),
      })
    )
      show("setup");
  }, [
    checkedSetup,
    s,
    readingLibrary,
    lib.generation,
    lib.qa,
    modal,
    priorSetup,
  ]);
  const update = useUpdateCheck(lib.generation != null && !lib.qa);
  const autoChecked = useRef(false);
  const [openingSources, setOpeningSources] = useState(false);
  const [sourceError, sourceFailed] = useState(false);
  const hasProfile = lib.discovery?.personal;
  const nativeSource = lib.catalog?.linked?.native;
  const pausedSource = lib.catalog?.source_paused;
  const openNative =
    nativeSource ||
    (!lib.catalog?.linked &&
      hasProfile &&
      lib.discovery?.database &&
      !pausedSource);
  useEffect(() => {
    if (
      autoChecked.current ||
      lib.generation == null ||
      (lib.qa &&
        !lib.qa.startsWith("auto-") &&
        !lib.qa.startsWith("beatport-") &&
        !lib.qa.startsWith("libraries-"))
    )
      return;
    autoChecked.current = true;
    const before = request.current;
    setOpeningSources(true);
    const report = (e: unknown) => {
      sourceFailed(true);
      complain("Library unchanged · " + String(e));
    };
    // Only one catalog job owns the progress indicator and save transaction.
    // Reopen links in order, keeping every other provider usable on a failure.
    void (async () => {
      let opened = true;
      if (openNative) {
        await readSource("connect").catch(report);
      } else if (!pausedSource && lib.changed && lib.catalog?.linked) {
        await readSource("refresh").catch(report);
      } else if (
        !pausedSource &&
        hasProfile &&
        !lib.catalog?.linked &&
        lib.discovery?.files.length
      ) {
        await readSource("detected", 0).catch(report);
      } else opened = false;
      for (const name of providers) {
        if (lib.catalog?.collections?.[name]) {
          opened = true;
          await readLinked(name, "reopen").catch((e) => complain(String(e)));
        } else if (hasProfile) {
          const found = await readLinked(name, "detected").catch((e) =>
            complain(String(e)),
          );
          if (found) opened = true;
        }
      }
      // A quick reopen can finish before the first generation poll.
      if (opened && request.current === before) await reload();
    })().finally(() => setOpeningSources(false));
  }, [lib, hasProfile, openNative, pausedSource, reload]);
  useEffect(() => {
    if (!hasProfile || lib.qa || openingSources) return;
    let checking = false,
      stopped = false;
    const timer = window.setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        for (const key of providers) {
          const state = latest.current;
          if (
            stopped ||
            document.hidden ||
            !state ||
            state.importing.active ||
            state.review ||
            state.view.board.decks.some((d) => d.playing)
          )
            break;
          const linked = lib.catalog?.collections?.[key];
          if (!linked && key !== "usb" && key !== "engine") continue;
          try {
            if (await readLinked(key, linked ? "check" : "detected")) {
              await reload();
              break;
            }
          } catch {
            // Keep the last good edition until an offline or busy source returns.
          }
        }
      } finally {
        checking = false;
      }
    }, 60000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [hasProfile, lib.qa, lib.catalog?.collections, openingSources, reload]);
  useEffect(() => {
    if (!nativeSource || pausedSource || lib.qa) return;
    const id = window.setInterval(() => {
      const x = latest.current;
      if (
        !x ||
        x.importing.active ||
        x.review ||
        x.view.board.decks.some((d) => d.playing) ||
        document.hidden
      )
        return;
      readSource("connect").catch(() => {
        /* Keep the last good library while the source is unavailable. */
      });
    }, 60000);
    return () => clearInterval(id);
  }, [nativeSource, pausedSource, lib.qa]);
  useEffect(() => {
    function notify(e: Event) {
      say((e as CustomEvent<string>).detail);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => say(""), 3200);
    }
    window.addEventListener("notice", notify);
    void reload();
    let running = true,
      id = 0;
    let generation: number | undefined,
      settingsRev: number | undefined,
      counts = "";
    const refresh = new DeskRefresh();
    let reading = false,
      requested = false;
    async function read() {
      if (!running) return;
      if (reading) {
        requested = true;
        return;
      }
      reading = true;
      requested = false;
      let delay = 32;
      try {
        const x = await send<Snapshot>("snapshot", { navigation: true });
        if (!running) return;
        if (x.review && !x.review.playing) delay = 150;
        followMotion(
          true,
          x.review?.playing ??
            x.view.board.decks.some((d) => d.playing || !!d.jog?.frames),
          !!x.review,
        );
        if (x.agent_request) void runAgentRequest(x.agent_request);
        // A setting or room changed, maybe by an agent: views that read
        // once when they open read again.
        if (x.settings_rev !== undefined && x.settings_rev !== settingsRev) {
          if (settingsRev !== undefined)
            window.dispatchEvent(new Event(settingsChanged));
          settingsRev = x.settings_rev;
        }
        if (x.navigation?.length && !x.review) navigate.current(x);
        if (generation !== undefined && x.generation !== generation)
          void reload();
        generation = x.generation;
        const recent = JSON.stringify(x.recent);
        if (recent !== counts) {
          counts = recent;
          if (sessionPlays.observe(x.recent)) setPlayed(sessionPlays.ids);
          library((prev) => reconcilePlays(prev, x.recent));
        }
        const focused = document.activeElement;
        browser.current?.observeFocus(focused);
        if (refresh.update(x, performance.now(), focused)) set(x);
        roomSnapshot(x.room);
        if (x.room && x.room.notice !== last.current) {
          last.current = x.room.notice;
          if (last.current) roomNotice(x.room);
        }
        if (x.warning) complain(x.warning);
      } catch (e) {
        complain(e);
      }
      reading = false;
      if (running) id = window.setTimeout(read, requested ? 0 : delay);
    }
    void read();
    const wake = () => wakeMotion();
    const action = () => {
      wakeMotion();
      window.clearTimeout(id);
      void read();
    };
    window.addEventListener("desk-changed", action);
    window.addEventListener("pointerdown", wake, true);
    window.addEventListener("keydown", wake, true);
    return () => {
      followMotion(false, false);
      window.removeEventListener("desk-changed", action);
      window.removeEventListener("pointerdown", wake, true);
      window.removeEventListener("keydown", wake, true);
      running = false;
      window.clearTimeout(id);
      window.removeEventListener("notice", notify);
    };
  }, [reload, sessionPlays]);
  useEffect(() => {
    if (!s?.record?.[1]) return;
    // Report the committed snapshot only after a paint opportunity. Do not infer it from the audio clock.
    const token = s.token;
    const board = structuredClone(s.view.board);
    const phones = structuredClone(s.view.phones);
    const values = new Map<string, number>();
    document.querySelectorAll<HTMLElement>("[data-signal]").forEach((el) => {
      values.set(el.dataset.signal!, Number(el.dataset.shown));
    });
    for (const i of sides.slice(0, board.decks.length)) {
      const d = board.decks[i];
      for (const k of [
        "pitch",
        "trim",
        "low",
        "mid",
        "high",
        "color",
        "fader",
      ] as const)
        d[k] = values.get(i + "." + k) ?? d[k];
    }
    board.cross = values.get("cross") ?? board.cross;
    board.master = values.get("master") ?? board.master;
    phones.blend = values.get("blend") ?? phones.blend;
    phones.level = values.get("level") ?? phones.level;
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        send("shown", { token, board, phones }).catch(complain),
      ),
    );
  }, [s]);
  useEffect(() => {
    if (!s || !lib.qa || launched.current) return;
    launched.current = true;
    void import("./trial").then(({ trial }) => trial(lib.qa)).catch(complain);
  }, [lib.qa, s]);
  const ended = s?.room?.group?.ended;
  useEffect(() => {
    if (ended) {
      menuOpen(false);
      show("room");
    }
  }, [ended]);

  const phone = (op: "blend" | "level" | "master", value = 0) => {
    if (s && !s.review)
      issue(
        "phones",
        { op, value },
        op === "master" ? undefined : "phones." + op,
      );
  };
  const cue = (i: Side) => {
    if (s && !s.review) issue("phones", { op: "cue", side: i });
  };
  function bass() {
    if (!s || s.review) return;
    const [a, b] = pair.map((i) => s.view.board.decks[i]);
    const mine = pair.filter((i) => {
      const d = s.view.board.decks[i];
      return d.length && mayUse(d, s);
    });
    for (const i of mine) {
      const d = s.view.board.decks[i];
      const up =
        mine.length === 1 ? d.low === 0 : (i === pair[1]) === a.low >= b.low;
      act(i, d, "low", Number(up), q(i));
    }
  }

  const held = useRef(new Map<string, Side>());
  const shortcuts = useRef({
    down: (e: KeyboardEvent) => void e,
    up: (e: KeyboardEvent) => void e,
  });
  function openPlaylist(source: string) {
    close();
    if (!layout.library) patch({ library: true });
    requestAnimationFrame(() => browser.current?.open(source));
  }
  function openSetting(x: Found) {
    close();
    if (x.pane) {
      preferences(x.pane);
      requestAnimationFrame(() => {
        const label = document
          .querySelector(`.preferences [data-id="pref-${x.field}"]`)
          ?.closest("label");
        if (label) pointOut(label);
      });
    } else if (x.open === "layout") preferences(layoutTab(x));
    else {
      preferences(undefined);
      if (x.open) show(x.open);
      else {
        aimSetting(x.key);
        setSettings(x.advanced ? "advanced" : x.section);
      }
    }
  }
  const searchActive = () => {
    if (!layout.library) patch({ library: true });
    requestAnimationFrame(() => browser.current?.focus());
  };
  useLayoutEffect(() => {
    navigate.current = (state) => {
      let zoom = layout.zoom;
      for (const { op, side, value } of state.navigation ?? []) {
        if (
          state.review ||
          modal ||
          menu ||
          customize ||
          document.querySelector("dialog[open],.menuList,.tempoMenu")
        )
          continue;
        const api = browser.current;
        switch (op) {
          case "view":
            patch({ library: !layout.library });
            break;
          case "fullview":
            patch(
              layout.locked
                ? { library: true }
                : { library: true, height: 266, waveHeight: 84 },
            );
            break;
          case "prevpane":
          case "nextpane":
            if (api) api.stepPane(op === "nextpane" ? 1 : -1);
            else patch({ library: true });
            break;
          case "guidance":
            patch({ guidance: !layout.guidance });
            break;
          case "backview":
            if (api) api.folders();
            else patch({ library: true });
            break;
          case "browse":
            if (gridBrowse.turn(value)) break;
            if (api) api.encoder(value);
            else patch({ library: true });
            break;
          case "zoom":
            // Shift + browse: one detent is one Zoom button press, clockwise in.
            for (let i = 0; i < Math.abs(value); i++)
              zoom = changeScale(zoom, value < 0, maximumZoom);
            patch({ zoom });
            break;
          case "load": {
            if (gridBrowse.press(side, state.view.board.decks[side]?.id))
              return;
            const track = api?.press();
            if (track) {
              put(side, track);
            } else if (!api) patch({ library: true });
            break;
          }
          case "swap":
            bass();
            break;
          case "linkmarks":
            if (canLink) link();
            break;
          case "link": {
            if (!pair.includes(side)) {
              complain("Choose a pair that includes deck " + letter(side));
              break;
            }
            void send("link", { pair })
              .then(reload)
              .then(() => {
                patch({ guidance: true });
                complain("Saved cues and drops for " + pairLabel);
              })
              .catch(complain);
            break;
          }
        }
      }
    };
  });
  // Only on the website: the installed app keeps its library in view.
  const canSimplify =
    !desktopSetup &&
    !!s &&
    visit.simple(s, (invited && modal === "room") || rejoining(), simple);
  const chooseSimple = (on: boolean) => {
    rememberSimple(on);
    setSimple(on);
  };
  shortcuts.current = {
    down(e) {
      if (canSimplify && simple) return;
      if (
        s &&
        !s.review &&
        !modal &&
        !menu &&
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.code === "KeyK" &&
        !document.querySelector("dialog[open]")
      ) {
        e.preventDefault();
        if (!e.repeat) show("quick-find");
        return;
      }
      if (
        s?.record?.[2] &&
        !recording.performance &&
        !s.record[3] &&
        !modal &&
        !menu &&
        e.ctrlKey &&
        e.shiftKey &&
        e.code === "KeyC" &&
        !e.altKey &&
        !e.repeat &&
        !document.querySelector("dialog[open]") &&
        !(
          e.target instanceof HTMLElement &&
          e.target.matches("input,textarea,[contenteditable]")
        )
      ) {
        e.preventDefault();
        show("clip");
        return;
      }
      if (
        s &&
        !s.review &&
        !modal &&
        !menu &&
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        /^[1-4]$/.test(e.key) &&
        !document.querySelector("dialog[open],.menuList,.tempoMenu")
      ) {
        e.preventDefault();
        browser.current?.searchPane(+e.key - 1);
        return;
      }
      const deckKey = /^[alskdjqoeuwicvbnzm]$/i.test(e.key);
      const upper =
        deckKey && e.ctrlKey && e.altKey && !e.getModifierState("AltGraph");
      if (
        !s ||
        s.review ||
        modal ||
        menu ||
        e.metaKey ||
        (!upper && (e.altKey || e.ctrlKey)) ||
        e.repeat ||
        document.querySelector("dialog[open],.menuList,.tempoMenu")
      )
        return;
      const t = e.target as HTMLElement,
        k = e.key.toLowerCase();
      if (t instanceof HTMLElement && t.matches("input,select,textarea")) {
        if (k === "escape") {
          t.blur();
          return;
        }
        if (t.getAttribute("aria-label") === "Search") {
          if (k === "enter") {
            t.blur();
            return;
          }
          if (!["arrowdown", "arrowup"].includes(k)) return;
        } else if (!(
          t instanceof HTMLInputElement &&
          ["range", "checkbox"].includes(t.type) &&
          !k.startsWith("arrow")
        ))
          return;
      }
      const i = shortcutSide(k, e.shiftKey, upper);
      if (deckKey && !shown.includes(i)) return;
      const d = s.view.board.decks[i];
      const doIt = (op: string, v = 0) =>
        act(
          i,
          d,
          op,
          v,
          q(i) && ["play", "pause", "toggle_fader"].includes(op),
        );
      switch (k) {
        case "a":
        case "l":
          doIt(d.playing ? "pause" : "play");
          break;
        case "s":
        case "k":
          held.current.set(k, i);
          doIt("cue_on");
          break;
        case "d":
        case "j":
          cue(i);
          break;
        case "q":
        case "o":
          doIt("toggle_loop", 4);
          break;
        case "e":
        case "u":
          doIt("jump", -8);
          break;
        case "w":
        case "i":
          doIt("jump", 8);
          break;
        case "c":
        case "v":
        case "b":
        case "n":
          if (d.length) doIt("nudge", k === "c" || k === "b" ? -0.04 : 0.04);
          break;
        case "z":
        case "m":
          doIt("toggle_fader");
          break;
        case "[":
        case "]":
          doIt("cross", s.view.board.cross + (k === "]" ? 0.1 : -0.1));
          break;
        case "x":
          bass();
          break;
        case "1":
        case "2":
        case "3":
        case "4":
        case "5":
        case "6":
        case "7":
        case "8":
          if (+k > shown.length) return;
          put((+k - 1) as Side, browser.current?.track());
          break;
        case "f":
          searchActive();
          break;
        case "arrowup":
        case "arrowdown":
          browser.current?.move(k === "arrowdown" ? 1 : -1);
          break;
        case "?":
          show("help");
          break;
        default:
          return;
      }
      e.preventDefault();
    },
    up(e) {
      const k = e.key.toLowerCase(),
        i = held.current.get(k);
      if (i == null) return;
      held.current.delete(k);
      if (s && !s.review) act(i, s.view.board.decks[i], "cue_off");
    },
  };
  useEffect(() => {
    const down = (e: KeyboardEvent) => shortcuts.current.down(e);
    const up = (e: KeyboardEvent) => shortcuts.current.up(e);
    const blur = () =>
      held.current.forEach((_, key) => up(new KeyboardEvent("keyup", { key })));
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);
  async function run(label: string, work: () => Promise<unknown>) {
    if (busy) return;
    doing(label);
    try {
      await work();
    } catch (e) {
      complain(e);
    } finally {
      doing("");
    }
  }
  async function capture() {
    if (!s) return;
    await run(
      s.record ? "Saving recording" : "Starting recording",
      async () => {
        if (s.record) {
          const name = await send<string | null>("stop");
          // Null when the recording already stopped by itself.
          if (name) complain("Saved in Recordings · " + timeLabel(name));
        } else {
          const inputs = hasInputs(s.audio);
          const replay = recording.format !== "audio" && !inputs;
          const wav = recording.format !== "replay" || inputs;
          await send("start", { replay, wav });
          const left = minutesLeft(s.recordings?.free, replay, wav);
          const space =
            left != null && left < 60
              ? "Space for about " + left + " min of recording"
              : "";
          if (!replay || !wav)
            complain(
              (inputs
                ? "Recording WAV only · External input connected"
                : wav
                  ? "Recording WAV only"
                  : "Saving replay only") + (space && " · " + space),
            );
          else if (space) complain(space);
        }
      },
    );
  }
  async function open(key: string, confirmed?: Snapshot) {
    if (busy) return;
    say("");
    doing("Opening replay");
    try {
      const consent = confirmed
        ? {
            shared: !!confirmed.room && confirmed.room.role !== "solo",
            decks: confirmed.view.board.decks.map((d) => [
              d.id,
              d.rev,
              d.starts,
            ]),
          }
        : undefined;
      // The desk saves an open recording once it is sure the review opens.
      const result = await send<Review>("review", { key, consent });
      try {
        applyPendingLabel(localStorage, result);
      } catch {
        complain("Couldn’t save the set range. Check Edit set.");
      }
      history(result);
      close();
    } finally {
      doing("");
    }
  }
  async function retry() {
    await run("Restoring cues", async () => {
      await send("retry", { wav: false });
      history(undefined);
      complain("Offline practice · Saving a new replay");
    });
  }
  function folder() {
    if (s?.importing.active) {
      show(
        s.importing.provider
          ? "linked-libraries"
          : s.importing.folder
            ? "folders"
            : "xml",
      );
      return;
    }
    void readFolder().catch(complain);
  }
  if (!s)
    return (
      <div className="boot">
        <Logo /> Selecta <small>{notice || "Opening decks…"}</small>
      </div>
    );
  const { view, room, review, record: active } = s;
  const b = view.board;
  const space = s.recordings?.active_free;
  const leftReview = () => history(undefined);
  const browseTakes = () => show("takes");
  const live = !!room && room.role !== "solo" && !review;
  const session = live ? room.group : undefined;
  const DJs =
    session?.people.filter((p) => p.live && p.access !== "listener") ?? [];
  const nDJs = DJs.length;
  const listener = live && !!listening(s);
  const roomLeader = session?.timing.leader;
  const attention = session?.ballot
    ? "Vote"
    : session?.timing.proposal?.target === room?.role &&
        session?.timing.proposal?.step === "offered"
      ? "Lead?"
      : "";
  const songs = b.decks.map((d, i) => {
    const file = analyzed[i] ?? byId.get(d.id);
    const card =
      room?.group?.decks[i] ??
      (review ? meta?.notes?.tracks.find((t) => t.id === d.id) : undefined);
    const track =
      (!file || file.unavailable) && card?.id === d.id
        ? roomTrack(card, d)
        : file;
    if (!review || !track) return track;
    const saved = meta?.notes?.phrases?.findLast(
      (p) =>
        p.side === i &&
        p.id === d.id &&
        p.rev === d.rev &&
        p.at <= review.cursor,
    );
    return {
      ...track,
      phraseReadOnly: true,
      phrases: saved?.markers,
      primary_drop: saved?.primary,
    };
  });
  if (canSimplify && simple)
    return (
      <>
        <ListenDesk s={s} songs={songs} showDecks={() => chooseSimple(false)} />
        {modal === "room" && room && !ended && (
          <RoomSetup close={close} s={s} lib={lib} />
        )}
        {live && room.online && <RoomToast room={room} hidden={!!notice} />}
        {notice && (
          <div className="toast" role="status" onClick={() => say("")}>
            {notice}
          </div>
        )}
        <DeskAnalytics snapshot={s} layout="listen" />
      </>
    );
  const focus = Number(modal.slice(-1)) as Side;
  const [x, y] = pair;
  const both = b.decks[x].playing && b.decks[y].playing;
  const leader = b.decks[y].playing && !b.decks[x].playing ? y : x;
  const follow = leader === x ? y : x;
  const ahead =
    live && !both && b.decks[leader].playing
      ? (q(follow) ? room.lead_ms / 2 + 5 : room.lead_ms) +
        (room.role === "friend" ? room.rtt_ms * 0.5 : 0)
      : 0;
  function untilDrop(side: Side) {
    const deck = b.decks[side],
      song = songs[side];
    if (song?.phrases === undefined)
      return deck.marks.drop > 0 ? s?.drop?.[side] : null;
    const at = song.primary_drop;
    if (at == null || deck.jog?.frames || deck.jog?.touch || deck.jog?.reverse)
      return null;
    const loop = deck.loop_out > deck.loop_in;
    if (loop && at >= deck.loop_out) return null;
    const distance =
      at -
      deck.pos +
      (loop && at < deck.pos && at >= deck.loop_in
        ? deck.loop_out - deck.loop_in
        : 0);
    return (distance * deck.marks.bpm) / bpm(b, side);
  }
  const w = untilDrop(leader),
    z = untilDrop(follow);
  const wait =
    w != null && z != null
      ? (w - z - 48 * ahead) / ((4 * 48000 * 60) / bpm(b, leader))
      : null;
  const prompt =
    wait == null
      ? "Check marks or loop"
      : both
        ? Math.abs(wait) < 0.05
          ? "Drops aligned"
          : beatsText(wait) + " apart"
        : (q(follow) ? wait > 0 && wait <= 0.25 : Math.abs(wait) < 0.05)
          ? "Start " + letter(follow) + " now"
          : letter(follow) +
            (wait > 0 ? " in " : " late by ") +
            beatsText(wait);
  const can = (i: Side) =>
    !!canRequestLoad((s.plan || b).decks[i], s) &&
    !review &&
    !s.checking?.[i] &&
    !external(s.audio, i);
  const loadTrack = (i: Side, id?: string, align?: boolean) => {
    if (id !== undefined && !can(i)) {
      complain(
        review
          ? "Exit review before loading a track"
          : loadBlock((s.plan || b).decks[i], s, i),
      );
      return;
    }
    const t =
      id && (id.startsWith("room:") || isComputer(id))
        ? browser.current?.roomDrop(id)
        : deckTrack(id, byId, lib.catalog?.native_ids, () =>
            browser.current?.track(),
          );
    if (id !== undefined && !t) {
      complain("Could not find that track. Drop it again");
      return;
    }
    return put(i, t, align === false ? "paused" : align ? "drop" : undefined);
  };
  const stacked = mode === "stack" && layout.detail;
  const order = deckOrder(shown, layout.mirror, layout.flipRows);
  const deck = (i: Side) => (
    <Strip
      trackActions={(song, at) => showTrackMenu({ song, at })}
      key={(review?.key || "live") + i}
      s={s}
      i={i}
      song={songs[i]}
      songs={songs}
      jumps={
        s.pads.pages[i]
          ? (lib.catalog?.jumps2 ?? alternateJumps)
          : (lib.catalog?.jumps ?? standardJumps)
      }
      settings={(page) => {
        editPage(page);
        show("jumps");
      }}
      cues={() => {
        if (songs[i]?.remote)
          return complain(
            "Cue points are stored with your own copy of the track",
          );
        show(("cues" + i) as Panel);
      }}
      edit={() => show(("edit" + i) as Panel)}
      cue={cue}
      layout={layout}
      stacked={stacked}
      load={loadTrack}
      dropFiles={dropFiles}
      canLoad={can(i)}
      replacement={
        replace?.side === i
          ? {
              title: replace.song.title,
              cancel: () => askReplace(undefined),
              confirm: (mute: boolean) => {
                askReplace(undefined);
                const now = latest.current;
                if (
                  !now ||
                  now.review ||
                  now.room?.invite !== replace.invite ||
                  now.checking?.[i] ||
                  external(now.audio, i)
                )
                  return;
                if (mute && isLocked(controlKey(i, "fader"))) {
                  complain("Channel fader is locked to hardware.");
                  return;
                }
                if (autoMix.on) autoMix.toggle();
                smartPicks.current.delete(i);
                dropped.current.delete(i);
                const pending =
                  prepareLoad && replace.align
                    ? armDrop(dropped.current, i, replace.song, now)
                    : undefined;
                void load(
                  i,
                  replace.song,
                  now,
                  false,
                  false,
                  {
                    before: replace.before,
                    mute: mute || !!pending?.mute,
                  },
                  false,
                  pending?.start === "beginning" &&
                    pending.leader == null &&
                    now.room?.role === "solo",
                )
                  .then((id) => {
                    if (pending && typeof id === "string") pending.id = id;
                  })
                  .catch((error) => {
                    if (dropped.current.get(i) === pending)
                      dropped.current.delete(i);
                    complain(error);
                  });
              },
            }
          : undefined
      }
      quant={!!q(i)}
      setQuant={() => issue("midi_view", { side: i, quant: !q(i) })}
    />
  );
  const splitProps = { layout, mode, patch };
  const link = () =>
    send("link", { pair })
      .then(reload)
      .then(() => {
        patch({ guidance: true });
        complain("Saved cues and drops for " + pairLabel);
      })
      .catch(complain);
  const canLink = !!b.decks[x].length && !!b.decks[y].length;

  const viewChoices: View[] = ["stack", "mix", "browse"];
  const presetIcon = {
    keyboard: "keyboard",
    controller: "midi",
    review: "takes",
    practice: "loop",
  } as const;
  const views = ["Stacked waveforms", "Waveforms in decks", "Large library"];
  const beatportPanel = (initial: EntryPoint, back: () => void) => (
    <Suspense fallback={null}>
      <Beatport
        close={back}
        onLoad={modal === "beatport" ? loadFromBeatport : undefined}
        nextDeck={firstFreeDeck(s, shown)}
        inRoom={!!s.room?.group}
        initial={initial}
        reload={reload}
        lib={lib}
        checking={
          lib.generation == null ||
          (!!openNative && !lib.native && !sourceError)
        }
        camelot={layout.camelot}
      />
    </Suspense>
  );
  const desk = (
    <OpenSampler.Provider value={review ? null : editSample}>
      <DeskProviders s={s} preset={preset} shown={shown}>
        <TextScale.Provider value={textSize.scale}>
          <MixProvider board={b} songs={songs} played={playedRows}>
            {!review &&
              b.decks.map(
                (deck, i) =>
                  deck.length > 0 && (
                    <BufferHints
                      key={i}
                      deck={deck}
                      side={i as Side}
                      song={songs[i]}
                      room={room ?? undefined}
                    />
                  ),
              )}
            <OpenBeatport.Provider value={openBeatport}>
              {trackMenu && (
                <TrackOptions
                  at={trackMenu.at}
                  song={trackMenu.song}
                  close={() => showTrackMenu(undefined)}
                  source=""
                  lib={lib}
                  can={[can(0), can(1), can(2), can(3)]}
                  put={(side, t) =>
                    side === undefined
                      ? put(undefined, t)
                      : loadTrack(side, t.id)
                  }
                  rename={(id) => {
                    showTrackMenu(undefined);
                    setNewList(id);
                  }}
                />
              )}
            </OpenBeatport.Provider>
            {newList && (
              <ListEdit
                lists={lib.catalog?.playlists}
                job={{ action: "create", id: newList }}
                close={() => setNewList(undefined)}
              />
            )}
            <main
              className={[
                mode,
                modal === "mapping" ? "mapping" : "",
                review ? "reviewMode" : "",
                layout.labels ? "" : "noLabels",
                layout.values ? "values" : "",
                live ? "shared" : "",
                listener ? "listening" : "",
                layout.library || review ? "" : "full",
                layout.mixer ? "" : "externalMixer",
                stacked ? "stacking" : "",
              ].join(" ")}
              data-decks={shownCount}
              style={style}
              onContextMenu={(event) => {
                const target = event.target;
                if (
                  !(target instanceof Element) ||
                  target.closest(
                    "dialog,.preferences,input:not([type=range]),textarea,select",
                  )
                )
                  return;
                const pane: Pane | undefined = target.closest(".wave,.stacked")
                  ? "Waves"
                  : target.closest(".deck")
                    ? "Decks"
                    : target.closest(".mixer")
                      ? "Mixer"
                      : target.closest(".crate")
                        ? "Library"
                        : target.closest(".timeline")
                          ? "Review"
                          : undefined;
                if (pane) {
                  event.preventDefault();
                  preferences(pane);
                }
              }}
            >
              <DeckHints />
              <Caption
                s={s}
                update={update}
                openUpdates={() => show("updates")}
              >
                <MenuBar
                  items={{
                    File: [
                      {
                        name: "Settings…",
                        id: "settings",
                        icon: "settings",
                        run: openSettings,
                      },
                      {
                        name: "Music folders…",
                        run: openMusic,
                        icon: "folder",
                        unavailable: !!review,
                      },
                      {
                        name: "Import folders & playlists…",
                        run: () => show("folders"),
                        icon: "library",
                        unavailable: !!review,
                      },
                      {
                        name: "Open recording",
                        run: browseTakes,
                        icon: "takes",
                      },
                      {
                        name: "Audio outputs",
                        run: () => show("audio"),
                        icon: "speaker",
                      },
                      {
                        name: "MIDI Learn…",
                        run: () => show("mapping"),
                        icon: "midi",
                      },
                      {
                        name: "Controller settings…",
                        id: "midi-settings",
                        run: () => show("midi"),
                        icon: "midi",
                      },
                    ],
                    View: [
                      ...(on("stage")
                        ? [
                            {
                              name: "Visuals",
                              run: () =>
                                window.dispatchEvent(new Event("open-visuals")),
                            },
                          ]
                        : []),
                      ...presets.map((p) => ({
                        name: presetNames[p],
                        selected: preset === p,
                        unavailable: !!review,
                        run: () => selectPreset(p),
                      })),
                      ...viewChoices.map((v, i) => ({
                        name: views[i],
                        selected: v === mode,
                        run: () => selectView(v),
                      })),
                      {
                        name: "Control heatmap…",
                        run: () => show("heatmap"),
                      },
                      {
                        name: "Customize layout…",
                        run: () => preferences("Decks"),
                        icon: "settings",
                      },
                      {
                        name: "Library",
                        selected: layout.library,
                        unavailable: !!review,
                        run: () => patch({ library: !layout.library }),
                      },
                      {
                        name: "Text size…",
                        run: () => show("text"),
                        id: "text-settings",
                        icon: "text",
                      },
                      {
                        name: s.headset
                          ? "Headset display · On"
                          : "Headset display…",
                        id: "headset-display",
                        hidden: !on("steamvr"),
                        run: () => show("headset"),
                        icon: "headset",
                      },
                      {
                        name: layout.locked
                          ? "Unlock layout sizes"
                          : "Lock layout sizes",
                        icon: layout.locked ? "unlock" : "lock",
                        run: () => patch({ locked: !layout.locked }),
                      },
                      {
                        name: "Reset this view",
                        unavailable: layout.locked,
                        icon: "reset",
                        run: () => patch(presetDefaults(preset, mode)),
                      },
                    ],
                    Decks: [
                      {
                        name: "Sampler…",
                        icon: "pads",
                        unavailable: !!review,
                        run: () =>
                          editSample({ id: browser.current?.track()?.id }),
                      },
                      ...shown.map((i) => ({
                        name: "Load selection on " + letter(i),
                        key: String(i + 1),
                        unavailable: !can(i) || !layout.library,
                        run: () => loadTrack(i),
                      })),
                      {
                        name: "Link marks · " + pairLabel,
                        icon: "link",
                        unavailable: !canLink || !!review,
                        run: link,
                      },
                      {
                        name: "Double countdown",
                        selected: layout.guidance,
                        run: () => patch({ guidance: !layout.guidance }),
                      },
                      {
                        name: "Beat jump pads…",
                        icon: "pads",
                        unavailable: !!review,
                        run: () => show("jumps"),
                      },
                      {
                        name: "Waveform settings…",
                        icon: "waves",
                        run: () => preferences("Waves"),
                      },
                      {
                        name: "Mixer settings…",
                        icon: "settings",
                        run: () => preferences("Mixer"),
                      },
                    ],
                    Library: [
                      ...(desktopSetup
                        ? [
                            {
                              name: "Sharing…",
                              run: () => openSharing("all"),
                              unavailable: !!review,
                            },
                          ]
                        : []),
                      {
                        name: "Start new history",
                        id: "reset-play-history",
                        unavailable: !played.size,
                        run: () => {
                          sessionPlays.clear();
                          setPlayed(sessionPlays.ids);
                          complain("New play history started");
                        },
                      },
                      ...(browserMusic.selectaVault
                        ? [
                            {
                              name: "Selecta Vault…",
                              id: "vault",
                              run: browserMusic.selectaVault,
                              unavailable: !!busy || !!review,
                            },
                          ]
                        : []),
                      {
                        name: "Music folders…",
                        id: "music-folders-open",
                        icon: "folder",
                        run: openMusic,
                        unavailable: !!review,
                      },
                      {
                        name: "Import folder once…",
                        id: "import",
                        icon: "folder",
                        run: folder,
                        unavailable: !!busy || !!review,
                      },
                      {
                        name: "Import folders & playlists…",
                        id: "folders",
                        icon: "library",
                        run: () => show("folders"),
                        unavailable: !!busy || !!review,
                      },
                      {
                        name: "Search…",
                        icon: "search",
                        key: "Ctrl+K",
                        unavailable: !!review,
                        run: () => show("quick-find"),
                      },
                      {
                        name: "Find track",
                        icon: "search",
                        key: "F",
                        unavailable: !!review,
                        run: searchActive,
                      },
                      {
                        name: "Rekordbox…",
                        id: "xml",
                        icon: "link",
                        unavailable: !!review,
                        run: () => show("xml"),
                      },
                      {
                        name: "Music libraries…",
                        id: "linked-libraries",
                        icon: "library",
                        unavailable: !!review,
                        run: () => show("linked-libraries"),
                      },
                      {
                        name: "Beatport…",
                        id: "beatport-open",
                        icon: "disc",
                        unavailable: !!review,
                        run: () => openBeatport(),
                      },
                      {
                        name: "Selecta online playlists…",
                        id: "selecta-open",
                        icon: "playlist",
                        unavailable: !!review,
                        run: () => show("selecta"),
                      },
                      ...splits.map((n) => ({
                        name: splitNames[n],
                        icon: n,
                        unavailable: !!review,
                        run: () => {
                          patch({ library: true });
                          requestAnimationFrame(() =>
                            browser.current?.split(n),
                          );
                        },
                      })),
                      {
                        name: "Library settings…",
                        icon: "columns",
                        run: () => preferences("Library"),
                      },
                    ],
                    Session: [
                      {
                        name: live
                          ? "Private session"
                          : "Invite or join a friend",
                        icon: "room",
                        run: () => show("room"),
                        unavailable: !!review,
                      },
                      {
                        name: "VRDex events and profile…",
                        id: "vrdex-open",
                        icon: "link",
                        run: () => show("vrdex"),
                      },
                      {
                        name: active ? "Finish recording" : "Record",
                        hidden: automatic && !active,
                        icon: "rec",
                        unavailable: !!review,
                        run: capture,
                      },
                      {
                        name: recording.performance
                          ? "Switch to practice mode"
                          : "Switch to performance mode",
                        id: "performance-mode",
                        icon: "checkpoint",
                        run: () =>
                          recording.setPerformance(!recording.performance),
                        unavailable: !!review,
                      },
                      {
                        name: "Recording settings…",
                        id: "recording-settings",
                        icon: "settings",
                        run: () => menuOpen(true),
                      },
                      {
                        name: "Recordings",
                        icon: "takes",
                        run: browseTakes,
                      },
                    ],
                    Help: [
                      ...(desktopSetup
                        ? [
                            {
                              name: "First-time setup…",
                              run: () => {
                                stepSetup(1);
                                show("setup");
                              },
                            },
                          ]
                        : []),
                      {
                        name: "Keyboard and practice",
                        icon: "keyboard",
                        run: () => show("help"),
                        key: "?",
                      },
                      {
                        name: "Diagnostics…",
                        icon: "waves",
                        run: () => show("diagnostics"),
                      },
                      {
                        name: "Open logs folder",
                        icon: "folder",
                        run: () =>
                          void send("log", { action: "open" }).catch(complain),
                      },
                      {
                        name: "Version and updates…",
                        icon: "update",
                        run: () => show("updates"),
                      },
                      ...(desktopSetup || analyticsConfigured
                        ? [
                            {
                              name: "Usage analytics…",
                              icon: "shield" as const,
                              run: () => show("usage"),
                            },
                          ]
                        : []),
                      {
                        name: "Privacy",
                        icon: "shield",
                        run: () => void send("privacy_page").catch(complain),
                      },
                    ],
                    ...developmentMenu(),
                  }}
                />
                <ProfileControl
                  room={live ? room : undefined}
                  openProfile={() => show("vrdex")}
                  openSettings={openSettings}
                />
                <Reactions />
                {review ? (
                  <>
                    <span className="badge amber">Read-only</span>
                    <button
                      className="primary"
                      data-id="leave-review"
                      onClick={() =>
                        send("offline").then(leftReview).catch(complain)
                      }
                    >
                      <Icon name="back" />
                      Back to decks
                    </button>
                    <button
                      className="bare"
                      onClick={retry}
                      data-id="retry"
                      data-hint="Loads these tracks at their saved cues and starts a new replay recording"
                    >
                      Mix it again
                    </button>
                  </>
                ) : (
                  <>
                    <ReactionMenu />
                    {canSimplify && (
                      <button
                        data-id="simple-view"
                        className="simpleView"
                        onClick={() => chooseSimple(true)}
                      >
                        Show simple view
                      </button>
                    )}
                    <button
                      data-id="room"
                      aria-description={
                        room?.online && nDJs
                          ? DJs.map((p) => roleName(p.role, session)).join(", ")
                          : undefined
                      }
                      className={
                        "bare room " + (live && room.online ? "online" : "")
                      }
                      onClick={() => show("room")}
                    >
                      {room?.online && session && nDJs > 0 ? (
                        <RoomFaces DJs={DJs} group={session} />
                      ) : (
                        <Icon name={live ? "people" : "room"} size={18} />
                      )}
                      {!live ? (
                        "B2B"
                      ) : session ? (
                        <span>
                          {!room.online
                            ? session.phase
                            : listener
                              ? "Listening"
                              : nDJs + (nDJs === 1 ? " DJ" : " DJs")}
                          {room.online &&
                            session.settings?.listed === "Listed" &&
                            " · Public"}
                        </span>
                      ) : (
                        roleName(room.role) + (room.online ? "" : " · waiting")
                      )}
                      {!!attention && room?.online && (
                        <span className="roomAttention">{attention}</span>
                      )}
                    </button>
                    {live && session && !ended && (
                      <button
                        className="bare roomLeader"
                        onClick={() => show("room")}
                      >
                        <Icon name="clock" size={14} />
                        <span data-hint-clip>
                          {session.timing.hosted
                            ? "Hosted by Selecta"
                            : roomLeader
                              ? "Leader · " +
                                (roomLeader === room.role
                                  ? "You"
                                  : roleName(roomLeader, session))
                              : "Choose leader"}
                        </span>
                      </button>
                    )}
                    {s.recordings && !listener && (
                      <RecordingMode
                        prefix="toolbar"
                        performance={recording.performance}
                        setPerformance={recording.setPerformance}
                      />
                    )}
                    {s.recordings && !listener && recording.performance && (
                      <PerformanceClock {...performanceTimer} />
                    )}
                    {browserMusic.selectaRecorder && (
                      <browserMusic.selectaRecorder />
                    )}
                    {(!automatic || (active && !s.recordings?.automatic)) && (
                      <button
                        data-id={active ? "capture" : "record"}
                        disabled={!!busy}
                        className={
                          "captureButton " + (active ? "recording" : "")
                        }
                        onClick={capture}
                        aria-description={
                          active
                            ? "Stop and save on this computer."
                            : hasInputs(s.audio)
                              ? "Record the stereo mix with external inputs."
                              : recording.format === "both"
                                ? "Save replay and stereo mix."
                                : recording.format === "audio"
                                  ? "Save the stereo mix only."
                                  : "Save the replay only."
                        }
                      >
                        <Icon name={active ? "stop" : "rec"} size={14} fill />{" "}
                        {active ? "Stop " + clock(active[0]) : "Record"}
                      </button>
                    )}
                    {active && <LiveFlag disabled={active[3] || !!busy} />}
                    {active?.[2] && !recording.performance && (
                      <button
                        className="bare liveClip"
                        data-id="clip-live"
                        aria-label="Clip recording"
                        data-hint="Clip recording · Ctrl + Shift + C"
                        disabled={active[3] || !!busy}
                        onClick={() => show("clip")}
                      >
                        <Icon name="cut" size={16} />
                        <span>Clip</span>
                      </button>
                    )}
                  </>
                )}
                <nav>
                  {on("stage") && <Visuals monitorHost={monitorHost} />}
                  <label
                    className="presetPicker"
                    data-hint={presetNames[preset]}
                  >
                    <Icon name={presetIcon[preset]} size={17} />
                    <select
                      aria-label="Display preset"
                      data-id="display-preset"
                      value={preset}
                      disabled={!!review}
                      onChange={(e) => selectPreset(e.target.value as Preset)}
                    >
                      {presets.map((p) => (
                        <option key={p} value={p}>
                          {presetNames[p]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    className="bare"
                    aria-label="Recordings"
                    data-id="takes"
                    data-agent="takes"
                    disabled={!!busy}
                    onClick={browseTakes}
                  >
                    <Icon name="takes" size={18} />
                    <span>Recordings</span>
                  </button>
                  <button
                    className="bare"
                    data-id="audio"
                    data-agent="audio"
                    aria-label="Audio outputs"
                    onClick={() => show("audio")}
                  >
                    <Icon name="speaker" size={18} />
                    <span>
                      Audio
                      {s.obs && (
                        <b
                          className={
                            "obsStatus" + (s.obs.connected ? " active" : "")
                          }
                        >
                          OBS
                        </b>
                      )}
                    </span>
                  </button>
                  <button
                    className="bare"
                    aria-label={
                      browserMusic.selectaMidi
                        ? "Connect controller"
                        : "MIDI Learn"
                    }
                    data-id={
                      browserMusic.selectaMidi ? "browser-midi" : "map-decks"
                    }
                    onClick={() =>
                      show(browserMusic.selectaMidi ? "midi" : "mapping")
                    }
                  >
                    <Icon name="midi" size={19} />
                    <span>MIDI</span>
                  </button>
                  {s.agent_enabled && (
                    <button
                      className="bare agentActive"
                      onClick={() => {
                        closePrefs();
                        setSettings("privacy");
                      }}
                    >
                      Agent on
                    </button>
                  )}
                  <button
                    className={
                      "bare layoutButton " + (customize ? "chosen" : "")
                    }
                    data-hint="Customize layout"
                    aria-description="Right-click a section to change it."
                    aria-label="Customize layout"
                    data-id="viewPrefs"
                    data-agent="viewPrefs"
                    onClick={() => preferences(customize ? undefined : "Decks")}
                  >
                    <Icon name="settings" size={18} />
                    <span>Layout</span>
                  </button>
                  <button
                    className="bare layoutLock"
                    data-id="layout-lock"
                    data-agent="layout-lock"
                    aria-pressed={layout.locked}
                    aria-label={
                      layout.locked
                        ? "Unlock layout sizes"
                        : "Lock layout sizes"
                    }
                    onClick={() => patch({ locked: !layout.locked })}
                  >
                    <Icon name={layout.locked ? "lock" : "unlock"} size={15} />
                  </button>
                </nav>
              </Caption>
              <div className="performance">
                {stacked && (
                  <div className="stacked" ref={setMonitorHost}>
                    {order.map((i) => (
                      <div
                        key={i + "-" + b.decks[i].id}
                        className={cssSide(i)}
                        onDragOver={(e) => {
                          if (!owned(s, i)) {
                            e.currentTarget.classList.remove("dropWave");
                            e.preventDefault();
                            e.stopPropagation();
                            e.dataTransfer.dropEffect = "none";
                            return;
                          }
                          if (
                            hasFiles(e.dataTransfer)
                              ? can(i)
                              : acceptsTrack(e.dataTransfer, i)
                          ) {
                            e.preventDefault();
                            e.dataTransfer.dropEffect = "copy";
                            if (can(i))
                              e.currentTarget.classList.add("dropWave");
                          }
                        }}
                        onDragLeave={(e) => {
                          if (
                            !e.currentTarget.contains(
                              e.relatedTarget as Node | null,
                            )
                          )
                            e.currentTarget.classList.remove("dropWave");
                        }}
                        onDrop={(e) => {
                          e.currentTarget.classList.remove("dropWave");
                          if (!owned(s, i)) {
                            e.preventDefault();
                            e.stopPropagation();
                            return;
                          }
                          if (hasFiles(e.dataTransfer)) {
                            e.preventDefault();
                            dropFiles(i, e.dataTransfer, can(i), !e.altKey);
                            return;
                          }
                          if (!acceptsTrack(e.dataTransfer, i)) return;
                          e.preventDefault();
                          loadTrack(
                            i,
                            e.dataTransfer.getData(musicType),
                            !e.altKey,
                          );
                        }}
                      >
                        <Wave
                          board={b}
                          songs={songs}
                          d={waveDeck(b.decks[i], room?.group?.decks[i])}
                          song={songs[i]}
                          preparing={
                            !!room?.group?.decks[i] &&
                            room.group.decks[i]?.id === b.decks[i].id &&
                            !room.group.decks[i]?.pages
                          }
                          i={i}
                          view={layout}
                          stacked
                          playhead={headPercent / 100}
                          readonly={!owned(s, i)}
                          error={loadError(s, i)}
                          load={can(i) ? () => loadTrack(i) : undefined}
                        />
                        {!layout.locked && b.decks[i].id && (
                          <PlayheadGrip
                            value={headPercent}
                            preview={setHeadDraft}
                            commit={(playhead) => patch({ playhead })}
                          />
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {stacked && (layout.library || review) && (
                  <LibraryDivider {...splitProps} upper />
                )}
                <div className="desk">
                  <div className="deckColumn">
                    {order.filter((_, n) => n % 2 === 0).map(deck)}
                  </div>
                  <Mixer
                    selectBus={show}
                    s={s}
                    layout={layout}
                    cue={cue}
                    phone={phone}
                    bass={bass}
                  />
                  <div className="deckColumn">
                    {order.filter((_, n) => n % 2 === 1).map(deck)}
                  </div>
                  {layout.agentMoves && <AgentFlashes list={s.agent_flash} />}
                </div>
              </div>
              {(layout.library || review) && <LibraryDivider {...splitProps} />}
              {review ? (
                meta ? (
                  <Timeline
                    key={meta.name}
                    s={s}
                    meta={meta}
                    songs={byId}
                    layout={layout}
                  />
                ) : (
                  <div className="loading">Opening timeline…</div>
                )
              ) : (
                layout.library && (
                  <OpenBeatport.Provider value={openBeatport}>
                    <DropPreviewProvider
                      openAudio={() => show("audio")}
                      shown={shown}
                      snapshot={s}
                      songs={analyzed}
                      liveLoad={liveLoad && !autoMix.on}
                    >
                      <Browser
                        checking={
                          openingSources ||
                          (!lib.songs.length &&
                            (readingLibrary || s.importing.active))
                        }
                        layoutSlot={layoutSlot}
                        bridge={browser}
                        lib={lib}
                        layout={layout}
                        ids={b.decks.map((d) => d.id).join("|")}
                        allowed={sides
                          .map((i) => +(shown.includes(i) && can(i)))
                          .join("")}
                        put={put}
                        xml={openXml}
                        music={openMusic}
                        shared={live}
                        preview={!!room?.online && !!room.group?.prefetch}
                        demo={loadExample}
                      />
                    </DropPreviewProvider>
                  </OpenBeatport.Provider>
                )
              )}
              <footer>
                {autoMix.visible && !review && (
                  <button
                    type="button"
                    data-id="auto-mix"
                    aria-pressed={autoMix.on}
                    className={autoMix.on ? "lit" : "bare"}
                    onClick={autoMix.toggle}
                    data-hint={
                      autoMix.on
                        ? "Stop automation and keep current levels"
                        : "Play one track and leave a deck free. Fade into each queued track over the final eight seconds."
                    }
                  >
                    {autoMix.on ? "Stop Auto Mix" : "Auto Mix"}
                  </button>
                )}
                {!review && (
                  <button
                    className="bare"
                    data-id="toggleLibrary"
                    data-agent="toggleLibrary"
                    aria-pressed={layout.library}
                    onClick={() => patch({ library: !layout.library })}
                  >
                    <Icon name="library" />
                    Library
                  </button>
                )}
                {layout.library && !review && (
                  <div className="libraryLayoutSlot" ref={setLayoutSlot} />
                )}
                <span className="state">
                  <i />
                  {review ? (
                    "Offline review"
                  ) : !live ? (
                    "Offline"
                  ) : room.online ? (
                    room.group ? (
                      <button
                        className="bare roomStatus"
                        onClick={() => show("room")}
                      >
                        {room.group.gaps
                          ? room.group.gaps +
                            (room.group.gaps === 1
                              ? " audio gap · "
                              : " audio gaps · ")
                          : ""}
                        {room.group.transfers.length
                          ? "Sharing audio"
                          : "In sync"}
                      </button>
                    ) : (
                      "Connected · " + room.rtt_ms.toFixed(0) + " ms round trip"
                    )
                  ) : (
                    session?.phase || "Waiting for a friend"
                  )}
                </span>
                {live && !!s.late && <b className="bad">{s.late} late moves</b>}
                {layout.detail && (
                  <Zoom layout={layout} patch={patch} maximum={maximumZoom} />
                )}
                {!review && (
                  <button
                    className="bare liveLoadToggle"
                    data-id="live-load"
                    aria-label="Live load"
                    aria-pressed={liveLoad}
                    data-hint={
                      liveLoad && autoMix.on
                        ? "Live load resumes when Auto Mix stops."
                        : liveLoad
                          ? muteLoad
                            ? "Start in sync with the fader down. Alt-drag to load paused."
                            : s.deck_settings.smart_load
                              ? "Start in sync. Dragging keeps the fader level, a double-click lowers it to zero. Alt-drag to load paused."
                              : "Start in sync at the current fader level. Alt-drag to load paused."
                          : assisted
                            ? "Tracks load paused at your preferred start. Click to start in sync."
                            : "Click to start new tracks in sync with the mix."
                    }
                    onClick={() => changeLive(!liveLoad)}
                  >
                    Live load
                    <span aria-hidden="true">{liveLoad ? "On" : "Off"}</span>
                  </button>
                )}
                <MarkMix playing={b.decks.some((deck) => deck.playing)} />
                {!review && layout.link && (
                  <div className="pair">
                    <select
                      aria-label="Decks to link"
                      value={pair.join()}
                      onChange={(e) => pickPair(e.target.value)}
                    >
                      {pairOptions.map((p) => (
                        <option key={p.join()} value={p.join()}>
                          {p.map(letter).join(" + ")}
                        </option>
                      ))}
                    </select>
                    <button
                      className="bare"
                      disabled={!canLink}
                      data-id="link"
                      data-hint="Saves both cues and drop marks"
                      onClick={link}
                    >
                      <Icon name="link" size={14} />
                      Link marks
                    </button>
                    {!live &&
                      lib.links.some((l) =>
                        l.ids.every((id) => byId.has(id)),
                      ) && (
                        <label
                          className="savedPairs"
                          data-hint={"Load saved pair on decks " + pairLabel}
                        >
                          <Icon name="loadPair" size={15} />
                          <span>Saved pairs</span>
                          <Icon name="down" size={12} />
                          <select
                            aria-label="Saved pairs"
                            value=""
                            onChange={(e) => recallPair(+e.target.value)}
                          >
                            <option value="" disabled>
                              Load on {pairLabel}
                            </option>
                            {lib.links.map(
                              (l, n) =>
                                l.ids.every((id) => byId.has(id)) && (
                                  <option key={n} value={n}>
                                    {l.ids
                                      .map(
                                        (id) =>
                                          byId.get(id)?.title || "Missing",
                                      )
                                      .join(" × ")}
                                  </option>
                                ),
                            )}
                          </select>
                        </label>
                      )}
                  </div>
                )}
                {!review && layout.guidance && canLink && (
                  <button
                    className="bare guide"
                    onClick={() => patch({ guidance: false })}
                    data-hint="Hide countdown"
                  >
                    {prompt}
                    <Icon name="close" size={13} />
                  </button>
                )}
                <span className="grow" />
                {s.grids &&
                  !s.importing.active &&
                  !review &&
                  !live &&
                  !active && (
                    <button
                      className="bare"
                      data-id="grid-progress"
                      data-hint="Stop background analysis"
                      aria-description={s.grids.found + " tracks analyzed."}
                      onClick={() => issue("cancel_grids")}
                    >
                      {s.grids.paused ? "Analysis paused" : "Analyzing tracks"}{" "}
                      {s.grids.done}/{s.grids.total}
                      <Icon name="close" size={12} />
                    </button>
                  )}
                {s.importing.active && (
                  <button className="bare" onClick={folder}>
                    {s.importing.total
                      ? s.importing.completed.toLocaleString() +
                        " / " +
                        s.importing.total.toLocaleString()
                      : "Reading music…"}
                  </button>
                )}
                {on("stage") && <StreamAlert />}
                {active?.[3] ? (
                  <b className="bad" role="alert">
                    Saving interrupted recording…
                  </b>
                ) : active &&
                  (minutesLeft(space, active[1], active[2]) ?? 60) < 60 ? (
                  <b
                    role="status"
                    data-id="record-space"
                    style={{ color: "var(--amber)" }}
                  >
                    Space for {minutesLeft(space, active[1], active[2])} min
                    more
                  </b>
                ) : active && active[4] >= 2 * HZ ? (
                  <b
                    role="status"
                    data-id="writer-backlog"
                    style={{ color: "var(--amber)" }}
                    data-hint="The drive is behind. Keep the app open"
                  >
                    Recording buffered
                  </b>
                ) : null}
                {!review &&
                  (s.audio.choice.microphone ||
                    s.audio.choice.asio?.mic != null) && (
                    <>
                      <button
                        className={s.audio.local.mic ? "micOpen" : "bare"}
                        data-id={s.audio.local.mic ? "mute-mic" : "enable-mic"}
                        aria-pressed={!!s.audio.local.mic}
                        data-hint={
                          s.audio.local.mic
                            ? "Mute microphone"
                            : "Send microphone to master"
                        }
                        onClick={() =>
                          issue("local_audio", {
                            side: 0,
                            name: "mic",
                            value: s.audio.local.mic ? 0 : 1,
                          })
                        }
                      >
                        <Icon name="vocal" size={14} />
                        {s.audio.local.mic === 2
                          ? "Talkover"
                          : s.audio.local.mic
                            ? "Mic on"
                            : "Mic"}
                      </button>
                      {(s.audio.separate || s.audio.choice.speaker_cue) && (
                        <button
                          data-id="cue-mic"
                          aria-label="Cue microphone"
                          aria-pressed={!!s.audio.local.mic_cue}
                          data-hint="Cue microphone in headphones"
                          onClick={() =>
                            issue("local_audio", {
                              side: 0,
                              name: "miccue",
                              value: s.audio.local.mic_cue ? 0 : 1,
                            })
                          }
                        >
                          <Icon name="phones" size={14} />
                        </button>
                      )}
                    </>
                  )}
                <div
                  className={
                    "speakerLevel" +
                    (s.audio.local.speakers === 0 ? " silent" : "")
                  }
                >
                  <button
                    className="bare"
                    data-id="speaker-mute"
                    aria-label={
                      s.audio.local.speakers
                        ? "Mute speakers"
                        : "Unmute speakers"
                    }
                    aria-pressed={s.audio.local.speakers === 0}
                    data-hint={
                      s.audio.local.speakers
                        ? "Mute only this computer’s speakers"
                        : "Restore speaker level"
                    }
                    onClick={() => {
                      if (s.audio.local.speakers)
                        previousSpeakers.current = s.audio.local.speakers;
                      void issue(
                        "speakers",
                        {
                          value: s.audio.local.speakers
                            ? 0
                            : previousSpeakers.current,
                        },
                        "speakers",
                      );
                    }}
                  >
                    <Icon
                      name={s.audio.local.speakers ? "speaker" : "speakerOff"}
                      size={16}
                    />
                    <span>Speakers</span>
                  </button>
                  <input
                    type="range"
                    data-id="speaker-level"
                    min={0}
                    max={1000}
                    aria-label="Speaker level on this computer"
                    aria-valuetext={
                      s.audio.local.speakers
                        ? db(s.audio.local.speakers)
                        : "Muted"
                    }
                    data-hint={
                      "Speakers only · " +
                      (s.audio.local.speakers
                        ? db(s.audio.local.speakers)
                        : "Muted")
                    }
                    value={Math.round(Math.sqrt(s.audio.local.speakers) * 1000)}
                    onChange={(e) =>
                      void issue(
                        "speakers",
                        { value: (e.currentTarget.valueAsNumber / 1000) ** 2 },
                        "speakers",
                      )
                    }
                    onDoubleClick={() =>
                      void issue("speakers", { value: 1 }, "speakers")
                    }
                  />
                </div>
                {review ? (
                  <span>
                    Master peak {db(review.inspect.row.levels.master)}
                  </span>
                ) : (
                  <button
                    data-id="audio-settings"
                    className={
                      "bare audioDetail " + (s.audio.error ? "bad" : "")
                    }
                    onClick={() => show("audio")}
                    data-hint={s.audio.error ? undefined : s.audio.detail}
                  >
                    <Icon name="phones" size={14} />
                    {s.audio.error ||
                      (!s.audio.running
                        ? "Audio stopped"
                        : s.audio.separate
                          ? "Separate cue"
                          : s.audio.choice.speaker_cue
                            ? "Speaker cue"
                            : "Set up cue")}
                  </button>
                )}
                <button
                  className="bare"
                  data-hint="Keyboard shortcuts · ?"
                  onClick={() => show("help")}
                >
                  <Icon name="keyboard" size={17} />
                  <span>Shortcuts</span>
                </button>
              </footer>
              {settings && (
                <Settings
                  s={s}
                  section={settings}
                  at={settingAt}
                  select={setSettings}
                  close={() => setSettings(undefined)}
                  layout={layout}
                  patch={patch}
                  preview={(pane) => {
                    setSettings(undefined);
                    preferences(pane);
                  }}
                  preload={!lib.catalog?.previews_off}
                  onPreload={(enabled) =>
                    void send("previews", { enabled })
                      .then(reload)
                      .catch(complain)
                  }
                  show={show}
                  recording={recording}
                  notice={busy || notice}
                />
              )}
              {customize && (
                <LayoutPanel
                  allSettings={openSettings}
                  tab={customize}
                  go={preferences}
                  close={closePrefs}
                  layout={layout}
                  patch={patch}
                  view={mode}
                  selectView={selectView}
                />
              )}
              {menu && (
                <RecordingSettings
                  {...recording}
                  open={!!active}
                  external={hasInputs(s.audio)}
                  close={() => menuOpen(false)}
                />
              )}
              {s.recordings?.stopped && (
                <RecordStopped text={s.recordings.stopped} />
              )}
              <SharingHost active={!!session && !!room?.online} />
              {live && room.online && (
                <RoomToast room={room} hidden={!!(busy || notice || crashed)} />
              )}
              <ComputerCopies />
              {busy || notice ? (
                <div className="toast" role="status" onClick={() => say("")}>
                  {busy || notice}
                </div>
              ) : (
                crashed && (
                  <div
                    className="toast"
                    role="status"
                    data-id="crash-notice"
                    onClick={() => {
                      crash(false);
                      show("diagnostics");
                    }}
                  >
                    Selecta stopped unexpectedly last time. A crash report was
                    saved. Select to review and save a report.
                  </div>
                )
              )}
              {sample && !review && (
                <SampleEditor
                  s={s}
                  lib={lib}
                  initial={sample}
                  close={() => editSample(undefined)}
                />
              )}
              {(modal.startsWith("edit") || modal.startsWith("cues")) &&
                songs[focus] && (
                  <Edit
                    key={
                      modal + ":" + b.decks[focus].id + ":" + b.decks[focus].rev
                    }
                    d={b.decks[focus]}
                    i={focus}
                    snapshot={s}
                    song={songs[focus]!}
                    close={close}
                    updated={reload}
                    initialTab={modal.startsWith("edit") ? "grid" : "saved"}
                    phrases={layout.phrases}
                  />
                )}
              {modal === "jumps" && (
                <JumpSetup lib={lib} close={close} initial={jumpPage} />
              )}
              {modal === "setup" && desktopSetup && (
                <FirstRun
                  s={s}
                  lib={lib}
                  step={setupStep}
                  next={stepSetup}
                  open={(tool) => {
                    returnSetup.current = true;
                    if (tool === "beatport") openBeatport();
                    else show(tool);
                  }}
                  finish={() => {
                    finishSetup();
                    returnSetup.current = false;
                    close();
                  }}
                />
              )}
              {modal === "music" && (
                <Pop title="Music folders" close={close}>
                  <MusicFolders />
                </Pop>
              )}
              {modal === "folders" && (
                <FolderSetup progress={s.importing} close={close} />
              )}
              {modal === "linked-libraries" && (
                <LinkedLibraries
                  openRekordbox={() => show("xml")}
                  lib={lib}
                  progress={s.importing}
                  close={close}
                />
              )}
              {modal === "xml" && (
                <SourceSetup lib={lib} progress={s.importing} close={close} />
              )}
              {modal === "link-recording" && reference && (
                <LinkRecording
                  key={reference.id}
                  song={reference}
                  lib={lib}
                  close={close}
                  beatport={openBeatport}
                />
              )}
              {modal === "quick-find" && (
                <QuickFind
                  lib={lib}
                  keepInTray={s.deck_settings.keep_in_tray}
                  shown={shown}
                  close={close}
                  camelot={layout.camelot}
                  available={(i) =>
                    canRequestLoad((s.plan ?? s.view.board).decks[i], s) &&
                    !s.checking?.[i] &&
                    !external(s.audio, i)
                  }
                  load={(song, i) => put(i, song, "double")}
                  openPlaylist={openPlaylist}
                  openSetting={openSetting}
                />
              )}
              {modal === "takes" && (
                <Takes
                  close={close}
                  open={open}
                  s={s}
                  performance={recording.performance}
                  setPerformance={recording.setPerformance}
                />
              )}
              {modal === "clip" && <ClipEditor close={close} s={s} />}
              {room?.group && <ConfirmShare s={s} reload={reload} />}
              {modal === "room" && room && (
                <RoomSetup close={close} s={s} lib={lib} />
              )}
              {(modal === "audio" ||
                modal === "master" ||
                modal === "phones") && (
                <AudioSetup
                  initial={modal === "audio" ? "devices" : modal}
                  s={s}
                  close={close}
                />
              )}
              {modal === "midi" && (
                <Learn
                  s={s}
                  back={leftReview}
                  close={close}
                  choose={() => show("mapping")}
                />
              )}
              {modal === "mapping" && (
                <LearnDecks
                  s={s}
                  back={leftReview}
                  close={close}
                  settings={() => show("midi")}
                />
              )}
              {modal === "help" && <Help close={close} />}
              {modal === "text" && <TextSize size={textSize} close={close} />}
              {modal === "headset" && <Headset close={close} />}
              {modal === "updates" && (
                <Updates close={close} installed={!!hasProfile} />
              )}
              {modal === "diagnostics" && (
                <Diagnostics s={s} back={leftReview} close={close} />
              )}
              {desktopSetup && (
                <ControllerAudio
                  s={s}
                  ready={checkedSetup && !readingLibrary}
                  blocked={!!modal}
                  settle={settleAudio}
                />
              )}
              {desktopSetup && (
                <StartupRoom
                  s={s}
                  lib={lib}
                  blocked={
                    !!modal || readingLibrary || !!deskInvite(location.hash)
                  }
                  ready={checkedSetup && !readingLibrary && audioSettled}
                />
              )}
              <VoiceDock s={s} />
              <DeskAnalytics
                snapshot={s}
                layout={preset + "." + mode + "." + layout.transport}
              />
              <ControlHeatmap
                context={preset + "." + mode + "." + layout.transport}
                open={modal === "heatmap"}
                close={close}
              />
              {modal === "usage" && <Usage close={close} />}
              {modal === "vrdex" && <Vrdex close={close} />}
              {modal === "beatport" &&
                !review &&
                beatportPanel(entryPoint, close)}
              {modal === "selecta" && !review && (
                <Selecta
                  close={close}
                  reload={reload}
                  recording={beatportPanel}
                />
              )}
            </main>
            {live && room?.group && <RoomPointers room={room} />}
          </MixProvider>
        </TextScale.Provider>
      </DeskProviders>
    </OpenSampler.Provider>
  );
  return (
    <OpenTags.Provider value={reviewTags}>
      <PhysicalContext.Provider value={physical}>
        {desk}
      </PhysicalContext.Provider>
      {tagSelection.length > 0 && (
        <TagReview
          tracks={tagSelection}
          originals={songMap(rawLibrary.songs)}
          bindings={rawLibrary.catalog?.native_ids}
          close={() => reviewTags([])}
          saved={setTags}
        />
      )}
    </OpenTags.Provider>
  );
}
// The browser menu offers Copy image, Inspect and Reload. Keep it only for
// editing text. Panes and rows that have their own menu already opened it.
document.addEventListener("contextmenu", (e) => {
  if (
    !(e.target instanceof Element) ||
    (!e.target.closest("input:not([type=range]),textarea") &&
      !getSelection()?.toString())
  )
    e.preventDefault();
});
void loadFeatures().then(() => {
  if (on("stage")) void reconnectObs().catch(complain);
  createRoot(document.getElementById("root")!).render(
    <AlignmentProvider>
      <App />
      {"__TAURI_INTERNALS__" in window && <TrayPrompt />}
    </AlignmentProvider>,
  );
});
