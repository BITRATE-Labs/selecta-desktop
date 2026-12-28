import { useRef, type ReactNode } from "react";

// One is the original signal. Boost only this listener’s output.
export function ListenerVolume({
  volume,
  change,
  className,
  speaker,
}: {
  volume: number;
  className: string;
  speaker: ReactNode;
  change: (value: number) => void;
}) {
  const remembered = useRef(volume || 1);
  function adjust(value: number) {
    if (value > 0) remembered.current = value;
    change(value);
  }
  const percent = Math.round(volume * 100) + "%";
  return (
    <div className={className}>
      <button
        className="speaker"
        aria-label={volume ? "Mute" : "Unmute"}
        onClick={() => adjust(volume ? 0 : remembered.current)}
      >
        {speaker}
      </button>
      <input
        type="range"
        aria-label="Volume"
        aria-valuetext={percent}
        min={0}
        max={2}
        step={0.01}
        value={volume}
        ref={(el) => {
          el?.style.setProperty("--pct", volume * 50 + "%");
        }}
        onChange={(e) => adjust(+e.target.value)}
      />
      <span className="percent" aria-hidden="true">
        {percent}
      </span>
    </div>
  );
}
