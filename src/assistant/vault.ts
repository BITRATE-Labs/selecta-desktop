import type { Song } from "../api";
import { exactId } from "../rekordbox";
import { cloudTrack } from "../vault-rows";
import { chooseVault, vaultState, vaultProgress } from "../vault-state";
import { size } from "../selecta-vault";
import type { Stored } from "../selecta-data";
import { currentShelf, vaultCall, type Review } from "../track-sharing";
import {
  requireThat,
  label,
  only,
  normalize,
  word,
  oneOf,
  items,
  type Args,
} from "./input";
import { type Desk, receipt, stale } from "./desk";
import { filterTracks, nameOf, page, playable } from "./library";
import { References } from "./references";
import type { Approval } from "./turn";

export type FileChoice = {
  row: Stored;
  song: Song;
  folder: string;
  mine: boolean;
};
export function vaultTools(desk: Desk) {
  const { account, dir, signal } = desk;
  const { member, valid } = account;
  const ctx = { member, valid, signal };
  const known = new References<FileChoice>("v");
  function active(write = false) {
    valid();
    const state = vaultState();
    requireThat(
      state.member === member &&
        account.has("vault:read") &&
        (!write || account.has("vault:write")),
      "Sign in with the requested Vault permissions.",
    );
    return state;
  }
  async function list(a: Args) {
    only(
      a,
      "query title artist key minBpm maxBpm folder mine here offset limit",
    );
    active();
    const shelf = await currentShelf(ctx);
    const index = dir.read();
    const folder = a.folder == null ? "" : normalize(word(a.folder));
    requireThat(a.mine == null || typeof a.mine === "boolean");
    requireThat(a.here == null || typeof a.here === "boolean");
    const rows = new Map<Song, FileChoice>();
    for (const f of shelf.folders) {
      const mine = f.owner == null;
      if (
        (a.mine != null && a.mine !== mine) ||
        !normalize(f.name).includes(folder) ||
        f.name.split(" / ").includes("Selecta private")
      )
        continue;
      for (const row of f.entries) {
        if (!index.permitted(row.id) || (a.here != null && row.here !== a.here))
          continue;
        const song = cloudTrack(row);
        if (!row.credit?.bpm) song.marks.bpm = 0;
        rows.set(song, { row, song, folder: f.name, mine });
      }
    }
    const view = page(filterTracks([...rows.keys()], a), a);
    return {
      result: {
        ...view,
        complete: shelf.complete,
        rows: view.rows.map((s) => {
          const file = rows.get(s)!;
          const { row } = file;
          const local = index.track(row.id);
          return {
            file: known.show(file),
            title: label(s.title),
            artist: label(s.artist),
            folder: label(file.folder),
            mine: file.mine,
            here: row.here,
            size: size(row.size),
            bpm: row.credit?.bpm,
            key: label(s.key, 12),
            ...(local && { track: dir.tracks.show(local.id) }),
          };
        }),
      },
    };
  }
  function get(ref: unknown) {
    const file = known.read(ref);
    requireThat(dir.read().permitted(file.row.id), stale);
    return file;
  }

  async function follow(a: Args, approve: Approval, add: boolean) {
    only(a, "action playlist");
    const list = dir.list(a.playlist);
    requireThat(
      list.key !== "mine-queue" && dir.read().personal.has(list.key),
      "Choose an unlocked local playlist.",
    );
    if (add)
      requireThat(
        account.has("playlists:write"),
        "Sign in with playlist editing enabled.",
      );
    await approve({
      kind: "change",
      title: add ? "Sync this playlist?" : "Stop syncing this playlist?",
      lines: [
        list.name,
        add
          ? "Uploads eligible tracks and keeps the playlist up to date."
          : "Existing copies stay in the Vault.",
      ],
    });
    requireThat(dir.list(a.playlist) === list, stale);
    active(add);
    await chooseVault(
      add ? { playlists: [list.key] } : { unfollow: [list.key] },
    );
    valid();
    return receipt(
      (add ? "Following " : "Stopped following ") + label(list.name) + ".",
    );
  }

  type Confirm = (names: string[]) => Promise<void>;
  async function upload(a: Args, question: Confirm) {
    only(a, "action tracks");
    const songs = items(a.tracks, 50).map((t) => dir.track(t));
    requireThat(songs.every(playable), "Choose local files.");
    const ids = await Promise.all(songs.map((s) => exactId(s.id)));
    const review = await vaultCall<Review>(ctx, "review", { ids });
    requireThat(
      review.ready.length > 0,
      "No eligible new files. They may already be in your Vault.",
    );
    const allowed = review.ready.map((t) => t.id);
    await question(
      review.ready.map((t) => label(t.name) + " · " + size(t.size)),
    );
    const current = dir.selection(a.tracks);
    requireThat(
      current.every((s, i) => s.id === songs[i].id && playable(s)) &&
        allowed.every((id) => dir.read().permitted(id)),
      stale,
    );
    active(true);
    await chooseVault({ uploads: allowed });
    return allowed.length;
  }
  async function download(a: Args, question: Confirm) {
    only(a, "action files");
    const files = items(a.files, 50)
      .map(get)
      .filter((f) => !f.row.here);
    requireThat(files.length, "Those files are already on this computer.");
    const unique = [...new Map(files.map((f) => [f.row.entry, f])).values()];
    await question(
      unique.map(
        (f) =>
          nameOf(f.song) +
          " · " +
          size(f.row.size) +
          (f.mine ? "" : " · Shared copy"),
      ),
    );
    const shelf = await currentShelf(ctx);
    const latest = new Map(
      shelf.folders.flatMap((f) =>
        f.entries.map((row) => [row.entry, row] as const),
      ),
    );
    requireThat(
      unique.every(
        (f) =>
          dir.read().permitted(f.row.id) &&
          latest.get(f.row.entry)?.id === f.row.id,
      ),
      stale,
    );
    active();
    await chooseVault({ downloads: unique.map((f) => f.row.entry) });
    return unique.length;
  }
  async function transfer(a: Args, approve: Approval) {
    const action = oneOf(a.action, [
      "upload",
      "download",
      "status",
      "pause",
      "resume",
      "follow",
      "unfollow",
    ] as const);
    const state = active(action === "upload" || action === "follow");
    if (action === "status") {
      only(a, "action");
      const progress = await vaultProgress(member);
      valid();
      return {
        result: {
          paused: state.plan.paused,
          sessionPaused: state.sessionPaused,
          pendingUploads: state.plan.uploads.length,
          pendingDownloads: state.plan.downloads.length,
          following: state.plan.playlists.length,
          wholeLibrary: state.plan.whole,
          active: progress.running,
          bytes: progress.bytes,
          total: progress.total,
          failed: progress.failed,
        },
      };
    }
    requireThat(state.planReady, "Wait for the Vault to finish opening.");
    if (action === "pause" || action === "resume") {
      only(a, "action");
      const pause = action === "pause";
      if (state.plan.paused === pause) return { result: { paused: pause } };
      await approve({
        kind: "change",
        title: pause ? "Pause Vault sync?" : "Resume Vault sync?",
        lines: [
          pause
            ? "Pauses background transfers on this computer."
            : "Resumes all pending uploads, downloads and playlist sync.",
        ],
      });
      active();
      await chooseVault({ paused: pause });
      valid();
      return receipt(pause ? "Vault sync paused." : "Vault sync resumed.");
    }
    if (action === "follow" || action === "unfollow")
      return follow(a, approve, action === "follow");
    const up = action === "upload";
    const paused = () => active(up).plan.paused || vaultState().sessionPaused;
    const note = paused() ? ["Sync is paused. These transfers will wait."] : [];
    const question = (names: string[]) =>
      approve({
        kind: "change",
        title: up ? "Upload to your Vault?" : "Download to this computer?",
        lines: [...names, ...note],
      });
    const count = up ? await upload(a, question) : await download(a, question);
    return receipt(
      "Queued " +
        count +
        " " +
        action +
        (count === 1 ? "" : "s") +
        (paused() ? " (sync paused)." : "."),
    );
  }
  return { list, get, transfer };
}
export type Vault = ReturnType<typeof vaultTools>;
