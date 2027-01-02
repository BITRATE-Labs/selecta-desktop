import { openSheet } from "../voice-store";
import { SharingHost } from "../sharing";
import { RoomToast } from "../room-toast";
import { StreamNotice } from "../streaming";
import { UndoToast } from "../undo-toast";
import { wavOnly, type Snapshot, type Library, send, complain } from "../api";
import {
  useRecordingFormat,
  RecordingSettings,
  RecordStopped,
} from "../recordings";
import { Settings } from "../settings";
import { LayoutPanel, useLayout } from "../layout";

import type { ShowPanel } from "./panels";
import type { usePreferences } from "./view";

type Preferences = ReturnType<typeof usePreferences>;
type DeskView = ReturnType<typeof useLayout>;
type Recording = ReturnType<typeof useRecordingFormat>;

export function SettingsPanels({
  s,
  prefs: {
    settings,
    settingAt,
    setSettings,
    preferences,
    customize,
    openSettings,
  },
  view: { layout, patch, view: mode, selectView, resetView },
  show,
  lib,
  reload,
  recording,
  notice,
  closePrefs,
}: {
  s: Snapshot;
  prefs: Preferences;
  view: DeskView;
  show: ShowPanel;
  lib: Library;
  reload: () => Promise<void>;
  recording: Recording;
  notice: string;
  closePrefs: () => void;
}) {
  return (
    <>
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
            void send("previews", { enabled }).then(reload).catch(complain)
          }
          show={(panel) => {
            if (panel === "voice") return openSheet("settings");
            if (panel === "welcome" || panel === "mapping" || panel === "midi")
              setSettings(undefined);
            show(panel);
          }}
          recording={recording}
          notice={notice}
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
          resetView={resetView}
        />
      )}
    </>
  );
}

export function RecordingPanels({
  s,
  recording,
  menu,
  menuOpen,
}: {
  s: Snapshot;
  recording: Recording;
  menu: boolean;
  menuOpen: (on: boolean) => void;
}) {
  const active = s.record;
  return (
    <>
      {menu && (
        <RecordingSettings
          {...recording}
          open={!!active}
          external={wavOnly(s)}
          close={() => menuOpen(false)}
        />
      )}
      {s.recordings?.stopped && <RecordStopped text={s.recordings.stopped} />}
    </>
  );
}

export function Notices({
  s,
  notice,
  say,
  crashed,
  crash,
  show,
}: {
  s: Snapshot;
  notice: string;
  say: (text: string) => void;
  crashed: boolean;
  crash: (on: boolean) => void;
  show: ShowPanel;
}) {
  const { room, review } = s;
  const live = !!room && room.role !== "solo" && !review;
  const session = live ? room.group : undefined;
  return (
    <>
      <SharingHost active={!!session && !!room?.online} />
      {live && room.online && (
        <RoomToast room={room} hidden={!!(notice || crashed)} />
      )}
      <StreamNotice />
      <UndoToast />
      {notice ? (
        <div className="toast" role="status" onClick={() => say("")}>
          {notice}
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
            Selecta crashed last time · View report
          </div>
        )
      )}
    </>
  );
}
