// One quiet line at a time about friends. It never takes the focus or covers a
// deck, and what it says stays reachable in the list.
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { complain, send, type Snapshot } from "./api";
import {
  addFriend,
  changeCircle,
  circleState,
  nowPlaying,
  openFriends,
  playedTogether,
  useCircle,
  watchCircle,
} from "./friend-circle";
import { sharesVault, useFriendVault } from "./friend-client";
import { FaceOf, FriendFace } from "./friend-face";
import { friendSource, libraries } from "./friend-library";
import { Together } from "./friend-together";
import { Icon } from "./icons";
import type { Identity } from "./share-contacts";
import type { Known } from "./selecta-data";
import { localStorage } from "./window-storage";
import "./friend-notices.css";

type Seen = { sharing?: boolean; libraries: string[] };
const seenKey = (member: string) => "selecta:friends:seen:" + member;
function readSeen(member: string): Seen {
  try {
    const known = JSON.parse(localStorage.getItem(seenKey(member)) ?? "{}");
    return {
      sharing: known.sharing === true,
      libraries: Array.isArray(known.libraries) ? known.libraries : [],
    };
  } catch {
    return { libraries: [] };
  }
}
/** What this DJ was told already. Without storage it is told once a start. */
function useSeen(member = "") {
  const [round, again] = useState(0);
  const here = useRef<{ member: string; seen: Seen }>(undefined);
  // `round` reads again after a change.
  const seen = useMemo(() => {
    void round;
    if (here.current?.member !== member)
      here.current = { member, seen: readSeen(member) };
    return here.current.seen;
  }, [member, round]);
  const mark = useCallback(
    (next: Partial<Seen>) => {
      const seen = { ...readSeen(member), ...here.current?.seen, ...next };
      here.current = { member, seen };
      again((n) => n + 1);
      try {
        localStorage.setItem(seenKey(member), JSON.stringify(seen));
      } catch {
        // The next start says it again.
      }
    },
    [member],
  );
  return { seen, mark };
}

type Notice = {
  key: string;
  face?: ReactNode;
  text: ReactNode;
  action: string;
  id: string;
  run: () => void;
  /** Read, answered or closed. */
  done: () => void;
};

const readable = 12_000;
function Line({ face, text, action, id, run, done }: Notice) {
  const box = useRef<HTMLDivElement>(null);
  const finish = useRef(done);
  finish.current = done;
  useEffect(() => {
    // Counts only while the DJ can see it.
    let left = readable;
    const timer = window.setInterval(() => {
      if (document.hidden || !document.hasFocus()) return;
      const line = box.current;
      if (!line?.getClientRects().length) return;
      if (line.matches(":hover,:focus-within")) return;
      left -= 500;
      if (left <= 0) finish.current();
    }, 500);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="friendNotice" data-id="friend-notice" ref={box}>
      {face}
      <span role="status">{text}</span>
      <button
        className="primary"
        data-id={id}
        onClick={() => {
          run();
          done();
        }}
      >
        {action}
      </button>
      <button
        className="bare"
        aria-label="Close"
        data-id="friend-notice-close"
        onClick={done}
      >
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}

/** Reports a back-to-back, and keeps who is no friend yet until it is over. */
function useTogether({ room, view, review }: Snapshot) {
  const { member, edit } = useCircle();
  const [together] = useState(() => new Together());
  const met = useRef(new Map<string, Known>());
  const visit = room?.online && room.group ? room.invite : "";
  useEffect(() => {
    if (!member || !edit || review) return;
    for (const { card } of together.update(room, view.board.decks, Date.now()))
      send<Identity & { vrdex?: Known["profile"] }>("selecta", {
        op: "friend_room_played",
        member,
        args: { card },
      }).then(
        ({ memberId, displayName, state, vrdex }) => {
          if (state !== "new") return;
          const person = { id: memberId, name: displayName, about: "" };
          met.current.set(memberId, {
            ...person,
            ...(vrdex && { profile: vrdex }),
          });
        },
        () => window.setTimeout(() => together.again(card), 30_000),
      );
  });
  useEffect(() => {
    const known = met.current;
    return () => {
      if (known.size) playedTogether([...known.values()]);
      known.clear();
    };
  }, [visit, member]);
}

const isKnown = ({ id }: Known) => {
  const { circle } = circleState();
  return !!(
    circle &&
    [...circle.friends, ...circle.outgoing, ...circle.blocked].some(
      (p) => p.id === id,
    )
  );
};

export function FriendNotices({
  s,
  settings,
  openLibrary,
}: {
  s: Snapshot;
  settings: () => void;
  openLibrary: (source: string) => void;
}) {
  const { circle, together, open } = useCircle();
  const { value, session } = useFriendVault();
  const { seen, mark } = useSeen(session?.client.member);
  const [answered, answer] = useState<ReadonlySet<string>>(new Set());
  useTogether(s);
  const playing = s.view.board.decks.some((d) => d.playing) && !s.review;
  useEffect(watchCircle, []);
  useEffect(() => nowPlaying(playing), [playing]);

  const notice = ((): Notice | undefined => {
    const met = together.find((p) => !isKnown(p));
    if (met)
      return {
        key: "met " + met.id,
        face: <FriendFace person={met} />,
        text: (
          <>
            Played with <bdi>{met.name}</bdi>
          </>
        ),
        action: "Add friend",
        id: "friend-notice-add",
        run: () => void addFriend({ memberId: met.id }).catch(complain),
        done: () => playedTogether(together.filter((p) => p !== met)),
      };
    const request = circle?.incoming.find((r) => !answered.has(r.request));
    // The open list shows it already.
    if (request && !open)
      return {
        key: request.request,
        face: <FriendFace person={request} />,
        text: (
          <>
            <bdi>{request.name}</bdi> wants to be friends
          </>
        ),
        action: "Accept",
        id: "friend-notice-accept",
        run: () =>
          void changeCircle("accept", { requestId: request.request }).catch(
            complain,
          ),
        done: () => answer(new Set([...answered, request.request])),
      };
    if (!value || !session) return;
    if (
      session.edit &&
      sharesVault(value) &&
      value.friends.length &&
      !seen.sharing
    )
      return {
        key: "sharing",
        face: <Icon name="people" size={18} />,
        text: "Friends can play your tracks",
        action: "Settings",
        id: "friend-notice-settings",
        run: () => {
          settings();
          // The list may open for this.
          window.setTimeout(
            () =>
              document
                .querySelector<HTMLElement>('[data-id="friend-tracks"]')
                ?.focus(),
            100,
          );
        },
        done: () => mark({ sharing: true }),
      };
    const fresh = libraries(value.friends).filter(
      (f) => !seen.libraries.includes(f.memberId),
    );
    if (!fresh.length) return;
    const [{ memberId, displayName }] = fresh;
    const one = fresh.length === 1;
    return {
      key: "library " + fresh.map((f) => f.memberId).join(),
      face: one ? (
        <FaceOf id={memberId} name={displayName} />
      ) : (
        <Icon name="library" size={18} />
      ),
      text: one ? (
        <>
          <bdi>{displayName}</bdi>’s library is here
        </>
      ) : (
        fresh.length + " friends’ libraries are here"
      ),
      action: "Open",
      id: "friend-notice-open",
      run: one ? () => openLibrary(friendSource(memberId)) : openFriends,
      done: () =>
        mark({
          libraries: [...seen.libraries, ...fresh.map((f) => f.memberId)],
        }),
    };
  })();
  if (!notice || s.review) return null;
  return <Line {...notice} key={notice.key} />;
}
