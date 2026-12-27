import { useRef, useState } from "react";
import { send } from "./api";
import { exportLayout, readLayout, relink } from "./visual-exchange";
import type { VisualScene } from "./visual-show";

export function LayoutExchange({
  layout,
  media,
  apply,
}: {
  layout: VisualScene;
  media: string[];
  apply: (scene: VisualScene) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<ReturnType<typeof readLayout>>();
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  async function run(action: () => Promise<void>) {
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <div className="vlExchange">
      <div className="layerTools">
        <button type="button" onClick={() => picker.current?.click()}>
          Import layout
        </button>
        <button
          type="button"
          data-hint="Without media, text and window capture"
          onClick={() =>
            void run(async () => {
              await send("visuals", {
                action: "export_layout",
                data: exportLayout(layout),
              });
            })
          }
        >
          Export
        </button>
      </div>
      <input
        hidden
        type="file"
        accept=".json"
        ref={picker}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file)
            void run(async () => {
              setPending(undefined);
              if (file.size > 262144)
                throw Error("Choose a layout under 256 KiB.");
              const next = readLayout(
                JSON.parse(await file.text()),
                layout.size,
              );
              setPicks({});
              setPending(next);
            });
        }}
      />
      {pending && (
        <>
          <strong>{pending.layout.zones.length} layers</strong>
          {pending.slots.map((slot) => {
            const choices = media.filter(
              (name) =>
                name.endsWith(".webm") === slot.endsWith(".webm") &&
                (!pending.layout.zones.some(
                  (z) =>
                    z.mask === slot ||
                    (z.content === "webcam" && z.src === slot),
                ) ||
                  !name.match(/\.jpe?g$/)),
            );
            return (
              <label key={slot}>
                {slot}
                <select
                  value={picks[slot] ?? ""}
                  onChange={(e) =>
                    setPicks({ ...picks, [slot]: e.target.value })
                  }
                >
                  <option value="">
                    {choices.length
                      ? "Select local media"
                      : "Import media in Switcher"}
                  </option>
                  {choices.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </label>
            );
          })}
          <div className="layerTools">
            <button
              type="button"
              className="primary"
              disabled={pending.slots.some((slot) => !picks[slot])}
              onClick={() =>
                void run(async () => {
                  apply(relink(pending.layout, picks, media));
                  setPending(undefined);
                })
              }
            >
              Load draft
            </button>
            <button
              type="button"
              onClick={() => {
                setPending(undefined);
                setError("");
              }}
            >
              Cancel
            </button>
          </div>
        </>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
