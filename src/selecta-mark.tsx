import { bars } from "./logo-bars";

/** Shared geometry. Only the welcome heading animates these bars. */
export function SelectaMark({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      data-mark="selecta"
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="-3 -4 32 32"
    >
      <g transform="skewX(-16)">
        {bars.map(([x, height, color]) => (
          <rect
            key={x}
            x={x}
            y={12 - height / 2}
            width={4}
            height={height}
            rx={0.85}
            fill={color}
          />
        ))}
      </g>
    </svg>
  );
}
