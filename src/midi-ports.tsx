import { useState } from "react";
import { send, type Midi, type MidiModel } from "./api";
type Endpoint = { label: string; id: string };
type Choices = {
  inputs: Endpoint[];
  outputs: Endpoint[];
  models: (MidiModel | null)[];
  lightModels: (MidiModel | null)[];
  selected: {
    model: MidiModel | null;
    input: Endpoint | null;
    output: Endpoint | null;
  };
};
function portOptions(list: Endpoint[], blocked?: (i: number) => boolean) {
  return list.map((p, i) => (
    <option key={p.id} value={i} disabled={blocked?.(i)}>
      {list.filter((other) => other.label === p.label).length > 1
        ? p.label + " · Port " + (i + 1)
        : p.label}
    </option>
  ));
}
export function MidiPorts({ m, onApply }: { m: Midi; onApply: () => void }) {
  const [choices, show] = useState<Choices>();
  const [input, pick] = useState(-1);
  const [output, light] = useState(-1);
  const [profile, choose] = useState<MidiModel | "">("");
  const detected = choices?.models[input];
  const model = input < 0 ? null : detected || profile || null;
  const lightModel = choices?.lightModels[output];
  const [error, fail] = useState("");
  const [saved, say] = useState("");
  const [busy, block] = useState(false);
  async function refresh() {
    try {
      block(true);
      fail("");
      say("");
      const choices = await send<Choices>("midi_ports");
      const index = (p: Endpoint | null, ports: Endpoint[]) => {
        if (!p) return -1;
        const i = ports.findIndex((v) => v.id === p.id);
        return i === -1 ? -2 : i;
      };
      choose(choices.selected.model ?? (choices.selected.input ? "FLX10" : ""));
      pick(index(choices.selected.input, choices.inputs));
      light(index(choices.selected.output, choices.outputs));
      show(choices);
    } catch (e) {
      fail(String(e));
    } finally {
      block(false);
    }
  }
  async function apply() {
    if (!choices) return;
    try {
      block(true);
      fail("");
      say("");
      const patch = {
        model,
        input: choices.inputs[input] ?? null,
        output: choices.outputs[output] ?? null,
      };
      await send("midi_patch", { patch });
      show({ ...choices, selected: patch });
      onApply();
      say(
        patch.input
          ? "Saved this input and light setting."
          : "Automatic port selection restored.",
      );
    } catch (e) {
      fail(String(e));
    } finally {
      block(false);
    }
  }
  return (
    <details
      className="midiPorts"
      onToggle={(e) => {
        if (e.currentTarget.open) void refresh();
      }}
    >
      <summary data-id="midi-ports">
        MIDI ports{m.pinned ? " · Custom" : ""}
      </summary>
      <p>
        Auto-connect looks for one DDJ-FLX4, FLX6, FLX6-GT or FLX10. Choose a
        port if you have more than one. Other controllers can use MIDI Learn.
      </p>
      {choices && (
        <>
          <div className="portPair">
            <label>
              Controller input
              <select
                value={input}
                data-id="midi-in"
                disabled={busy}
                onChange={(e) => {
                  pick(+e.target.value);
                  choose("");
                  light(-1);
                  say("");
                }}
              >
                <option value="-1">Auto-detect</option>
                {input === -2 && (
                  <option value="-2" disabled>
                    Disconnected · {choices.selected.input?.label}
                  </option>
                )}
                {portOptions(choices.inputs)}
              </select>
            </label>
            {input >= 0 && !detected && (
              <label>
                Controller model
                <select
                  data-id="midi-model"
                  value={profile}
                  disabled={busy}
                  onChange={(e) => {
                    choose(e.target.value as MidiModel);
                    light(-1);
                    say("");
                  }}
                >
                  <option value="" disabled>
                    Choose model
                  </option>
                  <option value="FLX4">DDJ-FLX4</option>
                  <option value="FLX6">DDJ-FLX6 / GT</option>
                  <option value="FLX10">DDJ-FLX10</option>
                </select>
              </label>
            )}
            <label>
              {model === "FLX10" ? "Lights and jog screens" : "Light output"}
              <select
                value={output}
                data-id="midi-out"
                disabled={!model || busy}
                onChange={(e) => {
                  light(+e.target.value);
                  say("");
                }}
              >
                <option value="-1">
                  {input === -1 ? "Match automatically" : "Input only"}
                </option>
                {output === -2 && (
                  <option value="-2" disabled>
                    Disconnected · {choices.selected.output?.label}
                  </option>
                )}
                {input >= 0 &&
                  portOptions(
                    choices.outputs,
                    (i) =>
                      !!choices.lightModels[i] &&
                      choices.lightModels[i] !== model,
                  )}
              </select>
            </label>
          </div>
          {!m.settings.automatic ? (
            <p>Turn on Auto-connect to use this profile.</p>
          ) : output >= 0 && !m.settings.feedback ? (
            <p>Turn on controller lights to send feedback.</p>
          ) : (
            output >= 0 && (
              <p>
                Feedback sends MIDI messages. Check the destination before
                applying.
              </p>
            )
          )}
        </>
      )}
      <div className="checkPattern">
        <button disabled={busy} onClick={refresh}>
          Refresh
        </button>
        <button
          disabled={
            busy ||
            !choices ||
            input < -1 ||
            output < -1 ||
            (input >= 0 && !model) ||
            (!!lightModel && lightModel !== model)
          }
          data-id="midi-save-ports"
          onClick={apply}
        >
          Apply ports
        </button>
        {saved && <small role="status">{saved}</small>}
      </div>
      {error && <p className="bad">{error}</p>}
    </details>
  );
}
