import { useEffect, useLayoutEffect, useState } from "react";
import { Empty } from "./empty";
import { Icon } from "./icons";
import {
  combo,
  conflict,
  display,
  validShortcut,
  type Binding,
  type Keymap,
} from "./keyboard-bindings";
import { captureShortcut, mac, useKeymap } from "./shortcuts";
import { resetSettings, seen, setSettings } from "./settings-store";
import { complain } from "./api";
import "./shortcut-editor.css";

const groups = ["Voice", "Application", "Decks", "Mixer", "Library"] as const;
function message(b: Binding, map: Keymap, key: string) {
  const layered = b.id.startsWith("deck") && key.includes("+");
  if (!validShortcut(b.setting, key)) {
    if (layered) return "Choose a single key. The modifiers select decks.";
    return "That key is unavailable. Try another.";
  }
  const other = conflict(map, b.id, key);
  return other
    ? "Already assigned to " + other.label + ". Clear it there first."
    : "";
}

function activationModes(b: Binding) {
  const { styleSetting, id, label } = b;
  if (!styleSetting) return null;
  return (
    <div className="keyModes" role="group" aria-label={label + " activation"}>
      {(["hold", "toggle"] as const).map((mode) => (
        <button
          type="button"
          data-id={(id === "talk" ? "voice" : id) + "-style-" + mode}
          key={mode}
          aria-pressed={b.style === mode}
          onClick={() => setSettings({ [styleSetting]: mode })}
        >
          {mode === "hold" ? "Hold" : "Toggle"}
        </button>
      ))}
    </div>
  );
}
function keyStatus(b: Binding, issue: string, waiting: boolean) {
  if (!issue && !waiting) return null;
  return (
    <small
      className={issue ? "bad" : "muted"}
      role={issue ? "alert" : "status"}
    >
      {issue ||
        (b.style
          ? "Press a key or side mouse button. Escape cancels."
          : "Escape cancels.")}
    </small>
  );
}

function KeyRow({
  b,
  map,
  compact = false,
}: {
  b: Binding;
  map: Keymap;
  compact?: boolean;
}) {
  const [waiting, wait] = useState(false);
  const [error, warn] = useState("");
  const { id, key, label, setting, styleSetting } = b;
  const text = display(key, mac);
  const issue = error || message(b, map, key);
  const changed = key !== b.original || (styleSetting && b.style !== "hold");
  const title = compact ? "Talk key" : label;
  function assign(next: string, reset = false) {
    const problem = message(b, map, next);
    warn(problem);
    if (problem) return;
    wait(false);
    if (reset)
      void resetSettings([
        setting,
        ...(styleSetting ? [styleSetting] : []),
      ]).catch(complain);
    else setSettings({ [setting]: next });
  }
  useLayoutEffect(() => {
    if (!waiting) return;
    const stop = () => {
      warn("");
      wait(false);
    };
    const done = captureShortcut((e) => {
      if ("key" in e) {
        if (e.key === "Escape") return stop();
        if (["Control", "Alt", "Shift", "Meta"].includes(e.key)) return;
      }
      const next = combo(e);
      if (next) assign(next);
      else warn("That combination is unavailable. Try another.");
    });
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("blur", stop);
      done();
    };
  });
  return (
    <div
      className={"keyRow" + (compact ? " compactKey" : "")}
      data-command={id}
      onBlur={(e) => {
        if (waiting && !e.currentTarget.contains(e.relatedTarget)) {
          wait(false);
          warn("");
        }
      }}
      data-agent-secret
    >
      <span className="keyLabel">
        {title}
        {id === "audience" && <small>Live in the mix</small>}
      </span>
      {activationModes(b)}
      <button
        type="button"
        className={"bindKey" + (!key ? " empty" : "")}
        data-id={id === "talk" ? "voice-key" : "bind-" + id}
        aria-label={
          (waiting ? "Cancel assignment for " : "Change shortcut for ") +
          label +
          (text ? ", " + text : "")
        }
        aria-live="polite"
        aria-pressed={waiting}
        onClick={() => {
          warn("");
          wait(!waiting);
        }}
      >
        {waiting ? "Press a key…" : text || "Unassigned"}
      </button>
      <div className="bindingTools">
        <button
          type="button"
          className="bare"
          aria-label={"Clear " + label}
          data-hint="Clear shortcut"
          disabled={!key}
          onClick={() => assign("")}
        >
          <Icon name="close" size={14} />
        </button>
        <button
          type="button"
          className="bare"
          aria-label={"Reset " + label}
          data-hint={
            b.original
              ? "Reset to " + display(b.original, mac)
              : "Reset to unassigned"
          }
          disabled={!changed}
          onClick={() => assign(b.original, true)}
        >
          <Icon name="reset" size={14} />
        </button>
      </div>
      {keyStatus(b, issue, waiting)}
      {waiting && b.style && (
        <div
          className="mouseBindings"
          role="group"
          aria-label="Choose a mouse button"
        >
          {["Mouse1", "Mouse3", "Mouse4"].map((code) => (
            <button
              type="button"
              key={code}
              data-key={code}
              onClick={() => assign(code)}
            >
              {display(code, mac)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function TalkAssignment() {
  const map = useKeymap();
  return <KeyRow b={map.byId.talk} map={map} compact />;
}

export function ShortcutEditor() {
  const map = useKeymap();
  const [query, set] = useState("");
  useEffect(() => {
    seen("shortcuts");
  }, []);
  const needle = query.toLocaleLowerCase().trim();
  const rows = map.list.filter((b) => {
    if (!("__TAURI_INTERNALS__" in window) && b.id === "audience") return false;
    return [
      b.label,
      b.group,
      b.style,
      b.key,
      display(b.key, mac),
      !b.key ? "unassigned" : "",
      b.id === "talk"
        ? "talk microphone push to talk"
        : b.id === "audience"
          ? "microphone on air live mix"
          : "",
    ]
      .join(" ")
      .toLocaleLowerCase()
      .includes(needle);
  });
  return (
    <div className="shortcutEditor">
      <label className="keyFilter">
        <Icon name="search" size={15} />
        <input
          aria-label="Find a shortcut"
          type="search"
          placeholder="Find an action or key"
          value={query}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <div className="keyRows" key={query}>
        {groups.map((group) => {
          const items = rows.filter((b) => b.group === group);
          return (
            items.length > 0 && (
              <section key={group}>
                <h3>{group}</h3>
                {group === "Decks" && (
                  <p>
                    Shift selects decks 3–4. Add {mac ? "Cmd" : "Ctrl"}+Alt for
                    decks 5–8.
                  </p>
                )}
                {items.map((b) => (
                  <KeyRow key={b.id} b={b} map={map} />
                ))}
              </section>
            )
          );
        })}
        {!rows.length && <Empty icon="search" name="No matches" />}
      </div>
    </div>
  );
}
