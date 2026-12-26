import { useState, type CSSProperties } from "react";
import { bindingName } from "./midi-targets";

const names = {
  mouse: "Mouse",
  midi: "MIDI",
  keyboard: "Keys",
  touch: "Touch",
  pen: "Pen",
};
type Source = keyof typeof names;
export type Counts = {
  active: boolean;
  hits: { control: string; input: Source; count: number }[];
};
export type CountAction = "count" | "pause_count" | "clear_count";

export function ControlMap({
  counts,
  act,
  busy,
}: {
  counts: Counts;
  act: (action: CountAction) => void;
  busy: boolean;
}) {
  const [zone, setZone] = useState("");
  const groups = new Map<string, Partial<Record<Source, number>>>();
  let peak = 1;
  for (const hit of counts.hits) {
    if (zone && !hit.control.startsWith(zone + ".")) continue;
    const group = groups.get(hit.control) ?? {};
    group[hit.input] = hit.count;
    groups.set(hit.control, group);
    peak = Math.max(peak, hit.count);
  }
  const sum = (counts: Partial<Record<Source, number>>) =>
    Object.values(counts).reduce((a, b) => a + b, 0);
  const rows = [...groups].sort(
    ([a, x], [b, y]) => sum(y) - sum(x) || a.localeCompare(b),
  );
  const columns = (Object.keys(names) as Source[]).filter(
    (k) =>
      (k !== "touch" && k !== "pen") || counts.hits.some((h) => h.input === k),
  );
  return (
    <section className="controlMap">
      <div className="diagTitle">
        <div>
          <strong>Control map</strong>
          <small>
            {counts.active
              ? "Counting on this computer"
              : counts.hits.length
                ? "Paused"
                : "Compare how you use the decks and mixer"}
          </small>
        </div>
        <button
          disabled={busy}
          data-id="diagnostic-count-toggle"
          onClick={() => act(counts.active ? "pause_count" : "count")}
        >
          {counts.active
            ? "Pause"
            : counts.hits.length
              ? "Resume"
              : "Count controls"}
        </button>
      </div>
      {(counts.active || counts.hits.length > 0) && (
        <>
          {counts.hits.length > 0 && (
            <>
              <div className="diagButtons">
                <select
                  aria-label="Controls to show"
                  value={zone}
                  onChange={(e) => setZone(e.currentTarget.value)}
                >
                  <option value="">All controls</option>
                  {Array.from("abcdefgh").map((k, i) => (
                    <option key={k} value={k}>
                      Deck {i + 1}
                    </option>
                  ))}
                  <option value="mix">Mixer</option>
                </select>
                <button
                  className="bare"
                  disabled={busy}
                  data-id="diagnostic-count-clear"
                  onClick={() => act("clear_count")}
                >
                  Stop and clear
                </button>
              </div>
              <div className="controlHeat">
                <table
                  data-id="diagnostic-map"
                  aria-label="Gestures per control"
                >
                  <thead>
                    <tr>
                      <th scope="col">Control</th>
                      {columns.map((k) => (
                        <th key={k} scope="col">
                          {names[k]}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(([control, hits]) => (
                      <tr key={control} data-control={control}>
                        <th scope="row">{bindingName(control)}</th>
                        {columns.map((k) => {
                          const n = hits[k] ?? 0;
                          const style = n
                            ? ({
                                "--level": 0.1 + 0.43 * Math.sqrt(n / peak),
                              } as CSSProperties)
                            : undefined;
                          return (
                            <td key={k} data-source={k} style={style}>
                              {n || ""}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!rows.length && <p>No controls used here yet.</p>}
              </div>
            </>
          )}
          <small>
            Close this window to mix. Each press or continuous movement counts
            once. Counts stay in memory until you clear them or quit. Saving a
            report includes these totals.
          </small>
        </>
      )}
    </section>
  );
}
