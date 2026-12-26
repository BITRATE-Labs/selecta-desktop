import { useCallback, useEffect, type RefObject } from "react";
import {
  complain,
  type Deck,
  type Side,
  type Snapshot,
  type Song,
} from "./api";

type Imported = {
  ids: string[];
  first: Song;
  new: number;
  skipped: number;
  errors: string[];
  kept?: number;
};

/** Files whose cues and playlists came along from their older version. */
export const keptNote = (n = 0) =>
  n
    ? "Kept cues for " +
      n.toLocaleString() +
      (n === 1 ? " changed file" : " changed files")
    : "";

export const hasFiles = (data: DataTransfer) => data.types.includes("Files");

export type PlaylistReview = {
  ticket: string;
  package?: { files: number; analysis: number; offline: number };
  tracks?: {
    title: string;
    artist: string;
    access: "playable" | "preview" | "blocked" | null;
  }[];
  lists: {
    name: string;
    folder: string[];
    local: number;
    references: number;
    missing: number;
  }[];
};
export async function stagePlaylist(files: File[]) {
  if (files.length !== 1) throw Error("Drop one playlist file at a time.");
  return stage<PlaylistReview>(files, true);
}
function stage<T = Imported>(files: File[], playlist = false) {
  const post = (
    window as Window & {
      selectaImportFiles?: (
        files: File[],
        ticket: string,
        playlist: boolean,
      ) => Promise<T>;
    }
  ).selectaImportFiles;
  if (!post)
    throw Error("File drops need a newer WebView2. Use Add music folder.");
  if (!files.length)
    throw Error(
      "Drop audio files here. Use Add music folder for a whole folder.",
    );
  if (files.length > 512)
    throw Error("Drop up to 512 files at once or use Add music folder.");
  const ticket = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
  // Post synchronously while the native drag data store is readable.
  return post(files, ticket, playlist);
}

export async function importDrop(data: DataTransfer) {
  const files = Array.from(data.files);
  const staged = stage(files);
  const progress = window.setTimeout(
    () =>
      complain(
        files.length === 1
          ? "Reading track…"
          : "Reading " + files.length + " files…",
      ),
    350,
  );
  try {
    return await staged;
  } finally {
    clearTimeout(progress);
  }
}

export function dropSummary(result: Imported, message?: string) {
  const n = result.new;
  const skipped = result.skipped + result.errors.length;
  return (
    (message ??
      (n === 0
        ? "Already in your library"
        : n === 1
          ? "Added to library"
          : n + " tracks added to library")) +
    (result.kept ? " · " + keptNote(result.kept) : "") +
    (skipped ? " · " + skipped + " skipped" : "")
  );
}

// Deck and playlist handlers claim the drop with preventDefault before this
// window listener runs. A drop anywhere else only imports the selected files.
export function useExplorer(
  latest: RefObject<Snapshot | undefined>,
  put: (
    i: Side,
    song: Song,
    gesture?: "drop" | "paused",
  ) => boolean | undefined,
  canLoad: (d: Deck, s: Snapshot) => boolean | undefined,
) {
  useEffect(() => {
    const clear = () => {
      delete document.body.dataset.dropFiles;
    };
    const leave = (e: DragEvent) => {
      if (!e.relatedTarget) clear();
    };
    const over = (e: DragEvent) => {
      const data = e.dataTransfer;
      if (!data || !hasFiles(data)) return;
      if (e.defaultPrevented) clear();
      else {
        data.dropEffect = "copy";
        if (!document.body.dataset.dropFiles)
          document.body.dataset.dropFiles = "Add to library";
        e.preventDefault();
      }
    };
    const drop = (e: DragEvent) => {
      clear();
      const data = e.dataTransfer;
      if (!data || !hasFiles(data) || e.defaultPrevented) return;
      e.preventDefault();
      void importDrop(data)
        .then((result) => complain(dropSummary(result)))
        .catch(complain);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    window.addEventListener("dragend", clear);
    return () => {
      clear();
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
      window.removeEventListener("dragend", clear);
    };
  }, []);
  return useCallback(
    (i: Side, data: DataTransfer, available: boolean, align: boolean) => {
      const start = latest.current;
      const deck = start && (start.plan ?? start.view.board).decks[i];
      void importDrop(data)
        .then((result) => {
          const now = latest.current;
          const target = now && (now.plan ?? now.view.board).decks[i];
          if (
            !available ||
            !start ||
            !now ||
            !deck ||
            !target ||
            now.review ||
            now.room?.invite !== start.room?.invite ||
            now.checking?.[i] ||
            target.rev !== deck.rev ||
            target.id !== deck.id ||
            !canLoad(target, now)
          ) {
            complain(dropSummary(result) + " · Deck " + (i + 1) + " unchanged");
            return;
          }
          if (
            put(i, result.first, align ? "drop" : "paused") &&
            (result.ids.length > 1 || result.skipped || result.errors.length)
          ) {
            complain(dropSummary(result) + " · First track to deck " + (i + 1));
          }
        })
        .catch(complain);
    },
    [latest, put, canLoad],
  );
}
