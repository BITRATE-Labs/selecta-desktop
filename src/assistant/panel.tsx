import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "../icons";
import { SelectaMark } from "../selecta-mark";
import { TrackHandle } from "../track-handle";
import { displayKey } from "../music";
import { collection, observe, type State } from "./desk";
import { Changes } from "./events";
import { showReviews } from "./review-state";
import { account, previous, retain, save } from "./session";
import { connect, type Owner } from "./tools";
import {
  Declined,
  exchange,
  runTurn,
  type Consent,
  type Exchange,
  type Feedback,
} from "./turn";
import { evaluation } from "./eval";
import { Guidance } from "./input";
import { playable } from "./library";
import "./panel.css";

type Pending = { choice: Consent; answer: (yes: boolean) => void };
type Context = {
  owner: Owner;
  live: RefObject<State>;
  changes: Changes;
  lib: State["lib"];
};
export default function Panel({
  owner,
  state,
}: {
  owner: Owner;
  state: State;
}) {
  const live = useRef(state);
  const [changes] = useState(() => new Changes());
  useLayoutEffect(() => {
    live.current = state;
    changes.observe(observe(state));
  }, [state, changes]);
  return <Gate owner={owner} live={live} changes={changes} lib={state.lib} />;
}
const Gate = memo(function Gate(props: Context) {
  const { owner } = props;
  const [allowed, allow] = useState(false);
  const [open, show] = useState(false);
  const request = useRef<AbortController | null>(null);
  const verify = useCallback(
    async (reveal = false) => {
      request.current?.abort();
      const abort = (request.current = new AbortController());
      const ok = await account(owner, abort.signal)
        .access()
        .catch(() => false);
      if (abort.signal.aborted) return;
      allow(ok);
      if (reveal || !ok) show(ok);
    },
    [owner],
  );
  useEffect(() => {
    void verify();
    const retry = () => void verify();
    const interval = window.setInterval(retry, 60000);
    window.addEventListener("online", retry);
    return () => {
      request.current?.abort();
      clearInterval(interval);
      window.removeEventListener("online", retry);
    };
  }, [verify]);
  if (!allowed) return null;
  return (
    <Chat
      {...props}
      open={open}
      toggle={() => (open ? show(false) : void verify(true))}
    />
  );
});

function Notice({ pending }: { pending: Pending }) {
  const { choice, answer } = pending;
  return (
    <section
      className="askConfirm"
      aria-label="Review the proposed action"
      role="group"
    >
      <strong>{choice.title}</strong>
      <ul>
        {choice.lines.map((line, i) => (
          <li dir="auto" key={i}>
            {line}
          </li>
        ))}
      </ul>
      <div>
        <button type="button" onClick={() => answer(false)}>
          Cancel
        </button>
        <button
          type="button"
          className={choice.kind === "delete" ? "bad" : "lit"}
          data-id="assistant-approve"
          onClick={() => answer(true)}
        >
          {choice.kind === "share"
            ? "Share download"
            : choice.kind === "audio"
              ? "Send excerpts"
              : choice.kind === "delete"
                ? "Confirm removal"
                : choice.kind === "live"
                  ? "Run now"
                  : "Apply"}
        </button>
      </div>
    </section>
  );
}

function Rate({
  row,
  update,
}: {
  row: Exchange;
  update: (f: Feedback) => void;
}) {
  const [editing, edit] = useState(false);
  const [copied, copiedToClipboard] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(
        JSON.stringify(evaluation(row), null, 2),
      );
      copiedToClipboard("Copied");
    } catch {
      copiedToClipboard("Copy failed");
    }
  }
  return (
    <>
      <div className="askRate">
        {row.tools.length > 0 && (
          <span>
            {row.tools.length} {row.tools.length === 1 ? "step" : "steps"}
          </span>
        )}
        {[true, false].map((helpful) => (
          <button
            key={String(helpful)}
            type="button"
            className="bare"
            aria-label={helpful ? "Helpful" : "Missed it"}
            aria-pressed={row.feedback?.helpful === helpful}
            onClick={() => {
              update({ ...row.feedback, helpful });
              edit(true);
              copiedToClipboard("");
            }}
          >
            {helpful ? "👍" : "👎"}
          </button>
        ))}
        {row.feedback && (
          <button type="button" className="bare" onClick={() => edit(!editing)}>
            {editing ? "Done" : "Feedback"}
          </button>
        )}
      </div>
      {editing && row.feedback && (
        <div className="askFeedback">
          <textarea
            aria-label="Feedback for this response"
            placeholder="What should happen next time?"
            rows={2}
            maxLength={800}
            value={row.feedback.note ?? ""}
            onChange={(e) => {
              update({
                helpful: row.feedback!.helpful,
                note: e.currentTarget.value,
              });
              copiedToClipboard("");
            }}
          />
          <div>
            <span>Saved here</span>
            <button
              type="button"
              className="bare"
              onClick={copy}
              data-hint="Copy this question, answer, actions and feedback as a local evaluation case"
            >
              {copied || "Copy eval"}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
const Cards = memo(function Cards({
  lib,
  ids,
}: {
  lib: State["lib"];
  ids: string[];
}) {
  if (!ids.length) return null;
  const index = collection(lib);
  return (
    <div className="askTracks">
      {ids.map((id) => {
        const song = index.track(id);
        if (!song)
          return (
            <span className="askMissing" key={id}>
              Track unavailable
            </span>
          );
        const { bpm } = song.marks;
        const detail = [
          bpm > 0 ? Math.round(bpm * 10) / 10 + " BPM" : "",
          displayKey(song.key),
          song.meta?.Genre,
          !playable(song) ? "Reference" : "",
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <TrackHandle key={id} song={song} className="askTrack">
            {detail && <small dir="auto">{detail}</small>}
          </TrackHandle>
        );
      })}
    </div>
  );
});

function problem(error: unknown, stopped: boolean) {
  if (error instanceof Declined) return "Cancelled. I skipped that request.";
  if (stopped)
    return "Stopped. Check the desk for any actions already in progress.";
  if (error instanceof Guidance) return error.message;
  if (String(error).includes("Assistant limit"))
    return "The assistant reached its usage limit. Try again later.";
  return "I couldn’t finish that step. Check your connection and the desk before retrying.";
}

function Chat({
  owner,
  live,
  lib,
  changes,
  open,
  toggle,
}: Context & { open: boolean; toggle: () => void }) {
  const [rows, setRows] = useState(() => previous(owner.member));
  useLayoutEffect(() => {
    showReviews(rows);
    return () => showReviews();
  }, [rows]);
  const [draft, type] = useState("");
  const [saved, savedHere] = useState(true);
  const [clearing, clear] = useState<false | "confirm" | "failed">(false);
  const clearButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const [busy, progress] = useState("");
  const [pending, confirm] = useState<Pending>();
  const [question, setQuestion] = useState("");
  const running = useRef<AbortController | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(
    () => () => {
      running.current?.abort();
      running.current = null;
    },
    [],
  );
  useLayoutEffect(() => {
    if (!open) return;
    const node = log.current;
    if (node) node.scrollTop = node.scrollHeight;
    if (!busy) editor.current?.focus({ preventScroll: true });
  }, [open, question, rows.length, pending, busy]);
  function remember(next: Exchange[]) {
    setRows(retain(next));
    savedHere(save(owner, next));
  }
  useLayoutEffect(() => {
    if (clearing === "confirm")
      cancelButton.current?.focus({ preventScroll: true });
  }, [clearing]);
  function cancelClear() {
    clear(false);
    clearButton.current?.focus({ preventScroll: true });
  }
  function clearChat() {
    if (running.current) return;
    if (!save(owner, [])) {
      clear("failed");
      return;
    }
    setRows([]);
    savedHere(true);
    clear(false);
  }
  function close() {
    clear(false);
    toggle();
    button.current?.focus();
  }
  function stop() {
    running.current?.abort();
    confirm(undefined);
  }
  async function ask() {
    const text = draft.trim();
    if (!text || running.current) return;
    const controller = (running.current = new AbortController());
    const { signal } = controller;
    const links: string[] = [];
    const clean = text.replace(
      /https:\/\/trackselecta\.com\/friend\/[A-Za-z0-9_-]+\/?(?:[?#]\S*)?/g,
      (link) => {
        if (links.length < 4) links.push(link);
        return "[Selecta friend link]";
      },
    );
    const row = exchange(clean);
    setQuestion(clean);
    type("");
    clear(false);
    progress("Thinking");
    const propose = (choice: Consent) =>
      new Promise<void>((resolve, reject) => {
        const abort = () => reject(new DOMException("Stopped", "AbortError"));
        signal.addEventListener("abort", abort, { once: true });
        confirm({
          choice,
          answer: (yes) => {
            signal.removeEventListener("abort", abort);
            confirm(undefined);
            if (yes) {
              progress(
                choice.kind === "audio" ? "Preparing audio" : "Applying change",
              );
              resolve();
            } else reject(new Declined());
          },
        });
      });
    try {
      const host = connect(
        owner,
        () => live.current,
        signal,
        progress,
        propose,
        (action) => row.actions.push(action),
        links,
      );
      await runTurn(host, row, rows, changes.take());
    } catch (error) {
      row.answer = problem(error, signal.aborted);
    } finally {
      if (running.current === controller) {
        running.current = null;
        progress("");
        confirm(undefined);
        setQuestion("");
        remember([...rows, row]);
      }
    }
  }
  const intro = (
    <div className="askIntro">
      {[
        "Find tracks that fit what’s playing",
        "Review a drop on deck 1",
        "Which settings control Smart Snap?",
      ].map((prompt) => (
        <button
          type="button"
          className="bare"
          key={prompt}
          onClick={() => {
            type(prompt);
            editor.current?.focus();
          }}
        >
          {prompt}
          <Icon name="arrow" size={13} />
        </button>
      ))}
    </div>
  );
  const body = (
    <aside
      data-agent-secret=""
      className="askPanel"
      aria-label="Selecta assistant"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          if (clearing) cancelClear();
          else if (pending) pending.answer(false);
          else close();
        }
      }}
    >
      <div className="askHeader">
        <Icon name="waves" size={18} />
        <strong>Assistant</strong>
        <button
          ref={clearButton}
          type="button"
          className="bare askAction"
          aria-label="Clear chat"
          data-hint="Clear chat"
          aria-expanded={!!clearing}
          disabled={!rows.length || !!busy}
          onClick={() => (clearing ? cancelClear() : clear("confirm"))}
        >
          <Icon name="trash" size={16} />
        </button>
        <button
          type="button"
          className="bare askAction"
          aria-label="Hide assistant"
          data-hint="Hide assistant"
          onClick={close}
        >
          <Icon name="close" size={16} />
        </button>
      </div>
      {clearing && (
        <div className="askClear" role="group" aria-label="Clear chat">
          {clearing === "failed" ? (
            <span role="alert">Couldn’t clear the saved chat.</span>
          ) : (
            <span>Clear this chat and its feedback on this device?</span>
          )}
          <div>
            <button type="button" ref={cancelButton} onClick={cancelClear}>
              Cancel
            </button>
            <button type="button" className="bad" onClick={clearChat}>
              Clear chat
            </button>
          </div>
        </div>
      )}
      <div className="askLog" role="log" ref={log} aria-label="Conversation">
        {!rows.length && !question && intro}
        {rows.map((row, i) => (
          <div className="askExchange" key={row.time}>
            <p className="askQuestion" dir="auto">
              {row.question}
            </p>
            {row.actions.map((action, n) => (
              <p className="askReceipt" key={n}>
                <Icon name="check" size={13} />
                {action}
              </p>
            ))}
            <p dir="auto">{row.answer}</p>
            {!!row.reviews?.length && (
              <details className="askReviews">
                <summary>
                  {row.reviews.length}{" "}
                  {row.reviews.length === 1 ? "marker" : "markers"} reviewed
                </summary>
                {row.reviews.map((r, index) => (
                  <p key={index}>
                    <bdi>{r.track}</bdi> · {r.kind} {r.at}s<br />
                    {r.evidence}
                  </p>
                ))}
              </details>
            )}
            <Cards lib={lib} ids={row.cards} />
            {!busy && (
              <Rate
                row={row}
                update={(feedback) =>
                  remember(
                    rows.map((r, j) => (j === i ? { ...r, feedback } : r)),
                  )
                }
              />
            )}
          </div>
        ))}
        {question && (
          <p dir="auto" className="askQuestion">
            {question}
          </p>
        )}
      </div>
      {pending ? (
        <Notice pending={pending} />
      ) : (
        busy && (
          <div className="askStatus" role="status">
            <i className="askSpin" />
            {busy}
            <button type="button" onClick={stop}>
              Stop
            </button>
          </div>
        )
      )}
      {!saved && (
        <p role="alert">
          Storage is full. Recent changes may only last until you close the
          desk.
        </p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void ask();
        }}
      >
        <textarea
          aria-label="Ask the assistant"
          ref={editor}
          placeholder="Find a track or ask about the desk"
          maxLength={4000}
          rows={2}
          value={draft}
          onChange={(e) => type(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              void ask();
            }
          }}
        />
        <button
          type="submit"
          aria-label="Send message"
          disabled={!!busy || !draft.trim()}
        >
          <Icon name="arrow" size={18} />
        </button>
      </form>
    </aside>
  );
  return (
    <>
      <button
        type="button"
        ref={button}
        data-id="assistant"
        data-agent-secret=""
        aria-label={pending ? "Review assistant request" : "Assistant"}
        aria-pressed={open}
        className="bare askToggle"
        data-busy={(!!busy && !pending) || undefined}
        data-review={!!pending || undefined}
        onClick={open ? close : toggle}
        data-hint={pending ? "Waiting for your approval" : "Assistant"}
      >
        <SelectaMark />
        <span>Ask</span>
      </button>
      {open && createPortal(body, document.body)}
    </>
  );
}
