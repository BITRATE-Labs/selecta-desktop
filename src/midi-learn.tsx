import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { send, complain, type Snapshot } from "./api";
import { DialogClose, useDismissal } from "./modal";
import { WindowTools } from "./window-tools";
import { Icon } from "./icons";
import {
  Address,
  Bindings,
  type MapStatus,
  custom,
  currentInput,
  followingDecks,
  sideTarget,
  zoneName,
} from "./midi-bindings";
import {
  bindingName,
  modeOf,
  padScope,
  padTarget,
  learnBanks,
} from "./midi-targets";
import { padNames } from "./pad-banks";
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
  const key = m?.candidate?.target ?? m?.target ?? "";
  const current = key && status ? custom(status, key) : undefined;
  const original = key && status ? currentInput(status, key) : undefined;
  const proposed = m?.candidate;
  const parts = bindingName(key).split(" · ");
  const label = !key
    ? ""
    : padTarget(key)
      ? parts[1]
      : parts.slice(1).join(" · ");
  return { m, key, current, original, proposed, label };
}

function PadMode({
  target,
  disabled,
  select,
}: {
  target: string;
  disabled: boolean;
  select: (key: string) => void;
}) {
  const { base, mode, page } = padScope(target);
  return (
    <div className="learnBank">
      <label htmlFor="learn-mode">Pad mode</label>
      <select
        id="learn-mode"
        data-id="learn-mode"
        disabled={disabled}
        value={mode}
        onChange={(e) =>
          select(
            e.target.value ? base + "@" + e.target.value + ":" + page : base,
          )
        }
      >
        <option value="">Automatic</option>
        {learnBanks.map((name, n) => (
          <option key={name} value={n}>
            {padNames[name]}
          </option>
        ))}
      </select>
      {mode && (
        <div className="segment" role="group" aria-label="Pad page">
          {["0", "1"].map((n) => (
            <button
              key={n}
              data-id={"learn-page-" + n}
              aria-pressed={page === n}
              disabled={disabled}
              onClick={() => select(base + "@" + mode + ":" + n)}
            >
              Page {Number(n) + 1}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Status is a small heartbeat. Port changes invalidate the cached device
// profile as well as the list of input names.
async function nextBinding(previous?: MapStatus) {
  const change = await send<Reply>("binding", { action: "status" });
  if (!change.session) return null;
  if (
    !previous ||
    change.session.ticket !== previous.session?.ticket ||
    JSON.stringify(previous.ports) !== JSON.stringify(change.ports)
  )
    return ask("inspect");
  if (JSON.stringify(previous.session) !== JSON.stringify(change.session))
    return { ...previous, session: change.session };
}

function deckRoute(
  status: MapStatus | undefined,
  key: string,
  clicked: string,
) {
  const zoneOf = key.split(".")[0];
  const group = status ? followingDecks(status, key) : [];
  const linked = status && sideTarget(status, key);
  const currentDeck = (status?.selected?.[zoneOf === "left" ? 0 : 1] ?? -1) + 1;
  const clickedDeck = clicked
    ? "abcdefgh".indexOf(clicked.split(".")[0]) + 1
    : 0;
  const deck = group.includes(clickedDeck)
    ? clickedDeck
    : group.includes(currentDeck)
      ? currentDeck
      : group[0];
  const fixed = deck
    ? "abcdefgh"[deck - 1] + key.slice(zoneOf.length)
    : undefined;
  const restoreSide = status && linked && custom(status, linked);

  return { zoneOf, group, linked, fixed, restoreSide };
}

type Info = ReturnType<typeof bindingInfo>;
type Route = ReturnType<typeof deckRoute>;
type Choose = (target: string, physical?: string) => void;
type Select = (target: string, listen?: boolean, port?: string) => void;

function Target({
  info,
  route,
  clicked,
  feedback,
  disabled,
  choose,
  clear,
}: {
  info: Info;
  route: Route;
  clicked: string;
  feedback: string;
  disabled: boolean;
  choose: Choose;
  clear: () => void;
}) {
  const { current, key, label } = info;
  const { zoneOf, fixed, linked, group } = route;
  return (
    <>
      <div className="mapFocus">
        <small className={"bindDeck " + zoneOf}>{zoneName(zoneOf)}</small>
        <h3 data-id="mapping-label" data-hint-clip>
          {label}
        </h3>
        {fixed && (
          <button
            className="bare mapUnlink"
            data-id="map-unlink"
            data-hint={
              "Bind only " + zoneName(fixed[0]) + " to a separate input"
            }
            disabled={disabled}
            onClick={() => choose(fixed, fixed)}
          >
            Unlink {zoneName(fixed[0]).toLowerCase()}
          </button>
        )}
        {linked && !current && (
          <button
            className="bare"
            data-id="map-link"
            disabled={disabled}
            onClick={() => choose(linked, key)}
          >
            <Icon name="link" size={15} /> Link to {linked.split(".")[0]}
          </button>
        )}
        {feedback && (
          <span className="savedLabel" role="status">
            <Icon name="check" size={15} />
            {feedback}
          </span>
        )}
        <button
          className="bare"
          data-id="learn-clear"
          aria-label="Clear selection"
          onClick={clear}
        >
          <Icon name="close" size={16} />
        </button>
      </div>
      {(group.length > 0 || padTarget(key)) && (
        <div className="mapRouting">
          {group.length > 0 && (
            <div className="mapLinked" data-id="linked-decks">
              <Icon name="link" size={14} />
              <span>
                {group.length === 1 ? "Deck " : "Decks "}
                {group.join(" / ")}
              </span>
              {!padTarget(key) && <span>Follows Deck Select</span>}
            </div>
          )}
          {padTarget(key) && (
            <PadMode
              target={key}
              disabled={disabled}
              select={(k) => choose(k, clicked)}
            />
          )}
        </div>
      )}
    </>
  );
}

function Listening({ status, info }: { status: MapStatus; info: Info }) {
  const { key, m } = info;
  const axis = modeOf(key) === "axis";

  return (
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
        {status.ports.find((p) => p.id === m?.source)?.label ||
          "Any connected input"}
      </span>
    </div>
  );
}
function CompareInputs({
  info,
  status,
  select,
}: {
  info: Info;
  status: MapStatus;
  select: Select;
}) {
  const { m, key, current, original, proposed } = info;
  const awaiting = !!m?.listening && !proposed;
  return (
    <div className="mapCompare">
      <Address
        status={status}
        input={current ?? original}
        label={
          current ? "Your binding" : original ? "Built-in" : "Current input"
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
        <Listening status={status} info={info} />
      ) : (
        <div className="inputBlock">
          <small>{current ? "Edit binding" : "Learn input"}</small>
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
  );
}

function PendingAssignment({
  info,
  busy,
  save,
  select,
}: {
  info: Info;
  busy: boolean;
  save: () => void;
  select: Select;
}) {
  const { m, key, proposed, current, original } = info;
  const conflict = proposed?.conflict;
  return (
    <>
      <button
        className="bare"
        data-id="retry-binding"
        onClick={() => select(m?.target || key)}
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
  );
}
export function LearnDecks({ s, title, close, settings, initial }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const requests = useRef(0);
  const [status, update] = useState<MapStatus>();
  const currentStatus = useRef(status);
  currentStatus.current = status;
  const [clicked, rememberDeck] = useState("");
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
        const previous = currentStatus.current;
        const next = await nextBinding(previous);
        if (next === undefined || disposed || seq !== requests.current) return;
        if (!next?.session) {
          // The desk gave the controller back by itself.
          active.current = false;
          finished.current();
        } else {
          if (previous && previous.session?.ticket !== next.session.ticket) {
            const target = next.session.target;
            rememberDeck("");
            point("");
            confirm(false);
            flip(!!custom(next, target)?.reverse);
            say("");
            fail("");
          }
          update(next);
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

  const info = useMemo(() => bindingInfo(status), [status]);
  const { m, key, current, original, proposed } = info;
  const axis = modeOf(key) === "axis";
  const conflict = proposed?.conflict;
  const awaiting = !!m?.listening && !proposed;

  const route = useMemo(
    () => deckRoute(status, key, clicked),
    [status, key, clicked],
  );
  const { linked, restoreSide } = route;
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
  function choose(target: string, physical = "") {
    rememberDeck(physical);
    select(target, !status || !custom(status, target));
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
                rememberDeck("");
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
            <strong className="mapHint" data-hint-clip>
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
          <Outlines status={status} select={choose} point={point} />
          <div className="mapBottom">
            <LiveStrip s={s} title={title}>
              Your controller can’t move the mix.
            </LiveStrip>
            <section className="mapInspector" aria-label="Assignment">
              {key ? (
                <>
                  <Target
                    info={info}
                    route={route}
                    clicked={clicked}
                    feedback={awaiting ? "" : feedback}
                    disabled={busy || pending}
                    choose={choose}
                    clear={() => select("")}
                  />
                  <CompareInputs info={info} status={status} select={select} />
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
                      {restoreSide && linked
                        ? "Remove this binding and follow the " +
                          linked.split(".")[0] +
                          " side?"
                        : "Remove your binding?"}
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
                            {restoreSide ? "Relink" : "Remove"}
                          </button>
                        )}
                        <span className="grow" />
                        {padTarget(key) &&
                          key.includes("@") &&
                          !proposed &&
                          !awaiting && (
                            <button
                              data-id="next-pad-mode"
                              className="bare"
                              disabled={busy}
                              onClick={() => select(padScope(key).base)}
                            >
                              Learn another mode
                            </button>
                          )}
                        {proposed && (
                          <PendingAssignment
                            info={info}
                            busy={busy}
                            save={save}
                            select={select}
                          />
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
            <Bindings status={status} select={choose} />
          </div>
        </>
      )}
    </dialog>
  );
}
