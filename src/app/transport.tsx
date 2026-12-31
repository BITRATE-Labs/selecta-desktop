import { PerformanceClock } from "../performance-clock";
import { askToEnd } from "../end-request";
import { useBroadcastActive } from "../broadcast";
import { VoiceBar } from "../voice";
import {
  wavOnly,
  type Snapshot,
  send,
  complain,
  clock,
  roleName,
} from "../api";
import { LiveFlag, RecordingMode } from "../recordings";
import { showPerformanceSetup } from "../performance-stream";
import { on } from "../flags";
import { browserStreamPanel } from "../stream-platform";
import { Icon } from "../icons";
import { browserMusic } from "../browser-music";
import { RoomFaces } from "../room-people";
import { ReactionMenu } from "../audience";

import type { ShowPanel } from "./panels";
import type { useRecording } from "./recording";

export function ReviewControls({
  leftReview,
  retry,
  waiting,
}: {
  leftReview: () => void;
  retry: () => void;
  waiting?: boolean;
}) {
  return (
    <>
      <span className="badge amber">Read-only</span>
      <button
        className="primary"
        data-id="leave-review"
        onClick={() => send("offline").then(leftReview).catch(complain)}
      >
        <Icon name="back" />
        Back to decks
      </button>
      <button
        className="bare"
        onClick={retry}
        data-id="retry"
        disabled={waiting}
        data-hint="Loads these tracks at their cues and records"
      >
        Mix it again
      </button>
    </>
  );
}

function leaderLabel(
  session: NonNullable<Snapshot["room"]>["group"],
  room: Snapshot["room"],
) {
  const roomLeader = session?.timing.leader;
  const leaderText = session?.timing.hosted
    ? "Hosted by Selecta"
    : roomLeader
      ? "Leader · " +
        (roomLeader === room?.role ? "You" : roleName(roomLeader, session))
      : "Choose leader";
  return leaderText;
}
function roomAttention(
  session: NonNullable<Snapshot["room"]>["group"],
  room: Snapshot["room"],
) {
  const attention = session?.ballot
    ? "Vote"
    : session?.timing.proposal?.target === room?.role &&
        session?.timing.proposal?.step === "offered"
      ? "Lead?"
      : "";
  return attention;
}

function roomLabel(room: Snapshot["room"], listener: boolean, nDJs: number) {
  if (!room || room.role === "solo") return "B2B";
  const session = room.group;
  if (!session) return roleName(room.role) + (room.online ? "" : " · waiting");
  return (
    <span>
      {!room.online
        ? session.phase
        : listener
          ? "Listening"
          : nDJs + (nDJs === 1 ? " DJ" : " DJs")}
      {room.online && session.settings?.listed === "Listed" && " · Public"}
    </span>
  );
}

function performers(session: NonNullable<Snapshot["room"]>["group"]) {
  return session?.people.filter((p) => p.live && p.access !== "listener") ?? [];
}

function roomDescription(
  room: Snapshot["room"],
  session: NonNullable<Snapshot["room"]>["group"],
  DJs: ReturnType<typeof performers>,
) {
  return room?.online && DJs.length
    ? DJs.map((p) => roleName(p.role, session)).join(", ")
    : undefined;
}

function RoomButton({
  s,
  show,
  listener,
}: {
  s: Snapshot;
  show: ShowPanel;
  listener: boolean;
}) {
  const { room, review } = s;
  const live = !!room && room.role !== "solo" && !review;
  const session = live ? room.group : undefined;
  const DJs = performers(session),
    nDJs = DJs.length;
  const attention = roomAttention(session, room);
  return (
    <button
      data-id="room"
      aria-description={roomDescription(room, session, DJs)}
      data-hint={
        session && !session.ended ? leaderLabel(session, room) : undefined
      }
      className={"bare room " + (live && room.online ? "online" : "")}
      onClick={() => show("room")}
    >
      {room?.online && session && nDJs > 0 ? (
        <RoomFaces DJs={DJs} group={session} />
      ) : (
        <Icon name={live ? "people" : "room"} size={18} />
      )}
      {roomLabel(room, listener, nDJs)}
      {!!attention && room?.online && (
        <span className="roomAttention">{attention}</span>
      )}
    </button>
  );
}

export function RoomControls({
  s,
  show,
  listener,
  canSimplify,
  chooseSimple,
}: {
  s: Snapshot;
  show: ShowPanel;
  listener: boolean;
  canSimplify: boolean;
  chooseSimple: (on: boolean) => void;
}) {
  return (
    <>
      <ReactionMenu s={s} />
      {canSimplify && (
        <button
          data-id="simple-view"
          className="simpleView"
          onClick={() => chooseSimple(true)}
        >
          Back to player
        </button>
      )}
      <RoomButton s={s} show={show} listener={listener} />
      {s.room && s.room.role !== "solo" && !s.review && <VoiceBar s={s} />}
    </>
  );
}

type Recorder = ReturnType<typeof useRecording>;
function RecordButton({
  s,
  recording,
  busy,
  capture,
}: {
  s: Snapshot;
  recording: Recorder["recording"];
  busy: string;
  capture: () => void;
}) {
  const active = s.record;
  return (
    <button
      data-id={active ? "capture" : "record"}
      disabled={!!busy}
      className={"captureButton " + (active ? "recording" : "")}
      onClick={capture}
      aria-description={
        active
          ? undefined
          : wavOnly(s) || recording.format === "audio"
            ? "WAV"
            : recording.format === "both"
              ? "WAV and Replay"
              : "Replay"
      }
    >
      <Icon name={active ? "stop" : "rec"} size={14} fill />{" "}
      {active ? "Stop " + clock(active[0]) : "Record"}
    </button>
  );
}

function RecordMode({
  s,
  listener,
  recorder: { recording, performanceTimer },
  playAll,
  stopAll,
  show,
}: {
  s: Snapshot;
  listener: boolean;
  recorder: Recorder;
  playAll: (() => void) | undefined;
  stopAll: (eject?: boolean) => void;
  show: ShowPanel;
}) {
  return (
    <>
      {(s.recordings || browserStreamPanel) && !listener && (
        <RecordingMode
          prefix="toolbar"
          performance={recording.performance}
          setPerformance={recording.setPerformance}
        />
      )}
      {(s.recordings || browserStreamPanel) && !listener && (
        <div className="practiceTools">
          <button
            className="bare"
            data-id="play-all"
            aria-label="Play all"
            data-hint="Play all · Start your paused decks at their current levels"
            disabled={!playAll}
            onClick={playAll}
          >
            <Icon name="play" size={16} fill />
          </button>
          {s.recordings && !recording.performance && (
            <>
              <button
                className="bare"
                data-id="stop-all"
                aria-label="Stop all"
                data-hint="Stop all"
                onClick={() => stopAll()}
              >
                <Icon name="stop" size={15} />
              </button>
              <button
                className="bare"
                data-id="unload-all"
                aria-label="Unload all"
                data-hint="Unload all"
                onClick={() => stopAll(true)}
              >
                <Icon name="eject" size={17} />
              </button>
            </>
          )}
          {recording.performance && on("stage") && (
            <button
              className="bare performanceSetup"
              data-id="performance-setup"
              aria-label="Performance setup"
              data-hint="Performance setup"
              onClick={showPerformanceSetup}
            >
              <Icon name="checklist" size={16} />
              <span>Setup</span>
            </button>
          )}
        </div>
      )}
      {s.recordings && !listener && recording.performance && (
        <PerformanceClock
          {...performanceTimer}
          s={s}
          open={() => show("takes")}
        />
      )}
    </>
  );
}

export function RecordingControls({
  s,
  listener,
  recorder,
  busy,
  capture,
  playAll,
  stopAll,
  show,
}: {
  s: Snapshot;
  listener: boolean;
  recorder: Recorder;
  busy: string;
  capture: () => void;
  playAll: (() => void) | undefined;
  stopAll: (eject?: boolean) => void;
  show: ShowPanel;
}) {
  const { automatic, recording } = recorder,
    active = s.record;
  const live = useBroadcastActive();
  const finish = !listener && (recording.performance || !!live);
  return (
    <>
      <RecordMode
        s={s}
        listener={listener}
        recorder={recorder}
        playAll={playAll}
        stopAll={stopAll}
        show={show}
      />
      {browserMusic.selectaRecorder && <browserMusic.selectaRecorder />}
      {finish && !live && (
        <button
          data-id="end-set"
          className="endSetButton"
          disabled={!!busy}
          onClick={askToEnd}
          aria-label="End set"
          data-hint="End set"
        >
          <Icon name="stop" size={15} fill />
          <span>End set</span>
        </button>
      )}
      {!(finish && active) &&
        (!automatic || (active && !s.recordings?.automatic)) && (
          <RecordButton
            s={s}
            recording={recording}
            busy={busy}
            capture={capture}
          />
        )}
      {active && <LiveFlag disabled={active[3] || !!busy} />}
      {active?.[2] && !recording.performance && (
        <button
          className="bare liveClip"
          data-id="clip-live"
          aria-label="Clip recording"
          data-hint="Clip recording · Ctrl + Shift + C"
          disabled={active[3] || !!busy}
          onClick={() => show("clip")}
        >
          <Icon name="cut" size={16} />
          <span>Clip</span>
        </button>
      )}
    </>
  );
}
