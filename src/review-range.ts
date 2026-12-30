import { useCallback, useMemo, useState } from "react";
import type { Review } from "./api";
import {
  initialSet,
  previewFullRecording,
  readSets,
  type SetDraft,
} from "./set-history";

export type RangeChoice = {
  saved: SetDraft;
  full: boolean;
  choose: (full: boolean) => void;
};

export function useReviewRange(
  meta: Pick<Review, "name" | "info" | "passages">,
) {
  const [changed, change] = useState<SetDraft>();
  const [choice, choose] = useState<boolean>();
  const saved = useMemo(() => {
    if (changed) return changed;
    try {
      return initialSet(meta, readSets());
    } catch {
      return initialSet(meta, []);
    }
  }, [changed, meta]);
  const select = useMemo(() => {
    if (!saved.start && saved.end === saved.frames) return;
    return {
      saved,
      full: choice ?? previewFullRecording(saved, meta.passages),
      choose,
    };
  }, [saved, choice, meta.passages]);
  const range = useMemo(
    () =>
      select?.full
        ? { ...saved, start: 0, end: saved.frames, verified: undefined }
        : saved,
    [select, saved],
  );
  const saveRange = useCallback((next: SetDraft) => {
    change(next);
    choose(false);
  }, []);
  return { range, select, saveRange };
}
