import { FeatureSteps } from "../feature-steps";
import { desktopSetup, FirstRun, finishSetup } from "../first-run";
import {
  type Song,
  type Side,
  type Snapshot,
  type Library,
  external,
} from "../api";
import { SampleEditor } from "../sample-editor";
import { QuickFind } from "../quick-find";
import { Pop } from "../widgets";
import { MusicFolders } from "../music-folders";
import { type EntryPoint } from "../beatport";
import { LinkRecording } from "../link-recording";
import { type Found } from "../settings";
import { JumpSetup } from "../pads";
import { Edit } from "../track-editor";
import type { TagSource } from "../tag-review";
import { LinkedLibraries } from "../linked-libraries";
import { SourceSetup, FolderSetup } from "../source";
import { canRequestLoad } from "../panels";

import type { Panel, ShowPanel } from "./panels";
import type { useDeckSelection } from "./view";
import type { useLoads } from "./loads";
import type { deckSongs } from "./deck-tracks";
import type { useSetup } from "./launch";

type Selection = ReturnType<typeof useDeckSelection>;

export function DeckEditors({
  s,
  tags,
  lib,
  selection: { sample, editSample, jumpPage },
  modal,
  songs,
  close,
  reload,
}: {
  s: Snapshot;
  tags: TagSource;
  lib: Library;
  selection: Selection;
  modal: Panel;
  songs: ReturnType<typeof deckSongs>;
  close: () => void;
  reload: () => Promise<void>;
}) {
  const { review } = s,
    b = s.view.board;
  const focus = Number(modal.slice(-1)) as Side;
  return (
    <>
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
            key={modal + ":" + b.decks[focus].id + ":" + b.decks[focus].rev}
            d={b.decks[focus]}
            i={focus}
            snapshot={s}
            tags={tags}
            song={songs[focus]!}
            close={close}
            updated={reload}
            initialTab={modal.startsWith("edit") ? "grid" : "saved"}
          />
        )}
      {modal === "jumps" && (
        <JumpSetup lib={lib} close={close} initial={jumpPage} />
      )}
    </>
  );
}

export function ImportPanels({
  s,
  lib,
  modal,
  show,
  close,
  reference,
  openBeatport,
  setup: { setupStep, stepSetup, returnSetup },
}: {
  s: Snapshot;
  lib: Library;
  modal: Panel;
  show: ShowPanel;
  close: () => void;
  reference?: Song;
  openBeatport: (entry?: EntryPoint) => void;
  setup: ReturnType<typeof useSetup>;
}) {
  return (
    <>
      {modal === "features" && desktopSetup && (
        <FeatureSteps close={close} notes={() => show("whats-new")} />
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
    </>
  );
}

export function SearchPanel({
  s,
  lib,
  modal,
  shown,
  close,
  camelot,
  put,
  openPlaylist,
  openSetting,
}: {
  s: Snapshot;
  lib: Library;
  modal: Panel;
  shown: Side[];
  close: () => void;
  camelot: boolean;
  put: ReturnType<typeof useLoads>["put"];
  openPlaylist: (source: string) => void;
  openSetting: (setting: Found) => void;
}) {
  return (
    <>
      {modal === "quick-find" && (
        <QuickFind
          lib={lib}
          keepInTray={s.deck_settings.keep_in_tray}
          shown={shown}
          close={close}
          camelot={camelot}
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
    </>
  );
}
