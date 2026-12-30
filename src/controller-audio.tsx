// Offer a connected controller's own ASIO driver. The rules are in asio-rules.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { complain, send, type Snapshot } from "./api";
import { on } from "./flags";
import { midiModels, midiModelLabel } from "./midi-models";
import { crashedOpening, openAsio } from "./audio-routing";
import {
  audioMove,
  audioNeed,
  controllerDriver,
  dead,
  interruption,
  micOn,
  refused,
  sameConnection,
  untilReady,
  type Gone,
  type Preference,
} from "./asio-rules";
import { StopFirst } from "./stop-first";
import { agentGo } from "./stop-rules";
import "./updates.css";

import { getSetting, setSetting, useSetting } from "./settings-store";
const preference = (model: string) =>
  getSetting("asio.connect", model) as Preference;
const remember = (model: string, choice: string) =>
  setSetting("asio.connect", choice, model);

export function ControllerAudioSetting({ model }: { model?: string | null }) {
  // The AZ profile has no verified ASIO output pair.
  return midiModels
    .filter((m) => m !== "XDJ-AZ")
    .map((m) => <ControllerChoice key={m} m={m} active={model === m} />);
}
function ControllerChoice({ m, active }: { m: string; active: boolean }) {
  const current = useSetting("asio.connect", m);
  if (!active && current === "ask") return null;
  return (
    <label key={m}>
      When a {midiModelLabel(m)} connects
      <select
        data-id={"asio-connect-" + m}
        value={current}
        onChange={(e) => remember(m, e.currentTarget.value)}
      >
        <option value="ask">Ask to use its ASIO driver</option>
        <option value="always">Always switch to its ASIO driver</option>
        <option value="never">Never switch to its ASIO driver</option>
      </select>
    </label>
  );
}

// Opens by itself, so it never takes focus or blocks the decks. It sits over
// the library, clear of the mixer.
function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="audioNotice" role="status" aria-label={title}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

/** Ask before a switch that cuts sound. The decks run on through it. */
export function StopForAudio({
  s,
  frame,
  stop,
  keep,
}: {
  s: Snapshot;
  frame: Parameters<typeof StopFirst>[0]["frame"];
  stop: () => void;
  keep: () => void;
}) {
  return (
    <StopFirst
      title="Switch audio now?"
      why={[
        micOn(s)
          ? "This will briefly interrupt audio and turn off your microphone."
          : "This will briefly interrupt audio.",
      ]}
      keep="Keep current audio"
      go="Switch now"
      agent={agentGo(audioNeed(s))}
      answer={(go) => (go ? stop() : keep())}
      frame={frame}
    />
  );
}

// Pulling the cable stops the driver first. The MIDI port follows only when the
// desk next looks for controllers, every 1.25 s.
const UNPLUGGING = 3000;
type Ask = { model: string; driver: string; busy: boolean };
type Connection = {
  model?: string;
  gone?: Gone;
  // The controller's own driver while it is the output.
  own?: string;
  // When Selecta opened it, and the last snapshot from before that.
  opened?: number;
  before?: Snapshot;
  // How often it stopped by itself, soon after opening, while connected.
  // Set, even to 0: only dead sound still needs the driver.
  stops?: number;
  unplugging?: Promise<void>;
  declined?: boolean;
};

function nextConnection(
  last: Connection,
  model: string | undefined,
): Connection {
  const gone = last.model ? { model: last.model, at: Date.now() } : last.gone;
  const same = !!model && sameConnection(last.gone, model, Date.now());
  return {
    model,
    gone,
    declined: !model || same ? last.declined : undefined,
  };
}

function lostDriver(last: Connection) {
  // A short dropout can bring MIDI back before the driver gives up.
  // After a minute of sound, a failure is a new one.
  const soon = Date.now() - (last.opened ?? 0) < 60_000;
  last.stops = (soon ? (last.stops ?? 0) : 0) + 1;
  // MIDI can disappear after the audio driver. Each loss starts a new
  // interval, even if sound briefly came back during the previous one.
  last.unplugging = new Promise((done) => setTimeout(done, UNPLUGGING));
  last.declined = undefined;
}

export function ControllerAudio({
  s,
  ready,
  blocked,
  settle,
}: {
  s: Snapshot;
  // False until the first start has decided whether to open its setup.
  ready: boolean;
  blocked: boolean;
  // False while a switch may be about to happen, so a startup room can wait.
  settle: (settled: boolean) => void;
}) {
  const [ask, setAsk] = useState<Ask>();
  const latest = useRef(s);
  const covered = useRef(blocked);
  const link = useRef<Connection>({});
  const pending = useRef(false);
  const working = useRef(false);
  // Answered for this connection. Opening the driver clears it again.
  function close() {
    link.current.declined = true;
    setAsk(undefined);
  }
  async function open(model: string, driver: string, confirmed: boolean) {
    working.current = true;
    complain("Switching sound to " + driver + "…");
    try {
      const patch = await untilReady(
        () =>
          openAsio(
            driver,
            latest.current.audio.choice,
            confirmed ? undefined : "busy",
          ),
        // Only try again while nothing could be cut and Audio is closed.
        () =>
          latest.current.controller === model &&
          (!latest.current.audio.running || !interruption(latest.current)) &&
          !document.querySelector("dialog[open]"),
      );
      Object.assign(link.current, {
        declined: undefined,
        own: driver,
        opened: Date.now(),
        before: latest.current,
      });
      pending.current = false;
      complain(
        "Sound: " +
          driver +
          (patch.phones == null
            ? ". Headphones are off. Choose their channels in Audio."
            : ""),
      );
    } catch (e) {
      // Something started while the driver was being checked.
      if (refused(e)) setAsk({ model, driver, busy: true });
      else {
        complain(e);
        const { controller, audio } = latest.current;
        if (controller !== model || audio.running) return;
        // A dialog ended the attempts. Go on when it closes.
        if (document.querySelector("dialog[open]")) {
          link.current.stops ??= 0;
          pending.current = true;
        } else setAsk({ model, driver, busy: false });
      }
    } finally {
      working.current = false;
    }
  }
  function accept({ model, driver }: Ask) {
    if (interruption(s)) return setAsk({ model, driver, busy: true });
    close();
    void open(model, driver, false);
  }
  async function finishDisconnect(model: string) {
    while (link.current.unplugging) {
      const pause: Promise<void> = link.current.unplugging;
      await pause;
      if (link.current.model !== model) return false;
      if (link.current.unplugging === pause)
        link.current.unplugging = undefined;
    }
    pending.current = false;
    return true;
  }

  function moveOnConnect(model: string, driver: string, now: Snapshot) {
    return audioMove({
      preference: preference(model),
      driver,
      current: now.audio.choice.asio?.device.driver,
      busy: !!interruption(now),
      declined: link.current.declined,
      dead: dead(now),
      unsafe: crashedOpening(driver) || (link.current.stops ?? 0) > 1,
    });
  }

  async function connected(model: string) {
    working.current = true;
    settle(false);
    try {
      if (link.current.unplugging && !(await finishDisconnect(model))) return;
      const drivers = await send<string[]>("asio_drivers");
      if (link.current.unplugging) return;
      const now = latest.current;
      // Something opened while the drivers were being read. Offer it after.
      if (covered.current || document.querySelector("dialog[open]")) {
        pending.current = true;
        return;
      }
      // The DJ has chosen another output since.
      if (link.current.stops !== undefined && !dead(now)) return;
      const driver = controllerDriver(model, drivers);
      if (now.controller !== model || !driver) return;
      const move = moveOnConnect(model, driver, now);
      setAsk(undefined);
      if (move === "switch") await open(model, driver, false);
      else if (move !== "none") {
        setAsk({ model, driver, busy: move === "ask" });
      }
    } catch (e) {
      complain(e);
    } finally {
      working.current = false;
      settle(true);
    }
  }
  function observeConnection(
    model: string | undefined,
    current: string | undefined,
  ) {
    const last = link.current;
    const fresh = s !== last.before;
    if (model !== last.model) {
      link.current = nextConnection(last, model);
      if (model) pending.current = true;
    } else if (fresh && model && last.own && !current && dead(s)) {
      lostDriver(last);
      pending.current = true;
    }
    rememberOutput(model, current, fresh);
  }

  function rememberOutput(
    model: string | undefined,
    current: string | undefined,
    fresh: boolean,
  ) {
    // Between outputs, neither open nor failed, it stays the same.
    if (fresh && (current || s.audio.running || dead(s) || !model))
      link.current.own =
        current && model && controllerDriver(model, [current])
          ? current
          : undefined;
  }

  function offerDriver(model: string | undefined) {
    if (working.current || !ready) return;
    if (!model || !pending.current || !on("asio")) return settle(true);
    // Let the first output open or fail before comparing against it.
    const { running, continuing, error } = s.audio;
    if (!running && !continuing && !error) return settle(false);
    if (blocked || s.review || document.querySelector("dialog[open]"))
      return settle(true);
    pending.current = false;
    void connected(model);
  }

  useEffect(() => {
    latest.current = s;
    covered.current = blocked;
    const model = s.controller ?? undefined;
    const current = s.audio.choice.asio?.device.driver;
    observeConnection(model, current);
    // Settled in Audio while the popup was open.
    if (ask && (current === ask.driver || preference(ask.model) === "never"))
      close();
    offerDriver(model);
  });
  // An offer ends with its connection. Plugging in decides again.
  if (ask && s.controller !== ask.model) setAsk(undefined);
  if (!ask || blocked || s.controller !== ask.model) return null;
  const silent = dead(s);
  if (ask.busy && !silent)
    return (
      <StopForAudio
        s={s}
        frame={Notice}
        stop={() => {
          close();
          void open(ask.model, ask.driver, true);
        }}
        keep={close}
      />
    );
  const name = midiModelLabel(ask.model);
  const { choice } = s.audio;
  return (
    <Notice
      title={
        silent
          ? "Reconnect sound on the " + name + "?"
          : "Use the " + name + " for sound?"
      }
    >
      <div className="updatePanel">
        {silent ? (
          <p>Audio has stopped. Selecta can reconnect using {ask.driver}.</p>
        ) : (
          <p>
            {choice.asio?.device.driver || choice.main || "Windows audio"} →{" "}
            {ask.driver}
          </p>
        )}
        {crashedOpening(ask.driver) && (
          <p className="amber">
            Selecta closed while opening this driver last time.
          </p>
        )}
        <div className="updateActions">
          <button
            data-id="asio-offer-no"
            data-agent="audio.offer.no"
            onClick={close}
          >
            No
          </button>
          <button
            data-id="asio-offer-never"
            onClick={() => {
              remember(ask.model, "never");
              close();
            }}
          >
            Never
          </button>
          <button
            data-id="asio-offer-always"
            onClick={() => {
              remember(ask.model, "always");
              accept(ask);
            }}
          >
            Always
          </button>
          <button
            className="primary"
            data-id="asio-offer-yes"
            onClick={() => accept(ask)}
          >
            Yes
          </button>
        </div>
      </div>
    </Notice>
  );
}
