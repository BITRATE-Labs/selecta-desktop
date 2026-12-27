import { createRoot } from "react-dom/client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { DesktopLink } from "./desktop-link";
import type { Page, Row } from "./desktop-worker";
import workerUrl from "./desktop-worker.ts?worker&url";
import "./desktop.css";

let visit: DesktopLink | undefined;
const off = () => () => {};
const empty = () => undefined;
addEventListener("pagehide", () => visit?.close());

type Choose = (
  file: File,
  id: string,
  read: () => Promise<File>,
  signal: AbortSignal,
  side?: number,
) => Promise<void>;

function Connect({
  notice,
  connect,
}: {
  notice?: string;
  connect: (code: string) => void;
}) {
  const [code, setCode] = useState("");
  return (
    <>
      <p>
        On your computer, open Selecta. In Settings → Library → My computers,
        choose Allow browser once.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          connect(code);
        }}
      >
        <input
          aria-label="Browser code"
          autoComplete="off"
          spellCheck={false}
          placeholder="Browser code"
          maxLength={20}
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        <button className="primary" disabled={!code.trim()}>
          Connect
        </button>
      </form>
      <p role="status">{notice}</p>
      <p>
        Keep the desktop app open. You can end access from either device.
        Closing this tab also disconnects.
      </p>
    </>
  );
}

function Results({
  page,
  buttonsDisabled,
  browse,
  pick,
}: {
  page: Page;
  buttonsDisabled: boolean;
  browse: (offset: number) => void;
  pick: (row: Row, side?: number) => void;
}) {
  return (
    <>
      <section aria-label="Tracks">
        {page.rows.map((row) => (
          <div key={row.index} className="computerTrack">
            <div>
              <strong>{row.title || "Untitled"}</strong>
              <small>
                {[row.artist, row.bpm && Math.round(row.bpm) + " BPM", row.key]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
            </div>
            <button disabled={buttonsDisabled} onClick={() => pick(row)}>
              Add
            </button>
            {[0, 1].map((side) => (
              <button
                key={side}
                disabled={buttonsDisabled}
                onClick={() => pick(row, side)}
              >
                Load {side ? "B" : "A"}
              </button>
            ))}
          </div>
        ))}
      </section>
      <nav aria-label="Track pages">
        <button
          disabled={buttonsDisabled || !page.offset}
          onClick={() => browse(Math.max(0, page.offset - 80))}
        >
          Previous
        </button>
        <span>
          {page.total
            ? (page.offset + 1).toLocaleString() +
              " to " +
              (page.offset + page.rows.length).toLocaleString() +
              " of " +
              page.total.toLocaleString()
            : "No tracks found"}
        </span>
        <button
          disabled={
            buttonsDisabled || page.offset + page.rows.length >= page.total
          }
          onClick={() => browse(page.offset + page.rows.length)}
        >
          Next
        </button>
      </nav>
    </>
  );
}

function Progress({
  link,
  busy,
  notice,
}: {
  link: DesktopLink;
  busy: string;
  notice: string;
}) {
  const state = useSyncExternalStore(link.subscribe, link.snapshot);
  const ready = state.ready;
  return (
    <footer>
      <p role="status">
        {state.percent !== undefined
          ? "Downloading " + state.percent + "%"
          : busy || notice}
      </p>
      <button onClick={() => link.close()}>
        {ready ? "Disconnect" : "Cancel"}
      </button>
    </footer>
  );
}

function Waiting({ label }: { label?: string }) {
  return (
    <p role="status">
      {label ? (
        <>
          Allow <strong>{label}</strong> in Selecta on your computer. Check that
          the names match.
        </>
      ) : (
        "Connecting…"
      )}
    </p>
  );
}

// Keep typing local to the field so each keystroke can skip the results.
function Search({
  buttonsDisabled,
  browse,
}: {
  buttonsDisabled: boolean;
  browse: (text: string) => void;
}) {
  const [query, setQuery] = useState("");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        browse(query);
      }}
    >
      <input
        type="search"
        aria-label="Search this computer"
        placeholder="Title, artist or key"
        maxLength={120}
        value={query}
        disabled={buttonsDisabled}
        onChange={(e) => setQuery(e.target.value)}
      />
      <button disabled={buttonsDisabled}>Search</button>
    </form>
  );
}

function Computer({
  module,
  dialog,
  choose,
}: {
  module: WebAssembly.Module;
  dialog: HTMLDialogElement;
  choose: Choose;
}) {
  const [link, setLink] = useState(visit);
  const state = useSyncExternalStore(
    link?.subscribe ?? off,
    link?.connection ?? empty,
  );
  const [applied, setApplied] = useState("");
  const [page, show] = useState<Page>();
  const [busy, work] = useState("");
  const [notice, say] = useState("");
  const ready = state?.ready;

  function connect(code: string) {
    if (!code.trim()) return;
    try {
      const worker = new Worker(workerUrl, { type: "module" });
      visit = new DesktopLink(worker, module, code);
      setLink(visit);
      show(undefined);
      say("");
    } catch {
      say("Couldn’t start the connection. Try again.");
    }
  }
  async function run(status: string, job: () => Promise<void>) {
    work(status);
    say("");
    try {
      await job();
    } catch (e) {
      say(e instanceof Error ? e.message : String(e));
    } finally {
      work("");
    }
  }
  function browse(text: string, offset = 0) {
    if (!link) return;
    void run("Searching…", async () => {
      const rows = await link.list(text, offset);
      if (!link.signal.aborted) {
        show(rows);
        setApplied(text);
      }
    });
  }
  useEffect(() => {
    if (ready) browse("");
    else show(undefined);
  }, [link, ready]);
  useEffect(() => {
    function cancel(event: Event) {
      // A pending Load should never appear on a deck after dismissing the
      // picker. Disconnect stays available to cancel the visit and its work.
      if (busy) event.preventDefault();
    }
    dialog.addEventListener("cancel", cancel);
    return () => dialog.removeEventListener("cancel", cancel);
  }, [dialog, busy]);

  function pick(row: Row, side?: number) {
    if (!link || !page) return;
    const request = {
      op: "track" as const,
      revision: page.revision,
      index: row.index,
    };
    void run("Loading…", async () => {
      const { id, file } = await link.track(request, row.title);
      const read = async () => (await link.track(request, row.title, id)).file;
      await choose(file, id, read, link.signal, side);
      if (side !== undefined) dialog.close();
      else say((row.title || "Track") + " added for this visit.");
    });
  }
  const buttonsDisabled = !!busy;
  return (
    <>
      <header>
        <h2 id="computer-title">My computer</h2>
        <button onClick={() => dialog.close()} disabled={!!busy}>
          {ready ? "Hide" : "Close"}
        </button>
      </header>
      {link && state && !state.ended ? (
        <>
          {ready ? (
            <>
              <p>
                Read-only. Only the tracks you choose come to this tab. Hide
                this window to keep playing.
              </p>
              <Search buttonsDisabled={buttonsDisabled} browse={browse} />
              {page && (
                <Results
                  page={page}
                  buttonsDisabled={buttonsDisabled}
                  browse={(offset) => browse(applied, offset)}
                  pick={pick}
                />
              )}
            </>
          ) : (
            <Waiting label={state.label} />
          )}

          <Progress link={link} busy={busy} notice={notice} />
        </>
      ) : (
        <Connect notice={notice || state?.ended} connect={connect} />
      )}
    </>
  );
}

export function openDesktop(module: WebAssembly.Module, choose: Choose) {
  if (document.querySelector("dialog.computerVisit")) return;
  const dialog = document.createElement("dialog");
  dialog.className = "computerVisit";
  dialog.setAttribute("aria-labelledby", "computer-title");
  document.body.append(dialog);
  const root = createRoot(dialog);
  dialog.onclose = () => {
    if (!visit?.snapshot().ready) visit?.close();
    root.unmount();
    dialog.remove();
  };
  root.render(<Computer module={module} dialog={dialog} choose={choose} />);
  dialog.showModal();
}
