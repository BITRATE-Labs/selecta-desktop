import { Empty } from "../empty";
import { useAnalysis } from "../use-phrases";
import {
  type Song,
  sides,
  type Side,
  type Snapshot,
  type Review,
} from "../api";
import { OpenBeatport, type EntryPoint } from "../beatport";
import { Browser } from "../library";
import { Timeline } from "../review";
import { withDjs } from "../room-control";
import { RoomProfiles } from "../source-row";
import { DropPreviewProvider } from "../drop-preview";

import type { ComponentProps } from "react";
import type { ShowPanel } from "./panels";
import type { deckTracks } from "./deck-tracks";

type BrowserProps = ComponentProps<typeof Browser>;
type LibraryProps = {
  s: Snapshot;
  shown: Side[];
  analyzed: ReturnType<typeof useAnalysis>;
  can: ReturnType<typeof deckTracks>["can"];
  liveLoad: boolean;
  openBeatport: (entry?: EntryPoint) => void;
  show: ShowPanel;
  readingLibrary: boolean;
  openingSources: boolean;
  browser: Pick<
    BrowserProps,
    | "libraryHost"
    | "layoutSlot"
    | "latest"
    | "slide"
    | "bridge"
    | "lib"
    | "layout"
    | "put"
    | "xml"
    | "libraries"
    | "music"
    | "demo"
  >;
};

export function LibraryPane({
  s,
  shown,
  analyzed,
  can,
  liveLoad,
  openBeatport,
  show,
  readingLibrary,
  openingSources,
  browser,
}: LibraryProps) {
  const { room, review } = s,
    b = s.view.board,
    lib = browser.lib;
  const live = !!room && room.role !== "solo" && !review;
  const session = live ? room.group : undefined;
  // Tracks are sent ahead to other DJs only. Without them this computer reads.
  const shared = live && withDjs(room);
  return (
    <OpenBeatport.Provider value={openBeatport}>
      <DropPreviewProvider
        openAudio={() => show("audio")}
        shown={shown}
        snapshot={s}
        songs={analyzed}
        liveLoad={liveLoad}
      >
        <RoomProfiles people={session?.people}>
          <Browser
            checking={
              openingSources ||
              (!lib.songs.length && (readingLibrary || s.importing.active))
            }
            {...browser}
            ids={b.decks.map((d) => d.id).join("|")}
            allowed={sides.map((i) => +(shown.includes(i) && can(i))).join("")}
            shared={shared}
            preview={shared && !!room.online && !!room.group?.prefetch}
          />
        </RoomProfiles>
      </DropPreviewProvider>
    </OpenBeatport.Provider>
  );
}

export function TimelinePane({
  s,
  meta,
  byId,
  layout,
}: {
  s: Snapshot;
  meta: Review | undefined;
  byId: Map<string, Song>;
  layout: BrowserProps["layout"];
}) {
  return meta && meta.name === s.review?.key ? (
    <Timeline key={meta.name} s={s} meta={meta} songs={byId} layout={layout} />
  ) : (
    <Empty state="busy" name="Opening timeline…" />
  );
}
