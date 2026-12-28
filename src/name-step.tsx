// The big centred DJ-name field. No app imports, so the web listener
// (web/src) uses the same component; see welcome.css for its look.
import { localStorage } from "./window-storage.ts";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { djName, nameLimit } from "./shell-rules";

// The same name the room code has always sent with "room" and "join".
export function savedName() {
  try {
    return localStorage.getItem("selecta-room-name") || "";
  } catch {
    return "";
  }
}
export function saveName(name: string) {
  try {
    localStorage.setItem("selecta-room-name", name);
    window.dispatchEvent(new Event("selecta-profile"));
  } catch {
    /* optional */
  }
}

function nameDescription(welcome: boolean, lead?: string) {
  if (welcome) return;
  return lead ? "welcome-lead welcome-hint" : "welcome-hint";
}

export function NameStep({
  lead,
  done,
  skip,
  back,
  hint = "Other DJs see this name.",
  keep = true,
  customize,
  children,
  saving = false,
  submitLabel,
}: {
  lead?: string;
  done: (name: string) => void;
  // Gets the typed name, which is not saved.
  skip?: (name: string) => void;
  back?: () => void;
  hint?: string;
  // The web listener stores nothing between visits.
  keep?: boolean;
  // First launch allows a blank name on either path. Rooms require a name.
  customize?: (name: string) => void;
  children?: ReactNode;
  saving?: boolean;
  submitLabel?: string;
}) {
  const [value, type] = useState(keep ? savedName : "");
  const name = djName(value);
  // A dialog may open after this mounts. Focus once it has settled.
  useEffect(() => {
    const t = window.setTimeout(() =>
      document.querySelector<HTMLInputElement>(".welcomeName")?.focus(),
    );
    return () => window.clearTimeout(t);
  }, []);
  return (
    <form
      className={customize ? "welcome setupWelcome" : "welcome"}
      onKeyDown={(e) => {
        // Return to the previous step instead of closing the room dialog.
        if (e.key === "Escape" && back) {
          e.preventDefault();
          back();
        }
      }}
      onSubmit={(e) => {
        e.preventDefault();
        if (saving || (!name && !customize)) return;
        if (keep) saveName(name);
        done(name);
      }}
    >
      {lead && <p id="welcome-lead">{lead}</p>}
      <input
        className="welcomeName"
        data-id="welcome-name"
        aria-label="DJ name"
        aria-describedby={nameDescription(!!customize, lead)}
        placeholder="Your DJ name"
        autoComplete="nickname"
        spellCheck={false}
        maxLength={nameLimit}
        value={value}
        // 12 is the length of the placeholder.
        style={{ "--chars": Math.max(value.length || 12, 9) } as CSSProperties}
        onChange={(e) => type(e.target.value)}
      />
      {!customize && <p id="welcome-hint">{hint}</p>}
      {children}
      <div className="welcomeActions">
        {skip && (
          <button type="button" className="bare" onClick={() => skip(name)}>
            Just listen
          </button>
        )}
        <button
          className="primary"
          type="submit"
          disabled={saving || (!name && !customize)}
        >
          {submitLabel ?? (customize ? "Open decks" : "Continue")}
        </button>
        {customize && (
          <button
            type="button"
            className="bare"
            disabled={saving}
            onClick={() => customize(name)}
          >
            Customize
          </button>
        )}
      </div>
    </form>
  );
}
