// Reaction bubbles. No app imports, so the web listener (web/src) shows
// them the same way. A fixed set of nodes is reused; only transform and
// opacity animate. The container decides where they float.
import { useEffect, useRef } from "react";
import {
  bubbleCap,
  bubbleLife,
  claimSlot,
  reactionKinds,
  type ReactionBubble,
  type ReactionKind,
} from "./shell-rules";

export function Bubbles({
  listen,
  compact = false,
}: {
  compact?: boolean;
  listen: (show: (r: ReactionBubble) => void) => () => void;
}) {
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const nodes = Array.from(box.current!.children) as HTMLElement[];
    const ends = nodes.map(() => 0);
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    return listen(({ kind, deck }) => {
      // The full desk places targeted reactions beside the matching deck.
      if (deck && !compact) return;
      const glyph = reactionKinds[kind as ReactionKind];
      const now = performance.now();
      const quiet = compact || still.matches;
      const origin = quiet ? 50 : 30 + Math.random() * 40;
      // A phone may only have space between the two buttons for one
      // reaction. Leave room for the deck number next to the emoji.
      const slots = compact
        ? Math.max(
            1,
            Math.min(nodes.length, Math.floor(box.current!.clientWidth / 34)),
          )
        : nodes.length;
      for (const direction of quiet ? [0] : [0, -1, 1, -2, 2]) {
        const i = claimSlot(ends, now);
        if (!glyph || i < 0 || i >= slots) return;
        ends[i] = now + bubbleLife;
        const node = nodes[i];
        node.textContent = deck ? deck.side + 1 + " " + glyph : glyph;
        node.dataset.kind = kind;
        node.toggleAttribute("data-targeted", !!deck);
        node.style.left = compact
          ? ((i + 0.5) * 100) / slots + "%"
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
