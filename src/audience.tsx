// Audience, reactions and requests to play. Fed by public-rooms.ts.
import { useContext, useState, type ComponentProps } from "react";
import { useSetting, setSetting } from "./settings-store";
import { LiveFriends } from "./room-social";
import { LiveVisibility } from "./room-visibility";
import { DeckAllocation } from "./room-deck-options";
import { rememberRoom, roomDefaults } from "./room-preferences";
import { Icon } from "./icons";
import {
  complain,
  roleName,
  type RoomPointer,
  type Snapshot,
  type Song,
} from "./api";
import { labelled } from "./heard";
import { ReactionPicker } from "./reaction-picker";
import { AnnotationComposer } from "./room-annotations";
import { RoomPen, type DrawingMode } from "./room-drawing";
import { DrawingActions, DjChat } from "./room-chat";
import { ChatHost } from "./room-chat-dock";
import { djColor } from "./room-identity";
import { ListenerPanel, type ListenerTrack } from "./listener-panel";
import { Bubbles } from "./bubbles";
import { Pop } from "./widgets";
import { type RoomSettings } from "./shell-rules";
import {
  dropWish,
  hideReactions,
  named,
  onReaction,
  request,
  respond,
  sendReaction,
  sendAnnotation,
  setAnnotations,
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
export function ReactionMenu({
  s,
  songs,
}: {
  s: Snapshot;
  songs: (Song | undefined)[];
}) {
  const feed = useRoomFeed();
  const { settings } = feed;
  const messages = settings?.annotations && feed.access !== "listener";
  if (!feed.live || !settings || !(settings.reactions || messages)) return null;
  return (
    <DeskFeedback
      key={messages ? (settings.chat_and_pins ? "chat" : "dj") : "react"}
      s={s}
      songs={songs}
      settings={settings}
      messages={!!messages}
    />
  );
}

function reactionTracks(s: Snapshot, songs: (Song | undefined)[]) {
  const group = s.room?.group;
  return s.view.board.decks.map((deck, i) => {
    if (!deck.length || !deck.playing) return null;
    const card = group?.decks[i];
    const song = songs[i]?.id === deck.id ? songs[i] : undefined;
    return {
      id: deck.id,
      rev: deck.rev,
      playing: deck.playing,
      title: labelled(
        card?.id === deck.id ? (card.masked ? undefined : card) : song,
      ).title,
      dj: deck.owner ? roleName(deck.owner, group) : undefined,
    };
  });
}

function chatTools(
  {
    group,
    me,
    dock,
  }: Pick<ComponentProps<typeof DjChat>, "group" | "me" | "dock">,
  show: boolean,
  pin: () => void,
): Pick<ComponentProps<typeof ReactionPicker>, "chat" | "incoming" | "tools"> {
  const latest = group.chat?.at(-1);
  return {
    chat: (open, unread, close) => (
      <DjChat
        open={open}
        unread={unread}
        group={group}
        me={me}
        dock={dock}
        close={close}
      />
    ),
    incoming: show && latest && latest.role !== me.role ? latest.id : undefined,
    tools: (close) => (
      <DrawingActions group={group} me={me} close={close} pin={pin} />
    ),
  };
}
function DeskFeedback({
  s,
  songs,
  settings,
  messages,
}: {
  s: Snapshot;
  songs: (Song | undefined)[];
  settings: RoomSettings;
  messages: boolean;
}) {
  const [writing, compose] = useState<"aim" | RoomPointer["places"] | null>(
    null,
  );
  const [drawing, arm] = useState<DrawingMode | null>(null);
  const group = s.room?.group;
  const me = group?.people.find((p) => p.role === s.room?.role);
  const extended = messages && settings.chat_and_pins && group && me;
  const dock = useContext(ChatHost);
  const show = useSetting("room.showAnnotations");
  return (
    <>
      <ReactionPicker
        desk
        send={settings.reactions ? sendReaction : undefined}
        tracks={
          settings.deck_reactions || messages
            ? () => reactionTracks(s, songs)
            : undefined
        }
        annotate={messages ? () => compose("aim") : undefined}
        draw={messages && me ? () => arm("quick") : undefined}

        reading={!!dock}
        {...(extended
          ? chatTools({ group, me, dock }, show, () => arm("pin"))
          : {})}
        cut={
          messages
            ? (deck) => void sendAnnotation({ kind: "cut", deck })
            : undefined
        }
      />
      {writing && messages && (
        <AnnotationComposer
          canPin={!!extended}
          initial={writing === "aim" ? undefined : writing}
          close={() => compose(null)}
        />
      )}
      {messages && !writing && me && (
        <RoomPen
          key={me.role}
          me={me.role}
          marks={group?.annotations}
          visible={show}
          color={djColor(me)}
          armed={drawing}
          arm={arm}
          canPin={!!extended}
          compose={compose}
        />
      )}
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
        data-hint="Use each DJ’s preference up to the room limit. Existing assignments stay in place."
      >
        <input
          type="checkbox"
          data-id="split-decks"
          checked={s.split_decks != null}
          onChange={(e) => {
            rememberRoom({ splitDecks: e.target.checked });
            void setSplitDecks(e.target.checked, roomDefaults());
          }}
        />
        Assign decks to each DJ on join
      </label>
      {s.split_decks && s.deck_limits && (
        <DeckAllocation
          prefix="room"
          value={{
            defaultDecks: s.deck_limits.default,
            maxDecks: s.deck_limits.max,
          }}
          change={(next) => {
            rememberRoom(next);
            void setSplitDecks(true, next);
          }}
        />
      )}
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
          <LiveVisibility
            key={String(s.listing !== null)}
            listed={s.listing !== null}
            name={name}
          />
          {s.listing === null && s.friend_cards && (
            <LiveFriends name={name} status={s.listed} />
          )}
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
      {s.annotations != null && (
        <label className="check">
          <input
            type="checkbox"
            data-id="allow-annotations"
            checked={s.annotations}
            onChange={(e) => void setAnnotations(e.target.checked)}
          />
          Allow DJ messages and drawings
        </label>
      )}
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

export function ListenerControls({
  tracks,
  showDecks,
}: {
  tracks: () => (ListenerTrack | null)[];
  showDecks: () => void;
}) {
  const feed = useRoomFeed();
  return (
    <ListenerPanel
      tracks={tracks}
      deckReactions={feed.settings?.deck_reactions}
      reactions={<Reactions compact />}
      react={feed.live && feed.settings?.reactions ? sendReaction : undefined}
    >
      <button data-id="dj-view" onClick={showDecks}>
        Watch full decks
      </button>
    </ListenerPanel>
  );
}

export function ListenerActions() {
  const feed = useRoomFeed();
  if (!feed.live || !feed.settings?.requests) return null;
  return (
    <div className="listenerActions">
      <PlayAsk />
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
  const showMessages = useSetting("room.showAnnotations");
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
                {feed.settings.listing == null ? "Private" : "Public"}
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
          {feed.settings?.annotations && (
            <label className="check">
              <input
                type="checkbox"
                data-id="show-annotations"
                checked={showMessages}
                onChange={(e) =>
                  setSetting("room.showAnnotations", e.target.checked)
                }
              />
              Show DJ messages and drawings
            </label>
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
        </details>
      )}
    </section>
  );
}
