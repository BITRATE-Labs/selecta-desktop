import {
  createContext,
  useEffect,
  useContext,
  useState,
  type ReactNode,
  type CSSProperties,
  type MouseEvent,
} from "react";
import { cueColor, cueText } from "./cue-art";
import { look, type Marker } from "./markers";
import { complain, type Deck, type Side, type Song } from "./api";
import type { Panel, ShowPanel } from "./app/panels";
import { type CueFocus, type CueHit, CueMenu } from "./cue-menu";
import { phraseDraft, saveMarkers, type Change } from "./marker-actions";
import { useAnatomy } from "./use-anatomy";

type Target = { side: Side; id: string; rev: number };
type Request = Target & { hit: CueHit };
type Focus = Target & CueFocus;
export const OpenCueMenu = createContext<
  ((target: Request) => void) | undefined
>(undefined);
const AtCue = createContext<Focus | undefined>(undefined);
/** Nothing on a track that is not the DJ's own to edit. */
export function useCueActions(
  side: Side,
  song: Song | undefined,
  rev: number,
  locked: boolean,
) {
  const open = useContext(OpenCueMenu);
  if (!song || !open || locked || song.remote || "roomGrid" in song) return;
  return (
    e: MouseEvent<HTMLButtonElement>,
    hit: Pick<CueHit, "cue" | "hotKey" | "remove">,
  ) => {
    const box = e.currentTarget.getBoundingClientRect();
    const key = !e.clientX && !e.clientY;
    open({
      side,
      id: song.id,
      rev,
      hit: {
        ...hit,
        x: key ? box.left : e.clientX,
        y: key ? box.bottom : e.clientY,
      },
    });
  };
}
export function padColor(m: Marker) {
  const { ink } = look(m);
  return {
    "--color": cueColor(ink),
    "--color-ink": cueText(ink),
  } as CSSProperties;
}
export function useHotPads(...deck: Parameters<typeof useCueActions>) {
  const actions = useCueActions(...deck);
  return (hot?: Marker) => {
    if (!hot) return {};
    const onContextMenu = (e: MouseEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.stopPropagation();
      actions?.(e, { cue: hot.at, hotKey: hot.key });
    };
    return { style: padColor(hot), onContextMenu };
  };
}
export function useInitialCue(side: Side, d: Deck, library: boolean) {
  const focus = useContext(AtCue);
  return !library &&
    focus?.side === side &&
    focus.id === d.id &&
    focus.rev === d.rev
    ? focus
    : undefined;
}

export function DeckCueHost({
  children,
  decks,
  songs,
  show,
  modal,
  reload,
  enabled,
}: {
  children: ReactNode;
  decks: Deck[];
  songs: (Song | undefined)[];
  show: ShowPanel;
  modal: Panel;
  reload: () => Promise<void>;
  enabled: boolean;
}) {
  const [menu, setMenu] = useState<Request>();
  const [focus, select] = useState<Focus>();
  const target = menu ?? focus;
  const song = target && songs[target.side];
  const d = target && decks[target.side];
  const current =
    enabled &&
    !!target &&
    song?.id === target.id &&
    d?.id === target.id &&
    d.rev === target.rev;
  useEffect(() => {
    if (menu && (!current || modal)) setMenu(undefined);
    if (focus && (!current || modal !== "edit" + focus.side)) select(undefined);
  }, [current, menu, modal, focus]);
  return (
    <OpenCueMenu.Provider value={enabled && !modal ? setMenu : undefined}>
      <AtCue.Provider value={current ? focus : undefined}>
        {children}
      </AtCue.Provider>
      {menu && current && !modal && song && d && (
        <DeckCueMenu
          target={menu}
          song={song}
          d={d}
          reload={reload}
          close={() => setMenu(undefined)}
          focus={(item) => {
            select({ ...menu, ...item });
            show(`edit${menu.side}`);
          }}
        />
      )}
    </OpenCueMenu.Provider>
  );
}

function DeckCueMenu({
  target,
  d,
  song,
  close,
  focus,
  reload,
}: {
  target: Request;
  d: Deck;
  song: Song;
  close: () => void;
  focus: (choice: CueFocus) => void;
  reload: () => Promise<void>;
}) {
  const { rows, edits } = useAnatomy(song, d, true);
  const draft = phraseDraft(song, edits, d.marks.drop);
  const save = (change: Change) => {
    void saveMarkers(song, d, target.side, false, draft, change)
      .then(reload)
      .catch(complain);
  };
  return (
    <CueMenu
      hit={target.hit}
      draft={draft}
      rows={rows}
      focus={focus}
      close={close}
      song={song}
      save={save}
      fixed={!!song.phraseReadOnly}
      disabled={false}
    />
  );
}
