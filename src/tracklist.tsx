import { memo, useEffect, useState } from "react";
import { clock, HZ, letter, send, type Review, type Song } from "./api";
import { Icon } from "./icons";
import { Pop } from "./widgets";
import "./tracklist.css";

type PublicTracklist = {
  version: 1;
  sampleRate: 48000;
  frames: number;
  entries: { label: string; start: number; end: number }[];
};

function point(text: string, fallback: number) {
  const value = text.trim();
  if (!value) return fallback;
  if (/^\d+f$/i.test(value)) return Number(value.slice(0, -1));
  const m = /^(?:(\d+):)?(\d+)(?:\.(\d{1,6}))?$/.exec(value);
  if (!m || (m[1] && Number(m[2]) >= 60)) return NaN;
  return Math.round(
    (Number(m[1] ?? 0) * 60 + Number(m[2]) + Number("0." + (m[3] ?? "0"))) * HZ,
  );
}

function Preview({ data, zero }: { data: PublicTracklist; zero: number }) {
  const lanes: number[] = [];
  const colors = new Map<string, number>();
  const rows = data.entries.map((entry) => {
    let lane = lanes.findIndex((end) => end <= entry.start);
    if (lane === -1) lane = lanes.length;
    lanes[lane] = entry.end;
    if (!colors.has(entry.label)) colors.set(entry.label, colors.size % 4);
    return { ...entry, lane, color: colors.get(entry.label) };
  });
  return (
    <>
      <p>
        Copy these labels and times to paste into VRDex, or save a file. Your
        recording stays on this computer.
      </p>
      <div className="tlRange">
        <span>
          00:00{" "}
          {zero > 0 && (
            <small>starts at {clock(zero, true)} in your recording</small>
          )}
        </span>
        <b>{clock(data.frames, true)}</b>
      </div>
      <div
        className="tlPlot"
        aria-hidden="true"
        style={{ height: lanes.length * 18 + 8 }}
      >
        {rows.map((r, i) => (
          <span
            key={i}
            data-swatch={r.color}
            style={{
              left: (r.start / data.frames) * 100 + "%",
              width: ((r.end - r.start) / data.frames) * 100 + "%",
              top: 4 + 18 * r.lane,
            }}
          />
        ))}
      </div>
      <ol className="tlPreview tlList">
        {rows.map((r, i) => (
          <li key={i}>
            <i data-swatch={r.color} />
            <b dir="auto">{r.label}</b>
            <span>
              {clock(r.start, true)} → {clock(r.end, true)}
            </span>
          </li>
        ))}
      </ol>
      <details className="tlJson">
        <summary>
          View JSON · v1 · 48 kHz · {data.frames.toLocaleString()} frames
        </summary>
        <pre>{JSON.stringify(data, null, 2)}</pre>
      </details>
    </>
  );
}

type Props = { meta: Review; songs: Map<string, Song>; close: () => void };

function titleFor(meta: Review, songs: Map<string, Song>, id: string) {
  return (
    songs.get(id)?.title ||
    meta.notes?.tracks.find((t) => t.id === id)?.title ||
    "Unknown track"
  );
}

export const Tracklist = memo(function Tracklist({
  meta,
  songs,
  close,
}: Props) {
  const key = meta.name;
  const [indices, allow] = useState<number[]>();
  const [labels, edit] = useState<Record<string, string>>({});
  const [excluded, exclude] = useState<Set<number>>(new Set());
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [trim, setTrim] = useState(false);
  const [error, fail] = useState("");
  const [busy, working] = useState(false);
  const [preview, show] = useState<PublicTracklist>();
  const [path, saved] = useState("");
  const [copied, copy] = useState<"path" | "json">();
  useEffect(() => {
    let keep = true;
    send<number[]>("tracklist_sources", { key }).then(
      (p) => {
        if (keep) allow(p);
      },
      (e) => {
        if (keep) fail(String(e));
      },
    );
    return () => {
      keep = false;
    };
  }, [key]);
  const frames = meta.info.frames;
  const start = trim ? point(first, 0) : 0;
  const end = trim ? point(last, frames) : frames;
  const valid =
    Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    start >= 0 &&
    start < end &&
    end <= frames;
  const groups = new Map<string, number[]>();
  const choices: { index: number; label: string }[] = [];
  for (const index of indices ?? []) {
    const p = meta.passages[index];
    if (!valid || p.start >= end || p.end <= start) continue;
    if (!groups.has(p.id)) groups.set(p.id, []);
    groups.get(p.id)!.push(index);
    const label = labels[p.id]?.trim();
    if (label && !excluded.has(index)) choices.push({ index, label });
  }
  async function copyJson() {
    if (!preview || busy) return;
    working(true);
    copy(undefined);
    fail("");
    try {
      const text = await send<string>("tracklist_copy", {
        key,
        draft: { start, end, choices },
        preview,
      });
      try {
        await navigator.clipboard.writeText(text);
        copy("json");
      } catch {
        fail("Couldn’t copy the tracklist. Use the JSON file instead.");
      }
    } catch (e) {
      fail(String(e));
    } finally {
      working(false);
    }
  }
  const copyButton = (
    <button disabled={busy} data-id="tracklist-copy" onClick={copyJson}>
      <Icon name="copy" size={14} />
      {copied === "json" ? "JSON copied" : "Copy JSON"}
    </button>
  );
  async function review() {
    working(true);
    fail("");
    try {
      const draft = { start, end, choices };
      if (preview)
        saved(await send<string>("tracklist_save", { key, draft, preview }));
      else
        show(await send<PublicTracklist>("tracklist_preview", { key, draft }));
    } catch (e) {
      fail(String(e));
    } finally {
      working(false);
    }
  }
  const message = !valid
    ? "Enter times within this recording."
    : indices && !groups.size
      ? "No shareable passages in this range."
      : choices.length > 512
        ? "Choose up to 512 passages."
        : "";
  return (
    <Pop
      title={
        path
          ? "Tracklist saved"
          : preview
            ? "Review tracklist"
            : "Export tracklist"
      }
      close={close}
    >
      <div className="tracklist">
        {path ? (
          <div className="tlSaved">
            <p>
              This JSON file is ready to attach to a recording on VRDex. Nothing
              was uploaded.
            </p>
            <input
              readOnly
              data-id="tracklist-path"
              value={path}
              onFocus={(e) => e.currentTarget.select()}
              aria-label="Tracklist file"
            />
            <div className="tlActions">
              {copyButton}
              <button
                disabled={busy}
                onClick={async () => {
                  copy(undefined);
                  fail("");
                  try {
                    await navigator.clipboard.writeText(path);
                    copy("path");
                  } catch {
                    fail("Select the path and use Ctrl+C.");
                  }
                }}
              >
                <Icon name="copy" size={14} />
                {copied === "path" ? "Path copied" : "Copy path"}
              </button>
              <button
                className="primary"
                data-id="tracklist-done"
                onClick={close}
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <>
            {preview ? (
              <Preview data={preview} zero={start} />
            ) : (
              <>
                <p>
                  Type a public label for each track you want to share. Leave a
                  label blank to skip that track.
                </p>
                <div className="tlRange">
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={trim}
                      disabled={busy}
                      data-id="tracklist-trim"
                      onChange={(e) => setTrim(e.target.checked)}
                    />
                    I trimmed the recording
                  </label>
                  <b>{clock(frames, true)}</b>
                </div>
                {trim && (
                  <div className="tlTrim">
                    <label>
                      Start at
                      <input
                        data-id="tracklist-start"
                        disabled={busy}
                        value={first}
                        placeholder="00:00"
                        onChange={(e) => setFirst(e.target.value)}
                      />
                    </label>
                    <label>
                      End at
                      <input
                        data-id="tracklist-end"
                        disabled={busy}
                        value={last}
                        placeholder={clock(frames, true)}
                        onChange={(e) => setLast(e.target.value)}
                      />
                    </label>
                    <small>
                      Enter minutes and seconds or a frame number like 48000f.
                      The start becomes 00:00.
                    </small>
                  </div>
                )}
                {groups.size > 0 && (
                  <div className="tlList tlFields">
                    <div className="tlHeader">
                      <span>In your recording</span>
                      <span>Public label</span>
                    </div>
                    {[...groups].map(([id, items]) => {
                      const name = titleFor(meta, songs, id);
                      return (
                        <div className="tlItem" key={id}>
                          <div className="tlEdit">
                            <strong dir="auto">{name}</strong>
                            <input
                              data-id={"tracklist-label" + items[0]}
                              disabled={busy}
                              aria-label={"Public label for " + name}
                              maxLength={160}
                              autoComplete="off"
                              spellCheck={false}
                              value={labels[id] ?? ""}
                              placeholder="Skip track"
                              onChange={(e) => {
                                fail("");
                                edit({ ...labels, [id]: e.target.value });
                              }}
                            />
                          </div>
                          <div className="tlSpans">
                            {items.map((i) => {
                              const p = meta.passages[i];
                              const included = !excluded.has(i);
                              const named = !!labels[id]?.trim();
                              return (
                                <button
                                  key={i}
                                  disabled={busy || !named}
                                  aria-pressed={named && included}
                                  data-id={"tracklist-include" + i}
                                  onClick={() => {
                                    const updated = new Set(excluded);
                                    if (included) updated.add(i);
                                    else updated.delete(i);
                                    exclude(updated);
                                  }}
                                >
                                  {named && included && (
                                    <Icon name="check" size={12} />
                                  )}
                                  Deck {letter(p.side)} ·{" "}
                                  {clock(Math.max(start, p.start))} →{" "}
                                  {clock(Math.min(end, p.end))}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                <small>
                  Only passages heard on the master appear here. Private tracks
                  and playlists stay hidden.
                </small>
              </>
            )}
            <div className="tlActions">
              {preview ? (
                <button
                  disabled={busy}
                  data-id="tracklist-edit"
                  onClick={() => {
                    show(undefined);
                    copy(undefined);
                    fail("");
                  }}
                >
                  <Icon name="back" size={14} />
                  Edit
                </button>
              ) : (
                <small>
                  {choices.length}{" "}
                  {choices.length === 1 ? "passage" : "passages"} selected
                </small>
              )}
              {preview && copyButton}
              <button
                className="primary"
                data-id={preview ? "tracklist-save" : "tracklist-preview"}
                disabled={busy || !choices.length || !!message}
                onClick={review}
              >
                {preview ? (
                  <>
                    <Icon name="export" size={14} />
                    Save JSON
                  </>
                ) : (
                  "Review tracklist"
                )}
              </button>
            </div>
          </>
        )}
        {(error || message) && (
          <div className="tlError" role="alert">
            {error || message}
          </div>
        )}
      </div>
    </Pop>
  );
});
