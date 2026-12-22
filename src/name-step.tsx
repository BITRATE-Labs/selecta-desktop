// The big centred DJ-name field. No app imports, so the web listener
// (web/src) uses the same component; see welcome.css for its look.
import { useEffect, useState, type CSSProperties } from "react";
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

export function NameStep({
  lead,
  done,
  skip,
  back,
  hint = "Other DJs see this name.",
  keep = true,
}: {
  lead: string;
  done: (name: string) => void;
  skip?: () => void;
  back?: () => void;
  hint?: string;
  // The web listener stores nothing between visits.
  keep?: boolean;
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
      className="welcome"
      onKeyDown={(e) => {
        // Return to the previous step instead of closing the room dialog.
        if (e.key === "Escape" && back) {
          e.preventDefault();
          back();
        }
      }}
      onSubmit={(e) => {
        e.preventDefault();
        if (!name) return;
        if (keep) saveName(name);
        done(name);
      }}
    >
      <p id="welcome-lead">{lead}</p>
      <input
        className="welcomeName"
        data-id="welcome-name"
        aria-label="DJ name"
        aria-describedby="welcome-lead welcome-hint"
        placeholder="Your DJ name"
        autoComplete="nickname"
        spellCheck={false}
        maxLength={nameLimit}
        value={value}
        style={{ "--chars": Math.max(value.length, 9) } as CSSProperties}
        onChange={(e) => type(e.target.value)}
      />
      <p id="welcome-hint">{hint}</p>
      <div className="welcomeActions">
        {skip && (
          <button type="button" className="bare" onClick={skip}>
            Just listen
          </button>
        )}
        <button className="primary" type="submit" disabled={!name}>
          Continue
        </button>
      </div>
    </form>
  );
}
