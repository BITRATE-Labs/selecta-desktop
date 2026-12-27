import { useLayoutEffect, useRef, useState } from "react";

type Save = (edit: { was: string; text: string }) => Promise<unknown>;

/** A linked computer can change the note during typing. Save against the
 * exact text and keys present at the start of this edit, including pairs. */
export function NoteCard({
  label = "Note",
  text,
  save,
  close,
  inline = false,
}: {
  label?: string;
  text: string;
  save: Save;
  close?: () => void;
  inline?: boolean;
}) {
  const [editing, edit] = useState(() => !inline);
  const [draft, change] = useState(text);
  const [error, warn] = useState("");
  const [saving, busy] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const first = useRef({ text, save });
  const closing = useRef(false);
  // Wait until the enclosing marker controls are enabled after a failed save.
  useLayoutEffect(() => {
    if (error) input.current?.focus();
  }, [error]);
  function done() {
    edit(false);
    warn("");
    busy(false);
    close?.();
  }
  async function finish() {
    if (!editing || closing.current) return;
    closing.current = true;
    const { text: was, save: commit } = first.current;
    if (draft !== was) {
      busy(true);
      try {
        await commit({ was, text: draft });
      } catch (e) {
        closing.current = false;
        busy(false);
        warn(String(e));
        return;
      }
    }
    done();
  }
  return (
    <div
      className={inline ? "markerNote" : "noteCard"}
      data-agent-secret
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) void finish();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing || closing.current) return;
        if (e.key === "Escape") {
          e.preventDefault();
          closing.current = true;
          if (inline) input.current?.blur();
          done();
        } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          if (inline) input.current?.blur();
          else void finish();
        }
      }}
      onKeyUp={(e) => e.stopPropagation()}
    >
      <label>
        {!inline && label}
        <textarea
          aria-label={label}
          placeholder={label}
          autoFocus={!inline}
          ref={input}
          rows={inline ? 2 : 4}
          readOnly={saving}
          value={editing ? draft : text}
          onFocus={() => {
            if (editing) return;
            first.current = { text, save };
            closing.current = false;
            change(text);
            edit(true);
          }}
          onChange={(e) => {
            change(e.currentTarget.value);
            warn("");
          }}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      {!inline && (
        <button
          type="button"
          data-id="note-done"
          disabled={saving}
          onClick={() => void finish()}
        >
          Done
        </button>
      )}
    </div>
  );
}
