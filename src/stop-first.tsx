// One prompt for an action that needs the decks quiet or a recording finished.
// It says what will happen, does it, then carries on with the action.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { act, send, sides, type Snapshot } from "./api";
import {
  agentGo,
  needOf,
  ownPads,
  ownPlaying,
  question,
  whole,
  type Need,
} from "./stop-rules";
import { Pop } from "./widgets";
import "./updates.css";

type Frame = (props: {
  title: string;
  close: () => void;
  children: ReactNode;
}) => ReactNode;

export function StopFirst({
  title,
  why,
  keep,
  go,
  agent,
  answer,
  frame: Frame = Pop,
}: ReturnType<typeof question> & {
  /** The go button's name for agents. Without one, only the DJ can press it. */
  agent?: string;
  answer: (go: boolean) => void;
  frame?: Frame;
}) {
  return (
    <Frame title={title} close={() => answer(false)}>
      <div className="updatePanel" data-id="stop-first">
        {why.map((text) => (
          <p key={text}>{text}</p>
        ))}
        <div className="updateActions">
          <button
            // showModal() focuses this one, so Enter never stops anything.
            ref={(el) => el?.setAttribute("autofocus", "")}
            data-id="stop-keep"
            data-agent="stop-decks.keep"
            onClick={() => answer(false)}
          >
            {keep}
          </button>
          <button
            className="primary"
            data-id="stop-go"
            data-agent={agent}
            data-agent-secret={agent ? undefined : true}
            onClick={() => answer(true)}
          >
            {go}
          </button>
        </div>
      </div>
    </Frame>
  );
}

/** Pause this DJ's decks and, outside a room, the sampler pads. */
export async function stopDecks(s: Snapshot) {
  const { decks } = s.view.board;
  const own = ownPlaying(s);
  await Promise.all([
    ...sides
      .filter((i) => own.includes(i))
      .map((i) => act(i, decks[i], "pause")),
    ownPads(s) && act(0, decks[0], "sample", 0),
  ]);
}

async function clear(need: Need, s: Snapshot, back?: () => void) {
  if (need === "decks" || need === "both") await stopDecks(s);
  if (need === "recording") await send("stop");
  else if (need === "review") {
    await send("offline");
    back?.();
  } else if (need === "inputs" || need === "both") {
    const local = (name: string, side: number) =>
      send("local_audio", { name, value: 0, side });
    await local("mic", 0);
    for (const i of sides)
      if (s.audio.local.input[i] === 1) await local("input", i);
  }
}

/**
 * `attempt(task, run)` runs an action. If the desk refuses because something has
 * to stop first, it asks, stops that and runs the action again. It resolves to
 * false when the DJ would rather keep going. Other errors pass through.
 */
export function useStopFirst(s: Snapshot, back?: () => void) {
  const latest = useRef({ s, back });
  latest.current = { s, back };
  const mounted = useRef(true);
  const [asked, ask] = useState<{
    need: Need;
    task: string;
    answer: (go: boolean) => void;
  }>();
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function attempt(task: string, run: () => Promise<unknown>) {
    let cleared: Need[] = [];
    let until = 0;
    while (mounted.current) {
      try {
        await run();
        return true;
      } catch (e) {
        const need = needOf(e);
        if (!need) throw e;
        // A deck stops at the next audio block, or once the room agrees.
        if (cleared.includes(need) && Date.now() < until) {
          await new Promise((done) => setTimeout(done, 60));
          continue;
        }
        const go = await new Promise<boolean>((answer) =>
          ask({ need, task, answer }),
        );
        ask(undefined);
        if (!go) return false;
        const all = whole(need, latest.current.s);
        await clear(all, latest.current.s, latest.current.back);
        cleared = all === "both" ? ["decks", "inputs"] : [need];
        until = Date.now() + 2000;
      }
    }
    return false;
  }
  const need = asked && whole(asked.need, s);
  const prompt = need && (
    <StopFirst
      {...question(need, asked.task, s)}
      agent={agentGo(need)}
      answer={asked.answer}
    />
  );
  return [prompt, attempt] as const;
}
