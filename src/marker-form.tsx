import { useState, type ReactNode } from "react";
import type { PhraseMarker, Song } from "./api";
import { kinds, type MoveScope } from "./anatomy-edits";
import type { CueArt } from "./cue-art";
import { IconChoice, InkChoice, MarkerName } from "./cue-style";
import { Icon } from "./icons";
import type { Change } from "./marker-actions";
import {
  Choices,
  DropControls,
  MarkerRow,
  PadChoice,
  ScopeChoice,
  Stepper,
} from "./marker-controls";
import {
  assignPad,
  changeMarker,
  newMarker,
  type Put,
  type State,
} from "./marker-edits";
import { MarkerFlag } from "./marker-flag";
import { isPlace } from "./marker-spots";
import { label, look, onPad, type Marker } from "./markers";
import { NoteCard } from "./note-card";

export type Kind = (typeof kinds)[number];
type Step = (beats: number, fine: boolean) => void;
export const title = (s: string) => s[0].toUpperCase() + s.slice(1);
const sections = Object.fromEntries(kinds.map((k) => [k, title(k)])) as Record<
  Kind,
  string
>;
const cueTypes = { cue: "Cue", hot: "Hot cue", note: "Note" };
const types = { ...cueTypes, phrase: "Phrase" };
export type MarkerType = keyof typeof types;

function MoreButton({ more, expand }: { more: boolean; expand: () => void }) {
  return (
    <button
      type="button"
      className="bare"
      data-id="marker-more"
      aria-expanded={more}
      onClick={expand}
    >
      More <Icon name="down" />
    </button>
  );
}

function CloseButton({ close }: { close: () => void }) {
  return (
    <button
      type="button"
      className="bare"
      data-id="close-marker"
      aria-label="Close marker"
      onClick={close}
    >
      <Icon name="close" />
    </button>
  );
}

/** A marker that is not saved yet, on the line. Also names the place of a
 * phrase, whose own controls follow as children. */
export function NewMarker({
  song,
  at,
  step,
  last,
  remember,
  phrase,
  memory,
  canPhrase,
  busy,
  focus,
  create,
  close,
  children,
}: {
  song: Song;
  at: number;
  step?: Step;
  last: MarkerType;
  remember: (type: MarkerType) => void;
  phrase?: string;
  /** A memory cue stands here already. */
  memory: boolean;
  canPhrase: boolean;
  busy: boolean;
  focus: boolean;
  create: (made: Put[] | Kind, type: MarkerType) => Promise<void>;
  close: () => void;
  children?: ReactNode;
}) {
  const [name, rename] = useState("");
  const [chosen, assign] = useState<number>();
  const [ink, paint] = useState<CueArt["ink"]>();
  const [kind, choose] = useState<Kind>("intro");
  const [error, warn] = useState("");
  const off = (t: MarkerType) =>
    (t === "cue" && memory) || (t === "phrase" && !canPhrase);
  const type = off(last) ? "note" : last;
  const free = [0, 1, 2, 3, 4, 5, 6, 7].find((n) => !onPad(song, n));
  const slot = type === "hot" ? (chosen ?? free) : undefined;
  const plain = look({ slot, memory: type === "cue", end: null });
  async function add() {
    warn("");
    try {
      if (type === "phrase") return await create(kind, type);
      const put = newMarker(
        at,
        name.trim() || (phrase ? phrase + " cue" : ""),
        type === "cue",
      );
      if (ink) put.now!.art = { ...plain, ink };
      await create(assignPad(song, put, slot ?? null), type);
    } catch (e) {
      warn(String(e));
    }
  }
  return (
    <form
      className="markerForm"
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <div className="markerLine">
        {step && <Stepper at={at} step={step} />}
        <input
          data-id="marker-name"
          data-agent-secret={type === "note" || undefined}
          aria-label="Marker name"
          placeholder={phrase ?? "Name"}
          maxLength={128}
          autoFocus={focus}
          readOnly={type === "phrase"}
          value={type === "phrase" ? sections[kind] : name}
          onChange={(e) => rename(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            close();
          }}
          onKeyUp={(e) => e.stopPropagation()}
        />
        <button
          className="primary"
          data-id="store-cue"
          disabled={busy || (type === "hot" && slot == null)}
        >
          {phrase ? "Add " + types[type].toLowerCase() : "Add"}
        </button>
        <CloseButton close={close} />
      </div>
      <div className="markerLine">
        <Choices
          label="Type"
          name="type"
          options={phrase ? cueTypes : types}
          value={type}
          choose={remember}
          disabled={off}
        />
        {type === "hot" && <PadChoice song={song} pad={slot} assign={assign} />}
        {type === "phrase" ? (
          <Choices
            label="Section"
            name="section"
            options={sections}
            value={kind}
            choose={choose}
          />
        ) : (
          <InkChoice ink={ink ?? plain.ink} change={paint} />
        )}
      </div>
      {error && (
        <div role="alert" className="bad">
          {error}
        </div>
      )}
      {children}
    </form>
  );
}

/** The controls of a phrase the track already has. */
export function PhraseForm({
  phrase: p,
  name,
  kind,
  length,
  finding,
  blocked,
  primary,
  anchor,
  scope,
  setScope,
  step,
  stepBass,
  revise,
  remove,
  setAnchor,
  go,
  sampler,
  more,
  expand,
}: {
  phrase: PhraseMarker;
  name: string;
  kind: Kind;
  /** In bars. */
  length: number;
  finding?: string;
  blocked: boolean;
  primary: boolean;
  /** Where the count of phrases starts over. */
  anchor: number | null;
  scope: MoveScope;
  setScope: (scope: MoveScope) => void;
  step: Step;
  stepBass: Step;
  revise: (next: PhraseMarker, primary?: boolean) => void;
  remove: (bass?: boolean) => void;
  setAnchor: (at: number | null) => void;
  go: ReactNode;
  sampler: ReactNode;
  more: boolean;
  expand: () => void;
}) {
  return (
    <fieldset disabled={blocked} className="phraseForm">
      <div className="markerLine">
        <strong>{name}</strong>
        <Choices
          label="Section"
          name="section"
          options={sections}
          value={kind}
          choose={(kind) => revise({ at: p.at, kind, origin: "manual" })}
        />
        <span className="grow" />
        <MoreButton more={more} expand={expand} />
        <button
          type="button"
          className="bare markerTrash"
          aria-label={"Remove " + name}
          data-id="remove-section"
          data-agent-confirm
          onClick={() => remove()}
        >
          <Icon name="trash" />
        </button>
      </div>
      {more && (
        <div className="markerMore">
          <MarkerRow label="Start">
            <Stepper at={p.at} label="Start" step={step} />
            <ScopeChoice scope={scope} setScope={setScope} />
          </MarkerRow>
          <MarkerRow label="Length">
            <span>{length} bars</span>
            {(p.origin === "detected" || p.origin === "estimated") && (
              <small>Found by Selecta</small>
            )}
          </MarkerRow>
          {p.kind === "drop" && (
            <DropControls
              phrase={p}
              primary={primary}
              removeBass={() => remove(true)}
              moveBass={stepBass}
              makePrimary={() => revise(p, true)}
            />
          )}
          <button
            type="button"
            disabled={anchor === p.at}
            onClick={() => setAnchor(p.at)}
          >
            Recalculate from here
          </button>
          {anchor != null && (
            <button type="button" onClick={() => setAnchor(null)}>
              Clear anchor
            </button>
          )}
          {go}
          {sampler}
          {finding && (
            <details data-agent-secret="" className="phraseFinding">
              <summary>Reviewed by Astra</summary>
              <small>{finding}</small>
            </details>
          )}
        </div>
      )}
    </fieldset>
  );
}

/** A saved cue or note. Every change here is saved at once. */
export function CueForm({
  song,
  marker: m,
  saved,
  source,
  blocked,
  edit,
  save,
  step,
  stepEnd,
  remove,
  close,
  original,
  go,
  sampler,
  more,
  expand,
}: {
  song: Song;
  marker: Marker;
  saved: Put[];
  /** Where an imported cue comes from. Its name and pad stay as they are. */
  source?: string;
  blocked: boolean;
  edit: (puts: Put[]) => void;
  save: (change: Change) => Promise<void>;
  step: Step;
  stepEnd: Step;
  remove: () => void;
  close: () => void;
  original?: ReactNode;
  go: ReactNode;
  sampler: ReactNode;
  more: boolean;
  expand: () => void;
}) {
  const [pads, showPads] = useState(false);
  const art = look(m);
  const place = isPlace(m);
  const type = m.slot != null ? "hot" : m.memory ? "cue" : "note";
  const change = (fields: Partial<State>) => edit(changeMarker(saved, fields));
  const hidden = m.off === "hidden";
  return (
    <div className="markerForm" data-agent-secret={place || undefined}>
      <div className="markerLine">
        <fieldset disabled={blocked || hidden}>
          <Stepper at={m.at} label="Start" step={step} />
        </fieldset>
        <MarkerName
          name={source ? label(m) : m.name}
          art={art}
          save={
            source || blocked
              ? undefined
              : (name) => save(changeMarker(saved, { name }))
          }
          close={close}
        />
        <MoreButton more={more} expand={expand} />
        <button
          type="button"
          className="bare markerTrash"
          data-id={(source ? "visibility-" : "remove-") + m.key}
          aria-label={hidden ? undefined : "Remove"}
          data-agent-confirm={!hidden || undefined}
          disabled={blocked}
          onClick={remove}
        >
          {hidden ? "Restore" : <Icon name="trash" />}
        </button>
        <CloseButton close={close} />
      </div>
      <fieldset disabled={blocked} className="markerLine">
        {source ? (
          <small>{source}</small>
        ) : (
          <Choices
            label="Type"
            name="type"
            options={cueTypes}
            value={pads ? "hot" : type}
            choose={(next) => {
              showPads(next === "hot");
              if (next !== "hot" && next !== type)
                change({ memory: next === "cue", pad: null });
            }}
          />
        )}
        {(pads || m.slot != null) && (
          <PadChoice
            song={song}
            pad={m.slot}
            assign={
              source ? undefined : (pad) => edit(assignPad(song, saved[0], pad))
            }
          />
        )}
        <InkChoice
          ink={art.ink}
          change={(ink) => change({ art: { ...art, ink } })}
        />
      </fieldset>
      {more && (
        <fieldset disabled={blocked} className="markerMore">
          <NoteCard
            inline
            text={m.note ?? ""}
            save={({ text }) => save(changeMarker(saved, { note: text }))}
          />
          <IconChoice
            value={art}
            place={place}
            apply={(art) => change({ art })}
          />
          <MarkerFlag marker={m} apply={(art) => change({ art })} />
          <MarkerRow label="Show">
            <Choices
              label="Show"
              name="show"
              options={{ always: "Always", hover: "On hover" }}
              value={m.hover ? "hover" : "always"}
              choose={(when) => change({ hover: when === "hover" })}
            />
          </MarkerRow>
          {!source && (
            <MarkerRow label="End">
              <Stepper at={m.end} label="End" step={stepEnd} />
              {m.end != null && (
                <button
                  type="button"
                  aria-label="Clear end"
                  onClick={() => change({ end: null })}
                >
                  Clear
                </button>
              )}
            </MarkerRow>
          )}
          {!source && m.slot != null && (
            <label className="check">
              <input
                type="checkbox"
                data-id="also-memory"
                checked={m.memory}
                onChange={(e) => change({ memory: e.target.checked })}
              />
              Memory cue
            </label>
          )}
          {original}
          {go}
          {sampler}
        </fieldset>
      )}
    </div>
  );
}
