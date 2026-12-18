// Audience, reactions and requests to play. Fed by public-rooms.ts.
import { useEffect, useRef, useState } from "react";
import { complain } from "./api";
import {
  bubbleCap,
  bubbleLife,
  claimSlot,
  reactionKinds,
  type ReactionKind,
} from "./shell-rules";
import {
  hideReactions,
  named,
  onReaction,
  request,
  respond,
  sendReaction,
  setListing,
  setSettings,
  useRoomFeed,
} from "./public-rooms";
import { NameGate } from "./welcome";

const reactionNames: Record<ReactionKind, string> = {
  fire: "Fire",
  hands: "Hands up",
  heart: "Heart",
  wow: "Wow",
  laugh: "Laugh",
  wave: "Wave",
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
  const { incoming, access } = useRoomFeed();
  const next = incoming[0];
  if (!next || (access !== "owner" && access !== "moderator")) return null;
  const who = next.name || "A listener";
  return (
    <div
      className="playRequest"
      role="group"
      aria-label={who + " asks to play"}
    >
      {who}
      <span>asks to play</span>
      <button
        className="bare"
        data-id="accept-request"
        onClick={() => void respond(next.role, true)}
      >
        Accept
      </button>
      <button
        className="bare"
        data-id="decline-request"
        onClick={() => void respond(next.role, false)}
      >
        Decline
      </button>
    </div>
  );
}

const askText = {
  idle: "",
  pending: "Waiting for the host",
  declined: "The host said not now",
  accepted: "",
};

// Owner and moderators change these during the room. Only the owner lists it.
function HostSettings() {
  const feed = useRoomFeed();
  const s = feed.settings;
  // Follows the room until the owner edits it.
  const [typed, retitle] = useState<string>();
  if (!s) return null;
  const owner = feed.access === "owner";
  const title = typed ?? s.listing ?? "";
  const name = title.trim() || feed.name;
  return (
    <fieldset className="startOptions roomOptions">
      {owner && (
        <>
          <label>
            Room name
            <input
              data-id="listing-name"
              placeholder={feed.name || "Optional"}
              maxLength={40}
              value={title}
              onChange={(e) => retitle(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              onBlur={() => {
                if (s.listing !== null && name && name !== s.listing)
                  void setListing(name);
              }}
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              data-id="list-publicly"
              checked={s.listing !== null}
              onChange={(e) => void setListing(e.target.checked ? name : null)}
            />
            List publicly
          </label>
        </>
      )}
      {s.listing !== null && (
        <p className="roomHint" role="status" data-id="listed">
          {s.listed || "Listing…"}
        </p>
      )}
      <label className="check">
        <input
          type="checkbox"
          data-id="allow-requests"
          checked={s.requests}
          onChange={(e) => void setSettings(e.target.checked, s.reactions)}
        />
        Allow requests to play
      </label>
      <label className="check">
        <input
          type="checkbox"
          data-id="allow-reactions"
          checked={s.reactions}
          onChange={(e) => void setSettings(s.requests, e.target.checked)}
        />
        Allow reactions
      </label>
    </fieldset>
  );
}

// Audience, reactions and the listener's request, inside the room panel.
export function RoomAudience() {
  const feed = useRoomFeed();
  const [gate, ask] = useState<{ reason: string; then: () => void }>();
  if (!feed.inRoom) return null;
  const listener = feed.access === "listener";
  const host = feed.access === "owner" || feed.access === "moderator";
  const reactions = !!feed.settings?.reactions;
  // Listening needs no name. Asking to play and reacting do.
  const withName = (reason: string, then: () => void) =>
    feed.name ? then() : ask({ reason, then });
  const others = feed.count - feed.names.length;
  return (
    <section className="roomAudience" aria-labelledby="room-audience">
      <h4 id="room-audience" data-id="audience-count">
        {feed.count ? feed.count + " listening" : "No one listening yet"}
      </h4>
      {!!feed.names.length && (
        <p data-id="audience-names">
          {feed.names.join(", ")}
          {others > 0 &&
            " and " + others + (others === 1 ? " other" : " others")}
        </p>
      )}
      {host && <HostSettings />}
      {reactions && (
        <div className="reactionPicker" role="group" aria-label="React">
          {(Object.keys(reactionKinds) as ReactionKind[]).map((kind) => (
            <button
              key={kind}
              className="bare"
              data-id={"react-" + kind}
              aria-label={reactionNames[kind]}
              title={reactionNames[kind]}
              onClick={() =>
                withName(
                  "Choose a name before you react.",
                  () => void sendReaction(kind),
                )
              }
            >
              {reactionKinds[kind]}
            </button>
          ))}
        </div>
      )}
      {listener && feed.settings?.requests && (
        <div className="playAsk" aria-live="polite">
          {askText[feed.ask] && <span>{askText[feed.ask]}</span>}
          {(feed.ask === "idle" || feed.ask === "declined") && (
            <button
              data-id="request-play"
              onClick={() =>
                withName(
                  "Choose a name before you ask to play.",
                  () => void request(),
                )
              }
            >
              {feed.ask === "declined" ? "Ask again" : "Request to play"}
            </button>
          )}
        </div>
      )}
      {!listener && reactions && (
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
          done={(name) => {
            ask(undefined);
            named(name, gate.then).catch(complain);
          }}
        />
      )}
    </section>
  );
}
