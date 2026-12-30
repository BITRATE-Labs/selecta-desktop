import { useLayoutEffect, useState } from "react";
import { bindingName, modeOf } from "./midi-targets";
import { type MapStatus, custom } from "./midi-bindings";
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
  zone,
  select,
  point,
}: {
  status: MapStatus;
  zone: string;
  select: (target: string) => void;
  point: (text: string) => void;
}) {
  const [boxes, set] = useState<Rect[]>([]);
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
  const selected = status.session?.target;
  return (
    <div
      className="mapBoxes"
      role="group"
      aria-label="Pick a control on the decks"
    >
      {boxes
        .flatMap((box) => {
          if (zone !== "left" && zone !== "right")
            return !zone || box.key.startsWith(zone + ".") ? [box] : [];
          const deck = status.selected?.[zone === "left" ? 0 : 1];
          return deck != null && box.key.startsWith("abcdefgh"[deck] + ".")
            ? [{ ...box, key: zone + box.key.slice(1) }]
            : [];
        })
        .map(({ key, x, y, w, h, round, context }) => {
          const label = bindingName(key);
          const focus = () => point(label + (context ? " · " + context : ""));
          return (
            <button
              key={key}
              data-id={"target-" + key}
              aria-label={label}
              aria-pressed={key === selected}
              className={[
                "mapPick",
                round ? "round" : "",
                custom(status, key) ? "custom" : "",
              ].join(" ")}
              style={{ left: x, top: y, width: w, height: h }}
              onMouseEnter={focus}
              onMouseLeave={() => point("")}
              onFocus={focus}
              onBlur={() => point("")}
              onClick={() => select(key)}
            />
          );
        })}
    </div>
  );
}
