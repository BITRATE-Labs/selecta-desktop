import { mayScan, periodicCheck } from "../activity";
import { useState, useRef, useEffect } from "react";
import { type Snapshot, type Library, complain } from "../api";
import { providers } from "../music";
import { readLinked } from "../linked-libraries";
import { readSource } from "../source";

import type { RefObject } from "react";

function firstSource(lib: Library, openNative: boolean | undefined) {
  const pausedSource = lib.catalog?.source_paused,
    hasProfile = lib.discovery?.personal;
  if (openNative) return readSource("connect");
  if (!pausedSource && lib.changed && lib.catalog?.linked)
    return readSource("refresh");
  if (
    !pausedSource &&
    hasProfile &&
    !lib.catalog?.linked &&
    lib.discovery?.files.length
  )
    return readSource("detected", 0);
}

function canCheck(state: Snapshot | undefined) {
  return (
    mayScan() &&
    state &&
    !state.importing.active &&
    !state.review &&
    !state.view.board.decks.some((d) => d.playing)
  );
}

export function useSources(
  lib: Library,
  latest: RefObject<Snapshot | undefined>,
  request: RefObject<number>,
  reload: () => Promise<void>,
) {
  const autoChecked = useRef(false);
  const [openingSources, setOpeningSources] = useState(false);
  const [sourceError, sourceFailed] = useState(false);
  const hasProfile = lib.discovery?.personal;
  const nativeSource = lib.catalog?.linked?.native;
  const pausedSource = lib.catalog?.source_paused;
  const openNative =
    nativeSource ||
    (!lib.catalog?.linked &&
      hasProfile &&
      lib.discovery?.database &&
      !pausedSource);
  useEffect(() => {
    if (
      autoChecked.current ||
      lib.generation == null ||
      (lib.qa &&
        !lib.qa.startsWith("auto-") &&
        !lib.qa.startsWith("beatport-") &&
        !lib.qa.startsWith("libraries-"))
    )
      return;
    autoChecked.current = true;
    const before = request.current;
    setOpeningSources(true);
    const report = (e: unknown) => {
      sourceFailed(true);
      complain(e);
    };
    // Only one catalog job owns the progress indicator and save transaction.
    // Reopen links in order, keeping every other provider usable on a failure.
    void (async () => {
      const initial = firstSource(lib, openNative);
      let opened = !!initial;
      if (initial) await initial.catch(report);
      for (const name of providers) {
        if (lib.catalog?.collections?.[name]) {
          opened = true;
          await readLinked(name, "reopen").catch((e) => complain(String(e)));
        } else if (hasProfile) {
          const found = await readLinked(name, "detected").catch((e) =>
            complain(String(e)),
          );
          if (found) opened = true;
        }
      }
      // A quick reopen can finish before the first generation poll.
      if (opened && request.current === before) await reload();
    })().finally(() => setOpeningSources(false));
  }, [lib, hasProfile, openNative, pausedSource, reload, request]);
  useEffect(() => {
    if (!hasProfile || lib.qa || openingSources) return;
    let checking = false,
      stopped = false;
    const check = async () => {
      if (checking) return;
      checking = true;
      try {
        for (const key of providers) {
          const state = latest.current;
          if (stopped || !canCheck(state)) break;
          const linked = lib.catalog?.collections?.[key];
          if (!linked && key !== "usb" && key !== "engine") continue;
          try {
            if (await readLinked(key, linked ? "check" : "detected")) {
              await reload();
              break;
            }
          } catch {
            // Keep the last good edition until an offline or busy source returns.
          }
        }
      } finally {
        checking = false;
      }
    };
    const stop = periodicCheck(60000, check, { visibleOnly: true });
    return () => {
      stopped = true;
      stop();
    };
  }, [
    hasProfile,
    lib.qa,
    lib.catalog?.collections,
    openingSources,
    reload,
    latest,
  ]);
  useEffect(() => {
    if (!nativeSource || pausedSource || lib.qa) return;
    let checking = false;
    const check = () => {
      const x = latest.current;
      if (
        checking ||
        !x ||
        x.importing.active ||
        x.review ||
        x.view.board.decks.some((d) => d.playing) ||
        !mayScan()
      )
        return;
      checking = true;
      readSource("connect")
        .catch(() => {
          /* Keep the last good library while the source is unavailable. */
        })
        .finally(() => {
          checking = false;
        });
    };
    return periodicCheck(60000, check, { visibleOnly: true });
  }, [nativeSource, pausedSource, lib.qa, latest]);
  return { openingSources, sourceError, openNative, hasProfile };
}
