import { memo, useEffect, useState } from "react";
import { clock, HZ, letter, send, type Review, type Song } from "./api";
import { Icon } from "./icons";
import { Pop } from "./widgets";
import {
  descriptionText,
  performedOrder,
  publicCredit,
} from "./tracklist-draft";
import "./tracklist.css";

type PublicTracklist = {
  version: 1;
  sampleRate: 48000;
  frames: number;
  entries: { label: string; start: number; end: number }[];
};

// Six decimal places round-trip the exact sample through point().
function timestamp(frame: number) {
  const minutes = Math.floor(frame / (60 * HZ));
  const seconds = ((frame % (60 * HZ)) / HZ)
    .toFixed(6)
    .replace(/0+$/, "")
    .replace(/\.$/, "");
  return minutes + ":" + (frame % (60 * HZ) < 10 * HZ ? "0" : "") + seconds;
}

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

type Props = {
  meta: Review;
  songs: Map<string, Song>;
  close: () => void;
  range?: { start: number; end: number };
};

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
  range,
}: Props) {
  const key = meta.name;
  const [indices, allow] = useState<number[]>();
  const [labels, edit] = useState<Record<string, string>>({});
  const [excluded, exclude] = useState<Set<number>>(new Set());
  const [first, setFirst] = useState(range ? timestamp(range.start) : "");
  const [last, setLast] = useState(range ? timestamp(range.end) : "");
  const [trim, setTrim] = useState(!!range);
  const [description, setDescription] = useState(false);
  const [credits, setCredits] = useState<Record<number, string>>({});
  const [reviewedText, setReviewedText] = useState("");
  const [error, fail] = useState("");
  const [busy, working] = useState(false);
  const [preview, show] = useState<PublicTracklist>();
  const [path, saved] = useState("");
  const [copied, copy] = useState<"path" | "json" | "description">();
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
  const allowed = (indices ?? []).filter((index) => {
    const song = songs.get(meta.passages[index].id);
    return !song?.privateTrack && !song?.privateList;
  });
  const rows =
    description && valid
      ? performedOrder(meta.passages, allowed, start, end)
      : [];
  const draftRows = rows.map((index) => {
    const id = meta.passages[index].id;
    const track = songs.get(id) ?? meta.notes?.tracks.find((t) => t.id === id);
    const options = publicCredit(track);
    return { index, label: credits[index] ?? options.initial, options };
  });
  for (const { index, label } of draftRows) {
    const clean = label
      .trim()
      .replace(/[\u2013\u2014]/g, "-")
      .replace(/[\u2028\u2029]/g, " ");
    if (clean) choices.push({ index, label: clean });
  }
  for (const index of description ? [] : allowed) {
    const p = meta.passages[index];
    if (!valid || p.start >= end || p.end <= start) continue;
    if (!groups.has(p.id)) groups.set(p.id, []);
    groups.get(p.id)!.push(index);
    const label = labels[p.id]?.trim();
    if (label && !excluded.has(index)) choices.push({ index, label });
  }
  async function copyReviewed() {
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
        await navigator.clipboard.writeText(description ? reviewedText : text);
        copy(description ? "description" : "json");
      } catch {
        fail(
          description
            ? "Couldn’t copy the description. Select the text and use Ctrl+C."
            : "Couldn’t copy the tracklist. Use the JSON file instead.",
        );
      }
    } catch (e) {
      fail(String(e));
    } finally {
      working(false);
    }
  }
  const copyButton = (
    <button disabled={busy} data-id="tracklist-copy" onClick={copyReviewed}>
      <Icon name="copy" size={14} />
      {description
        ? copied === "description"
          ? "Description copied"
          : "Copy description"
        : copied === "json"
          ? "JSON copied"
          : "Copy JSON"}
    </button>
  );
  async function review() {
    working(true);
    fail("");
    try {
      const draft = { start, end, choices };
      if (preview)
        saved(
          await send<string>(
            description ? "tracklist_package" : "tracklist_save",
            {
              key,
              draft,
              preview,
              ...(description ? { description: reviewedText } : {}),
            },
          ),
        );
      else {
        show(await send<PublicTracklist>("tracklist_preview", { key, draft }));
        if (description) setReviewedText(descriptionText(choices));
      }
    } catch (e) {
      fail(String(e));
    } finally {
      working(false);
    }
  }
  const message = !valid
    ? "Enter times within this recording."
    : indices && !(description ? draftRows.length : groups.size)
      ? "No shareable passages in this range."
      : choices.length > 512
        ? "Choose up to 512 passages."
        : "";
  return (
    <Pop
      title={
        path
          ? description
            ? "SoundCloud files saved"
            : "Tracklist saved"
          : preview
            ? description
              ? "Review description"
              : "Review tracklist"
            : "Export tracklist"
      }
      close={close}
    >
      <div className="tracklist">
        {path ? (
          <div className="tlSaved">
            <p>
              {description
                ? "Master.wav and Description.txt are in this folder. Nothing was uploaded."
                : "This JSON file is ready to attach to a recording on VRDex. Nothing was uploaded."}
            </p>
            <input
              readOnly
              data-id="tracklist-path"
              value={path}
              onFocus={(e) => e.currentTarget.select()}
              aria-label={
                description ? "SoundCloud export folder" : "Tracklist file"
              }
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
              {description && (
                <button
                  className="primary"
                  data-id="tracklist-upload-page"
                  disabled={busy}
                  onClick={() => {
                    fail("");
                    void send("soundcloud_upload_page").catch((e) =>
                      fail(String(e)),
                    );
                  }}
                >
                  Open SoundCloud upload page
                </button>
              )}
              <button
                className={description ? "" : "primary"}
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
              description ? (
                <>
                  <p>
                    {choices.length} {choices.length === 1 ? "track" : "tracks"}{" "}
                    · {clock(end - start, true)} ·{" "}
                    {reviewedText.length.toLocaleString()} characters
                  </p>
                  <pre
                    className="tlList tlDescription"
                    data-id="tracklist-description-text"
                  >
                    {reviewedText}
                  </pre>
                  <p>
                    {meta.info.wav
                      ? "The WAV includes the entire mix, even tracks you hide from the description."
                      : "Only the description is available. This replay has no recorded WAV."}
                  </p>
                </>
              ) : (
                <Preview data={preview} zero={start} />
              )
            ) : (
              <>
                <div
                  className="tlFormats"
                  role="group"
                  aria-label="Tracklist format"
                >
                  {[false, true].map((draft) => (
                    <button
                      key={String(draft)}
                      disabled={busy}
                      aria-pressed={description === draft}
                      data-id={
                        draft ? "tracklist-description" : "tracklist-vrdex"
                      }
                      onClick={() => {
                        setDescription(draft);
                        fail("");
                      }}
                    >
                      {draft ? "Description draft" : "VRDex JSON"}
                    </button>
                  ))}
                </div>
                {description ? (
                  <p>
                    Check the credits in play order. Choose ID for a private
                    version or skip the track.
                  </p>
                ) : (
                  <p>
                    Type a public label for each track you want to share. Leave
                    a label blank to skip that track.
                  </p>
                )}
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
                {!!draftRows.length && (
                  <div className="tlList">
                    {draftRows.map(({ index, label, options }, i) => (
                      <div className="tlItem tlCredit" key={index}>
                        <strong dir="auto">
                          {titleFor(meta, songs, meta.passages[index].id)}
                        </strong>
                        <input
                          aria-label={"Credit " + (i + 1)}
                          disabled={busy}
                          maxLength={160}
                          autoComplete="off"
                          data-id={"tracklist-credit" + index}
                          value={label}
                          placeholder="Skip track"
                          onChange={(e) => {
                            fail("");
                            setCredits({ ...credits, [index]: e.target.value });
                          }}
                        />
                        <select
                          disabled={busy}
                          aria-label={"Credit options " + (i + 1)}
                          value="choose"
                          onChange={(e) => {
                            fail("");
                            setCredits({ ...credits, [index]: e.target.value });
                          }}
                        >
                          <option value="choose" disabled>
                            Credit
                          </option>
                          {options.full !== "ID" && (
                            <option value={options.full}>Full credit</option>
                          )}
                          {options.edit && (
                            <option value={options.edit}>ID Edit</option>
                          )}
                          {options.base && (
                            <option value={options.base}>Base track</option>
                          )}
                          {options.artist && (
                            <option value={options.artist}>Artist - ID</option>
                          )}
                          <option value="ID">ID</option>
                          <option value="">Skip</option>
                        </select>
                      </div>
                    ))}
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
                  {description
                    ? choices.length === 1
                      ? "track"
                      : "tracks"
                    : choices.length === 1
                      ? "passage"
                      : "passages"}{" "}
                  selected
                </small>
              )}
              {preview && copyButton}
              {description && preview && meta.info.wav && (
                <button
                  className="primary"
                  data-id="tracklist-package"
                  disabled={busy || !!message}
                  onClick={review}
                >
                  <Icon name="export" size={14} />
                  {busy ? "Working…" : "Save SoundCloud files"}
                </button>
              )}
              {!(description && preview) && (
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
                  ) : description ? (
                    "Review description"
                  ) : (
                    "Review tracklist"
                  )}
                </button>
              )}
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
