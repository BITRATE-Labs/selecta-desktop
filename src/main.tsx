import { openFriends } from "./friend-circle";
import { setLogoSource } from "./dj-logo";
import { installDesktopInput } from "./desktop-input";
import "./app/styles";
import { DeskTheme } from "./theme";

import { analyticsConfigured } from "./analytics-ui";
import { openSharing } from "./sharing";
import { showPerformanceSetup } from "./performance-stream";
import { desktopSetup } from "./first-run";
import {
  getSetting,
  openSettings,
  setSetting,
  testingDefaults,
} from "./settings-store";
import { createRoot } from "react-dom/client";
import { type Side, type Snapshot, send, complain, letter } from "./api";
import noteLabels from "./notes/labels.json";
import { browserMusic } from "./browser-music";
import {
  presetNames,
  presets,
  useLayout,
  type Pane,
  type View,
} from "./layout";
import { AlignmentProvider } from "./align-wave";
import { type BrowserApi, splitNames, splits } from "./library";
import type { MenuItem } from "./menu-actions";
import { keys } from "./shortcuts";
import { buildKind, loadFeatures, on } from "./flags";
import { TrayPrompt } from "./tray-prompt";
import { SessionPlays } from "./session-plays";

import type { RefObject } from "react";
import type { ShowPanel } from "./app/panels";
import type { useRecording } from "./app/recording";
import type { deckTracks } from "./app/deck-tracks";
import { App } from "./app/desk";

type Items = MenuItem[];
type ViewControl = ReturnType<typeof useLayout>;
type Preferences = (pane: Pane) => void;
type Run = () => void;

function fileMenu(show: ShowPanel, openSettings: Run): Items {
  return [
    {
      name: "Settings…",
      id: "settings",
      icon: "settings",
      key: keys.settings,
      run: () => openSettings(),
    },
    {
      name: "Audio outputs",
      separate: true,
      find: "speakers routing headphones sound device",
      run: () => show("audio"),
      icon: "speaker",
    },
    {
      name: "Controller settings…",
      id: "midi-settings",
      run: () => show("midi"),
      icon: "midi",
    },
    {
      name: "MIDI Learn…",
      run: () => show("mapping"),
      icon: "midi",
    },
  ];
}

function viewMenu(
  s: Snapshot,
  {
    view: mode,
    layout,
    patch,
    preset,
    selectPreset,
    selectView,
    resetView,
  }: ViewControl,
  show: ShowPanel,
  preferences: Preferences,
  cloudOpen: boolean,
  toggleLibrary: () => void,
): Items {
  const review = s.review;
  const viewChoices: View[] = ["stack", "mix", "browse"];
  const views = ["Stacked waveforms", "Waveforms in decks", "Large library"];
  return [
    {
      name: "Customize layout…",
      run: () => preferences("Decks"),
      icon: "settings",
    },
    {
      name: "Text size…",
      run: () => show("text"),
      id: "text-settings",
      icon: "text",
    },
    ...presets.map((p) => ({
      name: presetNames[p],
      separate: p === presets[0] && "Display preset",
      selected: preset === p,
      unavailable: !!review,
      run: () => selectPreset(p),
    })),
    ...viewChoices.map((v, i) => ({
      name: views[i],
      separate: i === 0 && "View",
      selected: v === mode,
      run: () => selectView(v),
    })),
    {
      name: "Library",
      selected: layout.library && !cloudOpen,
      unavailable: !!review,
      run: toggleLibrary,
    },
    {
      name: "Friends",
      icon: "people",
      find: "people djs online requests share",
      hidden: !!browserMusic.selectaFiles,
      unavailable: !!review,
      run: openFriends,
    },
    {
      name: layout.locked ? "Unlock layout sizes" : "Lock layout sizes",
      separate: true,
      icon: layout.locked ? "unlock" : "lock",
      run: () => patch({ locked: !layout.locked }),
    },
    {
      name: preset === "review" ? "Reset Review" : "Reset this view",
      unavailable: layout.locked && preset !== "review",
      icon: "reset",
      run: resetView,
    },
    {
      name: "Visuals",
      hidden: !on("stage"),
      separate: true,
      find: "vj video streaming broadcast obs spout vrcdn twitch youtube kick rtmp",
      run: () => window.dispatchEvent(new Event("open-visuals")),
    },
    {
      name: s.headset ? "Headset display · On" : "Headset display…",
      id: "headset-display",
      hidden: !on("steamvr"),
      separate: !on("stage"),
      run: () => show("headset"),
      icon: "headset",
    },
  ];
}

function decksMenu(
  review: boolean,
  shown: Side[],
  { layout, patch }: ViewControl,
  { can, loadTrack }: ReturnType<typeof deckTracks>,
  show: ShowPanel,
  preferences: Preferences,
  openSampler: Run,
): Items {
  return [
    ...shown.map((i) => ({
      name: "Load selection on " + letter(i),
      key: keys.load(i),
      unavailable: !can(i) || !layout.library,
      run: () => loadTrack(i),
    })),
    {
      name: "Sampler…",
      separate: true,
      find: "samples pads sound bank",
      icon: "pads",
      unavailable: !!review,
      run: () => openSampler(),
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
      name: "Waveform layout…",
      separate: true,
      find: "waves layout appearance",
      icon: "waves",
      run: () => preferences("Waves"),
    },
    {
      name: "Mixer layout…",
      find: "mixer layout appearance",
      icon: "settings",
      run: () => preferences("Mixer"),
    },
  ];
}

function libraryMenu(
  review: boolean,
  busy: string,
  show: ShowPanel,
  {
    played,
    sessionPlays,
    setPlayed,
  }: {
    played: ReadonlySet<string>;
    sessionPlays: SessionPlays;
    setPlayed: (ids: ReadonlySet<string>) => void;
  },
  {
    openMusic,
    folder,
    searchActive,
    openBeatport,
  }: { openMusic: Run; folder: Run; searchActive: Run; openBeatport: Run },
  patch: ViewControl["patch"],
  browser: RefObject<BrowserApi | null>,
  preferences: Preferences,
): Items {
  return [
    {
      name: "Search…",
      icon: "search",
      key: keys.search,
      unavailable: !!review,
      run: () => show("quick-find"),
    },
    {
      name: "Find track",
      icon: "search",
      key: keys.findTrack,
      find: "filter library",
      unavailable: !!review,
      run: () => searchActive(),
    },
    {
      name: "Music folders…",
      id: "music-folders-open",
      separate: true,
      icon: "folder",
      run: () => openMusic(),
      unavailable: !!review,
    },
    {
      name: "Import folder once…",
      id: "import",
      find: "add tracks files",
      icon: "folder",
      run: () => folder(),
      unavailable: !!busy || !!review,
    },
    {
      name: "Import folders & playlists…",
      id: "folders",
      find: "add tracks files music",
      icon: "library",
      run: () => show("folders"),
      unavailable: !!busy || !!review,
    },
    ...(desktopSetup
      ? [
          {
            name: "Sharing…",
            find: "share playlists tracks computers",
            run: () => openSharing("all"),
            unavailable: !!review,
          },
        ]
      : []),
    ...(browserMusic.selectaComputer
      ? [
          {
            name: "My computer…",
            id: "visit-computer",
            find: "connect music",
            run: browserMusic.selectaComputer,
            unavailable: !!busy || !!review,
          },
        ]
      : []),
    {
      name: "Rekordbox…",
      separate: true,
      find: "import xml collection",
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
      name: "Selecta Cloud",
      id: browserMusic.selectaService ? "vault" : "selecta-open",
      find: "vault music playlists sign in account",
      icon: "cloud",
      unavailable: !!review || (!!browserMusic.selectaService && !!busy),
      run: () => show("selecta"),
    },
    ...([...splits, "fit"] as const).map((n) => ({
      name: splitNames[n],
      separate: n === splits[0],
      icon: n,
      unavailable: !!review,
      run: () => {
        patch({ library: true }, true);
        requestAnimationFrame(() => browser.current?.split(n));
      },
    })),
    {
      name: "Library layout…",
      find: "layout columns panes",
      icon: "columns",
      run: () => preferences("Library"),
    },
    {
      name: "Start new history",
      id: "reset-play-history",
      separate: true,
      unavailable: !played.size,
      run: () => {
        sessionPlays.clear();
        setPlayed(sessionPlays.ids);
        complain("New play history started");
      },
    },
  ];
}

function sessionMenu(
  s: Snapshot,
  live: boolean,
  busy: string,
  { recording, automatic }: ReturnType<typeof useRecording>,
  show: ShowPanel,
  capture: Run,
  menuOpen: (open: boolean) => void,
  browseTakes: Run,
): Items {
  const { review, record: active } = s;
  return [
    {
      name: live ? "Private session" : "Invite or join a friend",
      find: "room b2b host join invite",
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
      separate: true,
      hidden: automatic && !active,
      icon: "rec",
      unavailable: !!review,
      run: () => capture(),
    },
    {
      name: "Clip recording…",
      find: "save excerpt",
      hidden: !active?.[2],
      icon: "cut",
      key: keys.clip,
      unavailable: active?.[3] || !!busy,
      run: () => show("clip"),
    },
    {
      name: recording.performance
        ? "Switch to practice mode"
        : "Switch to performance mode",
      separate: automatic && !active,
      id: "performance-mode",
      icon: "checkpoint",
      run: (gesture) =>
        recording.setPerformance(!recording.performance, gesture),
      unavailable: !!review,
    },
    {
      name: "Performance setup…",
      find: "visuals stream go live obs spout",
      hidden: !on("stage"),
      icon: "checklist",
      run: showPerformanceSetup,
      unavailable: !!review,
    },
    {
      name: "Recording settings…",
      separate: true,
      id: "recording-settings",
      icon: "settings",
      run: () => menuOpen(true),
    },
    {
      name: "Recordings",
      find: "open recording review takes history",
      unavailable: !!busy,
      icon: "takes",
      run: () => browseTakes(),
    },
  ];
}

function helpMenu(show: ShowPanel, stepSetup: (step: 1 | 2) => void): Items {
  return [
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
      name: "Keyboard shortcuts",
      find: "keys hotkeys help controls",
      icon: "keyboard",
      run: () => show("help"),
      key: keys.help,
    },
    {
      name: "Diagnostics…",
      separate: true,
      icon: "waves",
      run: () => show("diagnostics"),
    },
    {
      name: "Open logs folder",
      icon: "folder",
      run: () => void send("log", { action: "open" }).catch(complain),
    },
    {
      name: noteLabels.menu,
      separate: true,
      find: "changes release notes changelog change log",
      id: "whats-new",
      icon: "clock",
      run: () => show("whats-new"),
    },
    {
      name: "About Selecta…",
      id: "about-selecta",
      find: "version check updates github source code",
      icon: "info",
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
  ];
}

const menus = {
  fileMenu,
  viewMenu,
  decksMenu,
  libraryMenu,
  sessionMenu,
  helpMenu,
};
export type AppMenus = typeof menus;

if (desktopSetup) {
  installDesktopInput();
  setLogoSource((ref) => {
    const [slug, id] = ref.split("/");
    return send<string>("vrdex_picture", { slug, id, logo: true });
  });
}
let settingsWarning = "";
void loadFeatures().then(async () => {
  testingDefaults(buildKind() === "testing");
  try {
    await openSettings();
    // Choose before the first frame, including a session that starts recording
    // immediately. A manual change during the set lasts until the next launch.
    const mode = getSetting("record.startMode");
    if (mode !== "last")
      setSetting("record.performance", mode === "performance", undefined, true);
  } catch (error) {
    settingsWarning = "Could not load settings. " + String(error);
  }
  createRoot(document.getElementById("root")!).render(
    <AlignmentProvider>
      <DeskTheme />
      <App menus={menus} settingsWarning={settingsWarning} />
      {"__TAURI_INTERNALS__" in window && <TrayPrompt />}
    </AlignmentProvider>,
  );
});
