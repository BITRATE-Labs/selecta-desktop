import { useState, type ReactNode } from "react";
import { complain } from "./api";
import { on, type Flag } from "./flags";
import { hasAssistant } from "./assistant/session";
import {
  settings,
  rules,
  type Section,
  type Setting,
} from "./settings-registry";
import { canReset, resetSettings, useSavedKeys } from "./settings-store";
import { Reset, reset } from "./reset-setting";
import labels from "./settings-labels.json";

export const desktop = "__TAURI_INTERNALS__" in window;
const byKey = new Map(settings.map((x) => [x.key, x]));
export const label = (key: string) => byKey.get(key)?.label ?? key;
export const shown = (x: Setting) =>
  (desktop || !x.desktop) &&
  (!x.flag || on(x.flag as Flag)) &&
  (!x.invited || hasAssistant());
export const has = (key: string) => shown(byKey.get(key)!);

/** One setting on the page. `id` lists its keys; the first names it for
 * agents and every one is a search target. */
export function Row({ id, children }: { id: string; children: ReactNode }) {
  const keys = id.split(" ");
  return (
    <div className="settingRow" data-id={keys[0]} data-keys={id}>
      {children}
      {keys.length === 1 ? (
        <Reset name={id} />
      ) : (
        <div className="settingResets">
          {keys.map((k) => (
            <Reset key={k} name={k} describe />
          ))}
        </div>
      )}
    </div>
  );
}

export function ResetPage({ section }: { section: Section }) {
  const keys = useSavedKeys().filter(
    (k) => canReset(k) && rules[k.split("@")[0]].page === section,
  );
  if (!keys.length) return null;
  return (
    <button
      type="button"
      data-id="reset-page"
      className="bare"
      onClick={() => reset(keys)}
    >
      {labels.page}
    </button>
  );
}
export function ResetAll() {
  const [confirm, ask] = useState(false);
  const [busy, wait] = useState(false);
  const keys = useSavedKeys().filter(canReset);
  async function apply() {
    wait(true);
    try {
      await resetSettings(keys);
      ask(false);
    } catch (error) {
      complain(error);
    } finally {
      wait(false);
    }
  }
  return (
    <div className="resetAll">
      {confirm ? (
        <div
          role="alertdialog"
          aria-labelledby="reset-question"
          aria-describedby="reset-keep"
        >
          <h3 id="reset-question">{labels.confirm}</h3>
          <p id="reset-keep">{labels.keep}</p>
          <button type="button" disabled={busy} onClick={() => ask(false)}>
            {labels.cancel}
          </button>
          <button
            type="button"
            data-id="reset-all-confirm"
            data-agent-confirm
            disabled={busy}
            onClick={() => void apply()}
          >
            {labels.reset}
          </button>
        </div>
      ) : (
        <button
          type="button"
          data-id="reset-all"
          disabled={!keys.length}
          onClick={() => ask(true)}
        >
          {labels.all}
        </button>
      )}
    </div>
  );
}
/** A row that opens a dialog, with its current state. */
export function Line({
  k,
  status,
  action = "Open…",
  disabled,
  onClick,
}: {
  k: string;
  status?: ReactNode;
  action?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Row id={k}>
      <div className="settingLine">
        <span>
          {label(k)}
          {status && <small>{status}</small>}
        </span>
        <button disabled={disabled} onClick={onClick}>
          {action}
        </button>
      </div>
    </Row>
  );
}
export function Switch({
  k,
  id,
  checked,
  change,
}: {
  k: string;
  id?: string;
  checked: boolean;
  change: (on: boolean) => void;
}) {
  return (
    <Row id={k}>
      <label>
        {label(k)}
        <input
          type="checkbox"
          data-id={id}
          checked={checked}
          onChange={(e) => change(e.currentTarget.checked)}
        />
      </label>
    </Row>
  );
}
