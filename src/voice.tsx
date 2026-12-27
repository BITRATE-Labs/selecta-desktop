// Voice chat between the DJs in a room: the title bar controls, the People
// panel's section and the setup sheet. The audience never hears any of it.
import { useEffect, useRef, useState } from "react";
import { complain, roleName, type Person, type Snapshot } from "./api";
import { Icon } from "./icons";
import { Avatar } from "./room-people";
import { canPickOutput, voiceDevices } from "./voice-audio";
import { sameDevice, type Device } from "./voice-settings";
import { eventCode, keyName, refusedKey } from "./voice-talk";
import { voiceRoster } from "./voice-policy";
import {
  blocked,
  byHand,
  call,
  captures,
  change,
  crowdHears,
  cueHeadphones,
  heardSound,
  inVoice,
  isPublic,
  join,
  justListen,
  leave,
  letGo,
  levelOf,
  openMic,
  openOutput,
  openSheet,
  pickKey,
  playToCrowd,
  press,
  setDeaf,
  setLevel,
  setMuted,
  settings,
  sheet,
  showDevices,
  sound,
  talk,
  tooLoud,
  trouble,
  useVoice,
  voiceCount,
  voiceSupported,
  warn,
} from "./voice-store";
import { Pop } from "./widgets";
import "./voice.css";

const desktop = "__TAURI_INTERNALS__" in window;
const go = (work: Promise<unknown>) => void work.catch(complain);

function TalkButton() {
  useVoice();
  const label = talk.onAir ? "On air" : blocked ? "You’re muted" : "Talk";
  const toggle = settings.style === "toggle";
  // A dialog that closes takes the button away before the finger lifts.
  useEffect(() => () => letGo("button"), []);
  return (
    <button
      type="button"
      className="voiceTalk"
      data-id="voice-talk"
      aria-disabled={talk.onAir || undefined}
      data-agent-secret
      data-voice-self
      aria-pressed={toggle ? talk.allow(0) === "talk" : undefined}
      data-hint={
        talk.onAir
          ? "Voice chat mic paused"
          : (toggle ? "Press · " : "Hold · ") + keyName(settings.key)
      }
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary || !byHand(e)) return;
        if (!toggle) e.currentTarget.setPointerCapture(e.pointerId);
        press("button");
      }}
      onLostPointerCapture={() => letGo("button")}
      onPointerUp={() => letGo("button")}
      onPointerCancel={() => letGo("button")}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key !== " " && e.key !== "Enter") return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat && byHand(e)) press("button");
      }}
      onKeyUp={(e) => {
        if (e.key !== " " && e.key !== "Enter") return;
        e.preventDefault();
        e.stopPropagation();
        letGo("button");
      }}
      onBlur={() => letGo("button")}
    >
      <Icon name="phones" size={14} />
      <span className="voiceIdle">{label}</span>
      <span className="voiceLive">Talking</span>
    </button>
  );
}
function MuteButton() {
  const mic = !!heardSound()?.track;
  const off = talk.muted || !mic;
  return (
    <button
      type="button"
      className={"voiceMute " + (off ? "voiceOff" : "bare")}
      data-id={off ? "voice-unmute" : "voice-mute"}
      // An agent may mute, never unmute.
      data-agent-secret={off ? true : undefined}
      onClick={(e) => {
        if (off && !byHand(e)) return;
        go(setMuted(!off));
      }}
    >
      {!mic ? "Turn on mic" : off ? "Unmute" : "Mute"}
    </button>
  );
}
function DeafenButton() {
  return (
    <button
      type="button"
      className={talk.deaf ? "voiceOff" : undefined}
      data-id={talk.deaf ? "voice-undeafen" : "voice-deafen"}
      data-agent-secret={talk.deaf || undefined}
      data-hint="Mutes you too"
      onClick={(e) => {
        if (!talk.deaf || byHand(e)) setDeaf(!talk.deaf);
      }}
    >
      {talk.deaf ? "Undeafen" : "Deafen"}
    </button>
  );
}
function JoinButton({ className }: { className?: string }) {
  const count = voiceCount();
  return (
    <button
      type="button"
      className={className}
      data-id="voice-join"
      aria-label={count ? `Join voice chat, ${count} there` : "Voice chat"}
      data-agent-secret
      onClick={(e) => {
        if (byHand(e)) go(join());
      }}
    >
      <Icon name="phones" size={14} />
      <span>{count ? "Join voice" : "Voice chat"}</span>
      {count > 0 && <b>{count}</b>}
    </button>
  );
}

/** Beside the faces in the title bar. */
export function VoiceBar({ s }: { s: Snapshot }) {
  useVoice();
  const menu = useRef<HTMLDivElement>(null);
  if (!voiceSupported) return null;
  if (!call)
    return voiceRoster(s.room)?.length ? (
      <JoinButton className="bare voiceJoin" />
    ) : null;
  const problem = trouble();
  return (
    <div className="voiceBar" role="group" aria-label="Voice chat">
      {settings.mode === "push" && heardSound()?.track && <TalkButton />}
      <MuteButton />
      <button
        type="button"
        className={"bare voiceMore" + (problem ? " amber" : "")}
        data-id="voice-options"
        aria-label={"Voice chat options" + (problem ? ". " + problem : "")}
        data-hint={problem || "Voice chat options"}
        popoverTarget="voice-menu"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const { style } = menu.current!;
          style.left =
            Math.max(6, Math.min(innerWidth - 336, r.right - 200)) + "px";
          style.top = r.bottom + 6 + "px";
        }}
      >
        <Icon name={problem ? "warning" : "down"} size={13} />
      </button>
      <div
        id="voice-menu"
        popover="auto"
        ref={menu}
        className="voiceMenu"
        role="group"
        aria-label="Voice chat options"
      >
        <b>Voice chat · DJs only</b>
        {problem && (
          <p className="amber" role="status">
            {problem}
          </p>
        )}
        <VolumeSlider />
        <div className="voiceRow">
          <MuteButton />
          <DeafenButton />
          <button
            type="button"
            data-id="voice-settings"
            data-agent-secret
            onClick={() => {
              menu.current?.hidePopover();
              openSheet("settings");
            }}
          >
            Settings…
          </button>
          <button type="button" data-id="voice-leave" onClick={leave}>
            Leave
          </button>
        </div>
      </div>
    </div>
  );
}
function VolumeSlider() {
  return (
    <label className="voiceSlider" data-agent-secret>
      Voice volume
      <input
        type="range"
        min={0}
        max={200}
        value={Math.round(settings.volume * 100)}
        onChange={(e) => change({ volume: e.target.valueAsNumber / 100 })}
      />
      <output>{Math.round(settings.volume * 100)}%</output>
    </label>
  );
}

function PersonVoice({
  p,
  name,
  me,
}: {
  p: Person;
  name: string;
  me: boolean;
}) {
  const link = call?.links.get(p.role);
  const state = me ? "in" : call?.stateOf(p.role);
  const muted = me
    ? talk.muted || talk.onAir || !heardSound()?.track
    : link?.muted;
  const deaf = me ? talk.deaf : link?.deaf;
  const level = levelOf(p);
  return (
    <div className="voicePerson" data-dj={p.role}>
      <span data-voice={p.role}>
        <Avatar person={p} />
      </span>
      <div>
        <b data-hint-clip>{name}</b>
        <small className={state === "failed" ? "amber" : undefined}>
          {state === "failed"
            ? `Can’t reach ${name}. A network blocks the call.`
            : state === "connecting"
              ? link?.tries
                ? "Trying again…"
                : "Connecting…"
              : deaf
                ? "Deafened"
                : muted
                  ? "Muted"
                  : me
                    ? "You"
                    : level.muted
                      ? "Muted for you"
                      : "In voice"}
        </small>
      </div>
      {state === "failed" ? (
        <button
          type="button"
          data-agent-secret
          onClick={() => call?.retry(p.role)}
        >
          Retry
        </button>
      ) : (
        !me &&
        call && (
          <>
            <label className="voiceSlider" data-agent-secret>
              <input
                type="range"
                aria-label={name + " volume"}
                min={0}
                max={200}
                value={Math.round(level.volume * 100)}
                onChange={(e) =>
                  setLevel(p, { volume: e.target.valueAsNumber / 100 })
                }
              />
              <output>{Math.round(level.volume * 100)}%</output>
            </label>
            <button
              type="button"
              data-agent-secret
              onClick={() => setLevel(p, { muted: !level.muted })}
            >
              {level.muted ? "Unmute for me" : "Mute for me"}
            </button>
          </>
        )
      )}
    </div>
  );
}
/** In the room's dialog, below the people. */
export function VoicePanel({ s }: { s: Snapshot }) {
  useVoice();
  const group = s.room?.group;
  if (!group || (!call && !voiceRoster(s.room))) return null;
  const here = group.people.filter((p) => inVoice(p.role));
  const problem = trouble();
  return (
    <section className="voicePanel">
      <div className="voiceRow">
        <h3>Voice chat</h3>
      </div>
      {!voiceSupported ? (
        <small>This browser can’t do voice chat.</small>
      ) : (
        <>
          {here.map((p) => (
            <PersonVoice
              key={p.role}
              p={p}
              name={roleName(p.role, group)}
              me={p.role === s.room!.role}
            />
          ))}
          {problem && (
            <p className="amber" role="status">
              {problem}
            </p>
          )}
          <div className="voiceRow">
            {call ? (
              <>
                {settings.mode === "push" && heardSound()?.track && (
                  <TalkButton />
                )}
                <MuteButton />
                <DeafenButton />
                <button type="button" onClick={leave}>
                  Leave voice
                </button>
              </>
            ) : (
              <JoinButton className="primary" />
            )}
            <button
              type="button"
              data-agent-secret
              onClick={() => openSheet("settings")}
            >
              Voice settings…
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/** Speech level with the opening point on it. Draws itself, not the page. */
const floor = -70;
const place = (level: number) =>
  Math.max(0, Math.min(100, (100 * (level - floor)) / (-10 - floor)));
function VoiceMeter() {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const id = window.setInterval(() => {
      const report = heardSound()?.report;
      if (!report || !box.current) return;
      const { style } = box.current;
      style.setProperty("--level", place(report.level) + "%");
      style.setProperty("--mark", place(report.threshold) + "%");
      box.current.toggleAttribute("data-open", report.open);
    }, 50);
    return () => clearInterval(id);
  }, []);
  return (
    <div
      ref={box}
      className={"voiceMeter" + (settings.mode === "voice" ? " marked" : "")}
      role="img"
      aria-label="Microphone level"
    >
      <i />
      <b />
    </div>
  );
}
function Pick({
  label,
  id,
  list,
  value,
  empty,
  onChange,
}: {
  label: string;
  id: string;
  list: Device[];
  value?: Device;
  empty: string;
  onChange: (d: Device) => void;
}) {
  const other = value && !list.some((d) => d.id === value.id);
  return (
    <label className="voicePick">
      {label}
      <select
        data-id={id}
        value={value?.id ?? ""}
        onChange={(e) => {
          const d = list.find((x) => x.id === e.target.value);
          if (d) onChange(d);
        }}
      >
        <option value="" disabled>
          {empty}
        </option>
        {other && (
          <option value={value.id}>
            {value.label + (value.id === "default" ? "" : " · unplugged")}
          </option>
        )}
        {list.map((d, i) => (
          <option key={d.id} value={d.id}>
            {d.label || "Device " + (i + 1)}
          </option>
        ))}
      </select>
    </label>
  );
}
function KeyPicker() {
  const [waiting, wait] = useState(false);
  const [error, say] = useState("");
  useEffect(() => {
    if (!waiting) return;
    pickKey(true);
    const take = (e: KeyboardEvent | MouseEvent) => {
      // Left click still works the sheet.
      if ("button" in e && e.button === 0) return wait(false);
      e.preventDefault();
      e.stopImmediatePropagation();
      const code = eventCode(e as KeyboardEvent & MouseEvent);
      wait(false);
      if (code === "Escape") return;
      if (keyName(code)) {
        say("");
        change({ key: code });
      } else say(refusedKey);
    };
    window.addEventListener("keydown", take, true);
    window.addEventListener("mousedown", take, true);
    return () => {
      pickKey(false);
      window.removeEventListener("keydown", take, true);
      window.removeEventListener("mousedown", take, true);
    };
  }, [waiting]);
  return (
    <div className="voiceRow">
      <span>Key</span>
      <button
        type="button"
        data-id="voice-key"
        aria-live="polite"
        onClick={() => wait(true)}
      >
        {waiting ? "Press a key or mouse button…" : keyName(settings.key)}
      </button>
      {error && (
        <small className="bad" role="alert">
          {error}
        </small>
      )}
    </div>
  );
}
function Range({
  label,
  value,
  min,
  max,
  step,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  onChange: (value: number) => void;
}) {
  return (
    <label className="voiceSlider">
      {label}
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(e.target.valueAsNumber)}
      />
      <output>
        {value}
        {unit}
      </output>
    </label>
  );
}
function Check({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className="voiceCheck">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

function VoiceSheet({ s }: { s: Snapshot }) {
  const joining = sheet === "join";
  const [chosen, choose] = useState(settings.ready);
  const [outputs, setOutputs] = useState<Device[]>([]);
  const [mics, setMics] = useState<Device[]>([]);
  const [playing, play] = useState(false);
  const [error, say] = useState("");
  const audio = heardSound();
  const { choice } = s.audio;
  const opened = !!audio?.mic;
  useEffect(() => {
    let live = true;
    const read = async () => {
      const [out, mic] = await Promise.all([
        voiceDevices("audiooutput"),
        voiceDevices("audioinput"),
      ]);
      if (!live) return;
      setOutputs(out);
      setMics(mic);
      const patch: Partial<typeof settings> = {};
      if (!settings.output && choice.phones) {
        const output = await cueHeadphones(choice.phones);
        if (output) patch.output = output;
      }
      if (!settings.mic) {
        const same = mic.find((d) =>
          sameDevice(d.label, choice.microphone ?? ""),
        );
        if (same) patch.mic = same;
      }
      if (live && Object.keys(patch).length) change(patch);
    };
    const update = () => void read().catch(() => {});
    update();
    navigator.mediaDevices.addEventListener("devicechange", update);
    return () => {
      live = false;
      navigator.mediaDevices.removeEventListener("devicechange", update);
    };
  }, [choice.phones, choice.microphone, opened]);
  useEffect(() => {
    if (!playing) return;
    const id = window.setTimeout(() => {
      heardSound()?.hearBack(false);
      play(false);
    }, 15000);
    return () => clearTimeout(id);
  }, [playing]);

  const nameless = outputs.length > 0 && outputs.every((d) => !d.label);
  const pickOutput = canPickOutput();
  const ready = chosen && (!pickOutput || !!settings.output);
  const crowd = crowdHears();
  const unreachable = !!choice.asio || (!choice.phones && s.audio.separate);
  const want = (listen: boolean) => {
    choose(true);
    if (listen) return justListen();
    change({ listen });
    if (!heardSound()?.mic) go(openMic());
  };
  const hear = () => {
    if (playing) {
      heardSound()?.hearBack(false);
      return play(false);
    }
    go(
      (async () => {
        const a = sound();
        if (!a.mic && !(await openMic())) return;
        // The DJ may have joined while it opened.
        if (!(await openOutput()) || !sheet) return;
        a.hearBack(true);
        play(true);
      })(),
    );
  };
  const close = () => {
    warn("");
    // Set up before a room is as good as during the first join.
    if (!joining && ready) change({ ready: true });
    openSheet("");
  };
  return (
    <Pop title="Voice chat · DJs only" close={close}>
      <div className="voiceSheet" data-agent-secret>
        <div className="voiceWays" role="radiogroup" aria-label="How to join">
          {(
            [
              [false, "Talk and listen"],
              [true, "Just listen"],
            ] as const
          ).map(([listen, title]) => (
            <button
              key={title}
              type="button"
              role="radio"
              data-id={listen ? "voice-listen" : "voice-both"}
              aria-checked={chosen && settings.listen === listen}
              onClick={(e) => {
                if (byHand(e)) want(listen);
              }}
            >
              <b>{title}</b>
            </button>
          ))}
        </div>
        <fieldset>
          <legend>Where you hear friends</legend>
          {pickOutput ? (
            <div className="voiceRow">
              <Pick
                label="Headphones"
                id="voice-output"
                empty="Pick your headphones"
                list={outputs}
                value={settings.output}
                onChange={(output) => {
                  change({ output });
                  if (call) go(openOutput());
                }}
              />
              <button
                type="button"
                disabled={!settings.output}
                onClick={() =>
                  go(openOutput().then((ok) => ok && sound().testSound()))
                }
              >
                Play test sound
              </button>
            </div>
          ) : null}
          {(nameless || (pickOutput && !outputs.length)) && (
            <div className="voiceRow">
              <button
                type="button"
                onClick={(e) => {
                  if (byHand(e))
                    showDevices()
                      .then(() =>
                        navigator.mediaDevices.dispatchEvent(
                          new Event("devicechange"),
                        ),
                      )
                      .catch(() =>
                        say("Allow the microphone to see device names."),
                      );
                }}
              >
                Show device names
              </button>
            </div>
          )}
          {crowd && (
            <div className="voiceRow">
              <p className="amber" role="alert">
                {audio?.barred
                  ? "This is your main output. Voice is silent."
                  : "This is your main output. The crowd would hear your friends."}
              </p>
              {audio?.barred && (
                <button
                  type="button"
                  data-id="voice-crowd"
                  onClick={(e) => {
                    if (byHand(e)) go(playToCrowd());
                  }}
                >
                  Use it anyway
                </button>
              )}
            </div>
          )}
          {unreachable && (
            <p>
              Cue shares the main device. Pick another here, then choose it in
              Audio › Computer audio in headphones.
            </p>
          )}
          <Check
            label="I’m on speakers"
            checked={settings.speakers}
            onChange={(speakers) => change({ speakers })}
          />
          {settings.speakers && <small>Uses push to talk</small>}
        </fieldset>
        {chosen && !settings.listen && (
          <>
            <fieldset>
              <legend>Your mic</legend>
              <div className="voiceRow">
                <Pick
                  label="Microphone"
                  id="voice-mic"
                  empty="Pick a microphone"
                  list={mics}
                  value={audio?.mic ?? settings.mic}
                  onChange={(mic) => {
                    change({ mic });
                    go(openMic());
                  }}
                />
                {audio?.mic ? (
                  <button type="button" onClick={hear}>
                    {playing ? "Stop" : "Hear it back"}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={audio?.opening}
                    onClick={(e) => {
                      if (byHand(e)) go(openMic());
                    }}
                  >
                    {audio?.opening ? "Opening…" : "Turn on mic"}
                  </button>
                )}
              </div>
              {audio?.micMessage && (
                <p className="bad" role="alert">
                  {audio.micMessage}
                </p>
              )}
              <VoiceMeter />
              {playing && <small>Plays back after 2 s</small>}
              {!playing && call && talk.silent && <small>Muted</small>}
              <details>
                <summary>More mic options</summary>{" "}
                <Range
                  label="Mic level"
                  min={0}
                  max={200}
                  step={5}
                  unit="%"
                  value={Math.round(settings.gain * 100)}
                  onChange={(v) => change({ gain: v / 100 })}
                />
                <Check
                  label="Remove background noise"
                  checked={settings.noise}
                  onChange={(noise) => {
                    change({ noise });
                    if (audio?.mic) go(openMic());
                  }}
                />
              </details>{" "}
              {/hands-free|headset \(/i.test(audio?.mic?.label ?? "") && (
                <small>This mic can lower your headphone quality</small>
              )}
            </fieldset>

            <fieldset>
              <legend>How you talk</legend>
              <div className="voiceWays" role="radiogroup">
                {(
                  [
                    ["push", "Push to talk"],
                    ["voice", "Voice activity"],
                  ] as const
                ).map(([mode, title]) => (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    data-id={"voice-mode-" + mode}
                    disabled={mode === "voice" && settings.speakers}
                    aria-checked={settings.mode === mode}
                    onClick={() => {
                      change({ mode });
                      // Never open to the room by a change of setting.
                      if (call && mode === "voice") go(setMuted(true, false));
                    }}
                  >
                    <b>{title}</b>
                  </button>
                ))}
              </div>
              {settings.mode === "push" ? (
                <>
                  <KeyPicker />
                  <div className="voiceRow">
                    {(
                      [
                        ["hold", "Hold"],
                        ["toggle", "Press on, press off"],
                      ] as const
                    ).map(([style, title]) => (
                      <label key={style} className="voiceCheck">
                        <input
                          type="radio"
                          name="voice-style"
                          data-id={"voice-style-" + style}
                          checked={settings.style === style}
                          onChange={() => change({ style })}
                        />
                        {title}
                      </label>
                    ))}
                  </div>
                  <details>
                    <summary>More key options</summary>{" "}
                    {settings.style === "hold" && (
                      <Range
                        label="Stay open after release"
                        min={0}
                        max={1000}
                        step={50}
                        unit=" ms"
                        value={settings.tail}
                        onChange={(tail) => change({ tail })}
                      />
                    )}
                    {desktop ? (
                      <>
                        <Check
                          label="Works in other windows"
                          checked={settings.anywhere}
                          onChange={(anywhere) => change({ anywhere })}
                        />
                        <small>Not over apps run as administrator</small>
                      </>
                    ) : (
                      <small>Only with this page in front</small>
                    )}
                  </details>{" "}
                </>
              ) : (
                <>
                  <Check
                    label="Automatic level"
                    checked={settings.automatic}
                    onChange={(automatic) => change({ automatic })}
                  />
                  {!settings.automatic && (
                    <Range
                      label="Opens above"
                      min={floor}
                      max={-10}
                      step={1}
                      unit=" dB"
                      value={settings.threshold}
                      onChange={(threshold) => change({ threshold })}
                    />
                  )}
                  <Range
                    label="Hold open"
                    min={100}
                    max={1000}
                    step={50}
                    unit=" ms"
                    value={settings.hang}
                    onChange={(hang) => change({ hang })}
                  />
                </>
              )}
            </fieldset>
          </>
        )}
        {!joining && (
          <Check
            label="Join, leave and mute sounds"
            checked={settings.sounds}
            onChange={(sounds) => change({ sounds })}
          />
        )}{" "}
        {error && (
          <p className="bad" role="alert">
            {error}
          </p>
        )}
        {trouble() && (
          <p className="amber" role="status">
            {trouble()}
          </p>
        )}
        <div className="voiceRow voiceEnd">
          {(joining || !settings.ready) && (
            <p>
              The other DJs{isPublic() ? " in this public room" : ""} can see
              your network address. OBS desktop capture can pick up voices.
            </p>
          )}
          {joining && captures.length > 0 && (
            <p className="amber" role="alert">
              OBS may capture this output ({captures.join(", ")}). Your stream
              could hear voice chat.
            </p>
          )}
          {joining ? (
            <>
              <button type="button" onClick={close}>
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                data-id="voice-confirm"
                disabled={!ready}
                onClick={(e) => {
                  if (byHand(e)) go(join(true));
                }}
              >
                {captures.length || crowd ? "Join anyway" : "Join"}
              </button>
            </>
          ) : (
            <button type="button" className="primary" onClick={close}>
              Done
            </button>
          )}
        </div>
      </div>
    </Pop>
  );
}

/** Mounted once. Holds the sheet and says what went wrong, once. */
export function VoiceHost({ s }: { s: Snapshot }) {
  useVoice();
  const problem = call ? trouble() : "";
  const said = useRef(call);
  useEffect(() => {
    // Every drop can bring this one back. Once a call is enough.
    if (problem === tooLoud) {
      if (said.current === call) return;
      said.current = call;
    }
    if (problem) complain(problem);
  }, [problem]);
  return sheet ? <VoiceSheet s={s} /> : null;
}
