import { useEffect, useState } from "react";
import { Empty } from "./empty";
import { complain, songMap, type Library, type Snapshot } from "./api";
import { ClipEditor } from "./clip-editor";
import { Pop } from "./pop";
import { RecordingTitle } from "./recording-title";
import { readRecordedSet } from "./recordings";
import { ReviewTracks } from "./review-tracks";
import { labelSet, type SessionTake } from "./session-label";
import { initialSet, readSets } from "./set-history";
import { useReviewRange } from "./review-range";
import { localStorage } from "./window-storage";

type ListProps = {
  take: SessionTake;
  lib: Pick<Library, "songs">;
  jump: (at: number) => void;
};

export function AudioTracklist({ take, lib, jump }: ListProps) {
  const { range, select, saveRange: change } = useReviewRange(take);
  const set = range.set === true;
  function mark() {
    try {
      labelSet(localStorage, take, set ? "Practice" : "Performance");
      change(initialSet(take, readSets()));
    } catch (e) {
      complain(e);
    }
  }
  return (
    <div className="audioTracklist">
      <div>
        <RecordingTitle take={take} />
        <button
          type="button"
          aria-pressed={set}
          className={set ? "on" : ""}
          onClick={mark}
        >
          {set ? "Set" : "Mark as set"}
        </button>
      </div>
      {take.passages.length ? (
        <ReviewTracks
          meta={take}
          range={range}
          choice={select}
          onSave={change}
          songs={songMap(lib.songs)}
          player={jump}
          trackChanges={false}
        />
      ) : (
        <Empty icon="playlist" name="No tracklist saved" />
      )}
    </div>
  );
}

export function WavReview({
  name,
  lib,
  s,
  close,
}: {
  name: string;
  lib: Library;
  s: Snapshot;
  close: () => void;
}) {
  const [take, set] = useState<SessionTake>();
  const [error, fail] = useState("");
  const [frame, jump] = useState<number>();
  useEffect(() => {
    let waiting = true;
    void readRecordedSet(name).then(
      (result) => {
        if (!waiting) return;
        if (result) set(result);
        else fail("This recording isn't available.");
      },
      () => {
        if (waiting) fail("Couldn’t read the saved tracklist.");
      },
    );
    return () => {
      waiting = false;
    };
  }, [name]);
  if (frame !== undefined)
    return (
      <ClipEditor s={s} name={name} at={frame} close={() => jump(undefined)} />
    );
  return (
    <Pop title="Review recording" close={close}>
      {take ? (
        <AudioTracklist key={take.name} take={take} lib={lib} jump={jump} />
      ) : (
        <Empty
          state={error ? "failed" : "busy"}
          name={error || "Opening recording…"}
        />
      )}
      {take && (
        <div className="roomButtons">
          <button onClick={() => jump(0)}>Open audio</button>
        </div>
      )}
    </Pop>
  );
}
