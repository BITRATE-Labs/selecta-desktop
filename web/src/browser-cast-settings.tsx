import { StreamPreview } from "../../src/stream-preview";
import { useRef, useState, type MouseEvent } from "react";
import { onAir, transmit } from "../../src/broadcast";
import { destinationName } from "../../src/destinations";
import { defaultVideoRate, videoRates } from "../../src/stage-delivery";
import type { Venue } from "../../src/visual-show";
import { browserCast } from "./browser-cast";
import type { Review, Settings } from "./browser-cast-run";

type View = ReturnType<typeof browserCast.snapshot>;
export type Run = (task: () => Promise<void>) => void;

function Choice<T extends string | number>({
  label,
  values,
  value,
  change,
  busy,
  format = String,
}: {
  label: string;
  values: readonly T[];
  value: T;
  busy: boolean;
  change: (next: T) => void;
  format?: (value: T) => string;
}) {
  return (
    <label>
      {label}
      <select
        disabled={busy}
        value={value}
        onChange={(event) => change(values[event.target.selectedIndex])}
      >
        {values.map((item) => (
          <option key={item} value={item}>
            {format(item)}
          </option>
        ))}
      </select>
    </label>
  );
}

export const rate = (kbps: number) => kbps + " kbps";
const keyframe = (seconds: number) => (seconds ? seconds + " s" : "Auto");
const quality = { speed: "Speed", balanced: "Balanced", quality: "Quality" };

export function Summary({
  review,
  active = false,
}: {
  review: Review;
  active?: boolean;
}) {
  const { profile, settings, audioKbps } = review;
  const direct = profile.service === "WHIP";
  return (
    <>
      <h3>
        {profile.service} · {profile.name}
      </h3>
      <p className="castProgram">
        {destinationName[settings.venue]} · {active && "Target "}
        {settings.height}p · {settings.fps} fps ·{" "}
        {direct
          ? settings.videoKbps
            ? "Up to " + rate(settings.videoKbps)
            : "Auto bitrate"
          : rate(settings.videoKbps)}
        <br />
        {direct ? (
          "WebRTC · Master audio"
        ) : (
          <>
            {quality[settings.quality]} · Keyframes{" "}
            {keyframe(settings.keyframeSeconds)}
            <br />
            Master audio · Stereo AAC · {rate(audioKbps)}
          </>
        )}
      </p>
      {!active && direct && (
        <p>
          WebRTC chooses the codecs, audio bitrate and keyframes. Picture size
          and frame rate can drop on a slow connection.
        </p>
      )}
      {!active && !direct && settings.audioKbps !== audioKbps && (
        <p>
          This browser supports {rate(audioKbps)} for AAC. You requested{" "}
          {rate(settings.audioKbps)}.
        </p>
      )}
      <p>
        {!active && "Viewers see Program and hear the master mix. "}
        Keep this tab open and visible. The stream stops if the browser suspends
        video or audio.
      </p>
    </>
  );
}

function ConfirmStream({
  review,
  selectedId,
  busy,
  back,
  run,
}: {
  review: Review;
  selectedId: number;
  busy: boolean;
  back: () => void;
  run: Run;
}) {
  const token = useRef<HTMLInputElement>(null);
  const { profile } = review;
  function confirm(event: MouseEvent<HTMLButtonElement>, later: boolean) {
    const click = event.nativeEvent;
    if (busy || !click.isTrusted || click.detail > 1 || onAir()) return;
    run(async () => {
      if (selectedId !== profile.id)
        throw Error("Review the selected profile again.");
      const access = token.current?.value;
      if (token.current) token.current.value = "";
      if (later)
        browserCast.queueForPerformance(click, review, transmit, access);
      else await browserCast.goLive(review, transmit, access);
    });
  }
  return (
    <>
      <Summary review={review} />
      <StreamPreview venue={review.settings.venue} />
      {profile.service === "VRCDN" && (
        <p role="alert">
          Selecta Publisher sends your stream key and media to VRCDN over
          unencrypted RTMP.
        </p>
      )}
      {profile.service === "Custom" && (
        <p>
          Check your Publisher profile. Only RTMPS encrypts the stream key and
          media in transit to your destination.
        </p>
      )}
      {profile.service === "WHIP" && (
        <>
          <label>
            Access token
            <input
              ref={token}
              data-id="cast-whip-token"
              type="password"
              autoComplete="one-time-code"
              spellCheck={false}
              maxLength={4096}
              placeholder="Leave blank if no token is required"
              disabled={busy}
            />
          </label>
          <p>
            Enter a token only for {profile.name}. Selecta never saves it. A
            token is good for one stream or one Performance prompt.
          </p>
        </>
      )}
      <p>
        When you switch from Practice to Performance, Selecta will ask whether
        to go live with this profile.
      </p>
      <div className="castActions">
        <button disabled={busy} onClick={back}>
          Back
        </button>
        <button
          data-id="cast-next-performance"
          disabled={busy}
          onClick={(event) => confirm(event, true)}
        >
          Use for Performance
        </button>
        <button
          className="castPrimary"
          data-id="cast-confirm"
          disabled={busy}
          onClick={(event) => confirm(event, false)}
        >
          Go live
        </button>
      </div>
    </>
  );
}

export function Configure({
  venue,
  profiles,
  last,
  busy,
  run,
}: {
  venue: Venue;
  profiles: View["profiles"];
  last?: Review;
  busy: boolean;
  run: Run;
}) {
  const direct = profiles[0].service === "WHIP";
  const [id, select] = useState(last?.profile.id ?? profiles[0].id);
  const [settings, set] = useState<Settings>(
    last?.settings ?? {
      venue,
      height: 720,
      fps: 30,
      videoKbps: direct ? 0 : defaultVideoRate,
      audioKbps: 320,
      quality: "balanced",
      keyframeSeconds: 0,
    },
  );
  const [review, show] = useState<Review>();
  if (review)
    return (
      <ConfirmStream
        review={review}
        selectedId={id}
        busy={busy}
        run={run}
        back={() => show(undefined)}
      />
    );

  return (
    <>
      {direct ? (
        <h3>WHIP · {profiles[0].name}</h3>
      ) : (
        <label>
          Profile
          <select
            disabled={busy}
            value={id}
            data-id="cast-profile"
            onChange={(event) => select(Number(event.target.value))}
          >
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.service} · {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <Choice
        label="Picture"
        busy={busy}
        values={["simple", "orbit"] as const}
        value={settings.venue}
        format={(v) => destinationName[v]}
        change={(venue) => set({ ...settings, venue })}
      />
      <Choice
        label="Size"
        busy={busy}
        values={[720, 1080] as const}
        value={settings.height}
        format={(h) => h + "p"}
        change={(height) => set({ ...settings, height })}
      />
      <Choice
        label="Frame rate"
        busy={busy}
        values={[30, 60] as const}
        value={settings.fps}
        format={(f) => f + " fps"}
        change={(fps) => set({ ...settings, fps })}
      />
      <Choice
        label={direct ? "Video limit" : "Video"}
        busy={busy}
        values={direct ? [0, ...videoRates] : videoRates}
        value={settings.videoKbps}
        format={(value) => (value ? rate(value) : "Auto")}
        change={(videoKbps) => set({ ...settings, videoKbps })}
      />
      {!direct && (
        <>
          <Choice
            label="Audio"
            busy={busy}
            values={[320, 256, 192, 160, 128]}
            value={settings.audioKbps}
            format={rate}
            change={(audioKbps) => set({ ...settings, audioKbps })}
          />
          <Choice
            label="Encoder"
            busy={busy}
            values={["speed", "balanced", "quality"] as const}
            value={settings.quality}
            format={(v) => quality[v]}
            change={(quality) => set({ ...settings, quality })}
          />
          <Choice
            label="Keyframes"
            busy={busy}
            values={[0, 1, 2, 4]}
            value={settings.keyframeSeconds}
            format={keyframe}
            change={(keyframeSeconds) => set({ ...settings, keyframeSeconds })}
          />
        </>
      )}
      <div className="castActions">
        <button disabled={busy} onClick={() => run(() => browserCast.close())}>
          {direct ? "Back" : "Disconnect"}
        </button>
        <button
          className="castPrimary"
          data-id="cast-review"
          disabled={busy}
          onClick={() =>
            run(async () => show(await browserCast.review(id, settings)))
          }
        >
          {busy ? "Checking…" : "Review stream"}
        </button>
      </div>
    </>
  );
}
