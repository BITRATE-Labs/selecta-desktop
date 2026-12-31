// The DJs in a room, for people who listen. The same tiles as on Stage.
import { useEffect, useRef, useState } from "react";
import { djLogo, type Logo } from "./dj-logo";
import { leaveMs, left, paintTile, type StageDj } from "./dj-tile";
import "./dj-tiles.css";

function Tile({ name, color, logo }: StageDj) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [picture, show] = useState<{ ref: string; logo: Logo }>();
  useEffect(() => {
    if (!logo) return;
    let open = true;
    void djLogo(logo).then((found) => {
      if (open && found) show({ ref: logo, logo: found });
    });
    return () => {
      open = false;
    };
  }, [logo]);
  const drawn = picture && picture.ref === logo ? picture.logo : undefined;
  useEffect(() => {
    const node = canvas.current!;
    const sizes = new ResizeObserver(([{ contentRect }]) => {
      const { width, height } = contentRect;
      const ctx = node.getContext("2d");
      if (!width || !height || !ctx) return;
      const scale = Math.max(1, window.devicePixelRatio || 1);
      node.width = Math.round(width * scale);
      node.height = Math.round(height * scale);
      ctx.scale(node.width / width, node.height / height);
      const unit = Math.min(0.68, Math.max(0.5, width / 330));
      paintTile(ctx, { name, color }, drawn, width, height, unit);
    });
    sizes.observe(node);
    return () => sizes.disconnect();
  }, [name, color, drawn]);
  return (
    <canvas
      key={drawn ? "logo" : "name"}
      ref={canvas}
      role="img"
      aria-label={name}
    />
  );
}

export function DjTiles({ djs }: { djs: StageDj[] }) {
  const [shown, show] = useState(djs);
  const key = JSON.stringify(djs);
  const latest = useRef(shown);
  useEffect(() => {
    const next: StageDj[] = JSON.parse(key);
    const change = () => show((latest.current = next));
    if (!next.length || !left(latest.current, next)) return change();
    const timer = window.setTimeout(change, leaveMs);
    return () => clearTimeout(timer);
  }, [key]);
  if (!shown.length) return null;
  return (
    <ul className="djTiles" data-count={shown.length} aria-label="DJs">
      {shown.map((dj, i) => (
        <li key={dj.name + i}>
          <Tile {...dj} />
        </li>
      ))}
    </ul>
  );
}
