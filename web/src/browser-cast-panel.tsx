import { useRef, useState, useSyncExternalStore } from "react";
import { askToEnd } from "../../src/end-request";
import { transmit, useBroadcast, type Report } from "../../src/broadcast";
import type { Venue } from "../../src/visual-show";
import { Pop } from "../../src/widgets";
import { browserCast, chooseDirect } from "./browser-cast";
import type { Review } from "./browser-cast-run";
import { helperPage } from "./browser-cast-link";
import { Configure, Summary, rate, type Run } from "./browser-cast-settings";
import "../../src/streaming.css";

function Pair({
  busy,
  run,
  failed,
}: {
  busy: boolean;
  run: Run;
  failed: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <form
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        if (!input.current || busy) return;
        const code = input.current.value;
        input.current.value = "";
        run(async () => {
          if (failed) await transmit();
          browserCast.pair(code);
        });
      }}
    >
      {chooseDirect && (
        <>
          <h3>Stream from this browser</h3>
          <p>
            Use this site’s WHIP destination with WebRTC. No extra app is
            needed.
          </p>
          <button
            className="castPrimary"
            type="button"
            disabled={busy}
            data-id="cast-direct"
            onClick={() =>
              run(async () => {
                if (failed) await transmit();
                await chooseDirect?.();
              })
            }
          >
            Set up direct stream
          </button>
        </>
      )}
      <h3>
        {chooseDirect
          ? "Or use Selecta Publisher"
          : "Connect Selecta Publisher"}
      </h3>
      <p>
        Start Selecta Publisher on this computer with your stream profiles. The
        browser never receives your stream keys.
      </p>
      <div className="castActions">
        <a
          href={helperPage}
          target="_blank"
          rel="noreferrer"
          style={{ color: "var(--accent)" }}
        >
          Get a pairing code
        </a>
      </div>
      <label>
        Pairing code
        <input
          type="password"
          ref={input}
          data-id="cast-pair-code"
          required
          maxLength={32}
          spellCheck={false}
          autoComplete="one-time-code"
          placeholder="12 characters"
          disabled={busy}
        />
      </label>
      <button
        type="submit"
        className={chooseDirect ? undefined : "castPrimary"}
        disabled={busy}
      >
        Pair
      </button>
    </form>
  );
}

function DirectStats({ rtc }: { rtc: typeof browserCast.directStats }) {
  if (!rtc) return null;
  return (
    <>
      {rtc.width && rtc.height ? (
        <span>
          {rtc.width} × {rtc.height}
        </span>
      ) : null}
      {rtc.videoCodec && <span>{rtc.videoCodec}</span>}
      {rtc.audioCodec && (
        <span>
          {rtc.audioCodec} {rtc.audioKbps ? rate(rtc.audioKbps) : ""}
        </span>
      )}
    </>
  );
}

function LiveStats({
  transport,
  direct,
}: {
  transport: Report["transport"];
  direct: boolean;
}) {
  const seconds = Math.floor((transport.live_ms ?? 0) / 1000);
  const { fps, directStats } = browserCast;
  return (
    <>
      <span>
        {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
      </span>
      {(!direct || directStats?.videoKbps !== undefined) && (
        <span>{rate(transport.kbps)}</span>
      )}
      {fps !== undefined && <span>{fps} fps</span>}
      {direct ? (
        <DirectStats rtc={directStats} />
      ) : (
        <>
          <span>{transport.queue_ms} ms queued</span>
          <span>
            {transport.video_dropped}{" "}
            {transport.video_dropped === 1 ? "frame" : "frames"} dropped
          </span>
        </>
      )}
    </>
  );
}

function ActiveStream({
  phase,
  review,
  report,
  busy,
  stop,
}: {
  phase: ReturnType<typeof browserCast.snapshot>["phase"];
  review: Review;
  report?: Report;
  busy: boolean;
  stop: () => void;
}) {
  const live = report?.transport.state === "live";
  return (
    <>
      <div className="castMeter">
        <strong role="status" className="castButton" data-state={phase}>
          {phase === "stopping"
            ? "Stopping…"
            : phase === "live"
              ? "Live"
              : "Starting…"}
        </strong>
        {live && (
          <LiveStats
            transport={report.transport}
            direct={review.profile.service === "WHIP"}
          />
        )}
      </div>
      <Summary review={review} active />
      {live && report.age > 2000 && <p role="alert">Waiting for video…</p>}
      <button
        className="castStop"
        style={{ color: "var(--red)", borderColor: "currentColor" }}
        data-id="cast-stop"
        disabled={busy || phase === "stopping"}
        onClick={stop}
      >
        Stop stream
      </button>
    </>
  );
}

export function BrowserCastPanel({
  venue,
  close,
}: {
  venue: Venue;
  close: () => void;
}) {
  const view = useSyncExternalStore(
    browserCast.subscribe,
    browserCast.snapshot,
  );
  const { report, busy: sending } = useBroadcast();
  const [pending, wait] = useState(false);
  const [error, warn] = useState("");
  const busy = pending || !!sending;
  const run: Run = async (task) => {
    if (busy) return;
    warn("");
    wait(true);
    try {
      await task();
    } catch (error) {
      warn(
        error instanceof Error
          ? error.message
          : "Could not change the stream. Try again.",
      );
    } finally {
      wait(false);
    }
  };
  return (
    <Pop title="Stream" close={close}>
      <div className="castPanel" data-agent-secret>
        {view.error && <p role="alert">{view.error}</p>}
        {error && <p role="alert">{error}</p>}
        {view.active ? (
          <ActiveStream
            phase={view.phase}
            review={view.active}
            report={report}
            busy={busy}
            stop={() => {
              close();
              askToEnd();
            }}
          />
        ) : view.phase === "pairing" ? (
          <>
            <p role="status">Connecting to Selecta Publisher…</p>
            <button onClick={() => run(() => browserCast.close())}>
              Cancel
            </button>
          </>
        ) : view.phase === "paired" ? (
          <Configure
            venue={venue}
            profiles={view.profiles}
            last={view.last}
            busy={busy}
            run={run}
          />
        ) : (
          <Pair
            busy={busy}
            run={run}
            failed={report?.transport.state === "failed"}
          />
        )}
      </div>
    </Pop>
  );
}
