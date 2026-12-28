import { phraseSymbols } from "./phrase-symbol";

export function PhrasePin({
  phase,
  manual,
}: {
  phase: keyof typeof phraseSymbols;
  manual: boolean;
}) {
  const { ink, direction } = phraseSymbols[phase];
  const x = direction * -3;
  return (
    <svg
      aria-hidden="true"
      className="phrasePin"
      width={13}
      height={13}
      viewBox="-6.5 -6.5 13 13"
    >
      <path
        d={direction ? `M${-x} -5H${x}V5H${-x}` : "M0 -5V5"}
        stroke={ink}
        strokeWidth={manual ? 2.5 : 1.75}
        fill="none"
      />
    </svg>
  );
}
