// The listener's lane: the songs they can hear, and nothing about decks.
// Shared by the desk a room link opens (listen-desk.tsx) and the radio page
// (web/src/main.tsx), which give it their own clock, names and pictures.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Heard,
  heights,
  labelled,
  nameplate,
  ROW,
  RULE,
  type Channel,
} from "./heard";
import { Sea } from "./listen-sea";
import { now } from "./transport-view";
import "./listen-waves.css";

export type Heading = Channel & { pos: number; length: number };
type Named = Parameters<typeof labelled>[0];
export type ListenSource = {
  /** Every deck at time `t`, or undefined while no music is arriving. */
  read: (t: number) => { decks: Heading[]; master: number } | undefined;
  /** A track's names, or undefined when the page has none for it now. */
  song: (id: string) => Named;
  /** Its four-byte picture. */
  picture: (id: string) => Promise<Uint8Array>;
};
type Row = {
  id: string;
  color: string;
  label: string;
  title: string;
  artist: string;
};
const notes = {
  joining: "Getting the music…",
  quiet: "Quiet for now. The next song will pop up here.",
  // Heard, but from no deck: the DJ's sampler, for example.
  music: "Enjoy the music. Songs pop up here.",
};
type Words = { title: string; artist: string; secret?: true };
const say = (r: Row) =>
  r.label + ": " + r.title + (r.artist ? " by " + r.artist : "");

export function ListenWaves(source: ListenSource) {
  const lane = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const names = useRef(new Map<string, HTMLElement>());
  const latest = useRef(source);
  const [rows, setRows] = useState<Row[]>([]);
  const [note, setNote] = useState<keyof typeof notes>("joining");
  const [spoken, speak] = useState("");
  useLayoutEffect(() => {
    latest.current = source;
  });

  useEffect(() => {
    const heard = new Heard();
    const sea = new Sea(canvas.current!);
    const calm = matchMedia("(prefers-reduced-motion: reduce)");
    const places = new Map<string, { pos: number; length: number }>();
    const words = new Map<string, Words>();
    const waves = new Map<string, Float32Array | undefined>();
    let silent: Heading[] = [];
    let mood: keyof typeof notes = "joining";
    let shown: Row[] = [];
    let frame = 0,
      last = now(),
      empty = 0,
      loud = 0,
      closed = false;

    function fetchWave(id: string, length: number) {
      if (waves.has(id)) return;
      if (waves.size >= 16) waves.delete(waves.keys().next().value!);
      waves.set(id, undefined);
      latest.current
        .picture(id)
        .then((bins) => {
          if (!bins.length) throw Error("No picture yet");
          waves.set(id, heights(bins, length / 48000));
        })
        // The wave rolls gently without one.
        .catch(() => window.setTimeout(() => waves.delete(id), 3000));
    }
    function name(id: string) {
      const song = latest.current.song(id);
      if (song || !words.has(id)) words.set(id, labelled(song));
      return words.get(id)!;
    }
    function tell(next: Row[]) {
      if (JSON.stringify(next) === JSON.stringify(shown)) return;
      // Speak arrivals and new labels, not songs that have gone.
      const old = shown.map(say);
      const fresh = next.map(say).filter((x) => !old.includes(x));
      if (fresh.length) speak(fresh.join(". "));
      shown = next;
      setRows(next);
    }

    function step() {
      frame = requestAnimationFrame(step);
      const t = now();
      const dt = Math.max(0, Math.min(100, t - last));
      last = t;
      const sound = latest.current.read(t);
      if (sound) silent = sound.decks.map((d) => ({ ...d, level: 0 }));
      heard.step(sound?.decks ?? silent, sound?.master ?? 0, t);
      for (const d of sound?.decks ?? [])
        if (d.id && d.playing && d.length) fetchWave(d.id, d.length);
      for (const id of places.keys())
        if (!heard.tracks.has(id)) {
          places.delete(id);
          words.delete(id);
        }
      const songs = [...heard.tracks].map(([id, k]) => {
        const d = sound?.decks[k.deck];
        const p = places.get(id) ?? { pos: 0, length: 0 };
        // Its deck may already hold another song: let this one roll on out.
        if (d?.id === id) Object.assign(p, { pos: d.pos, length: d.length });
        else if (k.leaving) p.pos += 48 * dt;
        places.set(id, p);
        return Object.assign(k, p, {
          wave: waves.get(id),
          secret: !!name(id).secret,
        });
      });
      tell(
        songs.map(({ id, color, label }) => {
          const { title, artist } = name(id);
          return { id, color, label, title, artist };
        }),
      );
      let top = ROW.top;
      for (const k of songs) {
        const { room, alpha } = nameplate(k.grow, calm.matches);
        const el = names.current.get(k.id);
        if (el) {
          el.style.opacity = alpha.toFixed(3);
          el.style.transform = `translate3d(0,${top.toFixed(1)}px,0)`;
        }
        top += room * ROW.height;
      }
      sea.draw(songs, top, t, dt, calm.matches);
      if (songs.length || !sound) empty = loud = t;
      if (sound && sound.master > RULE.on) loud = t;
      if (!songs.length) {
        const next = !sound
          ? "joining"
          : t - loud > 1500
            ? "quiet"
            : t - empty > 1500
              ? "music"
              : mood;
        if (next !== mood) setNote((mood = next));
      }
    }
    function wake() {
      cancelAnimationFrame(frame);
      if (!closed && !document.hidden) step();
    }
    const sizes = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      sea.size(width, height);
    });
    sizes.observe(lane.current!);
    document.addEventListener("visibilitychange", wake);
    wake();
    return () => {
      closed = true;
      cancelAnimationFrame(frame);
      sizes.disconnect();
      document.removeEventListener("visibilitychange", wake);
    };
  }, []);

  return (
    <div ref={lane} className="listenWaves" data-id="listen-waves">
      <canvas ref={canvas} aria-hidden="true" />
      <div className="riders" aria-hidden="true">
        {rows.map((r) => (
          <div
            key={r.id}
            className="rider"
            ref={(el) => {
              if (!el) return;
              names.current.set(r.id, el);
              el.style.setProperty("--rider", r.color);
              return () => void names.current.delete(r.id);
            }}
          >
            <strong dir="auto">{r.title}</strong>
            <span>
              <b>{r.label}</b>
              {r.artist && <bdi>{r.artist}</bdi>}
            </span>
          </div>
        ))}
      </div>
      {!rows.length && <p className="seaNote">{notes[note]}</p>}
      <p className="spoken" aria-live="polite">
        {spoken}
      </p>
    </div>
  );
}
