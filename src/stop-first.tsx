// One prompt for an action that needs a recording finished, a review closed or
// a live input turned off. It says what will happen, does it, then carries on.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { send, sides, type Snapshot } from "./api";
import { agentGo, needOf, question, type Need } from "./stop-rules";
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

async function clear(need: Need, s: Snapshot) {
  if (need === "recording") await send("stop");
  else if (need === "review") await send("offline");
  else {
    const local = (name: string, side: number) =>
      send("local_audio", { name, value: 0, side });
    await local("mic", 0);
    await local("miccue", 0);
    for (const i of sides)
      if (s.audio.local.input[i] === 1) await local("input", i);
  }
}

/**
 * `attempt(task, run)` runs an action. If the desk refuses because something has
 * to stop first, it asks, stops that and runs the action again. It resolves to
 * false when the DJ would rather keep going. Other errors pass through, and so
 * do all but `only` when that is given.
 */
export function useStopFirst(s: Snapshot, only?: Need) {
  const latest = useRef(s);
  latest.current = s;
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
    while (mounted.current) {
      try {
        await run();
        return true;
      } catch (e) {
        const need = needOf(e);
        if (!need || (only && need !== only)) throw e;
        const go = await new Promise<boolean>((answer) =>
          ask({ need, task, answer }),
        );
        ask(undefined);
        if (!go) return false;
        await clear(need, latest.current);
      }
    }
    return false;
  }
  const prompt = asked && (
    <StopFirst
      {...question(asked.need, asked.task)}
      agent={agentGo(asked.need)}
      answer={asked.answer}
    />
  );
  return [prompt, attempt] as const;
}
