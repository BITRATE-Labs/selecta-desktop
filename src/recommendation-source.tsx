import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { placeCard } from "./deck-hints";
import type { Scope } from "./discovery";
import { Icon, type Glyph } from "./icons";
import { PlaylistChoices } from "./playlist-choices";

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

function SourceChoices({ scopes, scopeKey, choose }: Picker) {
  const all = useMemo(() => sourceIndex(scopes), [scopes]);
  return (
    <PlaylistChoices
      all={all}
      scopeKey={scopeKey}
      choose={choose}
      label="Recommendation sources"
      placeholder="Search playlists and folders"
      empty="No sources found"
    />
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
