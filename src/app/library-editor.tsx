import { useEffect, useState } from "react";
import { Empty } from "../empty";
import {
  incoming,
  mayUse,
  send,
  type Deck,
  type Side,
  type Snapshot,
  type Song,
} from "../api";
import { exactId } from "../rekordbox";
import { TagReview, type TagSource } from "../tag-review";
import { Edit } from "../track-editor";
import { Pop } from "../widgets";
import type { deckSongs } from "./deck-tracks";

type Props = {
  tags: TagSource;
  tracks: Song[];
  songs: ReturnType<typeof deckSongs>;
  byId: Map<string, Song>;
  snapshot: Snapshot;
  close: () => void;
  updated: () => Promise<void>;
};

// Use the live editor when the choice of deck is unambiguous. A second
// copy on another deck, a remote supplier, or a later load stays untouched.
function target({ tracks, snapshot: s, songs }: Props) {
  if (tracks.length !== 1 || s.review) return;
  const sides = s.view.board.decks.flatMap((d, n) => {
    const i = n as Side;
    if (d.id !== tracks[0].id || !d.length || !songs[i] || !mayUse(d, s))
      return [];
    if (
      s.room &&
      s.room.role !== "solo" &&
      incoming(s.room, i)?.cue_source !== s.room.role
    )
      return [];
    return [{ i, id: d.id, rev: d.rev }];
  });
  if (sides.length === 1) return sides[0];
}

export function LibraryEditor(props: Props) {
  const { tags, tracks, snapshot, close, songs, updated } = props;
  const [side] = useState(() => target(props));
  if (tracks.length > 1)
    return <TagReview {...tags} tracks={tracks} close={close} />;
  if (!side) return <FileEditor {...props} />;
  const d = snapshot.view.board.decks[side.i];
  const song = songs[side.i];
  if (!song || d.id !== side.id || d.rev !== side.rev)
    return (
      <Pop title="Edit track" close={close}>
        The deck changed. Reopen the track to continue.
      </Pop>
    );
  return (
    <Edit
      {...{ d, song, tags, snapshot, updated, close }}
      i={side.i}
      initialTab="info"
    />
  );
}

type FileAnalysis = Pick<
  Song,
  | "analysis"
  | "phrases"
  | "onGrid"
  | "primary_drop"
  | "phrase_review"
  | "damaged_seconds"
  | "linked_cues"
> & { deck: Deck };
const readFile = (id: string) =>
  send<FileAnalysis>("analysis", { library: true, id });

function FileEditor({ tracks, tags, snapshot, byId, close, updated }: Props) {
  const [source] = tracks;
  const [file, setFile] = useState<FileAnalysis>();
  const [warning, warn] = useState("");
  useEffect(() => {
    let active = true;
    async function open() {
      const id = await exactId(source.id);
      if (!active) return;
      if (id !== source.id) await updated();
      const response = await readFile(id);
      if (!response?.deck) throw Error("Audio unavailable");
      if (active) setFile(response);
    }
    void open().catch((e) => {
      if (active) warn("Grid and markers unavailable. " + String(e));
    });
    return () => {
      active = false;
    };
  }, [source.id, updated]);
  if (warning)
    return (
      <TagReview {...tags} tracks={tracks} close={close} warning={warning} />
    );
  if (!file)
    return (
      <Pop title="Edit track" close={close}>
        <Empty state="busy" name="Opening audio…" />
      </Pop>
    );
  const { deck: d, ...details } = file;
  const base = byId.get(d.id) ?? source;
  const song = { ...base, ...details, id: d.id, marks: d.marks };
  async function refresh() {
    await updated();
    setFile(await readFile(d.id));
  }
  return (
    <Edit
      library
      i={0}
      {...{ d, song, tags, snapshot, close }}
      updated={refresh}
      initialTab="info"
    />
  );
}
