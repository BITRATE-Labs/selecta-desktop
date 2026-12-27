import "./app/styles";

import { analyticsConfigured } from "./analytics-ui";
import { openSharing } from "./sharing";
import { desktopSetup } from "./first-run";
import { openSettings, testingDefaults } from "./settings-store";
import { createRoot } from "react-dom/client";
import { type Side, type Snapshot, send, complain, letter } from "./api";
import noteLabels from "./notes/labels.json";
import { browserMusic } from "./browser-music";
import {
  presetNames,
  presets,
  resetView,
  useLayout,
  type Pane,
  type View,
} from "./layout";
import { AlignmentProvider } from "./align-wave";
import { type BrowserApi, splitNames, splits } from "./library";
import { MenuBar } from "./menus";
import { keys } from "./shortcuts";
import { buildKind, loadFeatures, on } from "./flags";
import { TrayPrompt } from "./tray-prompt";
import { SessionPlays } from "./session-plays";

import type { ComponentProps, RefObject } from "react";
import type { ShowPanel } from "./app/panels";
import type { useRecording } from "./app/recording";
import type { deckTracks } from "./app/deck-tracks";
import { App } from "./app/desk";

type Items = ComponentProps<typeof MenuBar>["items"][string];
type ViewControl = ReturnType<typeof useLayout>;
type Preferences = (pane: Pane) => void;
type Run = () => void;

function fileMenu(
  review: boolean,
  show: ShowPanel,
  openSettings: Run,
  openMusic: Run,
  browseTakes: Run,
): Items {
  return [
    {
      name: "Settings…",
      id: "settings",
      icon: "settings",
      key: keys.settings,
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
  ];
}

function viewMenu(
  s: Snapshot,
  { view: mode, layout, patch, preset, selectPreset, selectView }: ViewControl,
  show: ShowPanel,
  preferences: Preferences,
): Items {
  const review = s.review;
  const viewChoices: View[] = ["stack", "mix", "browse"];
  const views = ["Stacked waveforms", "Waveforms in decks", "Large library"];
  return [
    ...(on("stage")
      ? [
          {
            name: "Visuals",
            run: () => window.dispatchEvent(new Event("open-visuals")),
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
      name: s.headset ? "Headset display · On" : "Headset display…",
      id: "headset-display",
      hidden: !on("steamvr"),
      run: () => show("headset"),
      icon: "headset",
    },
    {
      name: layout.locked ? "Unlock layout sizes" : "Lock layout sizes",
      icon: layout.locked ? "unlock" : "lock",
      run: () => patch({ locked: !layout.locked }),
    },
    {
      name: "Reset this view",
      unavailable: layout.locked,
      icon: "reset",
      run: () => resetView(preset, mode),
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
    {
      name: "Sampler…",
      icon: "pads",
      unavailable: !!review,
      run: openSampler,
    },
    ...shown.map((i) => ({
      name: "Load selection on " + letter(i),
      key: String(i + 1),
      unavailable: !can(i) || !layout.library,
      run: () => loadTrack(i),
    })),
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
    ...(browserMusic.selectaComputer
      ? [
          {
            name: "My computer…",
            id: "visit-computer",
            run: browserMusic.selectaComputer,
            unavailable: !!busy || !!review,
          },
        ]
      : []),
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
      key: keys.search,
      unavailable: !!review,
      run: () => show("quick-find"),
    },
    {
      name: "Find track",
      icon: "search",
      key: keys.findTrack,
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
      name: "Selecta account…",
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
        patch({ library: true }, true);
        requestAnimationFrame(() => browser.current?.split(n));
      },
    })),
    {
      name: "Library settings…",
      icon: "columns",
      run: () => preferences("Library"),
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
      name: "Clip recording…",
      hidden: !active?.[2],
      icon: "cut",
      key: "Ctrl+Shift+C",
      unavailable: active?.[3] || !!busy,
      run: () => show("clip"),
    },
    {
      name: recording.performance
        ? "Switch to practice mode"
        : "Switch to performance mode",
      id: "performance-mode",
      icon: "checkpoint",
      run: () => recording.setPerformance(!recording.performance),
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
      icon: "keyboard",
      run: () => show("help"),
      key: keys.help,
    },
    {
      name: "Diagnostics…",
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
      id: "whats-new",
      icon: "info",
      run: () => show("whats-new"),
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
let settingsWarning = "";
void loadFeatures().then(async () => {
  testingDefaults(buildKind() === "testing");
  try {
    await openSettings();
  } catch (error) {
    settingsWarning = "Could not load settings. " + String(error);
  }
  createRoot(document.getElementById("root")!).render(
    <AlignmentProvider>
      <App menus={menus} settingsWarning={settingsWarning} />
      {"__TAURI_INTERNALS__" in window && <TrayPrompt />}
    </AlignmentProvider>,
  );
});
