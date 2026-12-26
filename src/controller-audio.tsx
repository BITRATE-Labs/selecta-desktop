// Offer a connected controller's own ASIO driver. The rules are in asio-rules.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { complain, send, type Snapshot } from "./api";
import { on } from "./flags";
import { crashedOpening, hasPairs, openAsio } from "./audio-routing";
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

const key = (model: string) => "selecta.asio.connect.v1." + model;
function preference(model: string): Preference {
  try {
    const value = localStorage.getItem(key(model));
    if (value === "always" || value === "never") return value;
  } catch {
    /* Storage unavailable. Ask each time. */
  }
  return "ask";
}
function remember(model: string, choice: string) {
  try {
    localStorage.setItem(key(model), choice);
  } catch {
    /* The current choice still applies. */
  }
}
// The connected controller, and any other with a saved choice.
export function ControllerAudioSetting({ model }: { model?: string | null }) {
  return ["FLX4", "FLX6", "FLX10"]
    .filter((m) => m === model || preference(m) !== "ask")
    .map((m) => (
      <label key={m}>
        When a DDJ-{m} connects
        <select
          data-id={"asio-connect-" + m}
          defaultValue={preference(m)}
          onChange={(e) => remember(m, e.currentTarget.value)}
        >
          <option value="ask">Ask to use its ASIO driver</option>
          <option value="always">Always switch to its ASIO driver</option>
          <option value="never">Don’t ask</option>
        </select>
      </label>
    ));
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
        "Your sound cuts for a moment. Your decks" +
          (s.record ? " and recording" : "") +
          " keep going." +
          (micOn(s) ? " Your microphone turns off." : ""),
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
  const [quiet, setQuiet] = useState(false);
  const latest = useRef(s);
  const covered = useRef(blocked);
  const link = useRef<{
    model?: string;
    gone?: Gone;
    // The controller's own driver while it is the output.
    own?: string;
    // How often that driver stopped by itself with the controller connected.
    stops?: number;
    declined?: boolean;
  }>({});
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
      link.current.declined = undefined;
      pending.current = false;
      complain(
        "Sound now plays through " +
          driver +
          "." +
          (patch.phones == null
            ? " Headphones are off. Choose their channels in Audio."
            : ""),
      );
    } catch (e) {
      // Something started while the driver was being checked.
      if (refused(e)) setAsk({ model, driver, busy: true });
      else {
        complain(e);
        const { controller, audio } = latest.current;
        if (
          preference(model) === "always" &&
          controller === model &&
          !audio.running
        )
          setAsk({ model, driver, busy: false });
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
  async function connected(model: string) {
    working.current = true;
    settle(false);
    try {
      if (link.current.stops) {
        await new Promise((done) => setTimeout(done, UNPLUGGING));
        pending.current = false;
      }
      const drivers = await send<string[]>("asio_drivers");
      const now = latest.current;
      // Something opened while the drivers were being read. Offer it after.
      if (covered.current || document.querySelector("dialog[open]")) {
        pending.current = true;
        return;
      }
      const driver = controllerDriver(model, drivers);
      if (now.controller !== model || !driver) return;
      const move = audioMove({
        preference: preference(model),
        driver,
        current: now.audio.choice.asio?.device.driver,
        busy: !!interruption(now),
        declined: link.current.declined,
        dead: dead(now),
        unsafe: crashedOpening(driver) || (link.current.stops ?? 0) > 1,
      });
      setAsk(undefined);
      if (move === "switch") await open(model, driver, false);
      else if (move !== "none") {
        setQuiet(false);
        setAsk({ model, driver, busy: move === "ask" });
      }
    } catch (e) {
      complain(e);
    } finally {
      working.current = false;
      settle(true);
    }
  }
  useEffect(() => {
    latest.current = s;
    covered.current = blocked;
    const model = s.controller ?? undefined;
    const last = link.current;
    const current = s.audio.choice.asio?.device.driver;
    if (model !== last.model) {
      const gone = last.model
        ? { model: last.model, at: Date.now() }
        : last.gone;
      const same = !!model && sameConnection(last.gone, model, Date.now());
      link.current = {
        model,
        gone,
        declined: !model || same ? last.declined : undefined,
      };
      if (model) pending.current = true;
    } else if (model && last.own && !current && dead(s)) {
      // A short dropout can bring MIDI back before the driver gives up.
      last.stops = (last.stops ?? 0) + 1;
      last.declined = undefined;
      pending.current = true;
    }
    link.current.own =
      current && model && controllerDriver(model, [current])
        ? current
        : undefined;
    // Settled in Audio while the popup was open.
    if (ask && (current === ask.driver || preference(ask.model) === "never"))
      close();
    if (working.current || !ready) return;
    if (!model || !pending.current || !on("asio")) return settle(true);
    // Let the first output open or fail before comparing against it.
    const { running, continuing, error } = s.audio;
    if (!running && !continuing && !error) return settle(false);
    if (blocked || s.review || document.querySelector("dialog[open]"))
      return settle(true);
    pending.current = false;
    void connected(model);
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
  const name = "DDJ-" + ask.model;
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
          <p>
            Your {name} is connected, but sound has stopped. Open {ask.driver}?
            Playing decks keep running.
          </p>
        ) : (
          <p>
            Your {name} is connected. Sound is on{" "}
            {choice.asio?.device.driver || choice.main || "Windows audio"}.
            Switch to {ask.driver}?
          </p>
        )}
        {ask.model !== "FLX10" && !hasPairs(ask.driver) && (
          <p>Headphones start off. Choose their channels in Audio.</p>
        )}
        {crashedOpening(ask.driver) && (
          <p className="amber">
            Selecta closed while opening this driver last time.
          </p>
        )}
        <div className="updateActions">
          <label className="check">
            <input
              type="checkbox"
              checked={quiet}
              onChange={(e) => setQuiet(e.currentTarget.checked)}
            />
            Don’t ask again if I choose No
          </label>
          <button
            data-id="asio-offer-no"
            data-agent="audio.offer.no"
            onClick={() => {
              if (quiet) remember(ask.model, "never");
              close();
            }}
          >
            No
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
