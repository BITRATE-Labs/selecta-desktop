import { useState } from "react";
import { DeskAnalytics } from "../analytics-ui";
import { StartupRoom } from "../startup-room";
import { ControllerAudio } from "../controller-audio";
import { VoiceHost } from "../voice";
import { desktopSetup } from "../first-run";
import { getChosenSettingNames, touchSetting } from "../settings-store";
import { deskInvite } from "../room-link";
import { type Snapshot, type Library } from "../api";
import { useRecordingFormat } from "../recordings";
import { RoomSetup } from "../session";
import { ConfirmShare } from "../confirm-share";
import { Usage, UsageChoice } from "../usage";
import { Diagnostics } from "../diagnostics";
import { AboutSelecta, startUpdate, UpdateOffer } from "../updates";
import { WhatsNew } from "../whats-new";
import { Vrdex } from "../vrdex";
import { Headset } from "../headset";
import { useTextSize, TextSize } from "../display";
import { useLayout } from "../layout";
import { AudioSetup, Learn, Takes, Help } from "../panels";
import { EndSet } from "../end-set";
import { LearnDecks } from "../midi-learn";
import { ControllerOffer } from "../controller-upgrade";
import { JoinDj } from "../audience";
import { ClipEditor } from "../clip-editor";
import { rules } from "../settings-registry";

import type { Panel, ShowPanel } from "./panels";
import type { recordingCommands } from "./recording";

type PanelProps = { s: Snapshot; modal: Panel; close: () => void };
type SongTitle = (id: string) => string | undefined;

export function SessionDialogs({
  s,
  modal,
  close,
  open,
  recording,
  lib,
}: PanelProps & {
  open: ReturnType<typeof recordingCommands>["open"];
  recording: ReturnType<typeof useRecordingFormat>;
  lib: Library;
}) {
  const room = s.room;
  return (
    <>
      <EndSet lib={lib} s={s} recording={recording} open={open} close={close} />
      {modal === "takes" && (
        <Takes
          lib={lib}
          close={close}
          open={open}
          s={s}
          performance={recording.performance}
          setPerformance={recording.setPerformance}
        />
      )}
      {modal === "clip" && <ClipEditor close={close} s={s} />}
      {room?.group && <ConfirmShare s={s} />}
      <JoinDj />
      {modal === "room" && room && <RoomSetup close={close} s={s} lib={lib} />}
    </>
  );
}

export function AudioDialogs({
  s,
  modal,
  close,
  show,
  titleOf,
}: PanelProps & { show: ShowPanel; titleOf: SongTitle }) {
  const [learnTarget, startLearn] = useState<string>();
  return (
    <>
      {(modal === "audio" || modal === "master" || modal === "phones") && (
        <AudioSetup
          initial={modal === "audio" ? "devices" : modal}
          s={s}
          close={close}
        />
      )}
      <ControllerOffer s={s} ready={!modal} />
      {modal === "midi" && (
        <Learn
          s={s}
          title={titleOf}
          close={close}
          choose={(target) => {
            startLearn(target);
            show("mapping");
          }}
        />
      )}
      {modal === "mapping" && (
        <LearnDecks
          initial={learnTarget}
          s={s}
          title={titleOf}
          close={() => {
            startLearn(undefined);
            close();
          }}
          settings={() => {
            startLearn(undefined);
            show("midi");
          }}
        />
      )}
    </>
  );
}

export function HelpDialogs({
  s,
  modal,
  show,
  close,
  textSize,
  hasProfile,
  dataFolder,
  quiet,
  titleOf,
}: PanelProps & {
  show: ShowPanel;
  textSize: ReturnType<typeof useTextSize>;
  hasProfile?: boolean;
  dataFolder?: string;
  quiet: boolean;
  titleOf: SongTitle;
}) {
  return (
    <>
      {(modal === "help" || modal === "shortcuts") && (
        <Help edit={modal === "shortcuts"} close={close} />
      )}
      {modal === "text" && <TextSize size={textSize} close={close} />}
      {modal === "headset" && <Headset close={close} />}
      {modal === "updates" && (
        <AboutSelecta
          close={close}
          notes={() => show("whats-new")}
          update={() => {
            startUpdate();
            show("update-offer");
          }}
          diagnostics={() => show("diagnostics")}
          installed={!!hasProfile}
          dataFolder={dataFolder}
        />
      )}
      {modal === "update-offer" && <UpdateOffer s={s} close={close} />}
      {modal === "whats-new" && (
        <WhatsNew close={close} setup={() => show("features")} quiet={quiet} />
      )}
      {modal === "diagnostics" && (
        <Diagnostics s={s} title={titleOf} close={close} />
      )}
    </>
  );
}

export function Startup({
  s,
  lib,
  modal,
  checkedSetup,
  readingLibrary,
  audioSettled,
  usagePending,
  askUsage,
  settleAudio,
}: {
  s: Snapshot;
  lib: Library;
  modal: Panel;
  checkedSetup: boolean;
  readingLibrary: boolean;
  audioSettled: boolean;
  usagePending: boolean;
  askUsage: boolean;
  settleAudio: (settled: boolean) => void;
}) {
  return (
    <>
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
          blocked={!!modal || readingLibrary || !!deskInvite(location.hash)}
          ready={
            checkedSetup &&
            !readingLibrary &&
            audioSettled &&
            !usagePending &&
            !askUsage &&
            modal !== "usage-choice"
          }
        />
      )}
    </>
  );
}

// The listener and download pages use analytics without opening a desk.
const usageSettings = {
  chosen: getChosenSettingNames,
  touch: touchSetting,
  registry: rules,
};

export function DeskServices({
  s,
  modal,
  close,
  view: { preset, view: mode, layout },
}: PanelProps & { view: ReturnType<typeof useLayout> }) {
  return (
    <>
      <VoiceHost s={s} />
      <DeskAnalytics
        snapshot={s}
        layout={preset + "." + mode + "." + layout.transport}
        settings={usageSettings}
      />
      {modal === "usage" && <Usage close={close} />}
      {modal === "usage-choice" && <UsageChoice close={close} />}
      {modal === "vrdex" && <Vrdex close={close} />}
    </>
  );
}
