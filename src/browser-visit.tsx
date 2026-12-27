import { memo, useEffect, useRef, useState } from "react";
import { computersCommand } from "./computers";
import { timeLeft } from "./computer-rows";
import { useCopied } from "./session";

type Visit = {
  code: string | null;
  seconds: number;
  pairing: {
    state:
      | "waiting"
      | "asking"
      | "sharing"
      | "refused"
      | "expired"
      | "ended"
      | "failed";
    name?: string;
    reason?: string;
  };
};

function update(current: Visit | null | undefined, next: Visit | null) {
  if (!current || !next || current.code !== next.code) return next;
  const { state, name, reason } = current.pairing;
  if (
    state !== next.pairing.state ||
    name !== next.pairing.name ||
    reason !== next.pairing.reason
  )
    return next;
  if (state === "waiting" && current.seconds !== next.seconds) return next;
  return current;
}

function Status({
  visit,
  say,
}: {
  visit: Visit;
  say: (problem: string) => void;
}) {
  const [copied, copy] = useCopied();

  switch (visit.pairing.state) {
    case "waiting":
      return (
        <>
          In the web app, open My computer and enter this code. It expires in{" "}
          {timeLeft(visit.seconds)}.
          <div className="pairingCode">
            <output data-id="visit-code">{visit.code}</output>
            <button
              data-id="copy-visit-code"
              onClick={() => {
                if (visit.code)
                  void navigator.clipboard.writeText(visit.code).then(
                    () => copy(visit.code!),
                    () => say("Allow clipboard access to copy the code."),
                  );
              }}
            >
              {copied === visit.code ? "Copied" : "Copy code"}
            </button>
          </div>
        </>
      );
    case "asking":
      return (
        <>
          Does your browser show <strong>{visit.pairing.name}</strong>? Only
          allow a match.
        </>
      );
    case "sharing":
      return (
        <>
          <strong>{visit.pairing.name}</strong> is connected. Stopping access
          ends new reads. Tracks already loaded can finish playing.
        </>
      );
    case "refused":
      return "Access declined.";
    case "expired":
      return "Code expired.";
    case "ended":
      return "Browser disconnected.";
    case "failed":
      return visit.pairing.reason;
  }
}

function useVisit() {
  const [visit, setVisit] = useState<Visit | null>();
  const [busy, setBusy] = useState(false);
  const [problem, say] = useState("");
  const ticket = useRef(0);
  const state = visit?.pairing.state;
  const live = state === "waiting" || state === "asking" || state === "sharing";
  const first = visit === undefined;
  useEffect(() => {
    if (busy || (!live && !first)) return;
    let closed = false;
    const view = () => {
      const which = ++ticket.current;
      void computersCommand<Visit | null>("browser_view").then(
        (v) => {
          if (!closed && ticket.current === which)
            setVisit((current) => update(current, v));
        },
        (e) => {
          if (!closed && ticket.current === which) say(String(e));
        },
      );
    };
    const timer = window.setInterval(view, 1000);
    if (first) view();
    return () => {
      closed = true;
      window.clearInterval(timer);
    };
  }, [busy, live, first]);
  async function run(action: string, accept?: boolean) {
    ++ticket.current;
    setBusy(true);
    say("");
    try {
      setVisit(
        await computersCommand<Visit | null>(action, {
          name: visit?.pairing.name,
          accept,
        }),
      );
    } catch (e) {
      say(String(e));
      setVisit(undefined);
    } finally {
      setBusy(false);
    }
  }

  return { visit, live, state, busy, run, problem, say };
}
/** A visit can keep playing after Settings closes. It never joins the
 * list of computers that exchange playlists and notes. */

export const BrowserVisit = memo(function BrowserVisit() {
  const { visit, live, state, busy, run, problem, say } = useVisit();
  return (
    <>
      <h3>Play in a browser</h3>
      <p>
        Let your browser search and load tracks for one visit. Private tracks,
        playlists and notes stay here.
      </p>
      {problem && <p role="alert">{problem}</p>}
      <div className="myComputer" data-id="desktop-visit">
        {visit ? (
          <>
            <div role="status">
              <Status visit={visit} say={say} />
            </div>
            {state === "asking" ? (
              <>
                <button
                  disabled={busy}
                  onClick={() => void run("browser_decide", false)}
                >
                  Decline
                </button>
                <button
                  className="primary"
                  data-id="allow-visit"
                  disabled={busy}
                  onClick={() => void run("browser_decide", true)}
                >
                  Allow once
                </button>
              </>
            ) : (
              <button
                data-id="stop-visit"
                disabled={busy}
                onClick={() => void run("browser_stop")}
              >
                {state === "sharing" ? "Stop access" : live ? "Cancel" : "Done"}
              </button>
            )}
          </>
        ) : (
          <button
            data-id="start-visit"
            disabled={busy || visit === undefined}
            onClick={() => void run("browser_offer")}
          >
            Allow browser once
          </button>
        )}
      </div>
    </>
  );
});
