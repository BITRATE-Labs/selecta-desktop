import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import type { Song } from "../api";
import { Icon } from "../icons";
import { SelectaMark } from "../selecta-mark";
import { TrackHandle } from "../track-handle";
import { displayKey } from "../music";
import { collection, observe, type State } from "./desk";
import { Changes } from "./events";
import { showReviews } from "./review-state";
import {
  account,
  previous,
  retain,
  save,
  controlMode,
  saveControl,
  allowsAudio,
  saveAudio,
} from "./session";
import { permission } from "./permissions";
import { connect, type Owner } from "./tools";
import {
  Declined,
  exchange,
  displayCards,
  runTurn,
  stepIssue,
  type Consent,
  type Exchange,
  type Feedback,
} from "./turn";
import { evaluation } from "./eval";
import { Guidance } from "./input";
import { playable } from "./library";
import { LiveDJ } from "./live";
import { LiveBar } from "./live-panel";
import "./panel.css";

type Pending = {
  choice: Consent;
  answer: (yes: boolean, rememberAudio?: boolean) => void;
};
const modes = [
  ["off", "Off", "Search and answers only"],
  ["ask", "Ask every time", "Review each action"],
  [
    "auto",
    "Auto-allow",
    "Run actions immediately. Confirm removals, sharing and sensitive changes.",
  ],
] as const;
type Context = {
  owner: Owner;
  live: RefObject<State>;
  changes: Changes;
  lib: State["lib"];
  load?: (song: Song) => void;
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
  const load = useCallback((song: Song) => {
    live.current.put(undefined, song, "double");
  }, []);
  return (
    <Gate
      owner={owner}
      live={live}
      changes={changes}
      lib={state.lib}
      load={state.s.deck_settings.smart_load ? load : undefined}
    />
  );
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

const confirmLabel: Record<Consent["kind"], string> = {
  share: "Share download",
  audio: "Always allow",
  delete: "Confirm removal",
  activate: "Start Live",
  live: "Run now",
  change: "Apply",
};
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
        {choice.kind === "audio" && (
          <button
            type="button"
            data-id="assistant-audio-once"
            onClick={() => answer(true)}
          >
            Send once
          </button>
        )}
        <button
          type="button"
          className={choice.kind === "delete" ? "bad" : "lit"}
          data-id="assistant-approve"
          onClick={() => answer(true, choice.kind === "audio")}
        >
          {confirmLabel[choice.kind]}
        </button>
      </div>
    </section>
  );
}

function CopyReply({ text }: { text: string }) {
  const [result, show] = useState("");
  useEffect(() => {
    if (!result) return;
    const id = window.setTimeout(() => show(""), 1600);
    return () => window.clearTimeout(id);
  }, [result]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      show("Copied");
    } catch {
      show("Copy failed");
    }
  }
  return (
    <button
      type="button"
      className="bare askCopy"
      aria-label={result || "Copy reply"}
      data-hint={result || "Copy reply"}
      data-active={!!result}
      onClick={copy}
    >
      {result === "Copy failed" ? (
        result
      ) : (
        <Icon name={result ? "check" : "copy"} size={14} />
      )}
    </button>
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
            <Icon name="thumb" size={14} />
          </button>
        ))}
        <CopyReply text={row.answer} />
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
  load,
}: Pick<Context, "lib" | "load"> & { ids: string[] }) {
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
          <TrackHandle
            key={id}
            song={song}
            className="askTrack"
            load={playable(song) ? load : undefined}
          >
            {detail && <small dir="auto">{detail}</small>}
          </TrackHandle>
        );
      })}
    </div>
  );
});

function problem(error: unknown, stopped: boolean) {
  if (error instanceof Declined) return "Cancelled.";
  if (stopped)
    return "Stopped. Check the desk for any actions already in progress.";
  if (error instanceof Guidance) return error.message;
  return stepIssue(error);
}

function Chat({
  owner,
  live,
  lib,
  load,
  changes,
  open,
  toggle,
}: Context & { open: boolean; toggle: () => void }) {
  const [rows, setRows] = useState(() => previous(owner.member));
  const [dj] = useState(() => new LiveDJ(owner, () => live.current, changes));
  const active = useSyncExternalStore(dj.subscribe, dj.running);
  useEffect(
    () => () => {
      void dj.stop();
    },
    [dj],
  );
  useLayoutEffect(() => {
    showReviews(rows);
    return () => showReviews();
  }, [rows]);
  const [draft, type] = useState("");
  const [saved, savedHere] = useState(true);
  const [mode, setMode] = useState(() => controlMode(owner.member));
  const [modeSaved, savedMode] = useState(true);
  const [audio, setAudio] = useState(() => allowsAudio(owner.member));
  const [audioSaved, savedAudio] = useState(true);
  const audioAllowed = useRef(audio);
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
  function changeMode(value: string) {
    const next = permission(value);
    if (mode === next) return;
    // A new setting applies to future requests. Changing it can never approve
    // a pending prompt or let a previous model reply through.
    stop();
    dj.stop();
    setMode(next);
    savedMode(saveControl(owner, next));
  }
  function changeAudio(allow: boolean) {
    audioAllowed.current = allow;
    setAudio(allow);
    savedAudio(saveAudio(owner, allow));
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
        if (choice.kind === "audio" && audioAllowed.current) {
          resolve();
          return;
        }
        const abort = () => reject(new DOMException("Stopped", "AbortError"));
        signal.addEventListener("abort", abort, { once: true });
        confirm({
          choice,
          answer: (yes, rememberAudio) => {
            signal.removeEventListener("abort", abort);
            confirm(undefined);
            if (yes && !signal.aborted) {
              if (rememberAudio && choice.kind === "audio") changeAudio(true);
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
        mode,
        dj,
        changes,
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
  function permissionButtons() {
    return (
      <>
        {" "}
        <div
          className="askModes"
          role="group"
          aria-label="Assistant control"
          data-id="assistant-control"
        >
          {modes.map(([key, name, hint]) => (
            <button
              key={key}
              type="button"
              className={mode === key ? "primary" : "bare"}
              data-id={"assistant-mode-" + key}
              data-hint={hint}
              aria-pressed={mode === key}
              onClick={() => changeMode(key)}
            >
              {name}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="bare askAudio"
          data-id="assistant-audio"
          disabled={mode === "off" || !!pending}
          aria-pressed={audio && mode !== "off"}
          aria-label="Always allow audio excerpts"
          data-hint={
            mode === "off"
              ? "Audio is off"
              : audio
                ? "Ask before sending excerpts to Astra"
                : "Allow Astra to hear track excerpts without asking"
          }
          onClick={() => {
            if (audio) stop();
            changeAudio(!audio);
          }}
        >
          <Icon name="waves" size={14} />
          <span>Audio</span>
        </button>
        <button
          type="button"
          className="bare askLiveToggle"
          data-id="assistant-live"
          aria-pressed={dj.on}
          disabled={!active && (mode === "off" || !!busy)}
          data-hint={
            active
              ? "Cancel future moves and leave playback running"
              : "Watch the solo decks and suggest tracks"
          }
          onClick={() => {
            if (active) {
              stop();
              dj.stop();
            } else dj.watch();
          }}
        >
          <Icon name="clock" size={14} />
          Live
        </button>
      </>
    );
  }
  function panel() {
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
    return (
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
          {permissionButtons()}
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
        <LiveBar
          dj={dj}
          library={collection(lib)}
          load={load}
          stop={() => {
            stop();
            dj.stop();
          }}
        />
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
              <Cards lib={lib} ids={displayCards(row)} load={load} />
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
        {(!modeSaved || !audioSaved) && (
          <p role="alert">Permission changed for this session only.</p>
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
  }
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
        data-live={active || undefined}
        onClick={open ? close : toggle}
        data-hint={
          pending
            ? "Waiting for your approval"
            : active
              ? "Live · open to see the plan or stop"
              : "Assistant"
        }
      >
        <SelectaMark />
        <span>Ask</span>
      </button>
      {open && createPortal(panel(), document.body)}
    </>
  );
}
