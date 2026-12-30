import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { localStorage } from "./window-storage";
import { useRoomPopover } from "./use-room-popover";
import { Icon } from "./icons";
import "./chat-emoji.css";

const sections = [
  ["🕘", "Recent", -1],
  ["🙂", "Faces", 0],
  ["👋", "People", 1],
  ["🐾", "Nature", 3],
  ["🍉", "Food", 4],
  ["🚗", "Travel", 5],
  ["⚽", "Activities", 6],
  ["🎧", "Objects", 7],
  ["💜", "Symbols", 8],
  ["🏁", "Flags", 9],
] as const;
const tones = ["👋", "👋🏻", "👋🏼", "👋🏽", "👋🏾", "👋🏿"];
const labels = [
  "Default",
  "Light",
  "Medium light",
  "Medium",
  "Medium dark",
  "Dark",
];
const storageKey = "selecta.room.emoji";
type SymbolChoice = { unicode: string; label: string };
type Option = SymbolChoice & {
  group: number;
  terms: string;
  variants: SymbolChoice[];
};
let library: Option[] | undefined;

async function loadLibrary() {
  if (library) return library;
  const { default: data } = await import("emojibase-data/en/compact.json");
  library ??= data
    .filter((e) => e.group != null && e.group !== 2)
    .sort((a, b) => a.order! - b.order!)
    .map((e) => ({
      unicode: e.unicode,
      label: e.label,
      group: e.group!,
      terms: [e.label, e.unicode, ...(e.tags ?? [])].join(" ").toLowerCase(),
      variants: e.skins ?? [],
    }));
  return library;
}

function saved(items: Option[]) {
  try {
    const { recent, tone } = JSON.parse(
      localStorage.getItem(storageKey) || "{}",
    );
    const allowed = new Set(Array.isArray(recent) ? recent.slice(0, 24) : []);
    const known = new Map<string, SymbolChoice>();
    for (const item of items) {
      if (allowed.has(item.unicode)) known.set(item.unicode, item);
      for (const v of item.variants)
        if (allowed.has(v.unicode)) known.set(v.unicode, v);
    }
    return {
      recent: [...allowed].flatMap((key) => known.get(key) ?? []),
      tone: Number.isInteger(tone) && tones[tone] ? Number(tone) : 0,
    };
  } catch {
    return { recent: [], tone: 0 };
  }
}
function save(recent: SymbolChoice[], tone: number) {
  try {
    localStorage.setItem(
      storageKey,
      JSON.stringify({ recent: recent.map((e) => e.unicode), tone }),
    );
  } catch {
    /* Private browsing still allows insertion. */
  }
}

function results(
  items: Option[],
  query: string,
  group: number,
  tone: number,
  recent: SymbolChoice[],
) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length && group === -1) return recent;
  const list: SymbolChoice[] = [];
  for (const item of items) {
    if (!words.length && item.group !== group) continue;
    if (words.length && !words.every((w) => item.terms.includes(w))) {
      for (const choice of item.variants)
        if (
          words.every(
            (w) =>
              choice.label.toLowerCase().includes(w) || choice.unicode === w,
          )
        )
          list.push(choice);
    } else {
      // Multi-person emoji carry a 5x5 set. Pick the diagonal for equal tones.
      const index = (tone - 1) * (item.variants.length === 25 ? 6 : 1);
      list.push(item.variants[index] ?? item);
    }
  }
  return list;
}

type Props = {
  input: RefObject<HTMLInputElement | null>;
  edit: (value: string) => void;
};

export function ChatEmoji({ input, edit }: Props) {
  const id = useId();
  const { trigger, panel } = useRoomPopover("above");
  const [open, show] = useState(false);
  const [items, fill] = useState(library);
  const [error, warn] = useState("");
  const [recent, setRecent] = useState<SymbolChoice[]>([]);
  const [tone, shade] = useState(0);
  const [group, setGroup] = useState(0);
  const [query, search] = useState("");
  const [hover, label] = useState("");
  const area = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    let current = true;
    field.current?.focus({ preventScroll: true });
    void loadLibrary().then(
      (data) => {
        if (!current) return;
        const prefs = saved(data);
        fill(data);
        setRecent(prefs.recent);
        shade(prefs.tone);
        setGroup(prefs.recent.length ? -1 : 0);
      },
      () => {
        if (current) warn("Couldn’t load emoji. Close and try again.");
      },
    );
    return () => {
      current = false;
    };
  }, [open]);
  useLayoutEffect(() => {
    if (area.current) area.current.scrollTop = 0;
  }, [query, group]);
  const list = items && open ? results(items, query, group, tone, recent) : [];
  const insert = (choice: SymbolChoice) => {
    const el = input.current;
    if (!el) return;
    const a = el.selectionStart ?? el.value.length,
      b = el.selectionEnd ?? a;
    const next = el.value.slice(0, a) + choice.unicode + el.value.slice(b);
    if (Array.from(next).length > 120) {
      warn("This emoji won’t fit. Shorten your message first.");
      return;
    }
    save(
      [choice, ...recent.filter((x) => x.unicode !== choice.unicode)].slice(
        0,
        24,
      ),
      tone,
    );
    panel.current?.hidePopover();
    edit(next);
    el.focus({ preventScroll: true });
    const at = a + choice.unicode.length;
    requestAnimationFrame(() => {
      if (el.isConnected && el.value === next) el.setSelectionRange(at, at);
    });
  };
  const focus = (at: number) => {
    const btn =
      area.current?.querySelectorAll("button")[
        Math.min(list.length - 1, Math.max(at, 0))
      ];
    btn?.focus({ preventScroll: true });
    btn?.scrollIntoView({ block: "nearest" });
  };
  return (
    <>
      <button
        type="button"
        ref={trigger}
        popoverTarget={id}
        className="bare chatEmojiButton"
        data-id="chat-emoji"
        aria-label="Insert emoji"
        data-hint="Insert emoji"
        aria-expanded={open}
        aria-controls={id}
      >
        <Icon name="smile" size={18} />
      </button>
      <div
        id={id}
        ref={panel}
        popover="auto"
        role="dialog"
        aria-label="Emoji"
        className="chatEmoji"
        onToggle={(e) => {
          const active = e.currentTarget.matches(":popover-open");
          show(active);
          if (active) {
            search("");
            warn("");
            label("");
          }
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.preventDefault();
            panel.current?.hidePopover();
            input.current?.focus({ preventScroll: true });
          }
        }}
        onKeyUp={(e) => e.stopPropagation()}
      >
        {open && (
          <>
            <div className="emojiSearch">
              <Icon name="search" size={15} />
              <input
                type="search"
                placeholder="Search emoji"
                aria-label="Search emoji"
                autoComplete="off"
                ref={field}
                data-agent-secret
                value={query}
                onChange={(e) => {
                  search(e.target.value);
                  label("");
                  warn("");
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (list[0]) insert(list[0]);
                  }
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    focus(0);
                  }
                }}
              />
            </div>
            <div className="emojiGroups" role="group" aria-label="Categories">
              {sections.map(([icon, name, key]) => (
                <button
                  type="button"
                  key={key}
                  data-hint={name}
                  aria-label={name}
                  disabled={key === -1 && !recent.length}
                  aria-pressed={!query.trim() && group === key}
                  onClick={() => {
                    search("");
                    setGroup(key);
                    label("");
                    warn("");
                    field.current?.focus();
                  }}
                >
                  {icon}
                </button>
              ))}
            </div>
            <div
              className="emojiGrid"
              ref={area}
              role="group"
              aria-label="Matching emoji"
              onKeyDown={(e) => {
                if (!(e.target instanceof HTMLButtonElement)) return;
                const d: Record<string, number> = {
                  ArrowLeft: -1,
                  ArrowRight: 1,
                  ArrowUp: -8,
                  ArrowDown: 8,
                };
                if (!(e.key in d)) return;
                e.preventDefault();
                const i = Number(e.target.dataset.at);
                if (e.key === "ArrowUp" && i < 8) field.current?.focus();
                else focus(i + d[e.key]);
              }}
            >
              {list.map((item, i) => (
                <button
                  type="button"
                  key={item.unicode}
                  data-at={i}
                  aria-label={item.label}
                  tabIndex={i === 0 ? 0 : -1}
                  onMouseEnter={() => label(item.label)}
                  onFocus={() => label(item.label)}
                  onClick={() => insert(item)}
                >
                  {item.unicode}
                </button>
              ))}
              {!list.length && (
                <small>
                  {items ? "No matching emoji" : error ? "" : "Loading emoji…"}
                </small>
              )}
            </div>
            <div className="emojiTones" role="group" aria-label="Skin tone">
              <span aria-live="polite">
                {hover ||
                  (query.trim()
                    ? "Results"
                    : sections.find((x) => x[2] === group)?.[1])}
              </span>
              {tones.map((icon, i) => (
                <button
                  type="button"
                  key={icon}
                  aria-label={labels[i] + " skin tone"}
                  data-hint={labels[i]}
                  aria-pressed={i === tone}
                  onClick={() => {
                    save(recent, i);
                    shade(i);
                    if (group === -1) setGroup(1);
                  }}
                >
                  {icon}
                </button>
              ))}
            </div>
            {error && (
              <div className="emojiError" role="status">
                {error}
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}
