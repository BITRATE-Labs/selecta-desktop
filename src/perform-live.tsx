import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { complain } from "./api";
import { broadcast, onAir, transmit, type Profile } from "./broadcast";
import {
  answerPerformanceStream,
  installPerformanceSource,
  performancePrompt,
  notePerformanceMode,
  stayOffline,
  watchPendingStream,
  type PerformanceChoice,
  type Prompt,
} from "./performance-stream";
import {
  outputName,
  outputsOf,
  programLine,
  streamName,
  transportOf,
} from "./stream-services";
import { Pop } from "./widgets";
import { StreamPreview } from "./stream-preview";

export type Policy = {
  mode: "off" | "ask" | "always";
  profile?: Profile | null;
  revision: number;
};
let currentRead = 0;
async function policyRequest(action: string, args?: Record<string, unknown>) {
  const ticket = ++currentRead;
  const policy = await broadcast<Policy>(action, args);
  if (ticket === currentRead)
    notePerformanceMode(
      policy?.profile ? policy.mode : "off",
      policy?.profile ? streamName(policy.profile) : "",
    );
  return policy;
}
export const streamPolicy = () => policyRequest("performance");
export function selectPerformance(
  id: number,
  mode: Policy["mode"],
  revision?: number,
) {
  return policyRequest("choose", {
    id,
    mode,
    revision,
    confirm: mode === "always",
  });
}

async function startProfile(
  id: number,
  reviewed: Policy,
  always: boolean,
  active: () => boolean,
) {
  if (onAir()) throw Error("Check the current stream before going live.");
  let current = await streamPolicy();
  if (!active()) return;
  if (
    current.profile?.id !== id ||
    current.revision !== reviewed.revision ||
    current.mode !== reviewed.mode
  )
    throw Error("The stream profile changed. Review it again in Visuals.");
  if (always && reviewed.mode !== "always")
    current = await selectPerformance(id, "always", reviewed.revision);
  if (!active()) return;
  if (onAir()) throw Error("Check the current stream before going live.");
  await transmit(id, always, current.revision);
}

async function desktopChoice(): Promise<PerformanceChoice | undefined> {
  const policy = await streamPolicy();
  const { mode, profile } = policy;
  if (!profile || mode === "off") return;
  return {
    name: [...new Set([streamName(profile), profile.name])].join(" · "),
    venue: profile.venue,
    detail: [
      ...outputsOf(profile).map(
        (o) => outputName(o, profile) + " · " + transportOf(o),
      ),
      programLine(profile),
    ].join("\n"),
    always: mode === "always",
    start: (remember, active) =>
      startProfile(profile.id, policy, remember, active),
  };
}

export function PerformancePrompt() {
  const choice = useSyncExternalStore(watchPendingStream, performancePrompt);
  useEffect(() => {
    const desktop = "__TAURI_INTERNALS__" in window;
    if (desktop) void streamPolicy().catch(() => {});
    const remove = installPerformanceSource(
      desktop ? desktopChoice : undefined,
      onAir,
    );
    return () => {
      currentRead++;
      remove();
    };
  }, []);
  if (!choice) return null;
  return createPortal(<GoLive choice={choice} />, document.body);
}
function GoLive({ choice }: { choice: Prompt }) {
  const [always, remember] = useState(false);
  return (
    <Pop title="Go live?" close={stayOffline}>
      <div className="castPanel performancePrompt" data-agent-secret>
        <h3>{choice.name}</h3>
        <StreamPreview venue={choice.venue} />
        <p className="castDetail">
          {choice.detail ?? "Stream your master mix and current picture."}
        </p>
        {!choice.once && !choice.always && (
          <label className="check">
            <input
              data-id="cast-always"
              type="checkbox"
              checked={always}
              onChange={(e) => remember(e.currentTarget.checked)}
            />
            <span>
              Always go live with this profile when I switch to Performance
            </span>
          </label>
        )}
        <div className="castActions">
          <button data-id="cast-decline" onClick={stayOffline}>
            Stay offline
          </button>
          <button
            className="castPrimary"
            data-id="cast-perform"
            onClick={(e) => {
              if (e.detail > 1) return;
              void answerPerformanceStream(e.nativeEvent, true, always).catch(
                complain,
              );
            }}
          >
            Go live
          </button>
        </div>
      </div>
    </Pop>
  );
}

export function OnPerformance({
  policy,
  busy,
  choose,
}: {
  policy?: Policy;
  busy: boolean;
  choose: (mode: "ask" | "off") => void;
}) {
  const value = policy?.mode ?? "ask";
  return (
    <label>
      Performance
      <select
        aria-label="Stream on Performance"
        data-id="cast-policy"
        disabled={busy || !policy}
        value={value}
        onChange={(e) => {
          const mode = e.currentTarget.value;
          if (mode === "off" || mode === "ask") choose(mode);
        }}
      >
        <option value="ask">Ask before going live</option>
        {value === "always" && <option value="always">Always go live</option>}
        <option value="off">Stay offline</option>
      </select>
    </label>
  );
}
