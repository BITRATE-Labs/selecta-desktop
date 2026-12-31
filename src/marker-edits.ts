import type { Song } from "./api";
import type { CueArt } from "./cue-art";
import { isMemory, plainMemory, type Marker } from "./markers.ts";

export type State = {
  at?: number;
  end: number | null;
  memory: boolean;
  pad: number | null;
  name: string;
  art: CueArt | null;
  hidden: boolean;
  note: string;
  hover: boolean;
};
export type Put = { key: string; was: State | null; now: State | null };

export function inverse(puts: Put[]): Put[] {
  return puts.map(({ key, was, now }) => ({ key, was: now, now: was }));
}

export function newMarker(at?: number, name = "", memory = true): Put {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const key =
    "mine-" +
    Array.from(bytes, (n) => n.toString(16).padStart(2, "0")).join("");
  return {
    key,
    was: null,
    now: {
      at,
      name,
      memory,
      end: null,
      pad: null,
      art: null,
      hidden: false,
      note: "",
      hover: false,
    },
  };
}

function savedArt(song: Song, key: string, art: Marker["art"], place: boolean) {
  return (place ? art : (song.mine?.styles?.[key] ?? art)) ?? null;
}

// Paired imports share a line, never a stored key. Capture both independent
// states before typing so a concurrent edit can be joined by the desk.
export function original(song: Song, marker: Marker) {
  const keys = marker.with ? [marker.key, marker.with] : [marker.key];
  return keys.map((key): Put => {
    const source =
      marker.imported && song.source?.cues.find((c) => c.key === key);
    const cue = source || marker;
    const place = !source && !marker.memory && marker.slot == null;
    const on = song.notes?.on?.[key];
    const was: State = {
      at: cue.at,
      end: cue.end ?? null,
      memory: !place && isMemory(cue),
      pad: cue.slot ?? null,
      name: cue.name,
      art: savedArt(song, key, cue.art, place),
      hidden: marker.off === "hidden",
      note: on?.text ?? "",
      hover: !!on?.hover,
    };
    return { key, was, now: was };
  });
}

export function changeMarker(puts: Put[], fields: Partial<State>): Put[] {
  return puts.map((put) => ({ ...put, now: { ...put.now!, ...fields } }));
}

// The row action removes just the memory. Keep a paired pad and any note.
function importedMemoryEdit(song: Song, marker: Marker): Put[] | undefined {
  const key = marker.with ?? marker.key;
  if (song.mine?.cues?.some((c) => c.key === key)) return;
  const source = song.source?.cues.find((c) => c.key === key);
  if (!source || !plainMemory(source)) return;
  const memory = original(song, marker).find((put) => put.key === key)!;
  return changeMarker([memory], { hidden: marker.off !== "hidden" });
}

export function memoryEdit(song: Song, marker: Marker): Put[] | undefined {
  if (
    !marker.memory ||
    marker.end != null ||
    marker.off === "covered" ||
    marker.kind === "loop" ||
    marker.kind === "load"
  )
    return;
  if (marker.imported) return importedMemoryEdit(song, marker);
  const saved = original(song, marker);
  if (marker.slot != null || marker.note || marker.hover)
    return changeMarker(saved, { memory: false });
  return [{ ...saved[0], now: null }];
}

// A pad change and the displaced pad's new destination are a single edit.
// Imported pads stay in their source and reappear when uncovered.
export function assignPad(song: Song, put: Put, pad: number | null) {
  const changed = changeMarker([put], { pad });
  if (pad == null || pad === put.was?.pad) return changed;
  const other = song.mine?.cues?.find((c) => c.slot === pad);
  if (!other) return changed;
  const previous = put.was?.pad ?? null;
  const saved = original(song, {
    ...other,
    memory: isMemory(other),
    imported: false,
  });
  return changed.concat(
    changeMarker(saved, {
      pad: previous,
      memory: previous == null || isMemory(other),
    }),
  );
}

export function moveMarker(song: Song, marker: Marker, at: number) {
  const end = marker.end == null ? null : marker.end + at - marker.at;
  const was = original(song, marker);
  if (!marker.imported || (!marker.memory && marker.slot == null))
    return changeMarker(was, { at, end });
  const [copy] = changeMarker([newMarker(at, marker.name, marker.memory)], {
    end,
    art: marker.look ?? null,
    note: marker.note ?? "",
    hover: !!marker.hover,
  });
  return [
    ...assignPad(song, copy, marker.slot ?? null),
    ...changeMarker(was, { hidden: true }),
  ];
}
