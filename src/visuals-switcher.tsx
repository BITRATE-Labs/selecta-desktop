import { useMemo, type ReactNode } from "react";
import { DeckColors } from "./visuals-colors";
import { DraftMonitor } from "./stage-live-monitor";
import { Director, LayoutPicture, pictures, Thumb } from "./visual-tiles";
import {
  surfacesOf,
  usesCornerMark,
  validMedia,
  type VisualScene,
  type Tag,
} from "./visual-show";
import type { VisualDesk } from "./visuals-control";
import { VisualEffects } from "./visuals-effects";
import { TransitionControls } from "./visual-transitions";
import { LayerMixer, hasMix } from "./visual-mixer";
import { browserVisualMedia } from "./visual-media";
import { browserCapture } from "./visual-capture";
import { ListenerOption } from "./visual-stream";
import { streamLayout } from "./stream-layout";

type Props = { desk: VisualDesk };

/** What Orbit's laptop can show. */
const laptopViews = {
  dj: "DJ view",
  vj: "VJ view",
  "dj|vj": "DJ + VJ",
  track: "Track list",
  window: "Selecta window",
};
const laptopView = (z: VisualScene["zones"][number]) =>
  z.content === "window"
    ? "window"
    : z.content !== "mirror"
      ? undefined
      : z.display === "track"
        ? "track"
        : String(z.split ?? "dj|vj");
const laptopZone = (view: string) => ({
  content: view === "window" ? "window" : "mirror",
  display: view === "track" ? "track" : "standard",
  split: view === "window" || view === "track" ? "dj" : view,
});

function Laptop({ desk }: Props) {
  const { laptop, view, relink } = desk.library;
  const { go } = desk;
  if (view !== "laptop" || relink || !laptop) return null;
  const local = !!browserCapture();
  return (
    <div className="vjLaptop" role="group" aria-label="Laptop display">
      {Object.entries(laptopViews).map(([key, name]) => (
        <div key={key} className="vjTile">
          <button
            aria-pressed={key === laptopView(laptop)}
            data-hint={
              key === "window"
                ? local
                  ? "Choose an app window in Preview before Take"
                  : "Shows your library and settings too"
                : key === "dj"
                  ? "Four live decks with a simulated library"
                  : undefined
            }
            onClick={() =>
              go((s) => ({
                ...s,
                zones: s.zones.map((z) =>
                  z.id === "laptop" ? { ...z, ...laptopZone(key) } : z,
                ),
              }))
            }
          >
            <img src={pictures["laptop-" + key.replace("|", "-")]} alt="" />
            <span>{local && key === "window" ? "App window" : name}</span>
          </button>
        </div>
      ))}
      <button
        onClick={() =>
          go((s) => ({
            ...s,
            zones: s.zones.map((z) =>
              /^deck-[1-4]$/.test(z.id)
                ? {
                    ...z,
                    content: "deck",
                    display: "track",
                    titles: z.titles === "never" ? "never" : "audible",
                  }
                : z,
            ),
          }))
        }
      >
        Deck track cards
      </button>
    </div>
  );
}

function LayoutTiles({ desk }: Props) {
  const { view, layouts, named, activeLayout: active, recall } = desk.library;
  const { base, told, liveSignature, selectScene, edited } = desk;
  if (view !== "layouts") return null;
  return (
    <>
      {layouts.map(({ name, layout, signature }) => (
        <div key={name} className="vjTile">
          <button
            aria-pressed={signature === liveSignature}
            onClick={() => selectScene(layout)}
          >
            <LayoutPicture
              layout={layout}
              base={base}
              scene={told.onScreen?.scene}
            />
            <span>{name}</span>
          </button>
        </div>
      ))}
      {desk.venue === "simple" && (
        <div className="vjTile">
          <button
            type="button"
            disabled={desk.pending}
            aria-pressed={!!desk.draft.streamPreset}
            data-id="stream-tile"
            data-hint="Load Stream into Preview"
            onClick={() => selectScene(streamLayout)}
          >
            <LayoutPicture layout={streamLayout} base={base} />
            <span>Stream</span>
            <small>
              {desk.draft.streamPreset && !edited ? "Live" : "Preview"}
            </small>
          </button>
        </div>
      )}
      {named.length > 0 && (
        <strong className="vjSavedHeading">
          Saved layouts · Load into Preview
        </strong>
      )}
      {named.map((item) => (
        <div key={item.id} className="vjTile">
          <button
            type="button"
            disabled={desk.pending}
            aria-label={"Preview " + item.name}
            aria-pressed={item.id === active}
            data-hint={"Load " + item.name + " into Preview"}
            onClick={() => recall(item)}
          >
            <LayoutPicture
              layout={item.layout}
              base={base}
              scene={told.onScreen?.scene}
            />
            <span>{item.name}</span>
            {item.id === active && <small>{edited ? "Preview" : "Live"}</small>}
          </button>
        </div>
      ))}
    </>
  );
}

function MediaTiles({ desk }: Props) {
  const { data, relink, replace, current, all, setClips } = desk.library;
  const { selected, selectedFile: file, cue, base } = desk;
  const inBank = useMemo(() => new Set(current.clips), [current.clips]);
  const media = useMemo(() => data.media.filter(validMedia), [data.media]);
  return (all || relink ? media : current.clips).map((name) => {
    const included = inBank.has(name);
    const toggle = (included ? "Remove from " : "Add to ") + current.name;
    return (
      <div key={name} className="vjTile">
        <button
          aria-pressed={name === file}
          onClick={() => (relink ? replace(relink, name) : cue(name))}
          disabled={!selected.length}
          data-hint={name}
        >
          <Thumb file={name} base={base} />
          <span>{name}</span>
        </button>
        <button
          aria-label={toggle}
          data-hint={toggle}
          onClick={() =>
            setClips(
              included
                ? current.clips.filter((n) => n !== name)
                : [...current.clips, name],
            )
          }
        >
          {included ? "−" : "+"}
        </button>
      </div>
    );
  });
}

function Bank({ desk }: Props) {
  const { clips, relink, all, data, current, browse, addMedia } = desk.library;
  return (
    <div className="vjBank">
      {!clips && !relink ? (
        <LayoutTiles desk={desk} />
      ) : (
        <MediaTiles desk={desk} />
      )}
      {clips && !(all ? data.media : current.clips).length && (
        <button
          className="vjEmpty"
          onClick={() => (data.media.length ? browse("all") : void addMedia())}
        >
          {data.media.length
            ? "Choose from All media"
            : browserVisualMedia()
              ? "Import images, WebM or MP4"
              : "Import WebM, PNG or WebP"}
        </button>
      )}
      <Laptop desk={desk} />
    </div>
  );
}

function Auto({ desk }: Props) {
  const { active, auto, draft, selected, needsOwnTake, stopAuto, setAuto } =
    desk;
  const { rack } = desk.library;
  return (
    <button
      type="button"
      disabled={
        !auto &&
        (needsOwnTake(draft) || !active || rack.length < 2 || !selected.length)
      }
      aria-pressed={auto}
      data-hint={
        !auto && (!active || rack.length < 2)
          ? "Needs two clips and a playing master with a beat grid"
          : "Every phrase"
      }
      onClick={() => (auto ? stopAuto() : setAuto(true))}
    >
      Auto
    </button>
  );
}

function ClipCue({ desk }: Props) {
  const { selectedFile: file, edit } = desk;
  const { clips, tags, relink, setRelink } = desk.library;
  if (!file || !clips) return null;
  return (
    <>
      <select
        aria-label="Clip cue"
        value={tags[file] ?? "steady"}
        onChange={(e) =>
          edit({
            tags: {
              ...tags,
              [file]: e.target.value as Tag,
            },
          })
        }
      >
        <option value="steady">Steady</option>
        <option value="build">Build</option>
        <option value="drop">Drop</option>
        <option value="breakdown">Breakdown</option>
      </select>
      <button
        aria-pressed={!!relink}
        onClick={() => setRelink(relink ? "" : file)}
      >
        Replace {file}
      </button>
    </>
  );
}

function MediaTabs({ desk }: Props) {
  const { venue, stopAuto, patch } = desk;
  const {
    banks,
    bank,
    laptop,
    view,
    relink,
    setRelink,
    browse,
    addMedia,
    all,
    current,
  } = desk.library;
  return (
    <div className="vjBar vjTabs">
      {(
        [
          ["layouts", "Layouts"],
          ...(venue === "orbit" && laptop
            ? ([["laptop", "Laptop"]] as const)
            : []),
          ["all", "All media"],
        ] as const
      ).map(([key, name]) => (
        <button
          key={key}
          aria-pressed={view === key && !relink}
          onClick={() => {
            setRelink("");
            browse(key);
          }}
        >
          {name}
        </button>
      ))}
      {banks.map((b, i) => (
        <button
          key={i}
          aria-pressed={view === "bank" && bank === i && !relink}
          onClick={() => {
            stopAuto();
            setRelink("");
            browse("bank");
            if (bank !== i) patch({ bank: i });
          }}
        >
          {b.name}
        </button>
      ))}
      <button
        aria-label="Add a bank"
        data-hint="Add a bank"
        onClick={() => {
          stopAuto();
          patch({
            bank: banks.length,
            banks: [
              ...banks,
              { name: "Bank " + (banks.length + 1), clips: [] },
            ],
          });
          browse("bank");
        }}
      >
        +
      </button>
      <button onClick={() => void addMedia()}>Import media</button>
      {view === "bank" && <Auto desk={desk} />}
      {all && <span>Add to {current.name}</span>}
      <ClipCue desk={desk} />
    </div>
  );
}

function Preview({ desk, previewRate }: Props & { previewRate: number }) {
  const { edited, auto, measured, ready, signature, mediaError } = desk;
  return (
    <div className={"vjScreen" + (edited && !auto ? "" : " vjHidden")}>
      <div>
        <strong>
          Preview{" "}
          {measured != null && ready && (
            <small
              style={{
                color:
                  measured.rate < previewRate * 0.9 || measured.gap > 100
                    ? "var(--amber)"
                    : "var(--muted)",
              }}
            >
              {measured.rate} fps
              {measured.gap > 100 && ` · ${measured.gap} ms hold`}
              {measured.scale < 1 && ` · ${Math.round(measured.scale * 100)}%`}
            </small>
          )}
        </strong>
        {ready !== signature && (
          <span>{mediaError ? "Unavailable" : "Loading"}</span>
        )}
      </div>
      <div className="vjFrame">
        <DraftMonitor desk={desk} follow />
      </div>
    </div>
  );
}

function Logo({ desk }: Props) {
  const { base, told, measured } = desk;
  const { changeLogo, resizeLogo } = desk.director;
  const { data } = desk.library;
  return (
    <div className="vjRow" role="group" aria-label="Logo">
      <strong>Logo</strong>
      {data.logo?.src && (
        <>
          <Thumb logo base={base} file={data.logo.src} />
          {[false, true].map((on) => (
            <button
              key={String(on)}
              aria-pressed={data.logo!.on === on}
              onClick={() => changeLogo({ on })}
            >
              {on ? "On" : "Off"}
            </button>
          ))}
          <label>
            Size{" "}
            <input
              type="range"
              min={0.5}
              max={1.3}
              step={0.05}
              disabled={!data.logo.on}
              value={data.logo.size}
              onChange={({ target }) => resizeLogo(target.valueAsNumber)}
              onPointerUp={() => changeLogo({ size: data.logo?.size })}
              onKeyUp={() => changeLogo({ size: data.logo?.size })}
            />
          </label>
        </>
      )}
      <button onClick={() => changeLogo({ pick: true })}>
        {data.logo?.src ? "Change" : "Choose your logo"}
      </button>
      {data.logo?.src && (
        <button onClick={() => changeLogo({ remove: true })}>Remove</button>
      )}
      <span className="vjStatus" role="status">
        {data.logo?.src && (told.logoFault ?? measured?.logoFault)}
      </span>
    </div>
  );
}

function DirectorPanel({ desk }: Props) {
  const { whole, follows, selected, draft, venue } = desk;
  const { direction, screen, pace, show, direct, changeLogo } = desk.director;
  const { data } = desk.library;
  return (
    <div className="vjRight">
      <ListenerOption desk={desk} />
      {venue === "simple" && hasMix(draft) && (
        <LayerMixer desk={desk} key={draft.name} />
      )}
      <Director
        layered={venue === "simple" && hasMix(desk.live)}
        direction={direction}
        every={whole && !follows ? 0 : direction.every}
        screen={screen}
        disabled={!selected.length}
        pace={pace}
        show={show}
        use={(id, on) => direct({ uses: { [id]: on } })}
      />
      <DeckColors
        value={direction.division}
        onChange={(division) => direct({ division })}
      />
      <Logo desk={desk} />
      <div className="vjRow">
        {usesCornerMark(draft) && (
          <button
            aria-pressed={data.logo?.mark !== false}
            onClick={() => changeLogo({ mark: data.logo?.mark === false })}
          >
            Selecta mark · {data.logo?.mark !== false ? "On" : "Off"}
          </button>
        )}
        <VisualEffects
          desk={desk}
          now
          ids={surfacesOf(draft, selected, venue)}
        />
      </div>
    </div>
  );
}

function Targets({ desk, controls }: Props & { controls: ReactNode }) {
  const { groups, selected, patch, whole, follows, cue } = desk;
  return (
    <div className="vjBar">
      {groups.size > 1 &&
        Array.from(groups).map(([name, ids]) => (
          <button
            key={name}
            disabled={!ids.length}
            aria-pressed={
              ids.length === selected.length &&
              ids.every((id) => selected.includes(id))
            }
            onClick={() => patch({ selected: ids })}
          >
            {name}
          </button>
        ))}
      {!whole && (
        <button aria-pressed={follows} onClick={() => cue("+auto")}>
          Director
        </button>
      )}
      {controls}
      <span className="vjStatus" />
      <TransitionControls desk={desk} />
    </div>
  );
}

/** Keep the private Stage monitor mounted while the Layout page is in front. */
export function VisualSwitcher({
  desk,
  visible,
  lighting,
  output,
  controls,
  previewRate,
}: Props & {
  visible: boolean;
  lighting?: ReactNode;
  output: ReactNode;
  controls: ReactNode;
  previewRate: number;
}) {
  const { open, program } = desk;
  return (
    <div className={"vjSwitch" + (visible ? "" : " vjHidden")} inert={!visible}>
      <div className="vjLeft">
        <div className="vjFrame">
          {open && visible && output}
          <strong>{program ? "Live" : "Nothing live"}</strong>
        </div>
        <Targets desk={desk} controls={controls} />
        <MediaTabs desk={desk} />
        <div className="vjUnder">
          <Bank desk={desk} />
          {visible && <Preview desk={desk} previewRate={previewRate} />}
        </div>
      </div>
      {lighting ?? <DirectorPanel desk={desk} />}
    </div>
  );
}
