import { useLayoutEffect, useState } from "react";
import {
  bindingName,
  modeOf,
  baseTarget,
  padSlot,
  sameSlot,
} from "./midi-targets";
import { type MapStatus, custom, learnTarget } from "./midi-bindings";
type Rect = {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
  round: boolean;
  context: string;
};

export function hit(el: HTMLElement): Rect | undefined {
  const key = el.dataset.midi!;
  if (!modeOf(key)) return;
  const face = el.querySelector(".rotor, .railBase") ?? el;
  const r = face.getBoundingClientRect();
  if (r.width < 6 || r.height < 6) return;
  return {
    key,
    x: r.left,
    y: r.top,
    w: r.width,
    h: r.height,
    round: face.matches('.rotor, [data-transport="traditional"] .playRing'),
    context: key.includes(".padhold")
      ? el.getAttribute("aria-label") || el.textContent || ""
      : "",
  };
}
export function Outlines({
  status,
  select,
  point,
}: {
  status: MapStatus;
  select: (target: string, physical: string) => void;
  point: (text: string) => void;
}) {
  const [boxes, set] = useState<Rect[]>([]);
  const [hovered, highlight] = useState("");
  useLayoutEffect(() => {
    const frame = document.querySelector(".desk");
    if (!frame) return;
    const targets = Array.from(
      frame.querySelectorAll<HTMLElement>("[data-midi]"),
    );
    const measure = () => {
      const next = targets.map(hit).filter((x): x is Rect => !!x);
      set(next);
    };
    const obs = new ResizeObserver(measure);
    obs.observe(frame);
    targets.forEach((el) => obs.observe(el));
    window.addEventListener("resize", measure);
    measure();
    return () => {
      obs.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  const selected =
    status.session?.candidate?.target ?? status.session?.target ?? "";
  const scoped = Object.keys(status.bindings).filter((k) => k.includes("@"));
  const marked = new Set(scoped.map(padSlot));
  return (
    <div
      className="mapBoxes"
      role="group"
      aria-label="Pick a control on the decks"
    >
      {boxes.map(({ key: physical, x, y, w, h, round, context }) => {
        const bare = baseTarget(physical);
        const scope = sameSlot(
          selected.slice(selected.indexOf(".")),
          bare.slice(bare.indexOf(".")),
        )
          ? selected.slice(baseTarget(selected).length)
          : "";
        const actual = bare + scope;
        const key = sameSlot(selected, actual)
          ? selected
          : learnTarget(status, actual);
        const label = bindingName(key);
        const focus = () => {
          highlight(key);
          point(label + (context ? " · " + context : ""));
        };
        const blur = () => {
          highlight("");
          point("");
        };
        return (
          <button
            key={physical}
            data-id={"target-" + physical}
            data-binding={key}
            aria-label={
              key === physical ? label : bindingName(physical) + ", " + label
            }
            aria-pressed={sameSlot(key, selected)}
            className={[
              "mapPick",
              hovered === key ? "matching" : "",
              round ? "round" : "",
              custom(status, key) ||
              marked.has(padSlot(key)) ||
              marked.has(padSlot(physical))
                ? "custom"
                : "",
            ].join(" ")}
            style={{ left: x, top: y, width: w, height: h }}
            onMouseEnter={focus}
            onMouseLeave={blur}
            onFocus={focus}
            onBlur={blur}
            onClick={() => select(key, physical)}
          />
        );
      })}
    </div>
  );
}
