import { useEffect, useMemo, useRef, useState } from "react";
import { filterTracks, letter, type Song, type Side } from "./api";
import { displayKey, tempo } from "./music";
import { providerReference } from "./deck-drop";
import { Pop } from "./widgets";
import { Icon } from "./icons";
import "./quick-find.css";

export function QuickFind({
  songs,
  shown,
  close,
  load,
  available,
  camelot,
}: {
  songs: Song[];
  shown: Side[];
  close: () => void;
  load: (song: Song, side?: Side) => boolean | undefined;
  available: (side: Side) => boolean | undefined;
  camelot: boolean;
}) {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  const [q, search] = useState("");
  const [index, select] = useState(0);
  const [hint, note] = useState("");
  const rows = useMemo(
    () => filterTracks(songs, q, "", "", "").slice(0, 100),
    [songs, q],
  );
  const current = rows[index];
  function choose(t: Song, side?: Side) {
    if (t.unavailable && providerReference(t.id)) {
      close();
      load(t, side);
      return;
    }
    if (t.unavailable && !t.beatport) {
      note(t.unavailable);
      return;
    }
    if (load(t, side)) close();
    else if (!t.unavailable) note("Choose a deck below to replace its track.");
  }
  function move(n: number) {
    const i = Math.min(rows.length - 1, Math.max(0, n));
    if (i < 0) return;
    select(i);
    note("");
    document
      .getElementById("quick-hit-" + i)
      ?.scrollIntoView({ block: "nearest" });
  }
  return (
    <Pop title="Find and load" close={close} dismissOutside>
      <section className="quickFind">
        <label>
          <Icon name="search" />
          <input
            ref={field}
            type="search"
            aria-label="Search all tracks"
            placeholder="Title or artist"
            value={q}
            role="combobox"
            aria-expanded="true"
            aria-controls="quick-results"
            aria-activedescendant={current ? "quick-hit-" + index : undefined}
            onChange={(e) => {
              search(e.target.value);
              document.getElementById("quick-results")?.scrollTo(0, 0);
              select(0);
              note("");
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                move(index + (e.key === "ArrowDown" ? 1 : -1));
              }
              if (e.key === "Enter") {
                e.preventDefault();
                if (current && !e.repeat) choose(current);
              }
              if (e.altKey && /^[1-8]$/.test(e.key)) {
                e.preventDefault();
                const side = shown.find((i) => letter(i) === e.key);
                if (
                  current &&
                  side !== undefined &&
                  available(side) &&
                  !e.repeat
                )
                  choose(current, side);
              }
            }}
          />
        </label>
        <div role="listbox" id="quick-results" aria-label="Tracks">
          {rows.map((t, i) => (
            <button
              key={t.id}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={i === index}
              id={"quick-hit-" + i}
              className="bare"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                select(i);
                note("");
              }}
              onDoubleClick={() => choose(t)}
            >
              <span>
                <b>{t.title}</b>
                <small>{t.artist}</small>
              </span>
              {t.unavailable && (
                <small>
                  {providerReference(t.id) ??
                    (t.beatport ? "Beatport" : "Missing file")}
                </small>
              )}
              <small>{displayKey(t.key, camelot)}</small>
              <small>{t.tagged ? tempo(t.marks.bpm) : ""}</small>
            </button>
          ))}
          {!rows.length && <p>No matching tracks</p>}
        </div>
        {hint && <p role="status">{hint}</p>}
        <footer>
          <button
            className="primary"
            disabled={!current}
            onClick={() => current && choose(current)}
          >
            {current?.unavailable && providerReference(current.id)
              ? "Link audio"
              : current?.unavailable && current.beatport
                ? "Find on Beatport"
                : "Load"}{" "}
            <kbd>Enter</kbd>
          </button>
          <span>Deck</span>
          {shown.map((i) => (
            <button
              key={i}
              disabled={!current || !available(i)}
              aria-label={"Load on deck " + letter(i)}
              data-hint={"Load on deck " + letter(i) + " · Alt + " + letter(i)}
              onClick={() => current && choose(current, i)}
            >
              {letter(i)}
            </button>
          ))}
        </footer>
      </section>
    </Pop>
  );
}
