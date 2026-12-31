import { creditOf } from "./display-credits";
import type { LoadReplacement } from "./deck-load";
import { isComputer } from "./computer-rows";
import { computerLoad } from "./computers";
import { resolveRow, rowSource } from "./rekordbox";
import { useState, useEffect } from "react";
import {
  type Snapshot,
  type Song,
  type Side,
  send,
  complain,
  letter,
} from "./api";
import { Pop } from "./widgets";

type Ask = {
  song: Song;
  i: Side;
  invite: string;
  before: number;
  emptyOnly?: boolean;
  smart?: boolean;
  replace?: LoadReplacement;
  epoch?: number;
  startAtZero?: boolean;
  confirmed?: (id?: string | null) => void;
};
export function ConfirmShare({ s }: { s: Snapshot }) {
  const [reveal, setReveal] = useState<Ask>();
  const [ask, set] = useState<Ask>();
  const [checked, mark] = useState<{
    step: Ask;
    edit?: string;
    problem?: string;
  }>();
  useEffect(() => {
    if (ask?.epoch === undefined) return;
    let stale = false;
    void resolveRow(ask.song.id, ask.epoch).then(
      (row) => {
        if (!stale) mark({ step: ask, edit: row.id });
      },
      (problem) => {
        if (!stale) mark({ step: ask, problem: String(problem) });
      },
    );
    return () => {
      stale = true;
    };
  }, [ask]);
  useEffect(() => {
    function open(event: Event) {
      set((prompt) => prompt ?? (event as CustomEvent<Ask>).detail);
    }
    window.addEventListener("share-edit", open);
    return () => window.removeEventListener("share-edit", open);
  }, []);
  const roomKey = s.room?.invite;
  useEffect(
    () => set((prompt) => (prompt?.invite === roomKey ? prompt : undefined)),
    [roomKey],
  );
  if (!ask || s.room?.invite !== ask.invite) return null;
  const { song, i } = ask;
  const exact =
    ask.epoch === undefined
      ? song.id
      : checked?.step === ask
        ? checked.edit
        : undefined;
  const close = () => set(undefined);
  return (
    <Pop title="Load in this room?" close={close}>
      <p>
        <strong>{creditOf(song).title}</strong> · Deck {letter(i)}
      </p>
      <p>
        Anyone in the room can hear and record the audio. DJs see the waveform,
        BPM and key. The library lock stays on.
      </p>
      <label className="check">
        <input
          type="checkbox"
          data-id="share-track-title"
          checked={reveal === ask}
          onChange={(e) => setReveal(e.target.checked ? ask : undefined)}
        />
        Show title and artist for this load
      </label>
      {!exact && (
        <p role="status">
          {(checked?.step === ask && checked.problem) ||
            "Checking the local file…"}
        </p>
      )}
      <div className="roomButtons">
        <button data-id="keep-private" onClick={close}>
          Cancel
        </button>
        <button
          data-id="share-once"
          disabled={!s.room.online || !exact}
          className="primary"
          onClick={() => {
            if (!exact) return;
            close();
            const permission = {
              allowRoom: ask.invite,
              showTitle: reveal === ask,
            };
            const load = async () => {
              if (isComputer(song.id)) {
                return computerLoad(song, {
                  side: i,
                  before: ask.before,
                  emptyOnly: ask.emptyOnly,
                  smart: ask.smart,
                  replace: !!ask.replace,
                  offMasterOnly: ask.replace?.offMasterOnly,
                  muteOnLoad: !!ask.replace?.mute,
                  ...permission,
                });
              }
              if (rowSource(song.id))
                return send<string | null>("pick_native", {
                  side: i,
                  key: song.id,
                  epoch: ask.epoch,
                  before: ask.before,
                  emptyOnly: ask.emptyOnly,
                  smart: ask.smart,
                  replace: !!ask.replace,
                  offMasterOnly: ask.replace?.offMasterOnly,
                  muteOnLoad: !!ask.replace?.mute,
                  startAtZero: ask.startAtZero,
                  allowEdit: exact,
                  ...permission,
                });
              await send("control", {
                ...permission,
                allowEdit: song.id,
                change: {
                  side: i,
                  op: "select",
                  id: song.id,
                  empty_only: ask.emptyOnly,
                  smart_before: ask.smart ? ask.before : undefined,
                  replace_before: ask.replace?.before,
                  off_master_only: ask.replace?.offMasterOnly,
                  mute_on_load: !!ask.replace?.mute,
                  start_at_zero: ask.startAtZero,
                },
              });
              window.dispatchEvent(new Event("desk-changed"));
              return song.id;
            };
            void load()
              .then((id) => ask.confirmed?.(id))
              .catch(complain);
          }}
        >
          Share once and load
        </button>
      </div>
    </Pop>
  );
}
