import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { HZ, type Deck } from "./api";
import type { Bands } from "./wave-painter";

// Read only the visible part of the selected split. Keep adjacent chunks
// while the wave moves, and never transfer PCM over the webview bridge.
const cache = new Map<string, Promise<Bands>>();
export const stemFrames = HZ * 6;
function region(key: string, query: Record<string, unknown>) {
  const prior = cache.get(key);
  if (prior) return prior;
  if (cache.size >= 192) cache.delete(cache.keys().next().value!);
  const value = invoke<ArrayBuffer>("part_window", { query })
    .then((bytes) => {
      if (!bytes.byteLength) cache.delete(key);
      return new Uint8Array(bytes);
    })
    .catch(() => {
      cache.delete(key);
      return new Uint8Array();
    });
  cache.set(key, value);
  return value;
}
export function usePartLayer(
  d: Deck,
  peaks: Bands,
  span: number,
  active: boolean,
) {
  const mask = d.parts ?? 7;
  const [a, b, c] = d.part_eq
    ? [d.low, d.high, d.mid].map((v) => Math.round(v * 40) / 40)
    : [1, 1, 1];
  const original = mask === 7 && a === 1 && b === 1 && c === 1;
  const { id, length } = d;
  const stride = Math.max(120, Math.ceil(length / 64000));
  const chunk = Math.ceil(stemFrames / stride);
  const width = chunk * stride;
  const center = Math.floor(d.pos / width);
  const radius = Math.max(1, Math.ceil(span / (2 * width)));
  const from = d.detail?.from;
  const until = d.detail?.until;
  const show = active && !!peaks.length && !original;
  const key = [id, mask, a, b, c, from, until].join(":");
  const [layer, setLayer] = useState<{ key: string; bins: Bands }>();
  useEffect(() => {
    if (!show) return;
    let cancelled = false;
    const run = async () => {
      const bins = new Uint8Array(peaks.length * 2);
      bins.set(peaks);
      const segments = Math.ceil(peaks.length / (4 * chunk));
      const first = Math.max(0, center - radius - 1);
      const last = Math.min(segments - 1, center + radius + 1);
      let lastPaint = 0;
      const order = Array.from(
        { length: Math.max(0, last - first + 1) },
        (_, i) => first + i,
      ).sort((l, r) => Math.abs(l - center) - Math.abs(r - center));
      if (mask)
        for (const i of order) {
          if (cancelled) return;
          const offset = i * chunk;
          const count = Math.min(chunk, peaks.length / 4 - offset);
          const q = {
            id,
            mask,
            offset,
            count,
            gain: [a, b, c],
            detail: from != null ? { from, until } : null,
          };
          const packed = await region(key + ":" + offset, q);
          if (cancelled) return;
          if (packed.length === 4 * count)
            bins.set(packed, peaks.length + 4 * offset);
          if (i !== order.at(-1) && performance.now() - lastPaint > 180) {
            setLayer({ key, bins: bins.slice() });
            lastPaint = performance.now();
          }
        }
      if (!cancelled) setLayer({ key, bins });
    };
    const timer = window.setTimeout(() => void run(), 45);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [a, b, c, key, mask, show, id, peaks, from, until, center, chunk, radius]);
  return show && layer?.key === key ? layer.bins : peaks;
}
