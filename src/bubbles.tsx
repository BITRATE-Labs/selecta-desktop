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
}: {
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
      const i = claimSlot(ends, now);
      if (!glyph || i < 0) return;
      ends[i] = now + bubbleLife;
      const node = nodes[i];
      node.textContent = glyph;
      node.dataset.kind = kind;
      node.style.left = 6 + Math.random() * 88 + "%";
      node.animate(
        still.matches
          ? [{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 0 }]
          : [
              { opacity: 0, transform: "translateY(4px) scale(0.8)" },
              { opacity: 1, offset: 0.2 },
              { opacity: 0, transform: "translateY(-18px) scale(1)" },
            ],
        { duration: bubbleLife, easing: "ease-out" },
      );
    });
  }, [listen]);
  return (
    <span className="reactions" ref={box} aria-hidden>
      {Array.from({ length: bubbleCap }, (_, i) => (
        <span key={i} />
      ))}
    </span>
  );
}
