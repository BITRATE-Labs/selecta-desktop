import { useState } from "react";
import { timeLabel, type Take, complain } from "./api";
import { Icon } from "./icons";
import { notifyRecordingChange } from "./set-history";
import { localStorage } from "./window-storage";

type Recording = {
  name: string;
  info: Pick<Take["info"], "frames" | "started">;
};

// Recording names are file keys used by replay, clips and sharing. Keep the
// display title with this profile, including when its Takes folder is offline.
function key(take: Recording) {
  return [
    "selecta-take-title-v1",
    take.name,
    take.info.started ?? 0,
    take.info.frames,
  ].join("/");
}

export function takeTitle(take: Recording) {
  try {
    return localStorage.getItem(key(take))?.trim() || "";
  } catch {
    return "";
  }
}
export function displayTitle(take: Recording) {
  return takeTitle(take) || timeLabel(take.name, take.info.started);
}

export function RecordingTitle({ take }: { take: Recording }) {
  const [title, update] = useState(() => takeTitle(take));
  const [draft, edit] = useState<string>();
  const date = timeLabel(take.name, take.info.started);
  function save() {
    const next = draft?.trim() ?? "";
    try {
      if (next) localStorage.setItem(key(take), next);
      else localStorage.removeItem(key(take));
      update(next);
      notifyRecordingChange();
      edit(undefined);
    } catch {
      complain("Couldn’t save the recording name.");
    }
  }
  return draft === undefined ? (
    <span className="recordingTitle">
      <span data-hint-clip dir="auto">
        {title || date}
      </span>
      <button
        type="button"
        data-id={"rename-" + take.name}
        aria-label="Rename recording"
        data-hint="Rename recording"
        onClick={() => edit(title)}
      >
        <Icon name="pencil" size={14} />
      </button>
      {title && <small>{date}</small>}
    </span>
  ) : (
    <span className="recordingTitle">
      <input
        aria-label="Recording name"
        autoFocus
        maxLength={128}
        value={draft}
        placeholder={date}
        onChange={(e) => edit(e.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape" || event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            if (event.key === "Enter") save();
            else edit(undefined);
          }
        }}
      />
      <button type="button" className="primary" onClick={save}>
        Save
      </button>
      <button type="button" onClick={() => edit(undefined)}>
        Cancel
      </button>
    </span>
  );
}
