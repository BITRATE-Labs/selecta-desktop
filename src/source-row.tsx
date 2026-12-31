// The row that scrolls the library tree to a source of playlists.
import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { Person, Role } from "./api";
import { Icon, type Glyph } from "./icons";
import { SelectaMark } from "./selecta-mark";
import { Avatar } from "./room-people";
import { isMark, SourceMark } from "./source-marks";
import { isComputer } from "./computer-rows";
import { fitRow, type Source } from "./source-sections";
import "./source-row.css";

const Profiles = createContext<Partial<Record<Role, Person["profile"]>>>({});
/** The profiles in the room, for the pictures in the row. */
export function RoomProfiles({
  people = [],
  children,
}: {
  people?: Person[];
  children: ReactNode;
}) {
  // Each snapshot brings new objects. The tree redraws only for a new profile.
  const now = JSON.stringify(
    Object.fromEntries(people.map((p) => [p.role, p.profile])),
  );
  const value = useMemo(() => JSON.parse(now), [now]);
  return <Profiles.Provider value={value}>{children}</Profiles.Provider>;
}

// Plain pictures: what has no mark of its own, or none that can be shown here.
const icons: Record<string, Glyph> = {
  history: "clock",
  paths: "folder",
  computers: "computer",
  friends: "people",
  usb: "usb",
  itunes: "song",
  musicbee: "bee",
  mediamonkey: "monkey",
};
export function SourcePicture({ source }: { source: Source }) {
  const profiles = useContext(Profiles);
  const { key, owner, name } = source;
  // A picture the People panel has fetched. Being here never fetches one.
  if (owner)
    return (
      <span data-voice={owner}>
        <Avatar
          cachedOnly
          person={{ role: owner, name, profile: profiles[owner] }}
        />
      </span>
    );
  if (key === "you") return <SelectaMark className="sourceMark" />;
  if (isMark(key)) return <SourceMark name={key} />;
  const icon = isComputer(key) ? "computer" : (icons[key] ?? "playlist");
  return <Icon name={icon} size={15} />;
}

/** Left and right step along the sources, as in Ctrl+K. */
export function stepKeys(e: KeyboardEvent, step: (by: number) => void) {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return false;
  if (e.ctrlKey || e.shiftKey || e.metaKey || e.altKey) return false;
  e.preventDefault();
  e.stopPropagation();
  step(e.key === "ArrowRight" ? 1 : -1);
  return true;
}
const called = (s: Source) => s.name + (s.offline ? " · Offline" : "");
/** What an agent calls a source. A person by their place in the room. */
const agentName = ({ key, owner }: Source) =>
  owner ?? { you: "mine", xml: "rekordbox", paths: "folders" }[key] ?? key;

export function SourceRow({
  pane,
  sources,
  chosen,
  choose,
  step,
  more,
}: {
  pane: number;
  sources: Source[];
  chosen: string;
  choose: (key: string) => void;
  step: (by: number) => void;
  /** Opens the list of the sources that did not fit. */
  more: (button: HTMLElement, hidden: Source[]) => void;
}) {
  const line = useRef<HTMLDivElement>(null);
  const [space, measure] = useState(145);
  // Nothing moves under the pointer. Who came or left shows when it is gone.
  const [held, hold] = useState<Source[]>();
  useLayoutEffect(() => {
    const el = line.current!;
    const read = () => measure(el.clientWidth);
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const shownNow = held?.some((s) => s.key === chosen) ? held : sources;
  const { shown, hidden, size } = fitRow(shownNow, chosen, space);
  const agent = `library.${pane + 1}.source.`;
  const count = hidden.length;
  const folded = !!count && (
    <button
      key="more"
      type="button"
      className="bare moreSources"
      data-agent={agent + "more"}
      style={{ width: size + 4 }}
      tabIndex={-1}
      aria-haspopup="dialog"
      aria-label={count + " more playlist sources"}
      data-hint={hidden.map((s) => s.name).join(", ")}
      data-hint-soon
      onClick={(e) => more(e.currentTarget, hidden)}
    >
      +{count}
    </button>
  );
  // After the people, unless something else is in there too.
  const last = shown.findLastIndex((s) => s.owner || s.key === "you");
  const at = hidden.some((s) => !s.owner) ? shown.length : last + 1;
  const button = (s: Source) => (
    <button
      key={s.key}
      type="button"
      className={"bare" + (s.offline ? " offline" : "")}
      data-pick={s.key}
      data-agent={agent + agentName(s)}
      style={{ width: size }}
      tabIndex={s.key === (chosen || sources[0].key) ? 0 : -1}
      aria-pressed={s.key === chosen}
      aria-label={called(s)}
      data-hint={called(s)}
      data-hint-soon
      onClick={() => choose(s.key)}
    >
      <SourcePicture source={s} />
    </button>
  );
  return (
    <div
      className="sourceRow"
      role="group"
      aria-label="Playlist source"
      aria-keyshortcuts="ArrowLeft ArrowRight"
      ref={line}
      onPointerEnter={() => hold(sources)}
      onPointerLeave={() => hold(undefined)}
      onKeyDown={(e) => {
        if (!stepKeys(e, step)) return;
        requestAnimationFrame(() =>
          line.current
            ?.querySelector<HTMLElement>('[aria-pressed="true"]')
            ?.focus(),
        );
      }}
    >
      {shown.slice(0, at).map(button)}
      {folded}
      {shown.slice(at).map(button)}
    </div>
  );
}
/** The sources that did not fit, with their names. */
export function SourceMenu({
  pane,
  sources,
  choose,
}: {
  pane: number;
  sources: Source[];
  choose: (key: string) => void;
}) {
  return (
    <div
      className="sourceMenu"
      onKeyDown={(e) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        e.stopPropagation();
        const next =
          document.activeElement?.[
            e.key === "ArrowDown"
              ? "nextElementSibling"
              : "previousElementSibling"
          ];
        if (next instanceof HTMLElement) next.focus();
      }}
    >
      {sources.map((s, i) => (
        <button
          key={s.key}
          type="button"
          className={"bare" + (s.offline ? " offline" : "")}
          data-pick={s.key}
          data-agent={`library.${pane + 1}.source.${agentName(s)}`}
          autoFocus={!i}
          onClick={() => choose(s.key)}
        >
          <span>
            <SourcePicture source={s} />
          </span>
          <b>{s.name}</b>
          <small>{s.offline ? "Offline" : s.count?.toLocaleString()}</small>
        </button>
      ))}
    </div>
  );
}
