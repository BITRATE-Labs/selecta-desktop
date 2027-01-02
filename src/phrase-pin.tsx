import { roles } from "./indicators";
import { phraseSymbols } from "./phrase-symbol";

export function PhrasePin({
  phase,
  manual,
}: {
  phase: keyof typeof phraseSymbols;
  manual: boolean;
}) {
  const { role, turn } = phraseSymbols[phase];
  const x = turn < 0 ? 4 : -4;
  return (
    <svg
      aria-hidden="true"
      className="phrasePin"
      width={13}
      height={13}
      viewBox="-6.5 -6.5 13 13"
    >
      <g stroke={roles[role].ink} strokeWidth={manual ? 2.5 : 1.75}>
        {phase === "bass" ? (
          <path d="M0 6V-1" />
        ) : (
          <>
            <path d={`M${x} 6V-6`} strokeDasharray="2.5 2" />
            <path d={`M${x} 5H${-x}`} />
          </>
        )}
      </g>
    </svg>
  );
}
