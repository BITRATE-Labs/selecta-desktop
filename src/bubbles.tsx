// Reaction bubbles. No app imports, so the web listener (web/src) shows
// them the same way. A fixed set of nodes is reused; only transform and
// opacity animate. The container decides where they float.
import { useEffect, useRef } from "react";
import {
  bubbleCap,
  bubbleLife,
  claimSlot,
  reactionKinds,
  type ReactionKind,
} from "./shell-rules";

export function Bubbles({
  listen,
  compact = false,
}: {
  compact?: boolean;
  listen: (show: (r: { kind: string }) => void) => () => void;
}) {
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const nodes = Array.from(box.current!.children) as HTMLElement[];
    const ends = nodes.map(() => 0);
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    return listen(({ kind }) => {
      const glyph = reactionKinds[kind as ReactionKind];
      const now = performance.now();
      const quiet = compact || still.matches;
      const origin = quiet ? 50 : 30 + Math.random() * 40;
      for (const direction of quiet ? [0] : [0, -1, 1, -2, 2]) {
        const i = claimSlot(ends, now);
        if (!glyph || i < 0) return;
        ends[i] = now + bubbleLife;
        const node = nodes[i];
        node.textContent = glyph;
        node.dataset.kind = kind;
        node.style.left = compact
          ? ((i + 0.5) * 100) / nodes.length + "%"
          : origin + "%";
        const dx = direction * 36;
        const dy = 95 - Math.abs(direction) * 17 + Math.random() * 15;
        node.animate(
          quiet
            ? [{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 0 }]
            : [
                { opacity: 0, transform: "translate(-50%,0) scale(.4)" },
                {
                  opacity: 1,
                  offset: 0.12,
                  transform: `translate(calc(-50% + ${dx * 0.45}px),${-dy * 0.6}px) rotate(${direction * 10}deg) scale(1.15)`,
                },
                {
                  opacity: 1,
                  offset: 0.43,
                  transform: `translate(calc(-50% + ${dx}px),${-dy}px) rotate(${direction * 15}deg) scale(1)`,
                },
                {
                  opacity: 0,
                  transform: `translate(calc(-50% + ${dx * 1.25}px),${-dy * 0.65}px) rotate(${direction * 21}deg) scale(.8)`,
                },
              ],
          { duration: bubbleLife, easing: "ease-out" },
        );
      }
    });
  }, [listen, compact]);
  return (
    <span
      className={compact ? "reactions listenReactions" : "reactions"}
      ref={box}
      aria-hidden
    >
      {Array.from({ length: compact ? 5 : bubbleCap }, (_, i) => (
        <span key={i} />
      ))}
    </span>
  );
}
