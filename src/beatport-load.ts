import type { RefObject } from "react";
import type { Library, Song } from "./api";
import { callBP, isReady, needsReview, type Activity } from "./beatport";
import { quality } from "./beatport-activity";

/** Only the Beatport panel can go on: sign-in, the plan or a choice of file. */
export class BeatportStep extends Error {
  constructor(
    message: string,
    readonly downloads = false,
  ) {
    super(message);
  }
}
const needsPanel = (message: string) =>
  /^Sign in|for your account|\bchoose\b/i.test(message);
const pause = (ms: number) => new Promise((ready) => setTimeout(ready, ms));

/** The state of one track in the download queue, or nothing when it is over. */
export function queueState(
  id: string,
  { task, waiting }: Pick<Activity, "task" | "waiting">,
) {
  const failed = task.errors.find((e) => e.id === id);
  if (failed)
    throw needsPanel(failed.message)
      ? new BeatportStep(failed.message)
      : new Error(failed.message);
  if (task.unsaved.includes(id)) return "Checking audio";
  if (task.current === id)
    return task.checking
      ? "Checking audio"
      : "Downloading " + (task.bytes / 1048576).toFixed(1) + " MB";
  if (!waiting.includes(id)) return;
  if (!task.active) throw new BeatportStep("Downloads paused", true);
  return "Queued";
}

/** Download a track through the panel's queue, ahead of what waits there. */
export function beatportFetcher(
  newest: RefObject<Library>,
  reload: () => Promise<void>,
) {
  return async (song: Song, show: (state: string) => void) => {
    const { id } = song.beatport!;
    const status = () => callBP<Activity>("status");
    if (!(await status()).account.signed)
      throw new BeatportStep("Not signed in");
    await callBP("download", { tracks: [id], quality: quality(), deck: true });
    for (;;) {
      const state = queueState(id, await status());
      if (!state) break;
      show(state);
      await pause(300);
    }
    let copy: Song | undefined;
    // Another read of the library can take over this one.
    for (let n = 0; n < 8; n++) {
      await reload();
      copy = newest.current.beatport?.byId.get(id);
      if (isReady(copy)) return copy!;
      if (needsReview(copy)) throw new BeatportStep(copy!.unavailable!);
      await pause(250);
    }
    throw new Error("Download cancelled");
  };
}
