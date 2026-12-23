import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Snapshot } from "./api";
import { VoiceCall } from "./voice-call";
import { voiceRoster } from "./voice-policy";
import "./voice.css";

let active: VoiceCall | undefined;
let error = "";
let revision = 0;
const listeners = new Set<() => void>();
function refresh() {
  revision++;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
const snapshot = () => revision;
function useVoice() {
  useSyncExternalStore(subscribe, snapshot);
  return active;
}
function Talk({ call }: { call: VoiceCall }) {
  return (
    <button
      type="button"
      className={call.talking ? "voiceHot" : ""}
      onPointerDown={(e) => {
        if (e.button === 0 && e.isPrimary) {
          e.currentTarget.setPointerCapture(e.pointerId);
          call.talk();
        }
      }}
      onLostPointerCapture={call.release}
      onPointerUp={call.release}
      onPointerCancel={call.release}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) call.talk();
        }
      }}
      onKeyUp={(e) => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          call.release();
        }
      }}
      onBlur={call.release}
    >
      {call.talking ? "Talking" : "Hold to talk"}
    </button>
  );
}
function Mic({ call }: { call: VoiceCall }) {
  if (!call.micReady) return <span>Mic off</span>;
  return call.open ? (
    <button className="voiceHot" onClick={call.release}>
      Mic live · Mute
    </button>
  ) : (
    <Talk call={call} />
  );
}
function Meter({ level }: { level: () => number }) {
  const ref = useRef<HTMLMeterElement>(null);
  useEffect(() => {
    const id = window.setInterval(() => {
      if (ref.current) ref.current.value = level();
    }, 100);
    return () => clearInterval(id);
  }, [level]);
  return <meter aria-label="Voice level" ref={ref} min={0} max={1} />;
}
export function VoiceDock({ s }: { s: Snapshot }) {
  const call = useVoice();
  useLayoutEffect(() => {
    call?.sync(s.room);
  }, [call, s.room]);
  useEffect(() => () => active?.stop(), []);
  if (!call) return null;
  return (
    <div className="voiceDock voiceRow">
      <b>{call.muted ? "Voice muted" : "DJ voice"}</b>
      <Mic call={call} />
      <button onClick={() => call.stop()}>Leave voice</button>
    </div>
  );
}

export function VoicePanel({ s }: { s: Snapshot }) {
  const call = useVoice();
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [confirmed, confirm] = useState(false);
  const [sink, output] = useState("");
  const [source, input] = useState("");
  const [expanded, expand] = useState(false);
  const people = voiceRoster(s.room);
  const micReady = call?.micReady;
  useEffect(() => {
    if (!expanded && !call) return;
    let current = true;
    void navigator.mediaDevices
      ?.enumerateDevices()
      .then((list) => {
        if (current) setDevices(list);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [expanded, call, micReady]);
  if (!people || !s.room) return null;
  const supported =
    typeof RTCPeerConnection !== "undefined" && !!navigator.mediaDevices;
  const deviceList = (kind: MediaDeviceKind) =>
    devices
      .filter((d) => d.kind === kind && d.deviceId && d.deviceId !== "default")
      .map((d, i) => (
        <option key={d.deviceId} value={d.deviceId}>
          {d.label || "Device " + (i + 1)}
        </option>
      ));
  function join() {
    if (!confirmed || active || !s.room || !voiceRoster(s.room)) return;
    confirm(false);
    error = "";
    try {
      active = new VoiceCall(s.room, refresh, (reason) => {
        active = undefined;
        error = reason;
        refresh();
      });
      void active.start(sink);
    } catch {
      error = "Voice isn’t available on this device.";
    }
    refresh();
  }
  return (
    <section className="voicePanel">
      <div className="voiceRow">
        <strong>DJ voice</strong>
        {!supported ? (
          <span>Unavailable on this device</span>
        ) : call ? (
          <>
            <button onClick={() => call.mute()}>
              {call.muted ? "Unmute voices" : "Mute voices"}
            </button>
            <button onClick={() => call.stop()}>Leave voice</button>
          </>
        ) : (
          <button aria-expanded={expanded} onClick={() => expand(!expanded)}>
            {expanded ? "Cancel" : "Set up voice"}
          </button>
        )}
      </div>
      {!call && expanded && (
        <>
          <small>
            Direct connections share your network address with other DJs. Use
            headphones. Desktop capture can pick up voice.
          </small>
          <div className="voiceRow">
            {"setSinkId" in HTMLMediaElement.prototype && (
              <select
                aria-label="Voice output"
                value={sink}
                onChange={(e) => {
                  output(e.target.value);
                  confirm(false);
                }}
              >
                <option value="">Default audio output</option>
                {deviceList("audiooutput")}
              </select>
            )}
            <label>
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => confirm(e.target.checked)}
              />{" "}
              I’m wearing headphones
            </label>
            <button disabled={!confirmed} onClick={join}>
              Join with mic off
            </button>
          </div>
        </>
      )}
      {call && (
        <>
          <div className="voiceRow">
            {!call.ready ? (
              <span>Connecting…</span>
            ) : call.micReady ? (
              <>
                <Mic call={call} />
                <Meter level={() => call.micLevel()} />
                {!call.open && (
                  <button onClick={() => call.talk(true)}>Keep mic open</button>
                )}
                <button onClick={() => call.disableMic()}>
                  Disconnect mic
                </button>
              </>
            ) : (
              <>
                <select
                  aria-label="Voice microphone"
                  value={source}
                  onChange={(e) => input(e.target.value)}
                >
                  <option value="">Default microphone</option>
                  {deviceList("audioinput")}
                </select>
                <button
                  disabled={call.requestingMic}
                  onClick={() => void call.enableMic(source)}
                >
                  {call.requestingMic
                    ? "Waiting for permission…"
                    : "Enable push to talk"}
                </button>
              </>
            )}
          </div>
          {call.ready && !call.peers.size && (
            <small>Waiting for another DJ to join voice.</small>
          )}
          {people.map((person) => {
            const peer = call.peers.get(person.role);
            if (!peer) return null;
            const set = (volume: number, muted: boolean) => {
              peer.setLevel(volume, muted);
              refresh();
            };
            return (
              <div key={person.role} className="voiceRow">
                <strong>{person.name}</strong>
                <small>
                  {peer.state === "failed"
                    ? "No direct connection"
                    : peer.state}
                </small>
                <Meter level={() => peer.level()} />
                <input
                  aria-label={person.name + " voice volume"}
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={peer.volume}
                  onChange={(e) => set(e.target.valueAsNumber, peer.muted)}
                />
                <button onClick={() => set(peer.volume, !peer.muted)}>
                  {peer.muted ? "Unmute" : "Mute"}
                </button>
              </div>
            );
          })}
        </>
      )}
      {(call?.message || error) && (
        <small role="status">{call?.message || error}</small>
      )}
    </section>
  );
}
