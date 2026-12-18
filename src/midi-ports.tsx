import { useState } from "react";
import { send, type Midi } from "./api";
type Endpoint = { label: string; id: string };
type Choices = {
  inputs: Endpoint[];
  outputs: Endpoint[];
  selected: { input: Endpoint | null; output: Endpoint | null };
};
function portOptions(list: Endpoint[]) {
  return list.map((p, i) => (
    <option key={p.id} value={i}>
      {list.filter((other) => other.label === p.label).length > 1
        ? p.label + " · Port " + (i + 1)
        : p.label}
    </option>
  ));
}
export function MidiPorts({ m }: { m: Midi }) {
  const [choices, show] = useState<Choices>();
  const [input, pick] = useState(-1);
  const [output, light] = useState(-1);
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
        input: choices.inputs[input] ?? null,
        output: choices.outputs[output] ?? null,
      };
      await send("midi_patch", { patch });
      show({ ...choices, selected: patch });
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
        Use this when Windows shows several controllers or a different name.
        Select only the FLX10. The same ports will be used next time.
      </p>
      {choices && (
        <>
          <div className="portPair">
            <label>
              FLX10 input
              <select
                value={input}
                data-id="midi-in"
                disabled={busy}
                onChange={(e) => {
                  pick(+e.target.value);
                  light(-1);
                  say("");
                }}
              >
                <option value="-1">Find one DDJ-FLX10</option>
                {input === -2 && (
                  <option value="-2" disabled>
                    Disconnected · {choices.selected.input?.label}
                  </option>
                )}
                {portOptions(choices.inputs)}
              </select>
            </label>
            <label>
              Lights and jog screens
              <select
                value={output}
                data-id="midi-out"
                disabled={input < 0 || busy}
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
                {input >= 0 && portOptions(choices.outputs)}
              </select>
            </label>
          </div>
          {!m.settings.automatic ? (
            <p>Turn on Auto-connect to use the FLX10 profile.</p>
          ) : output >= 0 && !m.settings.feedback ? (
            <p>Turn on Lights &amp; jog screens to send feedback.</p>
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
          disabled={busy || !choices || input < -1 || output < -1}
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
