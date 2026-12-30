import { validLibraryReport, type LibraryReport } from "./library-report.ts";
import { validCueReport, type CueReport } from "./cue-report.ts";

export type Surface = "desk" | "radio" | "download";
export type UsageKey = "usage.selecta" | "usage.named";
export type UsageSettings = {
  registry: Readonly<
    Record<string, { usage?: boolean; hold?: boolean; external?: boolean }>
  >;
  chosen: () => string[];
  touch: (key: UsageKey) => void;
};
export type Capture = {
  event: string;
  distinct_id: string;
  properties: Record<string, unknown>;
};
export function project(region?: string, token?: string) {
  if (
    (region === "us" || region === "eu") &&
    token &&
    /^phc_[A-Za-z0-9_-]{12,146}$/.test(token)
  )
    return { host: region + ".i.posthog.com", token };
}
export function accountKey(value?: string) {
  return value && /^[a-zA-Z0-9_-]{16,96}$/.test(value) ? value : undefined;
}
export function cleanLabel(value: string) {
  const name = Array.from(value.trim()).slice(0, 28).join("");
  return /^(guest(?:\s|$)|https?:)|@|\p{Cc}/iu.test(name) ? "" : name;
}
export function reporter(
  platform: "web" | "windows",
  surface: Surface,
  version: string,
  send: (row: Capture) => void,
) {
  let user = "",
    visit = "",
    partial = false,
    first = true,
    played = false,
    joinSequence = 0,
    joined = false,
    sounded = false,
    active = 0;
  let quality: "none" | "partial" | "complete" = "none";
  let layout = "",
    since = 0;
  const regions = new Map<string, number>();
  const faults = new Set<string>();
  const totals = new Map<
    string,
    { presses: number; repeats: number; misses: number }
  >();
  function emit(event: string, details: Record<string, unknown> = {}) {
    if (!user) return;
    send({
      event,
      distinct_id: user,
      properties: {
        schema: 1,
        platform,
        surface,
        version,
        visit,
        partial,
        identity: user.startsWith("account:") ? "account" : "guest",
        $geoip_disable: true,
        ...details,
      },
    });
  }
  function stop() {
    user = visit = layout = "";
    quality = "none";
    totals.clear();
    regions.clear();
    faults.clear();
    active = 0;
    first = true;
    played = joined = sounded = false;
  }
  function flush(now: number) {
    if (!user || !layout) return;
    const seconds = Math.min(
      300,
      Math.max(0, Math.round((now - since) / 1000)),
    );
    since = now;
    const activity = regions.size;
    for (const [region, presses] of regions)
      emit("region_summary", { layout, region, presses });
    regions.clear();
    if (seconds || activity || totals.size)
      emit("layout_exposure", { layout, seconds });
    for (const [key, stats] of totals) {
      const [control, input, area] = key.split(".");
      emit("control_summary", { layout, control, input, area, ...stats });
    }
    totals.clear();
  }
  return {
    stop,
    flush,
    start(id: string, verified: boolean, late: boolean) {
      stop();
      if (!accountKey(id)) return;
      user = (verified ? "account:" : "guest:") + id;
      visit = crypto.randomUUID();
      partial = late;
      emit("app_opened");
    },
    label(value: string) {
      const dj_name = cleanLabel(value);
      emit("$set", dj_name ? { $set: { dj_name } } : { $unset: ["dj_name"] });
    },
    join() {
      if (!user) return 0;
      active = ++joinSequence;
      joined = sounded = false;
      emit("room_join_started", { attempt: active });
      return active;
    },
    success(n: number) {
      if (!n || active !== n || joined) return;
      joined = true;
      emit("room_joined", { attempt: n });
    },
    failed(n: number, error: unknown) {
      if (!n || active !== n || joined) return;
      const text = String(error);
      const reason = /full/i.test(text)
        ? "full"
        : /version|update|outdated/i.test(text)
          ? "version"
          : /missing|unavailable|expired/i.test(text)
            ? "missing"
            : /timed out|too long/i.test(text)
              ? "timeout"
              : /autoplay|gesture/i.test(text)
                ? "autoplay"
                : "other";
      emit("room_join_failed", { attempt: n, reason });
      active = 0;
    },
    audio() {
      if (!active || !joined || sounded) return;
      sounded = true;
      emit("room_audio_started", { attempt: active });
    },
    local(ready: boolean, playing: boolean, playPress: boolean) {
      if (!user || !ready) return;
      if (first) {
        first = false;
        emit("first_track_ready");
      }
      if (!played && playing) {
        played = true;
        emit("first_playback", { start: playPress ? "play_press" : "other" });
      }
    },
    download(portable: boolean) {
      emit("download_clicked", {
        target: portable ? "windows_zip" : "windows_setup",
      });
    },
    library(value: LibraryReport) {
      if (
        !user ||
        surface !== "desk" ||
        quality === "complete" ||
        !validLibraryReport(value)
      )
        return;
      const done = value.artwork_files === value.artwork_checked;
      if (!done && quality === "partial") return;
      quality = done ? "complete" : "partial";
      emit("library_quality", value);
    },
    correction(value: CueReport) {
      if (surface === "desk" && validCueReport(value)) emit("cue_edit", value);
    },
    settings({ registry, chosen }: UsageSettings) {
      if (!user || surface !== "desk") return;
      // Iterate the shipped names. Never send a stored key, its suffix, or the
      // order in which the DJ made changes.
      const keys = new Set(chosen());
      const names = Object.keys(registry)
        .filter((key) => {
          const row = registry[key];
          return (
            row.usage === true && !row.hold && !row.external && keys.has(key)
          );
        })
        .sort();
      if (names.length) emit("settings_changed", { names });
    },
    layout(next: string, now: number) {
      if (!user || layout === next) return;
      flush(now);
      since = now;
      layout =
        /^(keyboard|controller|practice|review)\.(mix|stack|browse)\.(minimal|wide|traditional|snap)$/.test(
          next,
        )
          ? next
          : "";
    },
    region(target: string) {
      if (!user || !layout) return;
      const region =
        /^(wave|overview|detail|deck|channel)[0-7]$/.exec(target)?.[1] ??
        /^(tracks|filters|sources|library)-[0-3]$/.exec(target)?.[1] ??
        (target === "mixer" ? target : undefined);
      if (region) regions.set(region, (regions.get(region) ?? 0) + 1);
    },
    fault(issue: string, active: boolean) {
      if (
        !user ||
        ![
          "output_lost",
          "room_load",
          "link",
          "clock_paused",
          "output_behind",
          "control_order",
        ].includes(issue)
      )
        return;
      if (!active) faults.delete(issue);
      else if (!faults.has(issue)) {
        faults.add(issue);
        emit("desk_issue", { issue });
      }
    },
    press(
      name: string,
      input: string,
      area: number,
      repeat: boolean,
      miss: boolean,
    ) {
      if (
        !user ||
        !layout ||
        !["play", "cue", "snap", "align"].includes(name) ||
        !["mouse", "touch", "pen"].includes(input) ||
        !(area > 0)
      )
        return;
      const key = [
        name,
        input,
        area < 600 ? "small" : area < 1500 ? "medium" : "large",
      ].join(".");
      const row = totals.get(key) ?? { presses: 0, repeats: 0, misses: 0 };
      row.presses++;
      if (repeat) row.repeats++;
      if (miss) row.misses++;
      totals.set(key, row);
    },
  };
}
