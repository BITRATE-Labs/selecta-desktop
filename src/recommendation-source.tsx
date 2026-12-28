import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { placeCard } from "./deck-hints";
import { useTextScale } from "./display";
import type { Scope } from "./discovery";
import { Icon, type Glyph } from "./icons";
import { rankTree } from "./quick-search";

type Picker = {
  scopes: Scope[];
  scopeKey: string;
  choose: (key: string) => void;
};

const kinds = {
  Playlists: "Playlist",
  "Playlist folders": "Playlist folder",
  "Music folders": "Music folder",
};

function sourceLabel(scope?: Scope): {
  name: string;
  place: string;
  icon: Glyph;
} {
  if (!scope) return { name: "All tracks", place: "", icon: "library" };
  const parts =
    scope.group === "Music folders"
      ? scope.name.split(/[/\\]/)
      : scope.name.split(" / ");
  const name = parts.pop() || scope.name;
  return {
    name,
    place: [kinds[scope.group], ...parts].join(" · "),
    icon: scope.group === "Playlists" ? "playlist" : "folder",
  };
}

function sourceIndex(scopes: Scope[]) {
  return [undefined, ...scopes].map((scope) => {
    const label = sourceLabel(scope);
    return {
      ...label,
      key: scope?.key ?? "",
      list: {
        text: label.name.toLowerCase(),
        all: (scope?.name ?? label.name).toLowerCase(),
      },
    };
  });
}

// Only build the search index and mount visible rows while the picker is open.
function SourceChoices({ scopes, scopeKey, choose }: Picker) {
  const id = useId();
  const all = useMemo(() => sourceIndex(scopes), [scopes]);
  const [query, search] = useState("");
  const found = useMemo(() => rankTree(all, query), [all, query]);
  const [current, select] = useState(() =>
    Math.max(
      0,
      all.findIndex((row) => row.key === scopeKey),
    ),
  );
  const list = useRef<HTMLDivElement>(null);
  const [top, scroll] = useState(0);
  const height = Math.ceil(useTextScale() * 38);
  const index = Math.min(current, found.length - 1);
  const first = Math.max(0, Math.min(top, found.length - 1) - 2);
  const visible = found.slice(first, first + 10);

  useLayoutEffect(() => {
    const el = list.current!;
    const at = Math.max(0, index) * height;
    if (at < el.scrollTop) el.scrollTop = at;
    if (at + height > el.scrollTop + el.clientHeight)
      el.scrollTop = at + height - el.clientHeight;
    scroll(Math.floor(el.scrollTop / height));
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
    <div className="playlistChoices">
      <label>
        <Icon name="search" size={15} />
        <input
          autoFocus
          autoComplete="off"
          spellCheck={false}
          role="combobox"
          aria-expanded="true"
          aria-label="Search recommendation sources"
          placeholder="Search playlists and folders"
          aria-autocomplete="list"
          aria-controls={id}
          aria-activedescendant={
            visible[index - first] ? id + "-" + index : undefined
          }
          value={query}
          onChange={(e) => {
            search(e.currentTarget.value);
            select(0);
          }}
          onKeyDown={keys}
        />
      </label>
      <div
        ref={list}
        role="listbox"
        id={id}
        aria-label="Recommendation sources"
        // Keep the field still while typing, even when the menu opens above it.
        style={{ height: Math.min(6, all.length) * height }}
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
              <Icon name={row.icon} />
              <span>
                <b dir="auto" data-hint-clip>
                  {row.name}
                </b>
                {row.place && <small data-hint-clip>{row.place}</small>}
              </span>
              {row.key === scopeKey && <Icon name="check" />}
            </button>
          ))}
        </div>
        {!found.length && <p role="status">No sources found</p>}
      </div>
    </div>
  );
}

export function RecommendationSource({ scopes, scopeKey, choose }: Picker) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, show] = useState(false);
  const source = useMemo(
    () => scopes.find((s) => s.key === scopeKey),
    [scopes, scopeKey],
  );
  const label = sourceLabel(source);
  const name = scopeKey && !source ? "Unavailable" : label.name;
  const detail = [name, label.place].filter(Boolean).join(" · ");

  useLayoutEffect(() => {
    if (!open) return;
    const card = panel.current!;
    const place = () => placeCard(card, button.current!);
    place();
    const observer = new ResizeObserver(place);
    observer.observe(card);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [open]);
  function close() {
    panel.current?.hidePopover();
    button.current?.focus({ preventScroll: true });
  }
  return (
    <>
      <button
        ref={button}
        type="button"
        className="sourceTrigger"
        aria-label="Recommendation source"
        aria-description={detail}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-agent-secret
        data-hint="Recommend from"
        data-filtered={!!scopeKey || undefined}
        popoverTarget={id}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            panel.current?.showPopover();
          }
        }}
      >
        <Icon name={scopeKey && !source ? "warning" : label.icon} size={14} />
        <span dir="auto">{name}</span>
        <Icon name="down" size={13} />
      </button>
      <div
        ref={panel}
        id={id}
        popover="auto"
        role="dialog"
        aria-label="Recommend from"
        className="recommendationSources"
        data-agent-secret
        // A fast reopen can coalesce both toggle events. Retire the old
        // search on close, then mount and focus a fresh one once visible.
        onBeforeToggle={(e) => {
          if (e.newState === "closed") show(false);
        }}
        onToggle={(e) => {
          if (e.newState === "open") show(true);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Tab") e.currentTarget.hidePopover();
          if (e.key === "Escape" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            close();
          }
        }}
      >
        {open && (
          <SourceChoices
            scopes={scopes}
            scopeKey={scopeKey}
            choose={(key) => {
              close();
              choose(key);
            }}
          />
        )}
      </div>
    </>
  );
}
