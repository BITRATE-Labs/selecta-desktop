import { PlacementHost } from "../track-placement";
import { usePlayableLibrary } from "../playable-library";
import type { SnapGesture } from "../snap-action";
import { SnapLines } from "../snap-line";
import { RoomPrompts } from "../room-theme";
import { PhysicalContext } from "../physical";
import { seen } from "../settings-store";
import { deskInvite } from "../room-link";
import { useStartMarks } from "../startup-marks";
import { useUpdateFlow } from "../updates";
import { useAutoMix } from "../use-auto-mix";
import { Assistant } from "../assistant/entry";
import { orderedChannels } from "../room-decks";
import { deckOrder, customPositions } from "../deck-order";
import { DeskProviders } from "../desk-providers";
import { RoomPointers } from "../pointers";
import { RoomMessages } from "../room-annotations";
import { here } from "../crate";
import { OwnPings, PaneMenu, useCanPing } from "../ping";
import { strokeMenu } from "../room-stroke-menu";
import { useAnalysis } from "../use-phrases";
import { browserMusic } from "../browser-music";
import {
  useState,
  useRef,
  useEffect,
  useCallback,
  useLayoutEffect,
  type ComponentProps,
  useMemo,
} from "react";
import {
  type Side,
  type Song,
  type Library,
  songMap,
  type Snapshot,
  type Review,
  send,
  complain,
} from "../api";
import { OpenSampler } from "../sample-editor";
import { libraryIndex } from "../library-parts";
import { Logo } from "../widgets";
import { type EntryPoint } from "../beatport";
import { TextScale } from "../display";
import { useExplorer } from "../explorer";
import { recoveryDeck } from "../deck-drop";
import { beatportFetcher } from "../beatport-load";
import { settingKeys } from "../settings-values";
import { setSettings as saveSettings } from "../settings-store";
import { type Found } from "../settings";
import { settings as settingRows } from "../settings-registry";
import { readFolder } from "../source";
import { MenuBar } from "../menus";
import { useProfiles } from "../profiles";
import { developmentMenu, developmentBuild } from "../flags";
import { DevelopmentBanner } from "../build-status";
import { canRequestLoad } from "../panels";
import { useSlide } from "../library-resize";
import { DeckHints } from "../deck-hints";
import { Caption, ProfileControl } from "../caption";
import { WindowTools } from "../window-tools";
import { Reactions } from "../audience";
import { MixProvider } from "../mix-context";
import { LibraryNotes } from "../library-note-card";
import { OpenTags } from "../tag-review";
import { PersonalTags } from "../track-tag-editor";

import { type Panel } from "./panels";
import { useKeyboard, useKeyState } from "./keyboard";
import { useController } from "./controller";
import { useLaunch, useSetup } from "./launch";
import { useLibrary, useLibraryRead } from "./library";
import { useSources } from "./sources";
import {
  useDeskFeed,
  usePaintedSnapshot,
  useTrial,
  useFeedState,
} from "./snapshot";
import { useLoads } from "./loads";
import { deckSongs, deckTracks } from "./deck-tracks";
import { dropTiming } from "./pair-countdown";
import { useRecording, recordingCommands } from "./recording";
import {
  useDeskView,
  useDeckHost,
  usePreferences,
  useDeckSelection,
  jumpToSetting,
  configurePane,
  deskClasses,
} from "./view";
import { mixerCommands } from "./mixer";
import { ReviewControls, RoomControls, RecordingControls } from "./transport";
import { DeskSearch, Navigation } from "../desk-navigation";
import { libraryForVaultChanged } from "../vault-state";
import { keepLibrary } from "../selecta-sync";
import { Footer, LibraryBar, Countdown, StatusBar } from "../desk-footer";
import { Strip } from "../deck";
import { deckStrips, StackedWaves, Workspace } from "./performance";
import { DeckCueHost } from "../deck-cue-menu";
import { TimelinePane, LibraryPane } from "./browser";
import { SettingsPanels, RecordingPanels, Notices } from "./settings";
import { DeckEditors, ImportPanels, SearchPanel } from "./editors";
import {
  SessionDialogs,
  AudioDialogs,
  HelpDialogs,
  Startup,
  DeskServices,
} from "./dialogs";
import { ProviderDialogs } from "./providers";
import { PersonMenus } from "../person-menu";
import { FriendsPane } from "../friends-pane";
import { FriendNotices } from "../friend-notices";
import { onFriendsOpen, openFriends } from "../friend-circle";
import type { AppMenus } from "../main";
import {
  useListener,
  useEndedRoom,
  listenerMode,
  roomState,
  Listener,
} from "./room";
import { useLoadChoices, useHistory, useExample } from "./load-state";
import { useTrackMenu, TrackMenu, DeckBuffers } from "./track-menu";
import { LibraryEditor } from "./library-editor";
import { OpenDeck, OpenTrack } from "../track-handle";
import { TrackSharing } from "../share-track";

function useLibraryTabs(
  { layout, patch }: ReturnType<typeof useDeskView>["view"],
  modal: Panel,
  setPanel: (panel: Panel) => void,
  review: Snapshot["review"],
) {
  const { shown: browsing, slide } = useSlide(layout.library);
  const cloudOpen = modal === "selecta";
  // Account and Vault shortcuts can also arrive while the library is folded.
  useLayoutEffect(() => {
    if (cloudOpen && !layout.library && !review) patch({ library: true }, true);
  }, [cloudOpen, layout.library, patch, review]);
  useEffect(() => onFriendsOpen(() => patch({ library: true }, true)), [patch]);
  const selectLibrary = (tab: "library" | "cloud") => {
    const cloud = tab === "cloud";
    const fold = layout.library && cloud === cloudOpen;
    if (cloud && !fold) setPanel("selecta");
    else if (cloudOpen) setPanel("");
    if (fold || !layout.library) patch({ library: !fold });
  };
  return { browsing, slide, cloudOpen, selectLibrary };
}

export function App({
  menus,
  settingsWarning,
}: {
  menus: AppMenus;
  settingsWarning: string;
}) {
  const trackMenu = useTrackMenu();
  const canPing = useCanPing();
  const [paneMenu, setPaneMenu] =
    useState<Pick<ComponentProps<typeof PaneMenu>, "pane" | "at">>();
  const [s, set] = useState<Snapshot>();
  const collection = useLibrary(s);
  const { lib: collectionLibrary, rawLibrary, library } = collection;
  const lib = usePlayableLibrary(collectionLibrary, !!s && !s.review);
  const [reference, linkRecording] = useState<Song>();
  const [tagSelection, reviewTags] = useState<Song[]>([]);
  const setup = useSetup();
  const {
    stepSetup,
    returnSetup,
    checkedSetup,
    incomingRoom,
    setIncomingRoom,
  } = setup;
  const listenerView = useListener();
  const [libraryHost, setLibraryHost] = useState<HTMLElement | null>(null);
  const [modal, setPanel] = useState<Panel>(() =>
      deskInvite(location.hash) ? "room" : "",
    ),
    [notice, say] = useState(""),
    [crashed, crash] = useState(false),
    [meta, history] = useState<Review>();
  // Menu, search, preferences and the account shortcut all come through here.
  const show = useCallback((panel: Panel) => {
    if (
      (panel === "selecta" || panel === "beatport") &&
      browserMusic.selectaService
    ) {
      setPanel("");
      browserMusic.selectaService(panel);
      return;
    }
    setPanel(panel);
  }, []);
  useEffect(() => {
    if (modal) seen(modal);
  }, [modal]);
  useEffect(() => {
    if (!incomingRoom || modal) return;
    show("room");
    setIncomingRoom("");
  }, [incomingRoom, modal, setIncomingRoom, show]);
  useEffect(() => {
    send<boolean>("log", { action: "crashed" }).then((last) => {
      crash(last);
      window.setTimeout(() => crash(false), 20000);
    }, complain);
  }, []);
  const [entryPoint, selectBeatport] = useState<EntryPoint>({});
  const openBeatport = useCallback(
    (request: EntryPoint = {}) => {
      selectBeatport(request);
      show("beatport");
    },
    [show],
  );
  const [busy, doing] = useState("");
  const recorder = useRecording(s, lib, modal, busy);
  const { recording } = recorder;
  const previousSpeakers = useRef(1);
  const snapGesture = useRef<SnapGesture | undefined>(undefined);
  const [menu, menuOpen] = useState(false);
  const {
    view: deskView,
    shown,
    shownCount,
    pairOptions,
    maximumZoom,
    textSize,
    stacked,
  } = useDeskView(s, lib, meta);
  const { layout, patch, style, preset, expandLibrary } = deskView;
  const prefs = usePreferences();
  const profiles = useProfiles(s);
  const { customize, preferences, settings, setSettings, openSettings } = prefs;
  const selection = useDeckSelection(pairOptions);
  const { pair, editSample, editPage } = selection;
  const { browsing, slide, cloudOpen, selectLibrary } = useLibraryTabs(
    deskView,
    modal,
    setPanel,
    s?.review,
  );
  const openXml = useCallback(() => show("xml"), [show]);
  const openLibraries = useCallback(() => show("linked-libraries"), [show]);
  const openMusic = useCallback(() => show("music"), [show]);
  const closePrefs = useCallback(() => preferences(undefined), [preferences]);
  const {
    q,
    reviewing,
    navigate,
    monitorHost,
    setMonitorHost,
    browser,
    headPercent,
    setHeadDraft,
    layoutSlot,
    setLayoutSlot,
    latest,
  } = useDeckHost(s, layout, show);
  const byId = songMap(lib.songs);
  const autoMix = useAutoMix(s, lib, shown);
  const analyzed = useAnalysis(s, byId);
  const {
    liveLoad,
    previewLive,
    muteLoad,
    prepareLoad,
    physical,
    dropped,
    changeLive,
  } = useLoadChoices(s, analyzed, autoMix);
  const { mixHistory, sessionPlays, played, setPlayed, playedRows } =
    useHistory(lib);
  const { request, readingLibrary, audioSettled, settleAudio, reload } =
    useLibraryRead(collection, latest);
  const { newest } = collection;
  const downloadTrack = useMemo(
    () => beatportFetcher(newest, reload),
    [newest, reload],
  );
  const { put, replacement, navigateLoad, origins, cancelStarts } = useLoads(
    s,
    latest,
    browser,
    shown,
    mixHistory,
    dropped,
    prepareLoad,
    autoMix,
    { linkRecording, show, openBeatport, downloadTrack },
  );
  const dropFiles = useExplorer(latest, put, canRequestLoad);
  const close = useCallback(() => {
    show(returnSetup.current ? "setup" : "");
    returnSetup.current = false;
  }, [returnSetup, show]);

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
  const feed = useFeedState();
  const loadExample = useExample(latest, byId, lib, put);
  useEffect(() => {
    const refresh = () => reload({ whole: true });
    window.addEventListener("vault-library", refresh);
    return () => window.removeEventListener("vault-library", refresh);
  }, [reload]);
  useEffect(() => keepLibrary(rawLibrary), [rawLibrary]);
  // The check reads and compares everything. It can wait for the music.
  const playing = !!s && s.view.board.decks.some((d) => d.playing);
  const checked = useRef<Library>(undefined);
  useEffect(() => {
    if (playing || checked.current === lib) return;
    const timer = window.setTimeout(() => {
      checked.current = lib;
      libraryForVaultChanged();
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [lib, playing]);
  const { quiet, usagePending, askUsage } = useLaunch(
    setup,
    s,
    lib,
    readingLibrary,
    audioSettled,
    modal,
    show,
    { performance: recording.performance, settings, customize, menu },
  );
  const openUpdate = useCallback(() => show("update-offer"), [show]);
  useUpdateFlow(s, recording.performance, openUpdate);
  const { openingSources, sourceError, openNative, hasProfile } = useSources(
    lib,
    latest,
    request,
    reload,
  );
  useDeskFeed(feed, settingsWarning, {
    reload,
    library,
    sessionPlays,
    setPlayed,
    browser,
    navigate,
    say,
    set,
  });
  useStartMarks(!!s, !readingLibrary, !openingSources);
  usePaintedSnapshot(s);
  useTrial(s, lib, feed.launched);
  useEndedRoom(s, menuOpen, show);

  const mixer = mixerCommands(s, pair, autoMix, cancelStarts);
  const { cue, bass, playAll, stopAll } = mixer;
  const keyState = useKeyState();
  function openPlaylist(source: string) {
    close();
    if (!layout.library) patch({ library: true }, true);
    requestAnimationFrame(() => browser.current?.open(source));
  }
  const openSetting = (x: Found) => jumpToSetting(x, close, show, prefs);
  const searchActive = () => {
    if (!layout.library) patch({ library: true }, true);
    requestAnimationFrame(() => browser.current?.focus());
  };
  useController(
    navigate,
    { modal, menu, customize },
    { layout, patch, expandLibrary },
    maximumZoom,
    browser,
    byId,
    latest,
    {
      load: (side, track, state) => put(side, track, "midi", undefined, state),
      navigateLoad,
      snap: snapGesture,
      bass,
    },
  );
  const { simple, canSimplify, chooseSimple, simpleView } = listenerMode(
    listenerView,
    s,
    modal,
  );
  useKeyboard(
    keyState,
    s,
    {
      modal,
      menu,
      canSimplify,
      simple: simpleView,
      settings: !!settings,
      performance: recording.performance,
    },
    shown,
    browser,
    {
      settings() {
        if (settings) setSettings(undefined);
        else openSettings();
      },
      show,
      cue,
      bass,
      load: (i) => put(i, browser.current?.track()),
      search: searchActive,
    },
  );
  const { capture, open, retry } = recordingCommands(
    s,
    recording,
    busy,
    doing,
    say,
    history,
    close,
  );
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
        <WindowTools />
      </div>
    );
  const { view, room, review } = s;
  const b = view.board;
  const leftReview = () => history(undefined);
  const titleOf = (id: string) => byId.get(id)?.title;
  const browseTakes = () => show("takes");
  const { live, listener, joined, canEditTracks } = roomState(s);

  const songs = deckSongs(s, analyzed, byId, meta);
  const roomPrompts = (
    <RoomPrompts
      s={s}
      joined={!!joined}
      busy={!!modal}
      watching={listenerView.invited}
    />
  );
  if (simpleView)
    return (
      <>
        {roomPrompts}
        <Listener
          s={s}
          songs={songs}
          view={deskView}
          simple={simple}
          chooseSimple={chooseSimple}
          modal={modal}
          close={close}
          lib={lib}
          notice={notice}
          say={say}
        />
      </>
    );

  const { prompt, bothLoaded } = dropTiming(s, songs, pair, live, q);
  const tracks = deckTracks(s, lib, byId, browser, songs, { put, origins });
  const { can } = tracks;

  const channels = orderedChannels(
    s,
    shown,
    layout.deckOrder,
    layout.deckSlots,
  );
  const order =
    layout.deckOrder === "custom"
      ? channels
      : deckOrder(channels, layout.mirror, layout.flipRows);
  const strip = deckStrips({
    s,
    songs,
    layout,
    stacked,
    lib,
    show,
    cue,
    q,
    tracks,
    dropFiles,
    replacement,
    editPage,
    showTrackMenu: trackMenu.showTrackMenu,
  });
  const deck = (i: Side) => (
    <Strip key={(review?.key || "live") + i} {...strip(i)} />
  );

  const menuItems = {
    File: menus.fileMenu(show, openSettings),
    Profiles: profiles.items,
    View: menus.viewMenu(s, deskView, show, preferences, cloudOpen, () =>
      selectLibrary("library"),
    ),
    Decks: menus.decksMenu(
      reviewing,
      shown,
      deskView,
      tracks,
      show,
      preferences,
      () => editSample({ id: browser.current?.track()?.id }),
    ),
    Library: menus.libraryMenu(
      reviewing,
      busy,
      show,
      { played, sessionPlays, setPlayed },
      { openMusic, folder, searchActive, openBeatport },
      patch,
      browser,
      preferences,
    ),
    Session: menus.sessionMenu(
      s,
      live,
      busy,
      recorder,
      show,
      capture,
      menuOpen,
      browseTakes,
    ),
    Help: menus.helpMenu(show, stepSetup),
    ...developmentMenu(),
  };
  const status = busy || notice;
  const tags = {
    originals: songMap(collection.rawLibrary.songs),
    bindings: collection.rawLibrary.catalog?.native_ids,
    saved: collection.setTags,
    copies: (id: string) => libraryIndex(lib).copyGroups.get(id),
  };
  const renderHeader = () => (
    <>
      <Caption
        s={s}
        openUpdate={openUpdate}
        openNotes={() => show("whats-new")}
      >
        <MenuBar items={menuItems} />
        <ProfileControl
          room={live ? room : undefined}
          openProfile={() => show("vrdex")}
          openSettings={openSettings}
        >
          {!review && <DeskSearch show={show} />}
        </ProfileControl>
        <Reactions />
        {review ? (
          <ReviewControls
            leftReview={leftReview}
            retry={retry}
            waiting={review.timeline_loading}
          />
        ) : (
          <>
            <RoomControls
              s={s}
              show={show}
              listener={listener}
              canSimplify={canSimplify}
              chooseSimple={chooseSimple}
            />
            <RecordingControls
              s={s}
              listener={listener}
              recorder={recorder}
              busy={busy}
              capture={capture}
              playAll={playAll}
              stopAll={stopAll}
              show={show}
            />
          </>
        )}
        <Navigation
          s={s}
          view={deskView}
          prefs={prefs}
          monitorHost={monitorHost}
          busy={busy}
          browseTakes={browseTakes}
          show={show}
          closePrefs={closePrefs}
        />
      </Caption>
      <WindowTools openSettings={openSettings} />
      <DevelopmentBanner />
    </>
  );
  const renderLibrary = () => {
    if (review)
      return <TimelinePane s={s} meta={meta} byId={byId} layout={layout} />;
    return (
      browsing && (
        <LibraryPane
          s={s}
          shown={shown}
          analyzed={analyzed}
          can={can}
          liveLoad={previewLive}
          openBeatport={openBeatport}
          show={show}
          readingLibrary={readingLibrary}
          openingSources={openingSources}
          browser={{
            libraryHost: setLibraryHost,
            layoutSlot,
            latest,
            slide,
            bridge: browser,
            lib,
            layout,
            put,
            xml: openXml,
            libraries: openLibraries,
            music: openMusic,
            demo: loadExample,
          }}
        />
      )
    );
  };
  const desk = (
    <OpenSampler.Provider value={review ? null : editSample}>
      <DeskProviders
        s={s}
        preset={preset}
        shown={shown}
        mapping={modal === "mapping"}
      >
        <TextScale.Provider value={textSize.scale}>
          <MixProvider
            board={b}
            levels={s.view.levels}
            audio={s.audio}
            songs={songs}
            played={playedRows}
          >
            <SnapLines
              s={s}
              songs={songs}
              gesture={snapGesture}
              autoMix={autoMix.on}
            >
              <DeckBuffers s={s} songs={songs} />
              <TrackMenu
                selection={trackMenu}
                lib={lib}
                tracks={tracks}
                put={put}
                openBeatport={openBeatport}
                strip={strip}
                arrange={() => preferences("Decks")}
              />
              <main
                className={deskClasses(
                  deskView,
                  modal,
                  !!review,
                  live,
                  listener,
                  browsing,
                  stacked,
                )}
                data-decks={shownCount}
                data-development={developmentBuild() || undefined}
                style={style}
                onContextMenu={(event) =>
                  strokeMenu(event) ||
                  configurePane(event, (pane) =>
                    canPing
                      ? setPaneMenu({ pane, at: here(event) })
                      : preferences(pane),
                  )
                }
              >
                <DeckHints />
                <Workspace
                  tracks={tracks}
                  dropFiles={dropFiles}
                  s={s}
                  view={deskView}
                  stacked={stacked}
                  browsing={browsing}
                  order={order}
                  mixer={mixer}
                  show={show}
                  deck={deck}

                  header={renderHeader()}
                  footer={
                    <Footer browsing={browsing} review={review}>
                      <LibraryBar
                        s={s}
                        cloudOpen={cloudOpen}
                        selectLibrary={selectLibrary}
                        browsing={browsing}
                        view={deskView}
                        autoMix={autoMix}
                        setLayoutSlot={setLayoutSlot}
                        show={show}
                        maximumZoom={maximumZoom}
                        liveLoad={liveLoad}
                        muteLoad={muteLoad}
                        changeLive={changeLive}
                      />
                      {canEditTracks && (
                        <Assistant
                          settings={() =>
                            openSetting(
                              settingRows.find((x) => x.key === "assistant")!,
                            )
                          }
                          s={s}
                          lib={lib}
                          shown={shown}
                          songs={songs}
                          auto={autoMix}
                          put={put}
                          reload={reload}
                          setTags={collection.setTags}
                          played={playedRows}
                        />
                      )}
                      <Countdown
                        s={s}
                        view={deskView}
                        selection={selection}
                        pairOptions={pairOptions}
                        bothLoaded={bothLoaded}
                        prompt={prompt}
                      />
                      <StatusBar
                        s={s}
                        layout={layout}
                        show={show}
                        folder={folder}
                        previousSpeakers={previousSpeakers}
                      />
                    </Footer>
                  }
                  library={renderLibrary()}
                >
                  {stacked && (
                    <StackedWaves
                      s={s}
                      songs={songs}
                      view={deskView}
                      order={customPositions(order, layout.waveSlots)}
                      tracks={tracks}
                      dropFiles={dropFiles}
                      setMonitorHost={setMonitorHost}
                      headPercent={headPercent}
                      setHeadDraft={setHeadDraft}
                    />
                  )}
                </Workspace>
                <SettingsPanels
                  s={s}
                  prefs={prefs}
                  view={deskView}
                  show={show}
                  lib={lib}
                  reload={reload}
                  recording={recording}
                  notice={status}
                  closePrefs={closePrefs}
                />
                <RecordingPanels
                  s={s}
                  recording={recording}
                  menu={menu}
                  menuOpen={menuOpen}
                />
                <Notices
                  s={s}
                  notice={status}
                  say={say}
                  crashed={crashed}
                  crash={crash}
                  show={show}
                />
                <DeckEditors
                  s={s}
                  tags={tags}
                  lib={lib}
                  selection={selection}
                  modal={modal}
                  songs={songs}
                  close={close}
                  reload={reload}
                />
                {tagSelection.length > 0 && (
                  <LibraryEditor
                    tracks={tagSelection}
                    close={() => reviewTags([])}
                    tags={tags}
                    snapshot={s}
                    byId={byId}
                    songs={songs}
                    updated={reload}
                  />
                )}
                <ImportPanels
                  transport={{
                    style: layout.transport,
                    // Setup asks once, for every page.
                    change: (transport) =>
                      saveSettings(
                        Object.fromEntries(
                          settingKeys("view.transport").map((key) => [
                            key,
                            transport,
                          ]),
                        ),
                      ),
                  }}
                  s={s}
                  lib={lib}
                  modal={modal}
                  show={show}
                  close={close}
                  reference={reference}
                  openBeatport={openBeatport}
                  setup={setup}
                />
                <SearchPanel
                  view={{ layout, patch }}
                  items={menuItems}
                  openTab={(tab) => {
                    close();
                    closePrefs();
                    prefs.aimSetting(undefined);
                    setSettings(tab);
                  }}
                  s={s}
                  lib={lib}
                  modal={modal}
                  shown={shown}
                  close={close}
                  camelot={layout.camelot}
                  put={put}
                  openPlaylist={openPlaylist}
                  openSetting={openSetting}
                />
                <SessionDialogs
                  s={s}
                  modal={modal}
                  close={close}
                  open={open}
                  recording={recording}
                  lib={lib}
                />
                <AudioDialogs
                  s={s}
                  modal={modal}
                  close={close}
                  show={show}
                  titleOf={titleOf}
                />
                <HelpDialogs
                  s={s}
                  modal={modal}
                  show={show}
                  close={close}
                  textSize={textSize}
                  hasProfile={hasProfile}
                  dataFolder={lib.root}
                  quiet={quiet}
                  titleOf={titleOf}
                />
                <Startup
                  s={s}
                  lib={lib}
                  modal={modal}
                  checkedSetup={checkedSetup}
                  readingLibrary={readingLibrary}
                  audioSettled={audioSettled}
                  usagePending={usagePending}
                  askUsage={askUsage}
                  settleAudio={settleAudio}
                />
                <DeskServices
                  s={s}
                  modal={modal}
                  close={close}
                  view={deskView}
                />
                {!review && (
                  <>
                    <FriendsPane
                      host={libraryHost}
                      listen={(code) => {
                        // Like a room link that opens Selecta.
                        location.hash = code;
                      }}
                      openLibrary={openPlaylist}
                    />
                    <FriendNotices
                      s={s}
                      settings={openFriends}
                      openLibrary={openPlaylist}
                    />
                  </>
                )}
                <ProviderDialogs
                  libraryHost={layout.library ? libraryHost : null}
                  s={s}
                  modal={modal}
                  close={close}
                  openPlaylist={openPlaylist}
                  entryPoint={entryPoint}
                  loadFromBeatport={loadFromBeatport}
                  shown={shown}
                  lib={lib}
                  reload={reload}
                  openNative={openNative}
                  sourceError={sourceError}
                  camelot={layout.camelot}
                />
              </main>
            </SnapLines>
            {joined && <RoomPointers room={joined} />}
            {joined?.group && (
              <PersonMenus room={joined} group={joined.group} />
            )}
            <OwnPings room={joined} />
            {paneMenu && (
              <PaneMenu
                {...paneMenu}
                close={() => setPaneMenu(undefined)}
                arrange={() => preferences(paneMenu.pane)}
              />
            )}
            {joined && (
              <RoomMessages room={joined} decks={s.view.board.decks} />
            )}
          </MixProvider>
        </TextScale.Provider>
      </DeskProviders>
    </OpenSampler.Provider>
  );
  return (
    <>
      {roomPrompts}
      {profiles.dialog}
      <OpenTags.Provider value={reviewTags}>
        <PhysicalContext.Provider value={physical}>
          <PersonalTags lib={lib} review={!!review} refresh={reload}>
            <PlacementHost
              busy={!!modal || !!review}
              room={s.room?.invite}
              load={put}
            >
              <DeckCueHost
                decks={b.decks}
                songs={songs}
                modal={modal}
                show={show}
                enabled={canEditTracks}
                reload={reload}
              >
                <OpenTrack.Provider
                  value={canEditTracks ? trackMenu.showTrackMenu : null}
                >
                  <OpenDeck.Provider value={trackMenu.showTrackMenu}>
                    <TrackSharing room={s.room} enabled={canEditTracks}>
                      <LibraryNotes>{desk}</LibraryNotes>
                    </TrackSharing>
                  </OpenDeck.Provider>
                </OpenTrack.Provider>
              </DeckCueHost>
            </PlacementHost>
          </PersonalTags>
        </PhysicalContext.Provider>
      </OpenTags.Provider>
    </>
  );
}
