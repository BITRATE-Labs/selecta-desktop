import { useEffect, useState } from "react";
import { send } from "./api";
import { destinationName } from "./destinations";
import { retireProgram } from "./performance-stream";
import { browserStage } from "./stage-live-adapter";
import { BrowserProgram, useMonitorRate } from "./stage-live-monitor";
import { localProgram, SentPicture, type Told } from "./visual-outputs";
import type { Venue } from "./visual-show";

type Feed = { lease?: number; empty?: boolean };
type State = "warming" | "ready" | "empty" | "error";

function useProgram(venue: Venue) {
  const [feed, set] = useState<Feed>();
  useEffect(() => {
    if (browserStage) return;
    let here = true;
    let close: (() => void) | undefined;
    void send<Feed>("stage", { preview: venue }).then(
      ({ lease, empty }) => {
        if (!lease) {
          if (here) set({ empty });
          return;
        }
        const detach = here ? localProgram(venue, lease) : undefined;
        close = () =>
          retireProgram(() => {
            detach?.();
            void send("stage", { dismiss: lease }).catch(() => {});
          });
        if (here) set({ lease });
        else close();
      },
      () => {
        if (here) set({});
      },
    );
    return () => {
      here = false;
      close?.();
    };
  }, [venue]);
  return feed;
}

function stateOf(feed?: Feed, stage?: Told): State {
  if (feed?.empty || stage?.picture === "nothing") return "empty";
  if ((feed && !feed.lease) || stage?.error || stage?.picture === "error")
    return "error";
  return stage && (!stage.picture || stage.picture === "scene")
    ? "ready"
    : "warming";
}

function Picture({ venue, retry }: { venue: Venue; retry: () => void }) {
  const feed = useProgram(venue);
  const fps = useMonitorRate();
  const [stage, report] = useState<Told>();
  const [late, timeout] = useState(false);
  const state = stateOf(feed, stage);
  useEffect(() => {
    if (state !== "warming") return;
    const timer = window.setTimeout(() => timeout(true), 15000);
    return () => clearTimeout(timer);
  }, [state]);
  const failed = state === "error" || (state === "warming" && late);
  return (
    <div
      className="castPreview"
      data-id="cast-preview"
      data-state={state}
      data-venue={venue}
    >
      {browserStage ? (
        <BrowserProgram
          venue={venue}
          fps={fps}
          tell={report}
          retire={retireProgram}
        />
      ) : feed?.lease ? (
        <SentPicture
          venue={venue}
          fps={fps}
          tell={report}
          transparent={false}
          lease={feed.lease}
        />
      ) : null}
      {state !== "ready" && (
        <div role="status">
          {state === "empty" ? (
            <span>
              Open Visuals and take a scene to {destinationName[venue]}.
            </span>
          ) : failed ? (
            <>
              <span>Preview unavailable</span>
              <button type="button" onClick={retry}>
                Retry
              </button>
            </>
          ) : (
            "Warming visuals…"
          )}
        </div>
      )}
    </div>
  );
}

export function StreamPreview({ venue }: { venue: Venue }) {
  const [attempt, change] = useState(0);
  return (
    <Picture
      key={venue + attempt}
      venue={venue}
      retry={() => change(attempt + 1)}
    />
  );
}
