import { useLocalPalette } from "../theme-session";
import { registerPrefs } from "../agent-app";
import { openSheet } from "../voice-store";
import { deckPairs, visibleDeckCount } from "../deck-order";
import { useState, useRef, useEffect, useMemo } from "react";
import {
  sides,
  blank,
  type Side,
  type Snapshot,
  type Library,
  type Review,
  issue,
  external,
} from "../api";
import { type SampleStart } from "../sample-editor";
import { pointOut } from "../widgets";
import { useTextSize } from "../display";
import { useSelectaAccount } from "../selecta-account";
import { browserMusic } from "../browser-music";
import { layoutTab, type Found, type SettingsSection } from "../settings";
import { copyWaveColor, useLayout, type Pane, prefRows } from "../layout";
import { deckRgb } from "../room-colors";
import { desktop } from "../computers";
import { type BrowserApi } from "../library";
import { waveLimit } from "../visible-audio";
import { useWaveZoom } from "../wave-gesture";
import { useStageLanes } from "../visual-room";

import type { MouseEvent } from "react";
import type { Panel, ShowPanel } from "./panels";

function deckCount(
  s: Snapshot | undefined,
  layout: ReturnType<typeof useLayout>["layout"],
  meta: Review | undefined,
) {
  const played =
    s?.review && s.review.key === meta?.name
      ? meta.passages.map((p) => p.side)
      : [];
  const assigned = s?.review
    ? []
    : Object.values(s?.room?.group?.settings?.split_decks ?? {}).flat();
  const shownCount = s
    ? visibleDeckCount(
        layout.deckCount,
        s.view.board.decks.map(
          (d, i) =>
            d.id !== blank ||
            assigned.includes(i as Side) ||
            played.includes(i as Side) ||
            (!s.review && !!s.midi_sides?.includes(i as Side)) ||
            !!s.checking?.[i] ||
            !!s.copying?.[i] ||
            (s.plan?.decks[i]?.id ?? blank) !== blank ||
            external(s.audio, i as Side),
        ),
      )
    : layout.deckCount;
  return shownCount;
}

export function useDeskView(
  s: Snapshot | undefined,
  lib: Library,
  meta: Review | undefined,
) {
  const textSize = useTextSize();
  const view = useLayout(!!s?.review, textSize.scale);
  const { view: mode, layout, patch, preset, setPrefs } = view;
  useLocalPalette(layout);
  const theirColor = lib.discovery?.waveform;
  useEffect(
    () => copyWaveColor(theirColor, layout.waveColor, patch),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per library
    [theirColor],
  );
  // Agents read and set window preferences as `view.<key>`, through the
  // same state as the menus, so the screen and its saved copy move together.
  useEffect(
    () =>
      registerPrefs({
        read: () => prefRows(layout, mode, preset),
        write: setPrefs,
      }),
    [layout, mode, preset, setPrefs],
  );
  const shownCount = deckCount(s, layout, meta);
  useStageLanes(shownCount);
  const shown = useMemo(() => sides.slice(0, shownCount), [shownCount]);
  const pairOptions = useMemo(() => deckPairs(shown), [shown]);
  const maximumZoom = waveLimit(
    Math.max(
      0,
      ...(s?.view.board.decks.map(
        (d) => (d.length * d.marks.bpm) / (60 * 48000),
      ) ?? []),
    ),
  );
  useWaveZoom(layout, patch, maximumZoom);
  return {
    view,
    shown,
    shownCount,
    pairOptions,
    maximumZoom,
    textSize,
    stacked: mode === "stack" && layout.detail,
  };
}

export function usePreferences() {
  const [customize, preferences] = useState<Pane>();
  const [settings, setSettings] = useState<SettingsSection>();
  const [settingAt, aimSetting] = useState<string>();
  const openSettings = () => {
    if (customize)
      document
        .querySelector<HTMLButtonElement>('[data-id="viewPrefs"]')
        ?.focus();
    preferences(undefined);
    aimSetting(undefined);
    setSettings("general");
  };
  return {
    customize,
    preferences,
    settings,
    setSettings,
    settingAt,
    aimSetting,
    openSettings,
  };
}

export function useDeckSelection(pairOptions: [Side, Side][]) {
  const [pairKey, pickPair] = useState("0,1");
  const [sample, editSample] = useState<SampleStart>();
  const [jumpPage, editPage] = useState(0);
  const pair = pairOptions.find((p) => p.join() === pairKey) ?? pairOptions[0];
  return { pair, pickPair, sample, editSample, jumpPage, editPage };
}

export function jumpToSetting(
  x: Found,
  close: () => void,
  show: ShowPanel,
  { preferences, aimSetting, setSettings }: ReturnType<typeof usePreferences>,
) {
  close();
  if (x.pane) {
    preferences(x.pane);
    requestAnimationFrame(() => {
      const label = document
        .querySelector(`.preferences [data-id="pref-${x.field}"]`)
        ?.closest("label");
      if (label) pointOut(label);
    });
  } else if (x.open === "layout") preferences(layoutTab(x));
  else {
    preferences(undefined);
    if (x.open === "voice") openSheet("settings");
    else if (x.open) show(x.open);
    else {
      aimSetting(x.key);
      setSettings(x.advanced ? "advanced" : x.section);
    }
  }
}

function paneFor(target: Element): Pane | undefined {
  if (target.closest(".wave,.stacked")) return "Waves";
  if (target.closest(".deck")) return "Decks";
  if (target.closest(".mixer")) return "Mixer";
  if (target.closest(".crate")) return "Library";
  if (target.closest(".timeline")) return "Review";
}

export function configurePane(
  event: MouseEvent,
  preferences: (pane: Pane) => void,
) {
  const target = event.target;
  if (
    !(target instanceof Element) ||
    target.closest(
      "dialog,.preferences,input:not([type=range]),textarea,select",
    )
  )
    return;
  const pane = paneFor(target);
  if (pane) {
    event.preventDefault();
    preferences(pane);
  }
}

export function deskClasses(
  { layout, view: mode }: ReturnType<typeof useLayout>,
  modal: Panel,
  review: boolean,
  live: boolean,
  listener: boolean,
  browsing: boolean,
  stacked: boolean,
) {
  return [
    mode,
    modal === "mapping" ? "mapping" : "",
    review ? "reviewMode" : "",
    layout.labels ? "" : "noLabels",
    layout.values ? "values" : "",
    live ? "shared" : "",
    listener ? "listening" : "",
    browsing || review ? "" : "full",
    layout.mixer ? "" : "externalMixer",
    stacked ? "stacking" : "",
    layout.overview ? "deckOverview" : "",
    layout.detail && !stacked ? "deckDetail" : "",
  ].join(" ");
}

export function useDeckHost(
  s: Snapshot | undefined,
  layout: ReturnType<typeof useLayout>["layout"],
  show: ShowPanel,
) {
  const q = (i: Side) => !!s?.pads.quant[i] && !s?.review;
  const reviewing = !!s?.review;
  useSelectaAccount(
    () => show("selecta"),
    !reviewing && !browserMusic.selectaFiles,
  );
  useEffect(() => {
    if (!reviewing)
      issue("midi_view", {
        reset: !layout.quantize,
        classic: !layout.camelot,
        guidance: layout.guidance,
      });
  }, [layout.quantize, layout.camelot, layout.guidance, reviewing]);
  const {
    jogBadge,
    colorA,
    colorB,
    colorC,
    colorD,
    colorE,
    colorF,
    colorG,
    colorH,
  } = layout;
  useEffect(() => {
    if (!desktop() || reviewing) return;
    const palette = jogBadge
      ? [colorA, colorB, colorC, colorD, colorE, colorF, colorG, colorH].map(
          deckRgb,
        )
      : null;
    issue("midi_view", { palette });
  }, [
    reviewing,
    jogBadge,
    colorA,
    colorB,
    colorC,
    colorD,
    colorE,
    colorF,
    colorG,
    colorH,
  ]);
  const navigate = useRef<(x: Snapshot) => void>(() => {});
  const [monitorHost, setMonitorHost] = useState<HTMLDivElement | null>(null);
  const browser = useRef<BrowserApi>(null);
  const [headDraft, setHeadDraft] = useState<number>();
  const headPercent = headDraft ?? layout.playhead;
  const [layoutSlot, setLayoutSlot] = useState<HTMLDivElement | null>(null);
  const latest = useRef(s);
  return {
    q,
    reviewing,
    navigate,
    monitorHost,
    setMonitorHost,
    browser,
    headPercent,
    setHeadDraft,
    layoutSlot,
    setLayoutSlot,
    latest,
  };
}
