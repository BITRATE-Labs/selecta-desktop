import { windowPrefs, type PrefRow } from "../agent-app";
import { settings, search, rules } from "../settings-registry";
import {
  getSetting,
  setSettings,
  settingsSaved,
  refreshSettings,
} from "../settings-store";
import { accepts } from "../settings-values";
import { normalize, only, requireThat, word, type Args } from "./input";
import { page } from "./library";
import { receipt, stale, type Desk } from "./desk";
import type { Approval } from "./turn";
type Choice = Pick<
  PrefRow,
  "key" | "value" | "values" | "min" | "max" | "section" | "label" | "type"
> & { note?: string };
const scalar = (value: unknown) =>
  ["boolean", "number", "string"].includes(typeof value);
const view = () =>
  windowPrefs()
    ?.read()
    .filter((r) => r.key !== "view.agentMoves" && scalar(r.value)) ?? [];
function application(): Choice[] {
  return settings.flatMap(({ key, label, section }) => {
    const r = rules[key];
    if (
      r.native ||
      r.per ||
      r.external ||
      r.testing ||
      r.browser ||
      !scalar(r.default) ||
      !/^(display|load|gesture|decks|library|browse|headset)\./.test(key)
    )
      return [];
    const value = getSetting(key);
    if (!scalar(value) || (typeof value === "string" && !r.values)) return [];
    return [
      {
        key,
        label,
        section,
        value,
        type: typeof value,
        values: r.values,
        min: r.min,
        max: r.max,
      },
    ];
  });
}
async function read(desk: Desk) {
  const native = await desk.account.ask<Choice[]>("assistant_settings");
  const list: Choice[] = [
    ...native.filter((r) => scalar(r.value)),
    ...view(),
    ...application(),
  ];
  return list.map(
    ({ key, section, label, type, values, min, max, value, note }) => {
      const info = settings.find((r) => r.key === key);
      const description = note ?? info?.words;
      return {
        key,
        section,
        label: label ?? info?.label ?? key,
        type,
        value,
        values:
          values ?? (typeof value === "boolean" ? [true, false] : undefined),
        min,
        max,
        description,
        editable: ![
          "stem_cache",
          "obs.output",
          "live_eject",
          "solo_fader",
          "previews",
        ].includes(key),
      };
    },
  );
}

function checkValue(
  row: Awaited<ReturnType<typeof read>>[number],
  value: unknown,
) {
  const before = row.value;
  requireThat(
    scalar(value) &&
      typeof value === typeof before &&
      (!row.values || row.values.includes(value)) &&
      (typeof value !== "number" ||
        (Number.isFinite(value) &&
          value >= (row.min ?? -Infinity) &&
          value <= (row.max ?? Infinity))),
    "Choose one of the listed values.",
  );
}
export function settingTools(desk: Desk) {
  const seen = new Map<string, unknown>();
  return async (write: boolean, a: Args, approve: Approval) => {
    only(a, write ? "key value" : "query offset limit");
    const rows = await read(desk);
    if (!write) {
      const term = a.query ? word(a.query) : "";
      const matches = new Set(search(term, settings).map((s) => s.key));
      const terms = normalize(term).split(" ");
      const result = page(
        rows
          .filter((r) => {
            const text = normalize(
              [
                r.key,
                r.label,
                r.section,
                r.description,
                r.value,
                ...(r.values ?? []),
              ].join(" "),
            );
            return matches.has(r.key) || terms.every((t) => text.includes(t));
          })
          .sort((x, y) => Number(y.key === term) - Number(x.key === term)),
        a,
      );
      for (const row of result.rows) seen.set(row.key, row.value);
      return { result };
    }
    const key = word(a.key),
      value = a.value;
    const row = rows.find((r) => r.key === key);
    requireThat(
      row?.editable && seen.has(key),
      "Look up an editable setting first.",
    );
    const before = row.value;
    requireThat(seen.get(key) === before, stale);
    checkValue(row, value);
    if (value === before) return { result: { unchanged: true, key, value } };
    await approve({
      kind: "change",
      title: row.label,
      lines: [String(before) + " → " + String(value)],
    });
    const windowRow = view().find((r) => r.key === key);
    if (windowRow) {
      requireThat(windowRow.value === before, stale);
      windowPrefs()!.write({ [key]: value });
    } else if (application().some((r) => r.key === key)) {
      requireThat(getSetting(key) === before && accepts(key, value), stale);
      setSettings({ [key]: value });
    } else {
      const answer = await desk.account.ask<{ value: unknown }>(
        "assistant_setting",
        { key, before, value, approved: true },
      );
      requireThat(answer.value === value, "The setting did not change.");
      await refreshSettings();
    }
    await settingsSaved();
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
    const actual = (await read(desk)).find((r) => r.key === key);
    requireThat(
      actual?.value === value,
      "Check the setting in the app. The new value was not confirmed.",
    );
    seen.set(key, value);
    return receipt(row.label + " → " + String(value));
  };
}
