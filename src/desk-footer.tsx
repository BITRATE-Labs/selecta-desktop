import { useBarFit } from "./fit-bar";
import { browserMusic } from "./browser-music";
import { MonitorPicker } from "./desk-monitor";
import { InstallStatus } from "./build-status";
import { autoplayBlock } from "./autoplay";
import { useSetting, setSetting } from "./settings-store";
import { AudienceMic } from "./audience-mic";
import { useChoices, changeChoices, targets } from "./control-choices";
import { useAutoMix } from "./use-auto-mix";
import { StreamAlert } from "./obs-connect";
import { type Side, type Snapshot, db, external, issue, letter } from "./api";
import { useEffect, useId, useState } from "react";
import { SpeakerReminder, mixPlaying } from "./speaker-reminder";
import { HealthLine } from "./health";
import { BackgroundWork } from "./background-work";
import { Icon } from "./icons";
import { Zoom } from "./deck";
import { InterfaceZoom } from "./display";
import { useLayout } from "./layout";
import { keys, withKey } from "./shortcuts";
import { on } from "./flags";
import { MarkMix } from "./mix-context";

import type { RefCallback, RefObject, ReactNode } from "react";
import type { ShowPanel } from "./app/panels";
import type { useDeckSelection } from "./app/view";

type DeskView = ReturnType<typeof useLayout>;
type AutoMix = ReturnType<typeof useAutoMix>;
type LibraryTabs = {
  cloudOpen: boolean;
  selectLibrary: (tab: "library" | "cloud") => void;
};

function LibraryControls({
  review,
  browsing,
  autoMix,
  view: { layout },
  cloudOpen,
  selectLibrary,
  setLayoutSlot,
}: LibraryTabs & {
  review: Snapshot["review"];
  browsing: boolean;
  autoMix: AutoMix;
  view: DeskView;
  setLayoutSlot: RefCallback<HTMLDivElement>;
}) {
  return (
    <>
      {autoMix.visible && !review && (
        <button
          type="button"
          data-id="auto-mix"
          aria-pressed={autoMix.on}
          className={autoMix.on ? "lit" : "bare"}
          onClick={autoMix.toggle}
          data-hint={autoMix.on ? undefined : "Fades through the queue"}
        >
          {autoMix.on ? "Stop Auto Mix" : "Auto Mix"}
        </button>
      )}
      {!review && (
        <div
          className="joined librarySwitch"
          role="group"
          aria-label="Library panel"
        >
          <button
            className="bare"
            data-id="toggleLibrary"
            data-agent="toggleLibrary"
            aria-label="Library"
            data-hint={
              layout.library && !cloudOpen ? "Hide library" : "Show library"
            }
            aria-pressed={layout.library && !cloudOpen}
            onClick={() => selectLibrary("library")}
          >
            <Icon name="library" />
            <span>Library</span>
          </button>
          {(!browserMusic.selectaFiles ||
            browserMusic.selectaVaultAvailable) && (
            <button
              className="bare"
              data-id="toggleCloud"
              aria-label="Selecta Cloud"
              data-hint={
                cloudOpen ? "Hide Selecta Cloud" : "Show Selecta Cloud"
              }
              aria-pressed={layout.library && cloudOpen}
              onClick={() => selectLibrary("cloud")}
            >
              <Icon name="cloud" />
              <span>Cloud</span>
            </button>
          )}
        </div>
      )}
      {browsing && !review && !cloudOpen && (
        <div className="libraryLayoutSlot" ref={setLayoutSlot} />
      )}
    </>
  );
}

function statusMessage(room: NonNullable<Snapshot["room"]>) {
  if (!room.online) return room.group?.phase || "Waiting for a friend";
  if (!room.group)
    return "Connected · " + room.rtt_ms.toFixed(0) + " ms round trip";
  const { transfers } = room.group;
  if (transfers.some((t) => t.source === room.role)) return "Sharing audio";
  if (transfers.some((t) => t.to === room.role)) return "Receiving audio";
  return "In sync";
}

function RoomStatus({ s, show }: { s: Snapshot; show: ShowPanel }) {
  const { room, review } = s;
  if (!room || room.role === "solo" || review) return null;
  return (
    <>
      <span className="state">
        <button
          className="bare roomStatus"
          onClick={() => show("room")}
          data-hint="Open room"
        >
          <i />
          {statusMessage(room)}
        </button>
      </span>
      {!!s.late && <b className="bad">{s.late} late moves</b>}
    </>
  );
}

function liveLoadHint(
  liveLoad: boolean,
  autoMix: AutoMix,
  muteLoad: boolean,
  s: Snapshot,
) {
  if (!liveLoad) return "Load tracks paused during a mix";
  if (autoMix.on) return "Paused by Auto Mix";
  if (muteLoad)
    return "Starts in sync with fader down · Alt-drag to load paused";
  return s.deck_settings.smart_load
    ? "Double-click starts muted when a match plays · Paused loads keep their level · Alt-drag to load paused"
    : "Starts in sync at the fader level · Alt-drag to load paused";
}

function LiveEntry({ paused }: { paused: boolean }) {
  const { leadIn } = useChoices();
  return (
    <div
      className="liveEntry"
      role="group"
      aria-label="Live load timing"
      data-early={leadIn}
    >
      <button
        type="button"
        className="bare"
        data-id="live-entry-drop"
        aria-label="At drop"
        aria-pressed={!leadIn}
        disabled={paused}
        data-hint={
          paused
            ? "Paused by Auto Mix"
            : "Line up the drop with the playing track"
        }
        onClick={() => leadIn && changeChoices({ leadIn: false })}
      >
        <span>At drop</span>
        <span>Drop</span>
      </button>
      <button
        type="button"
        className="bare"
        data-id="live-entry"
        aria-label="1 phrase early"
        aria-pressed={leadIn}
        disabled={paused}
        data-hint={
          paused
            ? "Paused by Auto Mix"
            : "Line up the phrase before the drop with the playing track"
        }
        onClick={() => !leadIn && changeChoices({ leadIn: true })}
      >
        <span>1 phrase early</span>
        <span>−1 phrase</span>
      </button>
    </div>
  );
}

function FaderChoices({ s, autoMix }: { s: Snapshot; autoMix: boolean }) {
  const id = useId();
  const { mute, live } = useChoices();
  const solo = s.room?.role === "solo";
  const hardware = targets(s).some((k) => /^[a-h]\.fader$/.test(k));
  const lift = !!s.deck_settings.solo_fader;
  if (!solo && !live) return null;
  const items = [
    ...(live
      ? [
          {
            label: "Smart mute",
            on: mute,
            disabled: autoMix,
            hint: autoMix
              ? "Paused by Auto Mix"
              : "Start a live load or a paused waveform snap with the channel fader down. Move the controller fader to zero to take over.",
            action: () => changeChoices({ mute: !mute }),
          },
        ]
      : []),
    ...(solo
      ? [
          {
            label: "Raise fader",
            on: lift && !hardware,
            disabled: hardware,
            hint: hardware
              ? "Your controller sets the channel level."
              : "When nothing else is playing, raise a closed fader on load or first Play. Moving it yourself cancels the lift.",
            action: () =>
              void issue("deck_setting", { setting: "solo_fader", on: !lift }),
          },
        ]
      : []),
  ];
  const choices = items.map(({ label, on, disabled, hint, action }) => (
    <button
      key={label}
      type="button"
      className="bare liveLoadToggle"
      disabled={disabled}
      aria-label={label}
      aria-pressed={on}
      data-hint={hint}
      aria-description={hint}
      onClick={action}
    >
      {label}
      <span aria-hidden="true">{on ? "On" : "Off"}</span>
    </button>
  ));
  return (
    <>
      <div className="faderChoices" role="group" aria-label="Automatic faders">
        {choices}
      </div>
      <button
        type="button"
        className="bare faderMenu"
        aria-label="Automatic faders"
        popoverTarget={id}
        data-hint={items
          .map((x) => x.label + (x.on ? " on" : " off"))
          .join(" · ")}
      >
        <Icon name="settings" size={15} />
      </button>
      <div
        id={id}
        className="faderOptions"
        popover="auto"
        role="group"
        aria-label="Automatic faders"
      >
        {choices}
      </div>
    </>
  );
}

function Autoplay({ s, autoMix }: { s: Snapshot; autoMix: boolean }) {
  const enabled = useSetting("load.practicePlay");
  const performance = useSetting("record.performance");
  const reason = autoplayBlock(s, performance, autoMix);
  const active = enabled && !reason;
  return (
    <button
      type="button"
      className="bare liveLoadToggle"
      data-id="autoplay"
      aria-label="Autoplay"
      aria-pressed={active}
      disabled={!!reason}
      data-hint={
        reason ?? "Double-click to start a track when nothing is playing"
      }
      onClick={() => setSetting("load.practicePlay", !enabled)}
    >
      Autoplay
      <span aria-hidden="true">{active ? "On" : "Off"}</span>
    </button>
  );
}

export function LibraryBar({
  s,
  browsing,
  cloudOpen,
  selectLibrary,
  view,
  autoMix,
  setLayoutSlot,
  show,
  maximumZoom,
  liveLoad,
  muteLoad,
  changeLive,
}: LibraryTabs & {
  s: Snapshot;
  browsing: boolean;
  view: DeskView;
  autoMix: AutoMix;
  setLayoutSlot: RefCallback<HTMLDivElement>;
  show: ShowPanel;
  maximumZoom: number;
  liveLoad: boolean;
  muteLoad: boolean;
  changeLive: (enabled: boolean) => void;
}) {
  const { review } = s,
    b = s.view.board,
    { layout, patch } = view;
  return (
    <>
      <LibraryControls
        review={review}
        cloudOpen={cloudOpen}
        selectLibrary={selectLibrary}
        browsing={browsing}
        autoMix={autoMix}
        view={view}
        setLayoutSlot={setLayoutSlot}
      />
      <RoomStatus s={s} show={show} />
      {layout.detail && (
        <Zoom layout={layout} patch={patch} maximum={maximumZoom} />
      )}
      {!review && (
        <div className="liveLoadControls">
          <button
            className="bare liveLoadToggle"
            data-id="live-load"
            aria-label="Live load"
            aria-pressed={liveLoad}
            data-hint={liveLoadHint(liveLoad, autoMix, muteLoad, s)}
            onClick={() => changeLive(!liveLoad)}
          >
            Live load
            <span aria-hidden="true">{liveLoad ? "On" : "Off"}</span>
          </button>
          {liveLoad && <LiveEntry paused={autoMix.on} />}
        </div>
      )}
      {!review && <FaderChoices s={s} autoMix={autoMix.on} />}
      {!review && s.room?.role === "solo" && (
        <Autoplay s={s} autoMix={autoMix.on} />
      )}
      <MarkMix playing={b.decks.some((deck) => deck.playing)} />
      {view.view === "stack" && layout.detail && <MonitorPicker />}
    </>
  );
}

export function Countdown({
  s,
  view: { layout, patch },
  selection: { pair, pickPair },
  pairOptions,
  bothLoaded,
  prompt,
}: {
  s: Snapshot;
  view: DeskView;
  selection: ReturnType<typeof useDeckSelection>;
  pairOptions: [Side, Side][];
  bothLoaded: boolean;
  prompt: string;
}) {
  if (s.review || (!layout.guidance && !layout.swap)) return null;
  return (
    <>
      {pairOptions.length > 1 && (
        <div className="pair">
          <select
            aria-label="Deck pair"
            value={pair.join()}
            onChange={(e) => pickPair(e.target.value)}
          >
            {pairOptions.map((p) => (
              <option key={p.join()} value={p.join()}>
                {p.map(letter).join(" + ")}
              </option>
            ))}
          </select>
        </div>
      )}
      {layout.guidance && bothLoaded && (
        <button
          className="bare guide"
          onClick={() => patch({ guidance: false })}
          data-hint="Hide countdown"
        >
          {prompt}
          <Icon name="close" size={13} />
        </button>
      )}
    </>
  );
}

function ImportStatus({ s, folder }: { s: Snapshot; folder: () => void }) {
  const { room, review, record: active } = s;
  const live = !!room && room.role !== "solo" && !review;
  return (
    <>
      {s.grids && !s.importing.active && !review && !live && !active && (
        <button
          className="bare"
          data-id="grid-progress"
          data-hint="Stop background analysis"
          onClick={() => issue("cancel_grids")}
        >
          {s.grids.paused ? "Analysis paused" : "Analyzing tracks"}{" "}
          {s.grids.done}/{s.grids.total}
          <Icon name="close" size={12} />
        </button>
      )}
      {s.importing.active && (
        <button className="bare" onClick={folder}>
          {s.importing.total
            ? s.importing.completed.toLocaleString() +
              " / " +
              s.importing.total.toLocaleString()
            : "Reading music…"}
        </button>
      )}
    </>
  );
}

function Speakers({
  s,
  previousSpeakers,
}: {
  s: Snapshot;
  previousSpeakers: RefObject<number>;
}) {
  const muted = s.audio.local.speakers === 0;
  const playing =
    s.review?.playing ?? mixPlaying(s.view.board, (i) => external(s.audio, i));
  const [reminder] = useState(() => new SpeakerReminder());
  const [show, point] = useState(false);
  useEffect(() => {
    point(reminder.update(playing, muted, performance.now()));
  }, [reminder, playing, muted]);
  return (
    <div className={"speakerLevel" + (muted ? " silent" : "")}>
      <button
        className="bare"
        data-id="speaker-mute"
        aria-label={
          s.audio.local.speakers ? "Mute speakers" : "Unmute speakers"
        }
        aria-pressed={s.audio.local.speakers === 0}
        data-hint={
          s.audio.local.speakers
            ? "This computer only"
            : "Restore speaker level"
        }
        onClick={() => {
          if (s.audio.local.speakers)
            previousSpeakers.current = s.audio.local.speakers;
          void issue(
            "speakers",
            {
              value: s.audio.local.speakers ? 0 : previousSpeakers.current,
            },
            "speakers",
          );
        }}
      >
        <Icon
          name={s.audio.local.speakers ? "speaker" : "speakerOff"}
          size={16}
        />
        <span>Speakers</span>
      </button>
      <input
        type="range"
        data-id="speaker-level"
        min={0}
        max={1000}
        aria-label="Speaker level on this computer"
        aria-valuetext={
          s.audio.local.speakers ? db(s.audio.local.speakers) : "Muted"
        }
        data-hint={
          "Speakers only · " +
          (s.audio.local.speakers ? db(s.audio.local.speakers) : "Muted")
        }
        value={Math.round(Math.sqrt(s.audio.local.speakers) * 1000)}
        onChange={(e) =>
          void issue(
            "speakers",
            { value: (e.currentTarget.valueAsNumber / 1000) ** 2 },
            "speakers",
          )
        }
        onDoubleClick={() => void issue("speakers", { value: 1 }, "speakers")}
      />
      {show && muted && playing && (
        <button
          className="speakerHint"
          data-id="speaker-hint"
          aria-label="Speakers are muted. Dismiss"
          onClick={() => {
            reminder.dismiss(performance.now());
            point(false);
          }}
        >
          <span role="status">Speakers are muted</span>
          <Icon name="close" size={13} />
        </button>
      )}
    </div>
  );
}

function AudioStatus({ s, show }: { s: Snapshot; show: ShowPanel }) {
  const { review } = s;
  const problem = s.audio.error || !s.audio.running;
  return (
    <>
      {review && !problem ? (
        <span>Master peak {db(review.inspect.row.levels.master)}</span>
      ) : (
        <button
          data-id="audio-settings"
          className={"bare audioDetail " + (problem ? "bad" : "")}
          onClick={() => show("audio")}
          data-hint={s.audio.error ? undefined : s.audio.detail}
        >
          <Icon name="phones" size={14} />
          {s.audio.error ||
            (!s.audio.running
              ? "Audio stopped"
              : s.audio.separate
                ? "Separate cue"
                : s.audio.choice.speaker_cue
                  ? "Speaker cue"
                  : "Set up cue")}
        </button>
      )}
      <button
        className="bare shortcutGuide"
        aria-label="Keyboard shortcuts"
        data-hint={withKey("Keyboard shortcuts", keys.help)}
        onClick={() => show("help")}
      >
        <Icon name="keyboard" size={17} />
        <span>Shortcuts</span>
      </button>
    </>
  );
}

export function StatusBar({
  s,
  layout,
  show,
  folder,
  previousSpeakers,
}: {
  s: Snapshot;
  layout: DeskView["layout"];
  show: ShowPanel;
  folder: () => void;
  previousSpeakers: RefObject<number>;
}) {
  const { record: active, review } = s;
  return (
    <>
      <BackgroundWork s={s} />
      <ImportStatus s={s} folder={folder} />
      {on("stage") && <StreamAlert />}
      {active?.[3] ? (
        <b className="bad" role="alert">
          Saving interrupted recording…
        </b>
      ) : null}
      {!review && (
        <HealthLine
          items={s.health}
          meter={layout.loadMeter}
          running={s.audio.running}
          diagnostics={() => show("diagnostics")}
        />
      )}
      {!review && <AudienceMic s={s} setup={() => show("audio")} />}
      <Speakers s={s} previousSpeakers={previousSpeakers} />
      <AudioStatus s={s} show={show} />
      <div className="footerDisplay">
        <InterfaceZoom />
        <InstallStatus open={() => show("updates")} />
      </div>
    </>
  );
}

const optional =
  "help monitor gaps faders mark audio library timing padding".split(" ");

export function Footer({
  browsing,
  review,
  children,
}: {
  browsing: boolean;
  review: Snapshot["review"];
  children: ReactNode;
}) {
  const inline = !browsing && !review;
  const ref = useBarFit(
    inline ? ".healthNote" : ":scope > .grow",
    // Leave room for the warning and its dismiss button, or both activity
    // icons, before restoring optional labels.
    inline ? 54 : 50,
    optional,
  );
  return (
    <footer
      ref={ref}
      data-inline-health={inline || undefined}
      data-point="footer"
      className={browsing && !review ? "browsing" : undefined}
    >
      {children}
    </footer>
  );
}
