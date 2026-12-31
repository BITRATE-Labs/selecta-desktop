import type { Ref } from "react";
import { clock } from "./mix-labels";
import { snapshotDetails } from "./mix-snapshot";
import type { MixMark } from "./wave-markers";
import "./mix-mark-tip.css";

export function MixMarkTip({
  tip,
  mark: { mix, at, color, offMaster, favorite },
}: {
  tip: Ref<HTMLDivElement>;
  mark: MixMark;
}) {
  const d = snapshotDetails(mix);
  return (
    <div
      ref={tip}
      className="deckHint mixMarkTip"
      role="tooltip"
      data-agent-secret
    >
      <div className="mixMarkHeader">
        <span
          className="mixMarkDiamond"
          style={{ color: favorite ? "var(--amber)" : color }}
          aria-hidden="true"
        >
          {favorite ? (offMaster ? "☆" : "★") : offMaster ? "◇" : "◆"}
        </span>
        <b>{favorite ? "Favorite mix" : "Mix mark"}</b>
        <span className="mixRoute" data-off={offMaster || undefined}>
          {offMaster ? "Off master" : "On master"}
        </span>
        <time>
          <span>Phrase </span>
          {clock(at)}
        </time>
      </div>
      <div className="mixMarkSource">
        <span>
          Deck {mix.side + 1} · <time>{d.time}</time>
        </span>
        {mix.line && <span>External input</span>}
        {d.tempo && <span>{d.tempo}</span>}
      </div>
      <dl className="mixMarkLevels">
        {d.levels.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt> <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <dl className="mixMarkRouting">
        <dt>Crossfader</dt>
        <dd>{d.cross}</dd>
        {!d.compact && (
          <>
            <dt>Stems</dt>
            <dd>{d.parts}</dd>
            <dt>{d.eqLabel}</dt>
            <dd>{d.eq}</dd>
            <dt>Color FX</dt>
            <dd>{d.color}</dd>
          </>
        )}
        {d.beat && (
          <>
            <dt>{d.beatLabel}</dt>
            <dd>{d.beat}</dd>
          </>
        )}
      </dl>
      {d.compact && (
        <div className="mixMarkRest">
          {d.parts} · {d.eqLabel} {d.eq} · Color FX {d.color}
        </div>
      )}
    </div>
  );
}
