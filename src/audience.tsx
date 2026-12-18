// Audience, reactions and requests to play. Fed by public-rooms.ts.
import { useEffect, useRef, useState } from "react";
import { complain } from "./api";
import {
  bubbleCap,
  bubbleLife,
  claimSlot,
  djName,
  reactionKinds,
  type ReactionKind,
} from "./shell-rules";
import {
  hideReactions,
  onReaction,
  request,
  respond,
  sendReaction,
  useRoomFeed,
} from "./public-rooms";
import { NameGate, savedName } from "./welcome";

const reactionNames: Record<ReactionKind, string> = {
  fire: "Fire",
  love: "Love",
  hands: "Hands up",
  wow: "Wow",
};

// Bubbles float inside the title bar's drag area, never over decks or meters.
// A fixed set of nodes is reused; only transform and opacity animate.
export function Reactions() {
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const nodes = Array.from(box.current!.children) as HTMLElement[];
    const ends = nodes.map(() => 0);
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    return onReaction(({ kind }) => {
      const now = performance.now();
      const i = claimSlot(ends, now);
      if (i < 0) return;
      ends[i] = now + bubbleLife;
      const node = nodes[i];
      node.textContent = reactionKinds[kind];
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
  }, []);
  return (
    <span className="reactions" ref={box} aria-hidden>
      {Array.from({ length: bubbleCap }, (_, i) => (
        <span key={i} />
      ))}
    </span>
  );
}

// Host side: who is asking, with Accept and Decline. Never a dialog.
export function PlayRequests() {
  const { incoming } = useRoomFeed();
  const next = incoming[0];
  if (!next) return null;
  const answer = (accept: boolean) =>
    void respond(next.id, accept).catch(complain);
  return (
    <div
      className="playRequest"
      role="group"
      aria-label={next.from + " asks to play"}
    >
      {next.from}
      <span>asks to play</span>
      <button className="bare" onClick={() => answer(true)}>
        Accept
      </button>
      <button className="bare" onClick={() => answer(false)}>
        Decline
      </button>
    </div>
  );
}

const askText = {
  idle: "",
  pending: "Waiting for the host",
  declined: "The host said not now",
  accepted: "Accepted. You can play now.",
};

// Audience, reactions and the listener's request, inside the room panel.
export function RoomAudience() {
  const feed = useRoomFeed();
  const [gate, ask] = useState<{ reason: string; then: () => void }>();
  if (!feed.listener && !feed.count && !feed.reactions) return null;
  // Listening needs no name. Playing and reacting do.
  const named = (reason: string, then: () => void) =>
    djName(savedName()) ? then() : ask({ reason, then });
  const others = feed.count - feed.names.length;
  return (
    <section className="roomAudience" aria-labelledby="room-audience">
      <h4 id="room-audience">
        {feed.count ? feed.count + " listening" : "No one listening yet"}
      </h4>
      {!!feed.names.length && (
        <p>
          {feed.names.join(", ")}
          {others > 0 &&
            " and " + others + (others === 1 ? " other" : " others")}
        </p>
      )}
      {feed.reactions && (
        <div className="reactionPicker" role="group" aria-label="React">
          {(Object.keys(reactionKinds) as ReactionKind[]).map((kind) => (
            <button
              key={kind}
              className="bare"
              aria-label={reactionNames[kind]}
              title={reactionNames[kind]}
              onClick={() =>
                named(
                  "Choose a name before you react.",
                  () => void sendReaction(kind).catch(complain),
                )
              }
            >
              {reactionKinds[kind]}
            </button>
          ))}
        </div>
      )}
      {feed.listener && feed.requests && (
        <div className="playAsk" aria-live="polite">
          {askText[feed.ask] && <span>{askText[feed.ask]}</span>}
          {(feed.ask === "idle" || feed.ask === "declined") && (
            <button
              data-id="request-play"
              onClick={() =>
                named(
                  "Choose a name before you ask to play.",
                  () => void request().catch(complain),
                )
              }
            >
              {feed.ask === "declined" ? "Ask again" : "Request to play"}
            </button>
          )}
        </div>
      )}
      {!feed.listener && feed.reactions && (
        <label className="check">
          <input
            type="checkbox"
            checked={!feed.hidden}
            onChange={(e) => hideReactions(!e.target.checked)}
          />
          Show reactions on this computer
        </label>
      )}
      {gate && (
        <NameGate
          reason={gate.reason}
          close={() => ask(undefined)}
          done={() => {
            ask(undefined);
            gate.then();
          }}
        />
      )}
    </section>
  );
}
