import {
  useId,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { Empty } from "./empty";
import { useTextScale } from "./display";
import { Icon, type Glyph } from "./icons";
import { rankTree } from "./list-search";
import "./playlist-target.css";

export type PlaylistOption = {
  key: string;
  name: string;
  icon: Glyph;
  place: string;
  list: { text: string; all: string };
  entries?: number;
  status?: string;
};

export function PlaylistChoices<T extends PlaylistOption>({
  rank = rankTree,
  all,
  compact = false,
  scopeKey,
  choose,
  label,
  placeholder,
  empty,
}: {
  all: T[];
  rank?: (rows: readonly T[], q: string) => readonly T[];
  compact?: boolean;
  scopeKey: string;
  choose: (key: string) => void;
  label: string;
  placeholder: string;
  empty: string;
}) {
  const id = useId();
  const [query, search] = useState("");
  const found = useMemo(() => rank(all, query), [all, query, rank]);
  const selected = useMemo(
    () =>
      Math.max(
        0,
        all.findIndex((row) => row.key === scopeKey),
      ),
    [all, scopeKey],
  );
  const [current, select] = useState(selected);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus({ preventScroll: true });
  }, []);
  const changeQuery = (next: string) => {
    search(next);
    select(next ? 0 : selected);
  };
  const list = useRef<HTMLDivElement>(null);
  const [top, scroll] = useState(0);
  const limit = compact ? 8 : 6;
  const height = Math.max(26, Math.ceil(useTextScale() * (compact ? 28 : 38)));
  const index = Math.min(current, found.length - 1);
  const first = Math.max(0, Math.min(top, found.length - 1) - 2);
  const visible = found.slice(first, first + limit + 4);

  useLayoutEffect(() => {
    const el = list.current!;
    const reveal = () => {
      const at = Math.max(0, index) * height;
      if (at < el.scrollTop) el.scrollTop = at;
      if (at + height > el.scrollTop + el.clientHeight)
        el.scrollTop = at + height - el.clientHeight;
      scroll(Math.floor(el.scrollTop / height));
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(el);
    return () => observer.disconnect();
  }, [index, height, query]);

  function keys(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing || !found.length) return;
    if (e.key === "Enter") choose(found[index].key);
    else if (e.key === "ArrowDown")
      select(Math.min(index + 1, found.length - 1));
    else if (e.key === "ArrowUp") select(Math.max(0, index - 1));
    else if (!query && e.key === "Home") select(0);
    else if (!query && e.key === "End") select(found.length - 1);
    else return;
    e.preventDefault();
  }

  return (
    <div
      className="playlistChoices"
      data-compact={compact || undefined}
      data-agent-secret
    >
      <div className="playlistSearch">
        <Icon name="search" size={15} />
        <input
          ref={field}
          autoComplete="off"
          spellCheck={false}
          role="combobox"
          aria-expanded="true"
          aria-label={"Search " + label.toLowerCase()}
          placeholder={placeholder}
          aria-autocomplete="list"
          aria-controls={id}
          aria-activedescendant={
            visible[index - first] ? id + "-" + index : undefined
          }
          value={query}
          onChange={(e) => changeQuery(e.currentTarget.value)}
          onKeyDown={keys}
        />
        {query && (
          <button
            className="bare"
            type="button"
            aria-label="Clear playlist search"
            data-hint="Clear search"
            onClick={() => {
              changeQuery("");
              field.current?.focus({ preventScroll: true });
            }}
          >
            <Icon name="close" size={15} />
          </button>
        )}
      </div>
      <div
        ref={list}
        role="listbox"
        id={id}
        aria-label={label}
        // Keep the field still while typing, even when the menu opens above it.
        style={{ height: Math.min(limit, Math.max(1, all.length)) * height }}
        tabIndex={-1}
        onScroll={(e) => scroll(Math.floor(e.currentTarget.scrollTop / height))}
      >
        <div
          style={{ height: found.length * height, paddingTop: first * height }}
        >
          {visible.map((row, n) => (
            <button
              type="button"
              className="bare"
              role="option"
              key={row.key}
              id={id + "-" + (first + n)}
              aria-selected={first + n === index}
              aria-current={row.key === scopeKey}
              aria-posinset={first + n + 1}
              aria-setsize={found.length}
              tabIndex={-1}
              style={{ height }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(row.key)}
            >
              <Icon
                name={compact && row.key === scopeKey ? "check" : row.icon}
                size={compact ? 15 : undefined}
              />
              <span>
                <b dir="auto" data-hint-clip>
                  {row.name}
                </b>
                {row.place && <small data-hint-clip>{row.place}</small>}
              </span>
              {row.status && <small className="listStatus">{row.status}</small>}
              {row.entries != null && (
                <small className="listCount">
                  {compact
                    ? row.entries.toLocaleString()
                    : row.entries + (row.entries === 1 ? " track" : " tracks")}
                </small>
              )}
              {!compact && row.key === scopeKey && <Icon name="check" />}
            </button>
          ))}
        </div>
        {!found.length && <Empty small icon="search" name={empty} />}
      </div>
    </div>
  );
}
