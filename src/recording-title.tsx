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
  const [editing, edit] = useState(false);
  const date = timeLabel(take.name, take.info.started);
  if (editing)
    return (
      <TitleInput
        take={take}
        done={() => {
          update(takeTitle(take));
          edit(false);
        }}
      />
    );
  return (
    <span className="recordingTitle">
      <span data-hint-clip dir="auto">
        {title || date}
      </span>
      <button
        type="button"
        data-id={"rename-" + take.name}
        aria-label="Rename recording"
        data-hint="Rename recording"
        onClick={() => edit(true)}
      >
        <Icon name="pencil" size={14} />
      </button>
      {title && <small>{date}</small>}
    </span>
  );
}

export function TitleInput({
  take,
  done,
}: {
  take: Recording;
  done: () => void;
}) {
  const [draft, edit] = useState(() => takeTitle(take));
  function save() {
    const next = draft.trim();
    try {
      if (next) localStorage.setItem(key(take), next);
      else localStorage.removeItem(key(take));
      notifyRecordingChange();
      done();
    } catch {
      complain("Couldn’t save the recording name.");
    }
  }
  return (
    <span className="recordingTitle">
      <input
        aria-label="Recording name"
        autoFocus
        maxLength={128}
        value={draft}
        placeholder={timeLabel(take.name, take.info.started)}
        onChange={(e) => edit(e.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape" || event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            if (event.key === "Enter") save();
            else done();
          }
        }}
      />
      <button type="button" className="primary" onClick={save}>
        Save
      </button>
      <button type="button" onClick={done}>
        Cancel
      </button>
    </span>
  );
}
