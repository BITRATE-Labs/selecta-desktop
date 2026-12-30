import { bindingName } from "./midi-targets";
import { ControllerUpgrade } from "./controller-upgrade";
import { midiDecks, midiModelLabel } from "./midi-models";
import { useState, useEffect, useRef } from "react";
import {
  type Midi,
  type MidiRow,
  type Snapshot,
  type Side,
  sides,
  send,
  complain,
  letter,
} from "./api";
import { Pop } from "./widgets";
import { browserMusic } from "./browser-music";
import { ControllerProfile } from "./controller";
import { ControllerDecks } from "./controller-decks";
import { on } from "./flags";
import { LiveStrip, type TitleOf } from "./live-strip";
import { JumpTest } from "./jump-check";
import { Icon } from "./icons";

type Close = { close: () => void };
function reading(r: MidiRow) {
  if (r.value == null)
    return r.bytes[0] >= 176
      ? "CC"
      : r.bytes[2] === 0 || r.bytes[0] < 144
        ? "Release"
        : "Note";
  if (r.fine) return Math.round(r.value * 16383) + " / 16383";
  if (r.bytes[0] >= 176) return String(r.bytes[2]);
  if (r.bank) {
    const bank = [
      "Hot Cue",
      "Pad FX 1",
      "Beat Jump",
      "Sampler",
      "Keyboard",
      "Pad FX 2",
      "Loop",
      "Key",
    ][r.bank[0]];
    return bank + " · " + (r.bank[1] + 1) + (r.down ? " ↓" : " ↑");
  }
  return r.down ? "Press" : "Release";
}

type Checking = NonNullable<Midi["check"]>;
type CheckAction = (name: string, side?: Side) => void;

function lightStatus(c: Checking) {
  if (c.meters.state === "running") return "Sweeping";
  if (c.key_step)
    return `Jog key ${c.key_step} of 5 · Deck ${letter(c.lamp ?? 0)}`;
  if (c.meters.state === "sent") return "Sweep sent";
  if (c.meters.state === "interrupted")
    return "Sweep interrupted. Check the USB inputs and light output.";
  return "";
}

function DeckLights({ m, action }: { m: Midi; action: CheckAction }) {
  const c = m.check!;
  const matched = m.profile.model === c.model;
  const running = c.meters.state === "running";
  const available =
    matched &&
    (m.profile.lights ||
      (m.settings.feedback && m.profile.device?.includes("simulated")));

  return (
    <>
      <h3>Deck lights</h3>
      {available ? (
        <>
          <div className="checkPattern">
            {sides.slice(0, midiDecks(c.model)).map((i) => (
              <button
                key={i}
                disabled={running}
                aria-pressed={c.lamp === i}
                data-id={"lamp-" + i}
                onClick={() => action("light", i)}
              >
                Deck {letter(i)}
              </button>
            ))}
            {c.model === "FLX10" && m.profile.lights && (
              <button
                data-id="test-meters"
                disabled={running}
                onClick={() => action("sweep")}
              >
                Sweep meters
              </button>
            )}
            {c.model === "FLX10" && (
              <button
                data-id="test-key"
                disabled={running}
                onClick={() => action("key")}
              >
                {c.key_step ? "Next key step" : "Jog key"}
              </button>
            )}
            <button data-id="lamp-clear" onClick={() => action("light")}>
              {running ? "Stop sweep" : "Clear"}
            </button>
          </div>
          <p role="status">{lightStatus(c)}</p>
        </>
      ) : (
        <p>Turn on controller lights</p>
      )}
    </>
  );
}

function MidiMessages({ c }: { c: Checking }) {
  return (
    <>
      <div className="lastControl">
        <strong data-id="checked-target">
          {c.last?.target ? bindingName(c.last.target) : "Waiting for input"}
        </strong>
        <span>{c.last ? reading(c.last) : ""}</span>
      </div>
      <div className="inputStream">
        {c.tail.map((r, i) => (
          <div key={c.count - i}>
            <code>
              {r.bytes
                .map((v) => v.toString(16).toUpperCase().padStart(2, "0"))
                .join(" ")}
            </code>
            <span>{r.target ? bindingName(r.target) : "Raw message"}</span>
            <span>{reading(r)}</span>
          </div>
        ))}
      </div>
    </>
  );
}

function ControlCheck({
  m,
  action,
  save,
  saved,
}: {
  m: Midi;
  action: CheckAction;
  save: () => void;
  saved: string;
}) {
  const [taps, testPads] = useState(false);
  const c = m.check!;
  const matched = m.profile.model === c.model;
  return (
    <section className="controlCheck" data-id="checking">
      <header>
        <Icon name="midi" size={21} />
        <strong>{midiModelLabel(c.model)}</strong>
        <span>Test mode</span>
        <div role="group" aria-label="Control test" className="checkPattern">
          <button
            data-id="test-bytes"
            aria-pressed={!taps}
            onClick={() => testPads(false)}
          >
            Messages
          </button>
          <button
            data-id="test-taps"
            aria-pressed={taps}
            onClick={() => testPads(true)}
          >
            Beat Jump
          </button>
        </div>
      </header>
      {!(m.profile.device && matched) ? (
        <p>Controller disconnected</p>
      ) : (
        taps && <p>Select Beat Jump, then tap each pad</p>
      )}
      {taps ? (
        <JumpTest card={c.jump} reset={() => action("reset_jumps")} />
      ) : (
        <MidiMessages c={c} />
      )}
      <small>
        {c.count} messages · {c.unique} addresses
        {c.dropped ? " · last 4,096 kept" : ""}
      </small>
      <DeckLights m={m} action={action} />
      {saved && (
        <p className="logFile" data-id="check-file">
          Saved to {saved}
        </p>
      )}
      <div className="checkPattern">
        <button data-id="check-save" disabled={!c.count} onClick={save}>
          Save local log
        </button>
        <button
          className="primary"
          data-id="check-stop"
          onClick={() => action("stop")}
        >
          Finish check
        </button>
      </div>
    </section>
  );
}

function Bindings({ m }: { m?: Midi }) {
  if (!m) return null;
  const entries = Object.entries(m.mapping.controls);
  if (!entries.length) return null;
  return (
    <>
      <h3 className="bindingsHead">Your bindings</h3>
      {entries.map(([key, k]) => (
        <div key={key} className="binding">
          <b>{bindingName(key)}</b>
          <span>
            {m.ports.find((p) => p.id === k.port)?.label || "Disconnected"} · Ch{" "}
            {(k.status & 15) + 1} ·{" "}
            {k.status >= 224
              ? "Pitch bend"
              : (k.status >= 176 ? "CC " : "Note ") + k.number}
          </span>
        </div>
      ))}
    </>
  );
}

function CheckControls({
  m,
  disabled,
  start,
}: {
  m: Midi;
  disabled: boolean;
  start: () => void;
}) {
  return (
    <>
      {m.ports.length && m.profile.last ? (
        <div className="midiRecent" data-id="recent-midi">
          <span>Last control</span>
          <strong>{bindingName(m.profile.last)}</strong>
        </div>
      ) : null}
      {m.profile.device && (
        <div className="checkPattern">
          <button data-id="check-start" disabled={disabled} onClick={start}>
            Check controls
          </button>
        </div>
      )}
    </>
  );
}

export function Learn(
  props: {
    s: Snapshot;
    title: TitleOf;
    choose: (target?: string) => void;
  } & Close,
) {
  const BrowserMidi = browserMusic.selectaMidi;
  return BrowserMidi ? (
    <BrowserMidi close={props.close} />
  ) : (
    <DesktopLearn {...props} />
  );
}
function DesktopLearn({
  close,
  s,
  title,
  choose,
}: { s: Snapshot; title: TitleOf; choose: (target?: string) => void } & Close) {
  const [review, showReview] = useState(false);
  const [m, set] = useState<Midi>(),
    [saved, savedTo] = useState(""),
    [error, warn] = useState("");
  const requested = useRef(0),
    displayed = useRef(0);
  const preferences = useRef(Promise.resolve());
  function refresh() {
    const request = ++requested.current;
    return send<Midi>("midi")
      .then((value) => {
        if (request < displayed.current) return;
        displayed.current = request;
        set(value);
      })
      .catch(complain);
  }
  const armed = s.learning?.[0];
  const measuring = !!m?.profile.turn || !!m?.check;
  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, measuring ? 130 : 350);
    return () => window.clearInterval(timer);
  }, [armed, measuring]);
  async function run(cmd: string, args: Record<string, unknown> = {}) {
    try {
      warn("");
      await send(cmd, args);
    } catch (e) {
      warn(String(e));
    } finally {
      refresh();
    }
  }
  async function saveLog() {
    try {
      warn("");
      savedTo(await send<string>("midi_check", { action: "save" }));
    } catch (e) {
      warn(String(e));
    }
  }
  function checkAction(action: string, side?: Side) {
    if (action === "start") savedTo("");
    void run("midi_check", { action, side });
  }
  function cancel() {
    void send("midi_check", { action: "stop" }).catch(complain);
    void send("calibrate", { action: "cancel" }).catch(complain);
    close();
  }
  function deckControls() {
    return (
      <>
        {m?.mapping.routing && (
          <ControllerDecks
            key={JSON.stringify(m.device)}
            model={m.device?.model}
            routing={m.mapping.routing}
            disabled={measuring || !!armed}
            learn={choose}
            change={async (request) => {
              await send("midi_decks", { ...request, device: m.device });
              await refresh();
            }}
          />
        )}
        {m && on("flx") && (
          <ControllerProfile
            onPorts={refresh}
            m={m}
            save={(settings) => {
              preferences.current = preferences.current.then(() =>
                run("midi_options", { settings }),
              );
            }}
            calibrate={(action) => run("calibrate", { action })}
          />
        )}

        {m && (
          <CheckControls
            m={m}
            disabled={measuring || !!armed}
            start={() => checkAction("start")}
          />
        )}
      </>
    );
  }

  if (m?.check)
    return (
      <Pop title="Check controls" close={cancel}>
        <LiveStrip s={s} title={title}>
          Your controller can’t move the mix.
        </LiveStrip>
        <ControlCheck m={m} action={checkAction} save={saveLog} saved={saved} />
        {error && <p className="bad">{error}</p>}
      </Pop>
    );
  return (
    <Pop title="Controllers" close={cancel}>
      {s.controller_review &&
        (review ? (
          <ControllerUpgrade
            key={s.controller_review}
            ticket={s.controller_review}
            s={s}
            close={() => showReview(false)}
          />
        ) : (
          <button data-id="review-bindings" onClick={() => showReview(true)}>
            Review new controller bindings
          </button>
        ))}
      {m?.profile.turn && (
        <LiveStrip s={s} title={title}>
          Your controller can’t move the mix.
        </LiveStrip>
      )}
      <div className="controllerLearn">
        <button
          className="primary"
          disabled={measuring}
          onClick={() => choose()}
          data-id="learn-on-decks"
        >
          <Icon name="midi" size={17} /> MIDI Learn
        </button>
      </div>
      {deckControls()}
      <h3>Other controllers</h3>
      <div className="row">
        <button onClick={() => run("devices", { enable: true })}>
          Connect / rescan MIDI
        </button>
        <button onClick={() => run("devices", { enable: false })}>
          Disconnect
        </button>
      </div>
      {error && <p className="bad">{error}</p>}
      <Bindings m={m} />
    </Pop>
  );
}
