import { Row, label } from "../settings-rows";
import { choose, useChoices } from "./choices";
import { useAssistantSession } from "./session";

const modes = [
  ["auto", "Auto-allow"],
  ["ask", "Ask every time"],
  ["off", "Off"],
] as const;

/** Only for a signed-in member with the assistant. Out of agents' reach, and
 * Ask can't change it either. */
export function AssistantOptions() {
  const owner = useAssistantSession();
  return owner ? <Options member={owner.member} /> : null;
}
function Options({ member }: { member: string }) {
  const { mode, audio, saved } = useChoices(member);
  return (
    <>
      <Row id="assistant">
        <section
          className="obsOutput"
          data-id="assistant-control"
          data-agent-secret
        >
          <div className="obsHead">
            <div>
              <h3>{label("assistant")}</h3>
            </div>
            <div role="radiogroup" aria-label="What Ask may do">
              {modes.map(([key, name]) => (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  data-id={"assistant-mode-" + key}
                  aria-checked={mode === key}
                  className={mode === key ? "primary" : ""}
                  onClick={() => choose(member, { mode: key })}
                >
                  {name}
                </button>
              ))}
            </div>
          </div>
        </section>
      </Row>
      <Row id="assistant.audio">
        <label data-agent-secret>
          <span>
            {label("assistant.audio")}
            <small>Sends short track excerpts to OpenAI</small>
          </span>
          <input
            type="checkbox"
            data-id="assistant-audio"
            checked={audio && mode !== "off"}
            disabled={mode === "off"}
            onChange={(e) => choose(member, { audio: e.currentTarget.checked })}
          />
        </label>
      </Row>
      {!saved && (
        <p role="alert">
          Couldn’t save this. It lasts until you close Selecta.
        </p>
      )}
    </>
  );
}
