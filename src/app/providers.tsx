import { Suspense, lazy } from "react";
import { Empty } from "../empty";
import { type Song, type Side, type Snapshot, type Library } from "../api";
import { type EntryPoint } from "../beatport";
import { Selecta } from "../selecta";
import { SelectaSurface } from "../selecta-surface";
import { browserMusic } from "../browser-music";
import { firstFreeDeck } from "../panels";

import type { Panel } from "./panels";

const Beatport = lazy(() =>
  import("../beatport-panel").then((m) => ({ default: m.Beatport })),
);

export function ProviderDialogs({
  libraryHost,
  s,
  modal,
  close,
  openPlaylist,
  entryPoint,
  loadFromBeatport,
  shown,
  lib,
  reload,
  openNative,
  sourceError,
  camelot,
}: {
  libraryHost: HTMLElement | null;
  s: Snapshot;
  modal: Panel;
  close: () => void;
  openPlaylist: (key: string) => void;
  entryPoint: EntryPoint;
  loadFromBeatport: (song: Song) => void;
  shown: Side[];
  lib: Library;
  reload: () => Promise<void>;
  openNative?: boolean;
  sourceError: boolean;
  camelot: boolean;
}) {
  const review = s.review;
  const BrowserCloud = browserMusic.selectaCloudPane;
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
        linkedFailed={!!openNative && !lib.native && sourceError}
        camelot={camelot}
      />
    </Suspense>
  );
  return (
    <>
      {modal === "beatport" && !review && beatportPanel(entryPoint, close)}
      {modal === "selecta" &&
        !review &&
        libraryHost &&
        (BrowserCloud ? (
          <SelectaSurface host={libraryHost} close={close} signIn={false}>
            <Suspense
              fallback={<Empty state="busy" name="Opening Selecta Cloud…" />}
            >
              <BrowserCloud close={close} />
            </Suspense>
          </SelectaSurface>
        ) : (
          <Selecta
            libraryHost={libraryHost}
            close={close}
            reload={reload}
            recording={beatportPanel}
            catalog={lib.catalog}
            openPlaylist={openPlaylist}
          />
        ))}
    </>
  );
}
