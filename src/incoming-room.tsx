// A room link opened this Selecta. Listening starts by itself when nothing
// would stop for it. A DJ invitation always takes a press.
import { useEffect, useRef, useState } from "react";
import { send, type Snapshot } from "./api";
import { useBroadcastActive } from "./broadcast";
import { saveName, savedName } from "./name-step";
import { joinedWith, listPublicRooms } from "./public-rooms";
import { pastedCode, publicCode, resolvePublic } from "./room-link";
import { djName, nameLimit } from "./shell-rules";
import { useStopFirst } from "./stop-first";
import { getVrdexProfile } from "./vrdex-data";
import { Pop } from "./widgets";

async function find(input: string) {
  const short = input.length === 6;
  const match = resolvePublic(
    await listPublicRooms(short ? input.toUpperCase() : undefined),
    input,
  );
  if (!match || !match.invite.startsWith("listen/"))
    throw Error("Room unavailable. Check the code or ask for a new link.");
  if (match.problem) throw Error(match.problem);
  return match;
}
/** What the desk joins with, for a code or link in any form. */
export async function resolveInvite(code: string) {
  const input = pastedCode(code).trim();
  if (!/^(?:[a-z0-9]{6}|[a-f0-9]{64})$/i.test(input)) return input;
  return (await find(input)).invite;
}

/** What joining would end, so the DJ decides about it first. */
function endedBy(s: Snapshot, streaming: boolean) {
  const inside = s.room!.role !== "solo" && !s.room!.group?.ended;
  const loaded = s.view.board.decks.some((d) => d.length);
  const recording = !!s.record && !s.recordings?.automatic;
  return {
    inside,
    busy: inside || loaded || recording || streaming || !!s.review,
    says: [
      inside && "You will leave this room.",
      loaded && "Playback stops and the decks are cleared.",
      recording && "Selecta will finish and save your recording.",
      streaming && "You are streaming.",
    ].filter((text) => text !== false),
  };
}

export function IncomingRoom({
  code,
  s,
  close,
}: {
  code: string;
  s: Snapshot;
  close: () => void;
}) {
  const room = s.room!;
  const { group, role } = room;
  const listen = code.length === 6;
  const streaming = useBroadcastActive();
  const { inside, busy, says } = endedBy(s, !!streaming);
  const here =
    inside && !!room.public_id && publicCode(room.public_id) === code;
  const [title, name] = useState(listen ? "Room " + code : "DJ invite");
  const [who, rename] = useState(savedName);
  const [step, go] = useState<"ask" | "joining" | "joined">("ask");
  const [error, warn] = useState("");
  const [prompt, stopFirst] = useStopFirst(s, "inputs");
  const attempt = useRef(0);
  useEffect(() => {
    if (listen)
      void find(code).then(
        (found) => name(found.name),
        () => {},
      );
  }, [code, listen]);

  async function join() {
    const now = (attempt.current = Date.now());
    const cancelled = () => attempt.current !== now;
    go("joining");
    warn("");
    try {
      // Nothing stops for a room that isn't there.
      const invite = await resolveInvite(code);
      if (cancelled()) return;
      const decks = s.view.board.decks.map((d) =>
        d.length ? [d.id, d.rev] : null,
      );
      const leaves = role !== "solo" || !!s.review;
      if (leaves) await send("offline", { endShared: role !== "solo" });
      const request = {
        attempt: now,
        invite,
        name: djName(who),
        profile: getVrdexProfile() ?? null,
        ...(!leaves && { replaceDecks: decks }),
      };
      if (!(await stopFirst("join the room", () => send("join", request))))
        return close();
      joinedWith(listen ? invite : "");
      if (djName(who)) saveName(djName(who));
      go("joined");
    } catch (e) {
      if (cancelled()) return;
      go("ask");
      warn(String(e));
    }
  }
  const cancel = () => {
    if (step === "joining")
      void send("cancel_room", { attempt: attempt.current });
    attempt.current = 0;
    close();
  };

  const arrived = step === "joined" && room.online && !!group;
  const started = useRef(false);
  useEffect(() => {
    if (here || arrived) return close();
    // The stream answers a moment after a window opens.
    if (started.current || streaming === undefined) return;
    started.current = true;
    if (listen && !busy) void join();
  });

  const asks = step === "ask" && !error && (busy || !listen);
  return (
    <Pop
      title={
        asks ? (listen ? "Listen to " + title + "?" : "Join as a DJ?") : title
      }
      close={cancel}
    >
      {prompt}
      <form
        className="roomSetup"
        onSubmit={(e) => {
          e.preventDefault();
          void join();
        }}
      >
        {asks && says.map((text) => <p key={text}>{text}</p>)}
        {!listen && (
          <label>
            DJ name
            <input
              data-id="incoming-name"
              autoComplete="nickname"
              spellCheck={false}
              maxLength={nameLimit}
              value={who}
              disabled={step !== "ask"}
              onChange={(e) => rename(e.target.value)}
            />
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        {step !== "ask" && <p role="status">Joining…</p>}
        <div className="roomButtons">
          <button type="button" data-id="incoming-stay" onClick={cancel}>
            {step === "ask" && inside ? "Stay" : "Cancel"}
          </button>
          {step === "ask" && (
            <button
              className="primary"
              data-id="incoming-join"
              disabled={!listen && !djName(who)}
            >
              {error ? "Try again" : listen ? "Listen" : "Join"}
            </button>
          )}
        </div>
      </form>
    </Pop>
  );
}
