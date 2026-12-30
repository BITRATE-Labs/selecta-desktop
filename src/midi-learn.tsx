import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { send, complain, type Snapshot } from "./api";
import { DialogClose, useDismissal } from "./modal";
import { WindowTools } from "./window-tools";
import { Icon } from "./icons";
import {
  Address,
  Bindings,
  type MapStatus,
  custom,
  native,
  zones,
  zoneName,
} from "./midi-bindings";
import { bindingName, modeOf } from "./midi-targets";
import { Outlines } from "./midi-outlines";
import { LiveStrip, type TitleOf } from "./live-strip";

type Props = {
  initial?: string;
  s: Snapshot;
  title: TitleOf;
  close: () => void;
  settings: () => void;
};
type Reply = Pick<MapStatus, "ports" | "session">;
const ask = (action: string, args: Record<string, unknown> = {}) =>
  send<MapStatus>("binding", { action, ...args });
function bindingInfo(status?: MapStatus) {
  const m = status?.session;
  const key = m?.target ?? "";
  const current = key && status ? custom(status, key) : undefined;
  const original = key && status ? native(status, key) : undefined;
  const proposed = m?.candidate;
  const label = key ? bindingName(key).split(" · ").slice(1).join(" · ") : "";
  return { m, key, current, original, proposed, label };
}

export function LearnDecks({ s, title, close, settings, initial }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const requests = useRef(0);
  const [status, update] = useState<MapStatus>();
  const currentStatus = useRef(status);
  currentStatus.current = status;
  const [zone, focus] = useState("");
  const [hover, point] = useState("");
  const [busy, working] = useState(true);
  const [error, fail] = useState("");
  const [feedback, say] = useState("");
  const [remove, confirm] = useState(false);
  const [reverse, flip] = useState(false);
  const active = useRef(false);
  useLayoutEffect(() => {
    const d = dialog.current!;
    let disposed = false;
    void ask("open")
      .then(async (result) => {
        if (disposed) {
          void ask("close").catch(complain);
          return;
        }
        active.current = true;
        const selected =
          initial && result.session
            ? await ask("select", {
                ticket: result.session.ticket,
                target: initial,
                listen: !custom(result, initial),
              })
            : result;
        if (!disposed) update(selected);
      })
      .catch((e) => {
        if (!disposed) fail(String(e));
      })
      .finally(() => {
        if (disposed) return;
        d.showModal();
        working(false);
      });
    return () => {
      disposed = true;
      d.close();
      if (active.current) void ask("close").catch(complain);
    };
  }, [initial]);
  const finished = useRef(close);
  finished.current = close;
  useEffect(() => {
    let reading = false,
      disposed = false;
    const id = window.setInterval(async () => {
      if (busy || !active.current || reading) return;
      const seq = requests.current;
      reading = true;
      try {
        const next = await send<Reply>("binding", { action: "status" });
        if (disposed || seq !== requests.current) return;
        if (!next.session) {
          // The desk gave the controller back by itself.
          active.current = false;
          finished.current();
        } else {
          const previous = currentStatus.current;
          if (previous && previous.session?.ticket !== next.session.ticket) {
            const target = next.session.target;
            focus("");
            point("");
            confirm(false);
            flip(!!custom(previous, target)?.reverse);
            say("");
            fail("");
          }
          update((old) => old && { ...old, ...next });
        }
      } catch (e) {
        if (!disposed) fail(String(e));
      } finally {
        reading = false;
      }
    }, 100);
    return () => {
      disposed = true;
      clearInterval(id);
    };
  }, [busy]);
  const { m, key, current, original, proposed, label } = bindingInfo(status);
  const axis = modeOf(key) === "axis";
  const conflict = proposed?.conflict;
  const awaiting = !!m?.listening && !proposed;
  const zoneOf = key.split(".")[0];
  const hand = status?.selected?.findIndex((i) => "abcdefgh"[i] === zoneOf);
  const side = hand === 0 ? "left" : hand === 1 ? "right" : undefined;
  const slot =
    zoneOf === "left"
      ? status?.selected?.[0]
      : zoneOf === "right"
        ? status?.selected?.[1]
        : undefined;
  const alternative = side ?? (slot != null ? "abcdefgh"[slot] : undefined);
  async function end(next: () => void) {
    if (busy) return;
    requests.current++;
    working(true);
    try {
      if (active.current) await ask("close");
      active.current = false;
      next();
    } catch (e) {
      fail(String(e));
      working(false);
    }
  }
  async function act(
    action: string,
    args: Record<string, unknown> = {},
    message = "",
  ) {
    if (busy || !m) return;
    working(true);
    requests.current++;
    fail("");
    say("");
    try {
      if (action === "rescan") await send("devices", { enable: true });
      const state = await ask(action === "rescan" ? "inspect" : action, {
        ticket: m.ticket,
        ...args,
      });
      update(state);
      flip(!!custom(state, state.session?.target ?? "")?.reverse);
      confirm(false);
      say(message);
    } catch (e) {
      fail(String(e));
    } finally {
      working(false);
    }
  }
  function select(target: string, listen = true, port = m?.source || "") {
    if (port && !status?.ports.some((p) => p.id === port)) port = "";
    void act("select", { target, port, listen: listen && !!target });
  }
  function changeZone(value: string) {
    if (busy) return;
    focus(value);
    if (value && key && !key.startsWith(value + ".")) select("");
  }
  const save = () =>
    act("assign", { reverse, replace: !!conflict }, "Binding saved");
  const pending = !!(proposed || remove);
  const dismissal = busy ? "locked" : "explicit";
  const dismiss = () => {
    if (remove) confirm(false);
    else if (m?.listening) select("", false);
    else void end(close);
  };
  useDismissal(dialog, dismiss, dismissal);
  return (
    <dialog ref={dialog} className="mapDesk" aria-label="MIDI Learn">
      <div className="mapHead">
        <div className="mapTitle">
          <h2>
            <Icon name="midi" size={22} />
            MIDI Learn
          </h2>
          {status && (
            <div className="chooseDevice">
              <label htmlFor="learnSource">Listen to</label>
              <select
                id="learnSource"
                data-id="learn-source"
                aria-label="Listen to"
                value={m?.source ?? ""}
                disabled={busy || !status.ports.length}
                onChange={(e) => select(key, true, e.target.value)}
              >
                <option value="">
                  {status.ports.length
                    ? "Any connected input"
                    : "No MIDI input"}
                </option>
                {status.ports.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
              <button
                className="bare"
                aria-label="Connect or rescan MIDI"
                data-id="learn-rescan"
                disabled={busy}
                onClick={() => act("rescan")}
              >
                <Icon name="reset" size={16} />
              </button>
            </div>
          )}
          <span className="grow" />
          {(["left", "right"] as const).map((hand) => (
            <button
              key={hand}
              className="bare mapSwitch"
              data-id={"map-next-" + hand}
              disabled={busy || pending || !status}
              aria-pressed={key === "mix.next" + hand}
              aria-label={"Learn next deck on " + hand}
              onClick={() => {
                focus(hand);
                select("mix.next" + hand);
              }}
            >
              <Icon name="midi" size={15} />
              Next {hand === "left" ? "L" : "R"}
            </button>
          ))}
          <button
            className="bare"
            aria-label="Controller settings"
            data-id="learn-settings"
            disabled={busy}
            onClick={() => end(settings)}
          >
            <Icon name="settings" size={16} />
            <span>Controllers</span>
          </button>
          <button
            className={pending ? "finishLearn" : "primary finishLearn"}
            disabled={busy}
            data-id="learn-done"
            onClick={() => end(close)}
          >
            {pending ? "Discard & close" : "Done"}
          </button>
          <DialogClose close={dismiss} policy={dismissal} />
          <WindowTools />
        </div>
        {status && (
          <div className="mapOptions">
            <div className="mapZones" role="group" aria-label="Show controls">
              {zones.map((z) => (
                <button
                  key={z}
                  className="bare"
                  data-id={"scope-" + (z || "all")}
                  aria-pressed={zone === z}
                  onClick={() => changeZone(z)}
                >
                  {zoneName(z)}
                </button>
              ))}
            </div>
            <strong>
              {hover || (key ? bindingName(key) : "Select an outlined control")}
            </strong>
            <div className="mapKey">
              <i /> Available <i className="custom" /> Custom
            </div>
          </div>
        )}
      </div>
      {!status ? (
        <div className="mapBlocked">
          <Icon name="midi" size={38} />
          <h2>MIDI Learn couldn’t open</h2>
          <p>{error}</p>
          <button className="primary" onClick={() => end(close)}>
            Back to decks
          </button>
        </div>
      ) : (
        <>
          <Outlines status={status} zone={zone} select={select} point={point} />
          <div className="mapBottom">
            <LiveStrip s={s} title={title}>
              Your controller can’t move the mix.
            </LiveStrip>
            <section className="mapInspector" aria-label="Assignment">
              {key ? (
                <>
                  <div className="mapFocus">
                    <small className={"bindDeck " + zoneOf}>
                      {zoneName(zoneOf)}
                    </small>
                    <h3 data-id="mapping-label" data-hint-clip>
                      {label}
                    </h3>
                    {alternative &&
                      modeOf(alternative + key.slice(zoneOf.length)) && (
                        <button
                          className="bare"
                          data-id="map-scope-change"
                          disabled={busy || pending}
                          onClick={() => {
                            focus(alternative);
                            select(alternative + key.slice(zoneOf.length));
                          }}
                        >
                          {side
                            ? "Follow " + side + " side"
                            : zoneName(alternative) + " only"}
                        </button>
                      )}
                    {!awaiting && feedback && (
                      <span className="savedLabel" role="status">
                        <Icon name="check" size={15} />
                        {feedback}
                      </span>
                    )}
                    <button
                      className="bare"
                      data-id="learn-clear"
                      aria-label="Clear selection"
                      onClick={() => select("")}
                    >
                      <Icon name="close" size={16} />
                    </button>
                  </div>
                  <div className="mapCompare">
                    <Address
                      status={status}
                      input={current ?? original}
                      label={
                        current
                          ? "Your binding"
                          : original
                            ? "Built-in"
                            : "Current input"
                      }
                    />
                    <Icon name="arrow" size={17} />
                    {proposed ? (
                      <Address
                        status={status}
                        label="New input"
                        input={proposed.key}
                        fine={proposed.fine}
                      />
                    ) : awaiting ? (
                      <div className="inputBlock waiting">
                        <small>
                          <i />
                          Listening
                        </small>
                        <strong>
                          {!status.ports.length
                            ? "Connect a controller"
                            : axis
                              ? "Move a knob or fader"
                              : "Press a button or pad"}
                        </strong>
                        <span>
                          {status.ports.find((p) => p.id === m?.source)
                            ?.label || "Any connected input"}
                        </span>
                      </div>
                    ) : (
                      <div className="inputBlock">
                        <small>
                          {current ? "Edit binding" : "Learn input"}
                        </small>
                        <button
                          className="bare"
                          data-id="change-input"
                          onClick={() => select(key)}
                        >
                          {current ? "Change input" : "Choose input"}
                          <Icon name="arrow" size={13} />
                        </button>
                      </div>
                    )}
                    {proposed && (
                      <div className="mapLevel">
                        <i style={{ width: 100 * proposed.value + "%" }} />
                      </div>
                    )}
                  </div>
                  {conflict && (
                    <p
                      role="alert"
                      className="moveWarning"
                      data-id="binding-conflict"
                    >
                      <Icon name="warning" size={16} />
                      <span>
                        Already controls <b>{bindingName(conflict)}</b>
                      </span>
                    </p>
                  )}
                  {remove && (
                    <p className="moveWarning" role="alert">
                      Remove your binding?
                    </p>
                  )}
                  {m?.notice && <p role="status">{m.notice}</p>}
                  <div className="mapActions">
                    {axis && (current || proposed) && !remove && (
                      <label>
                        <input
                          type="checkbox"
                          data-id="reverse-binding"
                          disabled={busy}
                          checked={reverse}
                          onChange={(e) => flip(e.target.checked)}
                        />
                        Reverse direction
                      </label>
                    )}
                    {remove ? (
                      <>
                        <button className="bare" onClick={() => confirm(false)}>
                          Cancel
                        </button>
                        <button
                          className="danger"
                          data-id="confirm-remove"
                          onClick={() => act("remove", {}, "Binding removed")}
                          disabled={busy}
                        >
                          Remove binding
                        </button>
                      </>
                    ) : (
                      <>
                        {current && !proposed && (
                          <button
                            className="bare removeBinding"
                            data-id="remove-binding"
                            onClick={() => {
                              confirm(true);
                              if (m?.listening)
                                void act("select", {
                                  target: key,
                                  listen: false,
                                  port: m.source,
                                }).then(() => confirm(true));
                            }}
                          >
                            Remove
                          </button>
                        )}
                        <span className="grow" />
                        {proposed && (
                          <>
                            <button
                              className="bare"
                              data-id="retry-binding"
                              onClick={() => select(key)}
                            >
                              Try again
                            </button>
                            <button
                              data-id="assign-binding"
                              className={conflict ? "moveBinding" : "primary"}
                              onClick={save}
                              disabled={busy}
                            >
                              {conflict
                                ? "Move binding"
                                : current || original
                                  ? "Replace binding"
                                  : "Assign"}
                            </button>
                          </>
                        )}
                        {!proposed &&
                          current &&
                          axis &&
                          reverse !== !!current.reverse && (
                            <button
                              className="primary"
                              data-id="save-direction"
                              disabled={busy}
                              onClick={() =>
                                act("edit", { reverse }, "Direction saved")
                              }
                            >
                              Save direction
                            </button>
                          )}
                        {awaiting && (
                          <button
                            className="bare"
                            data-id="listen-stop"
                            onClick={() => select(key, false)}
                          >
                            Stop listening
                          </button>
                        )}
                      </>
                    )}
                  </div>
                  {original &&
                    (current || proposed) &&
                    !conflict &&
                    !remove && <p className="mapTip">Built-in control off</p>}
                </>
              ) : (
                <div className="mapWelcome">
                  <div className="welcomeIcon">
                    <Icon name="midi" size={28} />
                  </div>
                  <div>
                    <h3>
                      {status.ports.length
                        ? "Choose a control"
                        : "Connect a MIDI controller"}
                    </h3>
                    {!status.ports.length && (
                      <button onClick={() => act("rescan")}>
                        Connect / rescan MIDI
                      </button>
                    )}
                  </div>
                </div>
              )}
              {error && (
                <p className="bad" role="alert">
                  {error}
                </p>
              )}
            </section>
            <Bindings
              zone={zone}
              status={status}
              select={(t) => select(t, !custom(status, t))}
            />
          </div>
        </>
      )}
    </dialog>
  );
}
