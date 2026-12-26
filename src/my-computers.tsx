import { useEffect, useRef, useState } from "react";
import {
  computersCommand,
  readComputers,
  refreshList,
  stopCopy,
  useComputers,
  type ComputerLibrary,
} from "./computers";
import { copyProgress, timeLeft } from "./computer-rows";
import { Icon } from "./icons";
import "./computers.css";

/** Which computer a pane shows, how old the list is and what is left out. */
export function ComputerBar({ library }: { library: ComputerLibrary }) {
  const { computer, list } = library;
  const text = [
    computer.name,
    list?.reading && "Reading the list…",
    list?.saved &&
      (list.connected ? "Updated " : "Saved list from ") +
        new Date(list.saved).toLocaleString([], {
          dateStyle: "medium",
          timeStyle: "short",
        }),
    list?.withheld &&
      list.withheld.toLocaleString() +
        (list.withheld === 1 ? " private track" : " private tracks") +
        " not shown",
    !list?.reading && list?.problem?.replace(/^Error: /, ""),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="computerBar" data-id="computer-bar">
      <Icon name="library" size={14} />
      <span role="status" data-hint={text}>
        {text}
      </span>
      <button
        data-id="computer-refresh"
        disabled={list?.reading}
        onClick={() => void refreshList(computer.id)}
      >
        Refresh
      </button>
    </div>
  );
}

/** Tracks on their way to a deck, over any view. */
export function ComputerCopies() {
  const { copies } = useComputers();
  if (!copies.length) return null;
  return (
    <div className="computerCopies" data-id="computer-copies">
      {copies.map((c) => (
        <div key={c.job}>
          <span>
            <strong>{c.title}</strong> · {copyProgress(c.done, c.total)}
          </span>
          <button
            aria-label={"Cancel copying " + c.title}
            onClick={() => stopCopy(c.job)}
          >
            Cancel
          </button>
          <progress
            aria-label={"Copying " + c.title}
            value={c.total ? c.done : undefined}
            max={Math.max(1, c.total)}
          />
        </div>
      ))}
    </div>
  );
}

const joinJob = "pair-computer";
/** Settings: pair, name and remove the owner's computers. Agents never see
 * it: pairing opens a whole library to another computer. */
export function MyComputers() {
  const { computers, offer, problem } = useComputers();
  const [adding, add] = useState(false);
  const [code, type] = useState("");
  const [joining, join] = useState(false);
  const [removing, remove] = useState<string>();
  const [message, say] = useState("");
  const [busy, setBusy] = useState(false);
  const live = useRef({ joining, offering: false });
  const state = offer?.pairing.state;
  const offering = state === "waiting" || state === "asking";
  live.current = { joining, offering: !!offer };
  useEffect(() => {
    void readComputers();
    // Leaving this page withdraws a code and stops waiting for an answer.
    return () => {
      const { joining, offering } = live.current;
      if (joining)
        void computersCommand("stop", { job: joinJob }).catch(() => {});
      if (offering)
        void computersCommand("cancel_offer")
          .then(readComputers)
          .catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!offering) return;
    const timer = window.setInterval(() => void readComputers(), 500);
    return () => window.clearInterval(timer);
  }, [offering]);
  async function run(action: string, params?: Record<string, unknown>) {
    setBusy(true);
    say("");
    try {
      await computersCommand(action, params);
    } catch (e) {
      say(String(e));
    } finally {
      await readComputers();
      setBusy(false);
    }
  }
  async function connect() {
    join(true);
    say("");
    try {
      const name = await computersCommand<string>("join", {
        code: code.trim(),
        job: joinJob,
      });
      type("");
      add(false);
      say(name + " is added. Its library is in the sidebar beside yours.");
    } catch (e) {
      if (live.current.joining) say(String(e));
    } finally {
      join(false);
      await readComputers();
    }
  }
  return (
    <section data-id="my-computers" data-agent-secret>
      <h3>My computers</h3>
      <p>
        Play music from your own computer at home. Selecta copies the original
        file with its cues and grid, then plays it from this computer.
      </p>
      {problem && <p role="alert">{problem}</p>}
      {computers.map((c) => (
        <div className="myComputer" key={c.id} data-computer={c.id}>
          <Icon name="library" size={18} />
          <div>
            <strong>{c.name}</strong>
            <p>
              {c.serves
                ? "Can browse and copy this library while Selecta’s window is open here"
                : "Its library is in your sidebar"}
            </p>
          </div>
          {removing === c.id ? (
            <>
              <span>
                {c.serves ? "Stop sharing with it?" : "Copied tracks stay."}
              </span>
              <button onClick={() => remove(undefined)}>Keep</button>
              <button
                className="bad"
                data-id="computer-remove-confirm"
                disabled={busy}
                onClick={() => {
                  remove(undefined);
                  void run("remove", { id: c.id });
                }}
              >
                Remove
              </button>
            </>
          ) : (
            <button data-id="computer-remove" onClick={() => remove(c.id)}>
              Remove…
            </button>
          )}
        </div>
      ))}
      {offer && (
        <div className="myComputer" data-id="computer-offer">
          {state === "waiting" ? (
            <div>
              On the other computer, choose <strong>Enter a code</strong> here
              in Settings and type:
              <output className="pairingCode" data-id="computer-code">
                {offer.code}
              </output>
              <p>Works once, for {timeLeft(offer.seconds)} more.</p>
            </div>
          ) : state === "asking" ? (
            <div role="status">
              <strong>{offer.pairing.name}</strong> wants to browse and copy
              this library. Allow it only if you just typed the code there.
            </div>
          ) : (
            <div role="status">
              {state === "paired"
                ? offer.pairing.name + " can now use this library."
                : state === "refused"
                  ? "Refused. Nothing was shared."
                  : state === "expired"
                    ? "The code ran out. Show a new one."
                    : offer.pairing.reason || "Pairing failed. Try a new code."}
            </div>
          )}
          {state === "asking" ? (
            <>
              <button
                data-id="computer-refuse"
                disabled={busy}
                onClick={() => void run("decide", { accept: false })}
              >
                Refuse
              </button>
              <button
                className="primary"
                data-id="computer-allow"
                disabled={busy}
                onClick={() => void run("decide", { accept: true })}
              >
                Allow
              </button>
            </>
          ) : (
            <button disabled={busy} onClick={() => void run("cancel_offer")}>
              {state === "waiting" ? "Cancel" : "Done"}
            </button>
          )}
        </div>
      )}
      {adding && (
        <form
          className="myComputer"
          onSubmit={(e) => {
            e.preventDefault();
            if (!joining && code.trim()) void connect();
          }}
        >
          <div>
            <input
              autoFocus
              aria-label="Code from the computer with the music"
              placeholder="Code from the computer with the music"
              data-id="computer-code-entry"
              autoComplete="off"
              spellCheck={false}
              disabled={joining}
              value={code}
              onChange={(e) => type(e.target.value)}
            />
            {joining && (
              <p role="status">Choose Allow on the other computer…</p>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              if (joining) {
                live.current.joining = false;
                void computersCommand("stop", { job: joinJob }).catch(() => {});
              } else add(false);
            }}
          >
            Cancel
          </button>
          <button
            className="primary"
            data-id="computer-connect"
            disabled={joining || !code.trim()}
          >
            Connect
          </button>
        </form>
      )}
      {message && (
        <p role="status" data-id="computer-message">
          {message}
        </p>
      )}
      <div className="settingsActions">
        <button
          data-id="computer-show-code"
          disabled={busy || joining || offering}
          onClick={() => void run("offer")}
        >
          Show a code · the music is here
        </button>
        <button
          data-id="computer-enter-code"
          disabled={adding || offering}
          onClick={() => {
            say("");
            add(true);
          }}
        >
          Enter a code · the music is elsewhere
        </button>
      </div>
    </section>
  );
}
