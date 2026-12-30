import { useState, useSyncExternalStore } from "react";
import type {
  Snapshot,
  PickupPreferences,
  MidiModel,
  DeckLayout,
} from "../../src/api";
import { ControllerDecks } from "../../src/controller-decks";
import { keep, load } from "./saved";
import { PickupSettings } from "../../src/pickup-settings";
import { browserMusic } from "../../src/browser-music";
import { Pop } from "../../src/widgets";
import { PracticeDesk } from "./practice-wasm";
import { Controller, midiTargets, pickupPreferences } from "./midi-controls";
import { midi } from "./commands";
import { MidiPorts, type Response } from "./midi-ports";

function ControllerStatus({ ports }: { ports: MidiPorts }) {
  const current = ports.connected;
  if (current)
    return (
      <>
        <strong>{current.input.name}</strong>
        <p role="status">
          {current.output ? "Connected" : "Connected · no lights"}
        </p>
      </>
    );
  return (
    <>
      <p role="status">
        {ports.waiting
          ? "Reconnecting…"
          : ports.choices().length
            ? "Choose a controller"
            : "Connect a supported controller by USB."}
      </p>
      {ports.choices().map(({ input, output }, index, list) => (
        <button
          key={JSON.stringify([input.id, output?.id])}
          onClick={() => void ports.connect(list[index])}
        >
          {index + 1}. {input.name} → {output?.name ?? "Input only"}
        </button>
      ))}
    </>
  );
}

export function installMidi(
  module: WebAssembly.Module,
  ask: (req: Record<string, unknown>) => Promise<unknown>,
  initial?: PickupPreferences,
) {
  let instance: PracticeDesk | undefined;
  const encoder = new TextEncoder(),
    decoder = new TextDecoder();
  const subscribers = new Set<() => void>();
  let version = 0,
    lastNotice = "",
    lastTime = -Infinity;
  const notice = (message: string) => {
    if (message === lastNotice && performance.now() - lastTime < 2500) return;
    lastNotice = message;
    lastTime = performance.now();
    window.dispatchEvent(new CustomEvent("notice", { detail: message }));
  };
  const control = new Controller((req) => {
    void ask(req).catch((e) => {
      control.rejected(req);
      notice(String(e));
    });
  });
  let pickup = pickupPreferences(initial);
  control.setPickup(pickup);
  midi.read = () => pickup;
  midi.write = async (input) => {
    const next = pickupPreferences(input);
    await ask({ cmd: "midi_pickup", ...next });
    pickup = next;
    control.setPickup(next);
  };
  let active = false;
  let targets: string[] = [];
  const ports = new MidiPorts(
    (req) => {
      instance ??= new PracticeDesk(
        module,
        crypto.getRandomValues(new Uint8Array(32)),
      );
      const result = instance.midi(encoder.encode(JSON.stringify(req)));
      if (!result.ok) throw Error(decoder.decode(result.data));
      return JSON.parse(decoder.decode(result.data)) as Response;
    },
    (gesture) => control.accept(gesture),
    () => control.release(),
    () => {
      targets = midiTargets(ports.connected?.model, ports.routing?.slots);
      if (active !== !!ports.connected) {
        active = !!ports.connected;
        notice(
          ports.connected
            ? ports.connected.model + " connected"
            : ports.error || "Controller disconnected",
        );
      }
      version++;
      subscribers.forEach((fn) => fn());
    },
    (handoff) => control.handoff(handoff),
    { read: (key) => load<DeckLayout>(key), write: keep },
  );
  midi.decks = (edit) => ports.change(edit);
  const subscribe = (fn: () => void) => {
    subscribers.add(fn);
    return () => {
      subscribers.delete(fn);
    };
  };
  let ticket = 0;
  const stop = () => {
    ticket++;
    ports.stop();
    instance = undefined;
  };
  window.addEventListener("pagehide", stop);
  function ControllerPanel({ close }: { close: () => void }) {
    useSyncExternalStore(subscribe, () => version);
    const connection = ports.connected;
    const [pending, setPending] = useState(false),
      [sync, setSync] = useState(false),
      [error, setError] = useState("");
    async function connect() {
      const request = ++ticket;
      setPending(true);
      setError("");
      try {
        const access = await navigator.requestMIDIAccess({ sysex: sync });
        if (ticket === request) await ports.enable(access, sync);
      } catch (e) {
        if (ticket !== request) return;
        setError(
          e instanceof DOMException &&
            ["NotAllowedError", "SecurityError"].includes(e.name)
            ? "Allow MIDI in this site's permissions and try again."
            : "Could not open MIDI. Close other DJ apps and try again.",
        );
      } finally {
        setPending(false);
      }
    }
    return (
      <Pop title="Controller" close={close}>
        <div className="webController">
          {!navigator.requestMIDIAccess ? (
            <p role="status">
              Web MIDI requires a supported browser on HTTPS. Try Chrome or
              Edge.
            </p>
          ) : (
            <>
              {ports.connected || ports.enabled ? (
                <ControllerStatus ports={ports} />
              ) : (
                <>
                  <p>Connect a supported controller by USB.</p>
                  <label>
                    <input
                      type="checkbox"
                      checked={sync}
                      disabled={pending}
                      onChange={(e) => setSync(e.target.checked)}
                    />{" "}
                    Read knob and fader positions on connect
                  </label>
                  {sync && <small>This can change live levels.</small>}
                  <button
                    className="primary"
                    data-id="web-midi-connect"
                    disabled={pending}
                    onClick={connect}
                  >
                    {pending ? "Connecting…" : "Connect controller"}
                  </button>
                </>
              )}
              {ports.enabled && <button onClick={stop}>Disconnect</button>}
              {connection && ports.routing && (
                <ControllerDecks
                  key={connection.input.id}
                  model={connection.model as MidiModel}
                  routing={ports.routing}
                  change={(edit) => ports.change(edit, connection.input)}
                />
              )}
              <PickupSettings />
              {(error || ports.error) && (
                <span role="alert">{error || ports.error}</span>
              )}
            </>
          )}
        </div>
      </Pop>
    );
  }
  browserMusic.selectaMidi = ControllerPanel;
  return {
    stop,
    catalog: control.setCatalog.bind(control),
    softwareMove: control.softwareMove.bind(control),
    observe(s: Snapshot, navigation = true) {
      s.midi_targets = targets;
      s.midi_channels = ports.channels;
      const route = ports.routing;
      s.midi_sides = route
        ? [route.slots[route.active[0]], route.slots[route.active[1]]]
        : undefined;
      if (!navigation) {
        control.telemetry(s);
        return;
      }
      if (!ports.connected) {
        s.midi_positions = {};
        control.prime(s);
        return;
      }
      const panel = control.observe(s);
      ports.feedback(panel);
    },
  };
}
