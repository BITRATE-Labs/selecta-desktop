import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import { complain, send } from "./api";
import { Pop } from "./widgets";

export const TextScale = createContext(1);
export const useTextScale = () => useContext(TextScale);
const preference = "selecta.text.v1";
const minimum = 80;
const maximum = 225;
type Metrics = {
  scale: number;
  text: number | null;
  width: number;
  height: number;
};
function read() {
  try {
    const n = Number(localStorage.getItem(preference));
    return n >= minimum && n <= maximum ? n : 0;
  } catch {
    return 0;
  }
}
export function useTextSize() {
  const [value, set] = useState(read);
  const [host, report] = useState<Metrics>();
  const [ratio, measure] = useState(devicePixelRatio);
  useEffect(() => {
    let active = true,
      timer = 0;
    const refresh = () => {
      clearTimeout(timer);
      timer = window.setTimeout(async () => {
        try {
          const data = await send<Metrics>("display");
          if (active) {
            report(data);
            measure(devicePixelRatio);
          }
        } catch (e) {
          if (active) complain(e);
        }
      }, 120);
    };
    refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("resize", refresh);
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("resize", refresh);
    };
  }, []);
  const system = Math.round((host?.text ?? 1) * 100);
  // Some webview hosts fold the Windows text factor into the pixel ratio.
  // Do not apply it twice when following that preference.
  const inHost =
    host && system > 100 && Math.abs(ratio / host.scale - system / 100) < 0.015;
  const pct = value || (inHost ? 100 : system);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--text-scale", String(pct / 100));
    root.dataset.text =
      pct > 160
        ? "largest"
        : pct > 130
          ? "large"
          : pct > 105
            ? "medium"
            : "normal";
    root.dataset.textPercent = String(pct);
  }, [pct]);
  const choose = useCallback((next: number) => {
    set(next);
    try {
      localStorage.setItem(preference, String(next));
    } catch {
      complain("Couldn’t save text size");
    }
  }, []);
  useLayoutEffect(() => {
    const resize = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
      const key = e.key;
      const delta =
        key === "+" || key === "=" || e.code === "NumpadAdd"
          ? 10
          : key === "-" || key === "_" || e.code === "NumpadSubtract"
            ? -10
            : key === "0" || e.code === "Numpad0"
              ? 0
              : undefined;
      if (delta === undefined) return;
      // Own these keys at capture time so neither the WebView nor a
      // focused sampler, waveform or input also acts on the same press.
      e.preventDefault();
      e.stopPropagation();
      const next = delta
        ? Math.min(maximum, Math.max(minimum, pct + delta))
        : 0;
      if (next !== pct || !delta) choose(next);
    };
    window.addEventListener("keydown", resize, true);
    return () => window.removeEventListener("keydown", resize, true);
  }, [pct, choose]);
  return { value, choose, system, scale: pct / 100, reported: !!host?.text };
}
export function TextSize({
  size,
  close,
}: {
  size: ReturnType<typeof useTextSize>;
  close: () => void;
}) {
  const { value, choose, system, reported } = size;
  const current = value || system;
  return (
    <Pop title="Text size" close={close}>
      <div className="textSettings">
        <label className="check">
          <input
            data-id="text-auto"
            type="checkbox"
            checked={!value}
            onChange={(event) => choose(event.target.checked ? 0 : current)}
          />
          Use Windows text size
          <span>{reported ? system + "%" : "Default"}</span>
        </label>
        <div className="textExample">
          <b>Glass Orchard</b>
          <span>Selecta Lab</span>
          <strong>
            174 <small>BPM</small>
          </strong>
        </div>
        <label>
          <span>
            App text <output>{current}%</output>
          </span>
          <input
            data-id="text-size"
            type="range"
            min={minimum}
            max={maximum}
            step="1"
            value={current}
            onChange={(e) => choose(Number(e.target.value))}
          />
        </label>
        <div className="textSteps">
          {[80, 90, 100, 115, 125, 150, 175, 200, 225].map((n) => (
            <button
              type="button"
              key={n}
              aria-pressed={value === n}
              data-id={"text-" + n}
              onClick={() => choose(n)}
            >
              {n}%
            </button>
          ))}
        </div>
        <p>
          Use Ctrl + or Ctrl − anywhere in the app. Ctrl 0 restores the Windows
          setting.
        </p>
        <div className="line">
          <button
            data-id="text-reset"
            className="bare"
            onClick={() => choose(0)}
          >
            Follow Windows
          </button>
          <span className="grow" />
          <button data-id="text-done" className="primary" onClick={close}>
            Done
          </button>
        </div>
      </div>
    </Pop>
  );
}
