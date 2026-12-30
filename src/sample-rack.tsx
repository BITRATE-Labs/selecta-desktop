import { mayEditMixer } from "./room-control";
import { PhysicalRange } from "./physical";
import {
  act,
  hasInputs,
  issue,
  slide,
  type Snapshot,
  type SamplePad,
  type Side,
} from "./api";
import { Icon } from "./icons";

function canPreview(s: Snapshot, room: boolean, shared: boolean) {
  const idle =
    !hasInputs(s.audio) &&
    !room &&
    !shared &&
    !s.view.board.sampler?.mask &&
    !s.view.board.decks.some((d) => d.playing);
  return s.audio.running && (s.audio.separate || idle);
}

export function selectedPad(s: Snapshot, index: number) {
  const group = s.room?.group;
  const room = !!group;
  const shared = s.room?.role !== "solo" && !room;
  const slots: SamplePad[] = group?.samples ?? s.samples ?? [];
  const page = index >> 3;
  const assigned = slots.find((slot) => slot.index === index);
  const preview = s.audition != null;
  const playing = !!(
    s.view.board.sampler?.mask && s.view.board.sampler.mask & (1 << index)
  );
  return {
    room,
    shared,
    slots,
    nameLimit: group && (group.network?.minor ?? 24) < 24 ? 32 : 120,
    index,
    page,
    assigned,
    preview,
    playing,
    listen: canPreview(s, room, shared),
    separate: s.audio.separate,
    hasPermission: !shared && mayEditMixer(s),
  };
}

type Target = ReturnType<typeof selectedPad>;
export type PadAction = "save" | "clear" | "unlink";
type EditState = {
  target: Target;
  tooLong: boolean;
  confirm: boolean;
};
type EditButtons = EditState & {
  pending: boolean;
  save: (action?: PadAction) => Promise<void>;
};

function PreviewButton({
  target: { separate, preview, listen },
  unavailable,
  play,
}: {
  target: Target;
  unavailable: boolean;
  play: () => Promise<void>;
}) {
  return (
    <button
      data-id="sample-preview"
      className={preview ? "on" : ""}
      disabled={unavailable || (!listen && !preview)}
      onClick={() => void play()}
      data-hint={
        separate ? "Listen in headphones" : "Listen on the idle stereo output"
      }
    >
      <Icon name={preview ? "stop" : separate ? "phones" : "play"} size={15} />
      {preview ? "Stop" : separate ? "Preview in cue" : "Preview"}
    </button>
  );
}

function PadNotice({
  target,
  confirm,
  tooLong,
  error,
  feedback,
  marker,
}: EditState & { error: string; feedback: string; marker?: string }) {
  const { hasPermission, shared, room, playing, listen } = target;
  if (error) return <span className="bad">{error}</span>;
  if (tooLong) return "Max 2 min 8 s";
  if (feedback) return <span className="good">{feedback}</span>;
  if (!hasPermission)
    return shared
      ? "Custom pads work in practice and private rooms."
      : "Take a deck to change room pads.";
  if (room && playing) return "Stop this pad before changing its sound.";
  if (confirm)
    return "Private track. The room gets only this cut and its name.";
  if (marker)
    return "This pad will follow the marker. Changing the range or name unlinks it.";
  if (!listen) return "Separate headphones are needed to preview during a mix.";
  return room && "The room can play this.";
}

type Actions = EditButtons & {
  unavailable: boolean;
  name: string;
  rename: (value: string) => void;
  play: () => Promise<void>;
  error: string;
  feedback: string;
  marker?: string;
};

export function SampleActions({
  target,
  unavailable,
  tooLong,
  pending,
  confirm,
  save,
  play,
  name,
  rename,
  error,
  feedback,
  marker,
}: Actions) {
  const { room, index, playing, hasPermission } = target;
  const shareText = confirm
    ? "Share private cut"
    : room
      ? "Share on pad"
      : "Save to pad";
  return (
    <>
      <div className="cutEditLine">
        <PreviewButton
          target={target}
          unavailable={unavailable || tooLong}
          play={play}
        />
        <input
          aria-label="Sample name"
          data-id="cut-name"
          data-hint={name || undefined}
          placeholder="Pad name"
          disabled={unavailable}
          value={name}
          onChange={(e) => rename(e.target.value)}
        />
        <button
          data-id="sample-save"
          className="primary"
          disabled={
            unavailable ||
            tooLong ||
            !name.trim() ||
            pending ||
            !hasPermission ||
            !!(room && playing)
          }
          onClick={() => void save()}
        >
          {pending ? "Saving…" : shareText + " " + (index + 1)}
        </button>
      </div>
      <div className="cutNotice" role="status">
        <PadNotice
          target={target}
          tooLong={tooLong}
          confirm={confirm}
          error={error}
          feedback={feedback}
          marker={marker}
        />
      </div>
    </>
  );
}

type RackProps = Pick<EditButtons, "target" | "pending" | "save"> & {
  s: Snapshot;
  deck: Side;
  sourceTitles: ReadonlyMap<string, string>;
  pick: (index: number) => void;
  reopen: (pad: SamplePad) => void;
};

function PadOptions({
  target,
  pending,
  save,
  sourceTitles,
  reopen,
}: Omit<RackProps, "s" | "deck" | "pick">) {
  const { assigned, hasPermission, room, playing } = target;
  return (
    <>
      {assigned && sourceTitles.has(assigned.cut.source) && (
        <button
          data-id="sample-reopen"
          className="bare"
          onClick={() => reopen(assigned)}
        >
          <Icon name="cut" size={14} />
          Edit cut
        </button>
      )}
      {assigned && hasPermission && !room && assigned.marker && (
        <button
          data-id="sample-unlink"
          className="bare"
          disabled={pending}
          onClick={() => void save("unlink")}
          data-hint="Keep this sound and stop following the marker"
        >
          <Icon name="link" size={14} />
          Unlink
        </button>
      )}
      {assigned && hasPermission && (
        <button
          data-id="sample-reset"
          className="bare"
          disabled={pending || !!(room && playing)}
          onClick={() => void save("clear")}
        >
          <Icon name="reset" size={14} />
          Clear pad
        </button>
      )}
    </>
  );
}

export function SampleRack({
  s,
  deck,
  target,
  pending,
  save,
  sourceTitles,
  pick,
  reopen,
}: RackProps) {
  const { room, shared, slots, page, index } = target;
  const channel = s.view.board.decks[deck];
  const monitor = s.view.phones.sampler;
  const sub = room ? "Room pads" : shared ? "Pads unavailable" : "My pads";
  return (
    <div className="cutBottom">
      <section className="cutRack">
        <div className="cutBar">
          <h3>{sub}</h3>
          <div className="cutSteps">
            {[0, 1].map((k) => (
              <button
                key={k}
                data-id={"sample-page-" + k}
                disabled={pending}
                aria-pressed={k === page}
                onClick={() => pick(k * 8)}
              >
                {k === 0 ? "1–8" : "9–16"}
              </button>
            ))}
          </div>
          <PadOptions
            target={target}
            pending={pending}
            save={save}
            sourceTitles={sourceTitles}
            reopen={reopen}
          />
        </div>
        <div className="targetPads">
          {Array.from({ length: 8 }, (_, n) => {
            const slot = page * 8 + n,
              pad = slots.find((p) => p.index === slot),
              label = pad?.name ?? "Empty";
            return (
              <button
                data-id={"target-" + slot}
                data-hint={pad?.name}
                key={slot}
                disabled={pending}
                aria-pressed={index === slot}
                onClick={() => pick(slot)}
                className={pad ? "customHit" : ""}
              >
                <small>{slot + 1}</small>
                <strong>
                  {pad?.failed
                    ? "Missing"
                    : pad && !pad.ready
                      ? room
                        ? "Sending…"
                        : "Loading…"
                      : label}
                </strong>
              </button>
            );
          })}
        </div>
      </section>
      <section className="cutOutput">
        <h3>Sampler mix</h3>
        <label>
          Level
          <PhysicalRange
            target="mix.samplelevel"
            aria-label="Sampler level"
            type="range"
            min="0"
            max="1"
            step=".001"
            value={s.view.board.sampler?.level ?? 0.55}
            onChange={(e) =>
              slide(deck, channel, "sample_level", +e.target.value)
            }
          />
        </label>
        <div>
          <button
            aria-label="Sampler headphone cue"
            aria-pressed={!!monitor}
            onClick={() => issue("phones", { op: "sample" })}
          >
            <Icon name="phones" size={15} />
            Cue
          </button>
          <button
            data-id="stop-samples"
            onClick={() => act(deck, channel, "sample", 0)}
          >
            <Icon name="stop" size={12} />
            Stop all
          </button>
        </div>
      </section>
    </div>
  );
}
