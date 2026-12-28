import { useEffect, useRef, useState } from "react";
import { periodicCheck } from "./activity";
import { BrowserVisit } from "./browser-visit";
import {
  computersCommand,
  readComputers,
  refreshList,
  useComputers,
  type ComputerLibrary,
  type Offer,
} from "./computers";
import { timeLeft } from "./computer-rows";
import { Icon } from "./icons";
import { useCopied } from "./session";
import "./computers.css";

function listDetails(list: ComputerLibrary["list"]) {
  if (!list) return [];
  return [
    list.saved &&
      "Updated " +
        new Date(list.saved).toLocaleString([], {
          dateStyle: "medium",
          timeStyle: "short",
        }),
    list.withheld &&
      list.withheld.toLocaleString() +
        (list.withheld === 1 ? " private track" : " private tracks") +
        " not shown",
  ];
}

/** Which computer a pane shows, how old the list is and what is left out. */
export function ComputerBar({ library }: { library: ComputerLibrary }) {
  const { computer, list } = library;
  const text = [
    computer.name,
    !computer.online && "Offline",
    list?.reading && "Reading the list…",
    ...listDetails(list),
    computer.online && !list?.reading && list?.problem?.replace(/^Error: /, ""),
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
        disabled={!computer.online || list?.reading}
        onClick={() => void refreshList(computer.id)}
      >
        Refresh
      </button>
    </div>
  );
}

const joinJob = "pair-computer";
/** Settings: link and remove the owner's computers. Agents never see it: a
 * link opens a whole library to another computer. */
export function MyComputers() {
  const snapshot = useComputers();
  const { computers, offer } = snapshot;
  const [code, type] = useState("");
  const [joining, join] = useState(false);
  const [removing, remove] = useState<string>();
  const [message, say] = useState("");
  const [busy, setBusy] = useState(false);
  const waiting = useRef(false);
  const state = offer?.pairing.state;
  const pairing = joining || state === "waiting" || state === "asking";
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
  /** Withdraw this computer's code and stop waiting for the other one. */
  function close() {
    waiting.current = false;
    say("");
    void computersCommand("stop", { job: joinJob }).catch(() => {});
    void computersCommand("cancel_offer")
      .then(readComputers)
      .catch(() => {});
  }
  useEffect(() => close, []);
  useEffect(() => {
    if (state === "paired") close();
  }, [state]);
  useEffect(() => {
    void readComputers();
    if (!pairing) return periodicCheck(1000, readComputers);
    const timer = window.setInterval(readComputers, 1000);
    return () => window.clearInterval(timer);
  }, [pairing]);
  async function connect() {
    join(true);
    say("");
    waiting.current = true;
    try {
      await computersCommand("join", { code, job: joinJob });
      type("");
      close();
    } catch (e) {
      if (waiting.current) say(String(e));
    } finally {
      join(false);
    }
  }
  return (
    <section data-id="my-computers" data-agent-secret>
      <h3>My computers</h3>
      <p>
        Linked computers sync your notes, markers and playlists. They can copy
        private tracks in your playlists. Those copies stay private.
      </p>
      <SyncStatus {...snapshot} />
      {computers.map((c) => (
        <div className="myComputer" key={c.id} data-computer={c.id}>
          <Icon name="library" size={18} />
          <strong>{c.name}</strong>
          <small>
            {c.synced
              ? "Synced " +
                new Date(c.synced).toLocaleString([], {
                  dateStyle: "short",
                  timeStyle: "short",
                })
              : "Waiting"}
          </small>
          {!c.online && <small>Offline</small>}
          {c.legacyLists && (
            <small>Update Selecta on {c.name} to sync large playlists.</small>
          )}
          {removing === c.id ? (
            <>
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
      {offer && state === "asking" && (
        <div className="myComputer" data-id="computer-offer">
          <strong role="status">Link {offer.pairing.name}?</strong>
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
        </div>
      )}
      {offer && state !== "asking" && (
        <form
          data-id="computer-offer"
          onSubmit={(e) => {
            e.preventDefault();
            void connect();
          }}
        >
          <ComputerCode
            offer={offer}
            disabled={busy || joining}
            retry={() => void run("offer")}
            say={say}
          />
          <div className="myComputer">
            <div>
              Other computer’s code
              <input
                aria-label="Other computer’s code"
                data-id="computer-code-entry"
                autoComplete="off"
                spellCheck={false}
                disabled={joining}
                value={code}
                onChange={(e) => type(e.target.value)}
              />
              {joining && <p role="status">Waiting for the other computer…</p>}
            </div>
            <button type="button" onClick={close}>
              Cancel
            </button>
            <button
              className="primary"
              data-id="computer-connect"
              disabled={joining || !code.trim()}
            >
              Link
            </button>
          </div>
        </form>
      )}
      {message && (
        <p role="status" data-id="computer-message">
          {message}
        </p>
      )}
      {!offer && (
        <div className="settingsActions">
          <button
            data-id="computer-link"
            disabled={busy}
            onClick={() => void run("offer")}
          >
            Link a computer
          </button>
        </div>
      )}
      <BrowserVisit />
    </section>
  );
}

function SyncStatus({
  problem,
  waitingTracks = 0,
  waitingRows = 0,
  longLists = 0,
  longListNames = [],
}: ReturnType<typeof useComputers>) {
  return (
    <>
      {problem && <p role="alert">{problem}</p>}
      {waitingTracks > 0 && (
        <p>
          {waitingTracks.toLocaleString()}{" "}
          {waitingTracks === 1
            ? "track with notes is"
            : "tracks with notes are"}{" "}
          waiting for a matching file.
        </p>
      )}
      {waitingRows > 0 && (
        <p>
          {waitingRows.toLocaleString()} playlist{" "}
          {waitingRows === 1 ? "row is" : "rows are"} waiting for files.
        </p>
      )}
      {longLists > 0 && (
        <p>
          Split into smaller playlists to sync ·{" "}
          {longListNames.length
            ? longListNames.join(", ")
            : longLists.toLocaleString()}
        </p>
      )}
    </>
  );
}

function ComputerCode({
  offer,
  disabled,
  retry,
  say,
}: {
  offer: Offer;
  disabled: boolean;
  retry: () => void;
  say: (message: string) => void;
}) {
  const [copied, copy] = useCopied();
  const state = offer.pairing.state;
  return (
    <div className="myComputer">
      {state === "waiting" ? (
        <div>
          This computer’s code · {timeLeft(offer.seconds)}
          <div className="pairingCode">
            <output data-id="computer-code">{offer.code}</output>
            <button
              type="button"
              data-id="copy-computer-code"
              onClick={() =>
                void navigator.clipboard.writeText(offer.code).then(
                  () => copy(offer.code),
                  () => say("Allow clipboard access to copy the code."),
                )
              }
            >
              <Icon name={copied === offer.code ? "check" : "copy"} size={16} />
              {copied === offer.code ? "Copied" : "Copy code"}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div role="status">
            {state === "refused"
              ? "Refused"
              : state === "expired"
                ? "Code expired"
                : offer.pairing.reason}
          </div>
          <button
            type="button"
            data-id="computer-new-code"
            disabled={disabled}
            onClick={retry}
          >
            New code
          </button>
        </>
      )}
    </div>
  );
}
