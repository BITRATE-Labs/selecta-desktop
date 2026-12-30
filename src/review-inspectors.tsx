import { memo, useMemo, useState, type ReactNode } from "react";
import {
  channelLevel,
  cssSide,
  db,
  fxNames,
  letter,
  sides,
  type Event,
  type Listen,
  type Review,
  type Side,
} from "./api";
import { fxDestination } from "./deck-coverage";
import type { Layout } from "./layout";
import { beatNames, partNames, recordingClock as clock } from "./mix-labels";
import { bassMove, describeMove, matchingMoves } from "./review-moves";
import { firstAfter } from "./transport-view";

type Seek = (at: number) => void;
type EntriesProps = {
  lanes: Side[];
  name: (id: string) => string;
  goto: Seek;
  meta: Review;
};

function Inspector({
  title,
  id,
  children,
}: {
  title: string;
  id?: string;
  children: ReactNode;
}) {
  const [open, show] = useState(false);
  return (
    <details onToggle={(e) => show(e.currentTarget.open)}>
      <summary data-id={id}>{title}</summary>
      {open && children}
    </details>
  );
}

function DeckEntries({
  meta,
  lanes,
  name,
  goto,
  cursor,
  pickedSide,
  select,
  edit,
  pick,
}: EntriesProps & {
  cursor: number;
  pickedSide?: Side;
  select: (side: Side) => void;
  edit: string;
  pick: (id: string) => void;
}) {
  const side = useMemo<Side>(
    () =>
      pickedSide ??
      (meta.passages.some((p) => p.side === 1)
        ? 1
        : (meta.passages[0]?.side ?? 0)),
    [pickedSide, meta.passages],
  );
  const { clicks, edits, audible } = useMemo(() => {
    const clicks = meta.passages.filter((p) => p.side === side);
    return {
      clicks,
      edits: [...new Set(clicks.map((p) => p.id))],
      audible: clicks.reduce((a, p) => a + (p.end - p.start), 0),
    };
  }, [meta.passages, side]);
  const matches = useMemo(
    () => (edit ? clicks.filter((p) => p.id === edit) : clicks),
    [clicks, edit],
  );
  const current = matches.findLastIndex((p) => p.start <= cursor);
  const active = current >= 0 && cursor < matches[current].end;
  const previousEntry = matches[active ? current - 1 : current];
  const nextEntry = matches[current + 1];
  const trackOptions = useMemo(
    () =>
      edits.map((id) => (
        <option key={id} value={id}>
          {name(id)}
        </option>
      )),
    [edits, name],
  );
  const entries = useMemo(
    () =>
      matches.map((p, i) => (
        <option key={i} value={i}>
          {clock(p.start, true)} · {name(p.id)}
        </option>
      )),
    [matches, name],
  );
  return (
    <>
      <div className="passages">
        <div className="joined" role="group" aria-label="Deck">
          {lanes.map((i) => (
            <button
              data-id={"entries" + i}
              key={i}
              className={cssSide(i)}
              aria-pressed={side === i}
              onClick={() => {
                select(i);
                pick("");
              }}
            >
              {" "}
              {letter(i)}{" "}
            </button>
          ))}
        </div>
        {edits.length > 1 && (
          <select
            aria-label={"Filter deck " + letter(side) + " entries by track"}
            value={edit}
            onChange={(e) => pick(e.target.value)}
          >
            <option value="">All tracks</option>
            {trackOptions}
          </select>
        )}
        {!matches.length ? (
          <small>No entries on Master</small>
        ) : (
          <div className="entryNavigation">
            <button
              aria-label="Previous entry"
              disabled={!previousEntry}
              onClick={() => previousEntry && goto(previousEntry.start)}
            >
              ‹
            </button>
            <select
              value={active ? current : ""}
              aria-label="Jump to deck entry"
              data-id="deck-entry"
              onChange={(e) => goto(matches[Number(e.target.value)].start)}
            >
              {!active && (
                <option disabled value="">
                  Jump to entry ({matches.length})
                </option>
              )}
              {entries}
            </select>
            <button
              aria-label="Next entry"
              disabled={!nextEntry}
              onClick={() => nextEntry && goto(nextEntry.start)}
            >
              ›
            </button>
          </div>
        )}
      </div>
      {!!audible && (
        <small>
          Deck {letter(side)} · {clock(audible)} on Master
        </small>
      )}
    </>
  );
}

function Measurements({
  inspect: { sound, row, last },
  notes,
}: {
  inspect: Listen["inspect"];
  notes: Review["notes"];
}) {
  return (
    <div className="measurementTable">
      <div className="split">
        <small>
          Master {db(row.levels.master)} · ×{sound.master.toFixed(2)} · cross{" "}
          {sound.cross.toFixed(2)} · FX {fxNames[sound.fx]}
          {sound.beat_fx?.on &&
            " · " +
              beatNames[sound.beat_fx.effect] +
              " → " +
              fxDestination(sound.beat_fx.target, sides.length)}
          {(sound.beat_fx?.parts ?? 7) !== 7 &&
            " · Deck FX on " + partNames(sound.beat_fx!.parts!)}
          {!!row.levels.sampler && " · Sampler " + db(row.levels.sampler)}
        </small>
      </div>
      <table>
        <colgroup>
          <col style={{ width: "9%" }} />
          <col style={{ width: "18%" }} />
          <col span={6} />
          <col style={{ width: "16%" }} />
        </colgroup>
        <thead>
          <tr>
            {[
              "Deck",
              "Position",
              "Trim",
              "Bass",
              "Mid",
              "High",
              "Fader",
              "Color",
              "Post",
            ].map((k) => (
              <th key={k}>{k}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sound.decks.map((d, i) => (
            <tr key={i}>
              <td>
                {letter(i)} {d.playing ? "▶" : "Ⅱ"}
              </td>
              <td>{clock(d.pos, true)}</td>
              {[d.trim, d.low, d.mid, d.high, d.fader, d.color].map((x, k) => (
                <td
                  key={k}
                  data-hint={
                    d.part_eq
                      ? [
                          "Trim",
                          "Drums",
                          "Instruments",
                          "Vocal",
                          "Fader",
                          "Color",
                        ][k]
                      : undefined
                  }
                  data-read={i + "-" + k}
                >
                  {x.toFixed(2)}
                </td>
              ))}
              <td>{db(channelLevel(row.levels, i as Side))}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {sound.decks.map(
        (d, i) =>
          ((d.parts ?? 7) !== 7 || d.part_eq) && (
            <small
              key={i}
              style={{ display: "block" }}
              data-id={"part-read-" + i}
            >
              Deck {letter(i)} · {partNames(d.parts ?? 7)}
              {d.part_eq && " · Part EQ · Drums / Inst / Vocal"}
            </small>
          ),
      )}
      <p>
        Last move ·{" "}
        {describeMove(last, notes, sound.decks[last.change.side]?.part_eq)}.
      </p>
    </div>
  );
}

const NearbyMoves = memo(function NearbyMoves({
  rows,
  split,
  last,
  notes,
  goto,
}: {
  rows: Event[];
  split: number;
  last: number;
  notes: Review["notes"];
  goto: Seek;
}) {
  const nearby = rows.slice(Math.max(0, split - 4), split + 3);
  return (
    <div className="moveList">
      {nearby.map((e) => (
        <button
          data-id={"recorded-" + e.change.op}
          className={e.at === last ? "lit" : ""}
          key={e.seq}
          onClick={() => goto(e.at)}
        >
          <time>{clock(e.at, true)}</time>
          {describeMove(e, notes)}
        </button>
      ))}
    </div>
  );
});

function ControlHistory({
  meta,
  r,
  goto,
  filter,
  choose,
}: {
  meta: Review;
  r: Listen;
  goto: Seek;
  filter: string;
  choose: (filter: string) => void;
}) {
  const { cursor } = r;
  const bass = useMemo(() => meta.events.filter(bassMove), [meta.events]);
  const previous = bass[firstAfter(bass, cursor - 1) - 1];
  const next = bass[firstAfter(bass, cursor)];
  const rows = useMemo(
    () => matchingMoves(meta.events, filter, bass),
    [meta.events, filter, bass],
  );
  return (
    <>
      <div className="split">
        <div className="joined">
          <button
            className="skip"
            disabled={!previous}
            onClick={() => previous && goto(previous.at)}
          >
            ‹ Bass
          </button>
          <button
            className="skip"
            disabled={!next}
            onClick={() => next && goto(next.at)}
          >
            Bass ›
          </button>
        </div>
        <select
          data-id="move-filter"
          aria-label="Filter recorded moves"
          value={filter}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="all">All controls</option>
          <option value="low">Bass</option>
          <option value="fader">Fader</option>
          <option value="play">Play</option>
          <option value="select">Loads</option>
          <option value="performance">Pads & FX</option>
          <option value="layers">Parts & layers</option>
        </select>
      </div>
      <NearbyMoves
        rows={rows}
        split={firstAfter(rows, cursor)}
        last={r.inspect.last.at}
        notes={meta.notes}
        goto={goto}
      />
    </>
  );
}

export function ReviewInspectors({
  meta,
  r,
  layout,
  lanes,
  name,
  goto,
}: EntriesProps & { r: Listen; layout: Layout }) {
  // Keep the selections when a panel closes, without scanning its rows during playback.
  const [filter, choose] = useState("all");
  const [edit, pick] = useState("");
  const [pickedSide, select] = useState<Side>();
  return (
    <div className="audit">
      <Inspector title="Deck entries" id="entry-details">
        <DeckEntries
          meta={meta}
          lanes={lanes}
          name={name}
          goto={goto}
          cursor={r.cursor}
          pickedSide={pickedSide}
          select={select}
          edit={edit}
          pick={pick}
        />
      </Inspector>
      {layout.measurements && (
        <Inspector title="Measured sound">
          <Measurements inspect={r.inspect} notes={meta.notes} />
        </Inspector>
      )}
      {layout.moves && (
        <Inspector title="Control history">
          <ControlHistory
            meta={meta}
            r={r}
            goto={goto}
            filter={filter}
            choose={choose}
          />
        </Inspector>
      )}
    </div>
  );
}
