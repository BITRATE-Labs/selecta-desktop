import { useEffect, useRef, useState } from "react";
import { complain, send, wavOnly, type Snapshot } from "./api";
import { onAir, transmit } from "./broadcast";
import { WavReview } from "./wav-review";
import type { Library } from "./api";
import { browserTake, closingTake, endRequest } from "./end-request";
import { endHistory } from "./history-store";
import { Pop } from "./pop";
import type { useRecordingFormat } from "./recordings";
import { setSetting, useSetting } from "./settings-store";
import { withDjs } from "./room-control";
import { Empty } from "./empty";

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

/** One window from the question to the summary. */
export function EndSet({ lib, s, recording, open, close }: Props) {
  const [ask, confirm] = useState<Ask>();
  const [step, go] = useState<"Ending set" | "Opening summary">();
  const [clip, cut] = useState<string>();
  const [problem, fail] = useState("");
  // Beside another DJ the set ends without closing the room, unless asked to.
  const wanted = useSetting("record.review");
  const [chosen, choose] = useState<boolean>();
  const together = withDjs(s.room);
  const summary = chosen ?? (wanted && !together);
  const lock = useRef(false);
  const latest = useRef(s);
  latest.current = s;
  const key = s.recordings?.active ?? undefined;
  const replay = !!s.record?.[1];
  const { performance, automatic, format } = recording;

  useEffect(() => {
    function show() {
      if (lock.current || ask || s.review) return;
      const stream = onAir();
      if (!key && !stream && !performance && !browserTake) return;
      fail("");
      choose(undefined);
      confirm({ key, replay, performance, stream, browser: browserTake });
    }
    window.addEventListener(endRequest, show);
    return () => window.removeEventListener(endRequest, show);
  }, [key, replay, performance, ask, s.review]);

  function later() {
    if (lock.current) return;
    fail("");
    confirm(undefined);
  }
  async function review(take: Ask) {
    go("Opening summary");
    close();
    if (take.browser) take.browser.review();
    else if (take.replay) await open(take.key!, latest.current);
    else cut(take.key);
  }
  async function finish(take: Ask) {
    if (lock.current) return;
    lock.current = true;
    go("Ending set");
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
      if (done && summary)
        try {
          await review(take);
        } catch (e) {
          complain("Set saved. " + String(e));
        }
      else if (done) complain("Set saved");
      confirm(undefined);
    } catch (e) {
      fail(String(e));
      if (take.stream && !onAir()) confirm({ ...take, stream: false });
    } finally {
      closingTake();
      lock.current = false;
      go(undefined);
    }
  }

  if (clip)
    return (
      <WavReview lib={lib} s={s} name={clip} close={() => cut(undefined)} />
    );
  if (!ask) return null;
  const capturing = !!(ask.key || ask.browser);
  // The summary plays the set on these decks.
  const clears = capturing && summary && ask.replay;
  const shared = !!s.room && s.room.role !== "solo";
  return (
    <Pop
      title={
        step
          ? "Your set"
          : ask.stream
            ? ask.performance
              ? "Stop streaming and end the set?"
              : "Stop streaming?"
            : ask.performance
              ? "End this set?"
              : "Finish recording?"
      }
      close={later}
      dismissal={step ? "locked" : "any"}
    >
      <div className="finishSet" aria-busy={!!step}>
        {step ? (
          <Empty state="busy" name={step + "…"} small />
        ) : (
          <>
            {capturing && (
              <label className="check">
                <input
                  type="checkbox"
                  data-id="end-summary"
                  checked={summary}
                  onChange={(e) => {
                    choose(e.target.checked);
                    if (!together)
                      setSetting("record.review", e.target.checked);
                  }}
                />
                Show summary
              </label>
            )}
            <p>
              {!clears
                ? "Your decks keep playing."
                : !shared
                  ? "Clears your decks."
                  : together
                    ? "Clears your decks and leaves the room."
                    : "Clears your decks and closes the room."}
            </p>
            <div className="roomButtons">
              <button autoFocus onClick={later}>
                Cancel
              </button>
              <button
                data-id="end-confirm"
                data-agent-confirm
                className="primary"
                onClick={() => void finish(ask)}
              >
                {ask.stream
                  ? "Stop streaming"
                  : ask.performance
                    ? "End set"
                    : "Finish recording"}
              </button>
            </div>
          </>
        )}
        {problem && <p role="alert">{problem}</p>}
      </div>
    </Pop>
  );
}
