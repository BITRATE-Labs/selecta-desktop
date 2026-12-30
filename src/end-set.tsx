import { useEffect, useRef, useState } from "react";
import { complain, send, wavOnly, type Snapshot } from "./api";
import { onAir, transmit } from "./broadcast";
import { WavReview } from "./wav-review";
import type { Library } from "./api";
import { browserTake, closingTake, endRequest } from "./end-request";
import { endHistory } from "./history-store";
import { Pop } from "./pop";
import { ReviewQuestion, playback } from "./recordings-browser";
import type { useRecordingFormat } from "./recordings";
import { getSetting, setSetting } from "./settings-store";

type Ask = {
  key?: string;
  stream: boolean;
  replay: boolean;
  performance: boolean;
  browser: typeof browserTake;
};
type Props = {
  lib: Library;
  s: Snapshot;
  recording: ReturnType<typeof useRecordingFormat>;
  open: (key: string, from?: Snapshot) => Promise<void>;
  close: () => void;
};

export function EndSet({ lib, s, recording, open, close }: Props) {
  const [ask, confirm] = useState<Ask>();
  const [busy, working] = useState(false);
  const [saved, offer] = useState<Ask>();
  const [pending, review] = useState<Snapshot>();
  const [clip, cut] = useState<string>();
  const [problem, fail] = useState("");
  const lock = useRef(false);
  const key = s.recordings?.active ?? undefined;
  const replay = !!s.record?.[1];
  const { performance, automatic, format } = recording;

  useEffect(() => {
    function show() {
      if (lock.current || ask || saved || s.review) return;
      const stream = onAir();
      if (!key && !stream && !performance && !browserTake) return;
      fail("");
      confirm({ key, replay, performance, stream, browser: browserTake });
    }
    window.addEventListener(endRequest, show);
    return () => window.removeEventListener(endRequest, show);
  }, [key, replay, performance, ask, saved, s.review]);

  function later() {
    if (lock.current) return;
    fail("");
    confirm(undefined);
    offer(undefined);
    review(undefined);
  }
  async function finish(take: Ask) {
    if (lock.current) return;
    lock.current = true;
    working(true);
    fail("");
    try {
      if (
        key !== take.key ||
        take.browser !== browserTake ||
        take.stream !== onAir()
      )
        throw Error(
          "The session changed. Close this window and check the current set.",
        );
      if (take.stream) {
        await transmit();
        if (onAir())
          throw Error("The stream is still connecting. Try again in a moment.");
      }
      let done = false;
      if (take.key) {
        closingTake(take.key);
        const inputs = wavOnly(s);
        const result = await send<{ saved: string | null; problem?: string }>(
          "stop",
          {
            key: take.key,
            finishSet: true,
            arm: automatic,
            wav: inputs || format !== "replay",
            replay: !inputs && format !== "audio",
          },
        );
        if (result.problem)
          complain("Couldn’t prepare another recording. " + result.problem);
        done = result.saved === take.key;
      } else if (take.browser) {
        await take.browser.finish();
        done = true;
      }
      endHistory(s);
      if (take.performance) recording.setPerformance(false);
      confirm(undefined);
      if (
        done &&
        (take.performance || take.stream) &&
        getSetting("record.review")
      ) {
        close();
        offer(take);
      } else if (done) complain("Recording saved");
    } catch (e) {
      fail(String(e));
      if (take.stream && !onAir()) confirm({ ...take, stream: false });
    } finally {
      closingTake();
      lock.current = false;
      working(false);
    }
  }
  async function openSaved(take: Ask, consent?: Snapshot) {
    if (lock.current) return;
    if (take.browser) {
      take.browser.review();
      later();
      return;
    }
    if (!take.key) return;
    if (!take.replay) {
      cut(take.key);
      later();
      return;
    }
    const play = playback(s);
    if (
      !consent &&
      (play.music ||
        play.shared ||
        s.obs ||
        s.view.board.decks.some((d) => d.length) ||
        play.current ||
        wavOnly(s))
    ) {
      review(s);
      return;
    }
    lock.current = true;
    working(true);
    try {
      await open(take.key, consent);
      review(undefined);
      offer(undefined);
    } catch (e) {
      fail(String(e));
      review(undefined);
    } finally {
      lock.current = false;
      working(false);
    }
  }

  if (clip)
    return (
      <WavReview lib={lib} s={s} name={clip} close={() => cut(undefined)} />
    );
  if (!ask && !saved) return null;
  const capturing = !!(ask?.key || ask?.browser);
  const title = ask?.stream
    ? "Stop streaming?"
    : ask?.performance
      ? "End this set?"
      : ask
        ? "Finish recording?"
        : "Set saved";
  return (
    <Pop title={title} close={later} dismissal={busy ? "locked" : "any"}>
      <div className="finishSet">
        {ask ? (
          <>
            <p>
              {ask.stream
                ? capturing
                  ? "This will stop the stream and save your recording."
                  : "This will stop the stream."
                : capturing
                  ? "Selecta will save this recording."
                  : "Selecta will return to Practice."}{" "}
              Your decks will keep playing.
            </p>
            {ask.key && automatic && (
              <p>A new recording will start when there’s music on Master.</p>
            )}
            <div className="roomButtons">
              <button autoFocus disabled={busy} onClick={later}>
                Cancel
              </button>
              <button
                data-id="end-confirm"
                disabled={busy}
                data-agent-confirm
                className="primary"
                onClick={() => void finish(ask)}
              >
                {busy
                  ? "Finishing…"
                  : ask.stream
                    ? "Stop streaming"
                    : ask.performance
                      ? "End set"
                      : "Finish recording"}
              </button>
            </div>
          </>
        ) : saved && pending ? (
          <ReviewQuestion
            pending={{ key: saved.key!, from: pending }}
            play={playback(pending)}
            cancel={later}
            choose={async (_, consent) => {
              await openSaved(saved, consent);
            }}
          />
        ) : (
          saved && (
            <>
              <p>
                {saved.replay
                  ? "Review your tracklist now or open this set from Recordings later."
                  : "Open the recording now or listen later in Recordings."}
              </p>
              <label className="check">
                <input
                  type="checkbox"
                  defaultChecked={false}
                  onChange={(e) =>
                    setSetting("record.review", !e.currentTarget.checked)
                  }
                />
                Don’t ask again
              </label>
              <div className="roomButtons">
                <button
                  autoFocus
                  disabled={busy}
                  data-id="review-later"
                  onClick={later}
                >
                  Later
                </button>
                <button
                  className="primary"
                  disabled={busy}
                  data-id="review-now"
                  onClick={() => void openSaved(saved)}
                >
                  Review now
                </button>
              </div>
            </>
          )
        )}
        {problem && <p role="alert">{problem}</p>}
      </div>
    </Pop>
  );
}
