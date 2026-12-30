import { askToEnd } from "../end-request";
import { onAir } from "../broadcast";
import { localStorage } from "../window-storage.ts";
import type { Dispatch, SetStateAction } from "react";
import { applyPendingLabel } from "../session-label";
import { usePerformanceTimer } from "../performance-clock";
import {
  wavOnly,
  timeLabel,
  type Snapshot,
  type Review,
  type Library,
  send,
  complain,
} from "../api";
import { minutesLeft } from "../recording-space";
import {
  useRecordingFormat,
  useAutoRecording,
  useSessionLabels,
} from "../recordings";

import type { Panel } from "./panels";

type ShowReview = Dispatch<SetStateAction<Review | undefined>>;

function labelReview(review: Review) {
  try {
    applyPendingLabel(localStorage, review);
  } catch {
    complain("Couldn’t save the set range. Check Edit set.");
  }
}

async function loadTimeline(opened: Review, show: ShowReview) {
  let result: Review;
  try {
    const details = await send<Partial<Review>>("review", {
      key: opened.name,
      action: "timeline",
    });
    result = { ...opened, ...details };
    labelReview(result);
  } catch {
    result = {
      ...opened,
      timeline_error:
        "Couldn’t load the timeline. You can still listen to the recording.",
    };
  }
  // A second open of even the same set has its own player and controls.
  show((current) => (current === opened ? result : current));
}

export function useRecording(
  s: Snapshot | undefined,
  lib: Library,
  modal: Panel,
  busy: string,
) {
  const recording = useRecordingFormat();
  const performanceTimer = usePerformanceTimer(recording.performance, s);
  const automatic = recording.automatic && !lib.qa;
  useSessionLabels(lib.qa ? undefined : s, recording.performance);
  useAutoRecording(
    s,
    automatic,
    recording.format,
    busy === "Opening replay" || (modal === "room" && s?.room?.role === "solo"),
  );
  return { recording, performanceTimer, automatic };
}

export function recordingCommands(
  s: Snapshot | undefined,
  recording: ReturnType<typeof useRecordingFormat>,
  busy: string,
  doing: (text: string) => void,
  say: (text: string) => void,
  history: ShowReview,
  close: () => void,
) {
  async function run(label: string, work: () => Promise<unknown>) {
    if (busy) return;
    doing(label);
    try {
      await work();
    } catch (e) {
      complain(e);
    } finally {
      doing("");
    }
  }
  async function capture() {
    if (!s) return;
    if (s.record && (recording.performance || onAir())) return askToEnd();
    await run(
      s.record ? "Saving recording" : "Starting recording",
      async () => {
        if (s.record) {
          const began = s.recordings?.started;
          const name = await send<string | null>("stop");
          // Null when the recording already stopped by itself.
          if (name) complain("Recording saved · " + timeLabel(name, began));
        } else {
          const inputs = wavOnly(s);
          const replay = recording.format !== "audio" && !inputs;
          const wav = recording.format !== "replay" || inputs;
          await send("start", { replay, wav });
          const left = minutesLeft(s.recordings?.free, replay, wav, false);
          const space =
            left != null && left < 60 ? left + " min of space left" : "";
          const note = [
            inputs && "Recording WAV only · External input connected",
            space,
          ]
            .filter(Boolean)
            .join(" · ");
          if (note) complain(note);
        }
      },
    );
  }
  async function open(key: string, confirmed?: Snapshot) {
    if (busy) return;
    say("");
    doing("Opening replay");
    try {
      const consent = confirmed
        ? {
            shared: !!confirmed.room && confirmed.room.role !== "solo",
            decks: confirmed.view.board.decks.map((d) => [
              d.id,
              d.rev,
              d.starts,
            ]),
          }
        : undefined;
      // The desk saves an open recording once it is sure the review opens.
      const result = await send<Review>("review", {
        key,
        consent,
        listen_first: true,
      });
      if (!result.timeline_loading) labelReview(result);
      history(result);
      close();
      if (result.timeline_loading) void loadTimeline(result, history);
    } finally {
      doing("");
    }
  }
  async function retry() {
    await run("Restoring cues", async () => {
      await send("retry", { wav: false });
      history(undefined);
    });
  }
  return { capture, open, retry };
}
