// Audience, reactions and requests to play. Fed by public-rooms.ts.
import { useState } from "react";
import { useSetting, setSetting } from "./settings-store";
import { rememberRoom, roomDefaults } from "./room-preferences";
import { Icon } from "./icons";
import { complain } from "./api";
import { Bubbles } from "./bubbles";
import { Pop } from "./widgets";
import {
  reactionKinds,
  type ReactionKind,
  type RoomSettings,
} from "./shell-rules";
import {
  dropWish,
  hideReactions,
  named,
  onReaction,
  request,
  respond,
  sendReaction,
  setListing,
  setOpenControl,
  setSplitDecks,
  setLibraryPrompt,
  setThemeOffer,
  setAutoApprove,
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

// A listener chooses a name before asking to play.
function ListenerName({ close, run }: { close: () => void; run: () => void }) {
  return (
    <NameGate
      reason="Your name"
      close={close}
      done={(name) => {
        close();
        named(name, run).catch(complain);
      }}
    />
  );
}
// Bubbles float inside the title bar's drag area, never over decks or meters.
export function Reactions({ compact = false }: { compact?: boolean }) {
  return <Bubbles listen={onReaction} compact={compact} />;
}

// A quick reaction without covering the mixer.
export function ReactionMenu() {
  const feed = useRoomFeed();
  if (!feed.live || !feed.settings?.reactions) return null;
  return (
    <>
      <button
        className="bare reactButton"
        aria-label="React"
        data-id="reactions-menu"
        data-hint="React"
        popoverTarget="room-reactions"
        onClick={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const menu = document.getElementById("room-reactions")!;
          menu.style.left =
            Math.max(
              8,
              Math.min(window.innerWidth - 228, box.left + box.width / 2 - 110),
            ) + "px";
          menu.style.top = box.bottom + 6 + "px";
        }}
      >
        <svg
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9" />
          <path d="M9 9v1m6-1v1m-7 4q4 5 8 0" />
        </svg>
      </button>
      <div
        id="room-reactions"
        popover="auto"
        role="group"
        aria-label="Room reactions"
      >
        {(Object.keys(reactionKinds) as ReactionKind[]).map((kind) => (
          <button
            key={kind}
            className="bare"
            aria-label={reactionNames[kind]}
            data-hint={reactionNames[kind]}
            onClick={(e) => {
              e.currentTarget.parentElement?.hidePopover();
              void sendReaction(kind);
            }}
          >
            {reactionKinds[kind]}
          </button>
        ))}
      </div>
    </>
  );
}
// Host side: who is asking, with Accept and Decline.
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
      data-hint={who + " asks to play"}
    >
      <b data-hint-clip>{who}</b>
      <span>asks to play</span>
      <button
        className="bare"
        data-id="accept-request"
        data-hint={"Accept " + who}
        onClick={() => void respond(next.role, true)}
      >
        <Icon name="check" size={15} />
        Accept
      </button>
      <button
        className="bare"
        data-id="decline-request"
        data-hint={"Decline " + who}
        onClick={() => void respond(next.role, false)}
      >
        <Icon name="close" size={15} />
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

function OwnerOptions({ s }: { s: RoomSettings }) {
  return (
    <>
      {s.theme !== undefined && (
        <label className="check">
          <input
            type="checkbox"
            data-id="room-offer-theme"
            checked={!!s.theme}
            onChange={(e) => {
              rememberRoom({ offerTheme: e.target.checked });
              void setThemeOffer(e.target.checked);
            }}
          />
          Offer my theme to guests
        </label>
      )}
      {s.ask_library != null && (
        <label className="check">
          <input
            type="checkbox"
            data-id="room-ask-library"
            checked={s.ask_library}
            onChange={(e) => {
              rememberRoom({ askLibrary: e.target.checked });
              void setLibraryPrompt(e.target.checked);
            }}
          />
          Ask joining DJs to share their libraries
        </label>
      )}
      <label
        className="check"
        data-hint="Give each joining DJ two or four free decks to match their controller. Sharing stays available."
      >
        <input
          type="checkbox"
          data-id="split-decks"
          checked={s.split_decks != null}
          onChange={(e) => {
            rememberRoom({ splitDecks: e.target.checked });
            void setSplitDecks(e.target.checked);
          }}
        />
        Assign decks to each DJ on join
      </label>
      {s.open_control != null && (
        <label className="check">
          <input
            type="checkbox"
            data-id="open-control"
            checked={s.open_control}
            onChange={(e) => {
              rememberRoom({ openControl: e.target.checked });
              void setOpenControl(e.target.checked);
            }}
          />
          Let all DJs control every deck
        </label>
      )}
    </>
  );
}

// Owner and moderators change these during the room. Only the owner lists it.
function HostSettings() {
  const feed = useRoomFeed();
  const s = feed.settings;
  // Follows the room until the owner edits it.
  const [typed, retitle] = useState<string>();
  if (!s) return null;
  const owner = feed.access === "owner";
  const title = typed ?? s.listing ?? roomDefaults().name;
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
              onChange={(e) => {
                retitle(e.target.value);
                rememberRoom({ name: e.target.value });
              }}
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
              onChange={(e) => {
                rememberRoom({ listed: e.target.checked });
                void setListing(e.target.checked ? name : null);
              }}
            />
            List publicly
          </label>
        </>
      )}
      {owner && <OwnerOptions s={s} />}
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
          onChange={(e) => {
            if (owner) rememberRoom({ requests: e.target.checked });
            void setSettings(e.target.checked, s.reactions);
          }}
        />
        Allow requests to play
      </label>
      {owner && s.requests && (
        <label className="check" data-hint="Anyone who asks can DJ.">
          <input
            type="checkbox"
            data-id="auto-approve"
            checked={s.auto_approve}
            onChange={(e) => void setAutoApprove(e.target.checked)}
          />
          Automatically approve new DJ requests
        </label>
      )}
      <label className="check">
        <input
          type="checkbox"
          data-id="allow-reactions"
          checked={s.reactions}
          onChange={(e) => {
            if (owner) rememberRoom({ reactions: e.target.checked });
            void setSettings(s.requests, e.target.checked);
          }}
        />
        Allow reactions
      </label>
    </fieldset>
  );
}

function PlayAsk() {
  const feed = useRoomFeed();
  const [gate, ask] = useState(false);
  return (
    <div className="playAsk" aria-live="polite">
      {askText[feed.ask] && <span>{askText[feed.ask]}</span>}
      {(feed.ask === "idle" || feed.ask === "declined") && (
        <button
          data-id="request-play"
          onClick={() => (feed.name ? void request() : ask(true))}
        >
          {feed.ask === "declined" ? "Ask again" : "Request to play"}
        </button>
      )}
      {gate && (
        <ListenerName close={() => ask(false)} run={() => void request()} />
      )}
    </div>
  );
}

function requestRefusal(feed: ReturnType<typeof useRoomFeed>) {
  if (feed.settings?.requests === false)
    return "This room doesn’t take requests";
  return feed.ask === "declined" ? askText.declined : "";
}
/** Opened by whatever a listener does that needs a deck. See `asDj`. */
export function JoinDj() {
  const feed = useRoomFeed();
  const [gate, ask] = useState(false);
  const { wish, settings } = feed;
  if (!wish) return null;
  if (gate)
    return <ListenerName close={() => ask(false)} run={() => void request()} />;
  const open = settings?.auto_approve;
  const waiting = feed.ask === "pending" || !feed.inRoom;
  const refused = requestRefusal(feed);
  return (
    <Pop title="Join as DJ?" close={dropWish}>
      <p>
        <strong>{wish.what}</strong>
      </p>
      {(refused || waiting) && (
        <p role="status">{refused || (open ? "Joining…" : askText.pending)}</p>
      )}
      <div className="roomButtons">
        <button data-id="join-cancel" onClick={dropWish}>
          {refused ? "Close" : "Cancel"}
        </button>
        {!refused && !waiting && (
          <button
            className="primary"
            data-id="join-dj"
            onClick={() => (feed.name ? void request() : ask(true))}
          >
            {open
              ? "Join" + (wish.verb ? " and " + wish.verb : "")
              : "Ask to play"}
          </button>
        )}
      </div>
    </Pop>
  );
}

// Everything a listener can do, in one row under the music (listen-desk.tsx).
export function ListenerActions() {
  const feed = useRoomFeed();
  if (!feed.live) return null;
  return (
    <div className="listenerActions">
      {feed.settings?.reactions && (
        <div role="group" aria-label="React">
          {(Object.keys(reactionKinds) as ReactionKind[]).map((kind) => (
            <button
              key={kind}
              aria-label={reactionNames[kind]}
              onClick={() => void sendReaction(kind)}
            >
              {reactionKinds[kind]}
            </button>
          ))}
        </div>
      )}
      {feed.settings?.requests && <PlayAsk />}
    </div>
  );
}

function audienceNames(feed: ReturnType<typeof useRoomFeed>) {
  if (!feed.names.length) return null;
  const others = feed.count - feed.names.length;
  return (
    <p data-id="audience-names">
      {feed.names.join(", ")}
      {others > 0 && " and " + others + (others === 1 ? " other" : " others")}
    </p>
  );
}

// Audience, reactions and the listener's request, inside the room panel.
export function RoomAudience() {
  const view = useSetting("room.deckView");
  const feed = useRoomFeed();
  if (!feed.inRoom) return null;
  const listener = feed.access === "listener";
  const host = feed.access === "owner" || feed.access === "moderator";
  const reactions = !!feed.settings?.reactions;
  return (
    <section className="roomAudience" aria-labelledby="room-audience">
      <h4 id="room-audience" data-id="audience-count">
        {feed.count + " listening"}
      </h4>
      {audienceNames(feed)}
      {listener && feed.settings?.requests && <PlayAsk />}
      {!listener && (
        <details className="roomSection" data-id="room-settings">
          <summary>
            <Icon name="settings" size={15} />
            Room settings
            {host && feed.settings && (
              <span>
                {feed.settings.listing == null ? "Unlisted" : "Public"}
              </span>
            )}
            <Icon name="down" size={13} />
          </summary>
          {host && <HostSettings />}
          <label className="check roomDeckView">
            Other DJs’ decks on this computer
            <select
              data-id="room-deck-view"
              value={view}
              onChange={(e) => setSetting("room.deckView", e.target.value)}
            >
              <option value="auto">Auto</option>
              <option value="full">Full controls</option>
              <option value="compact">Compact with meters</option>
              <option value="focus">Compact without meters</option>
            </select>
          </label>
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
        </details>
      )}
    </section>
  );
}
