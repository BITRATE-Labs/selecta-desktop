export type WhipStats = {
  videoKbps?: number;
  audioKbps?: number;
  fps?: number;
  width?: number;
  height?: number;
  videoCodec?: string;
  audioCodec?: string;
  framesEncoded?: number;
  framesSent?: number;
  videoBytes?: number;
  audioBytes?: number;
  packetsSent?: number;
};

type Counter = { bytes: number; time: number };

function valid(value?: number): value is number {
  return value !== undefined && Number.isFinite(value) && value >= 0;
}

function outgoingMedia(
  report: RTCStatsReport,
  entry: RTCOutboundRtpStreamStats,
) {
  const { kind, codecId } = entry;
  if (
    entry.type !== "outbound-rtp" ||
    entry.active === false ||
    (kind !== "video" && kind !== "audio")
  )
    return;
  const mime = codecId && report.get(codecId)?.mimeType;
  const codec =
    typeof mime === "string" &&
    /^(?:audio|video)\/([\w.-]{1,20})$/i.exec(mime)?.[1];
  if (
    codec &&
    /^(?:rtx|red|ulpfec|flexfec-03|cn|telephone-event)$/i.test(codec)
  )
    return;
  return { kind, codec } as const;
}

function measureRate(
  { id, timestamp }: RTCOutboundRtpStreamStats,
  bytes: number,
  previous: ReadonlyMap<string, Counter>,
  next: Map<string, Counter>,
) {
  if (!valid(timestamp)) return;
  next.set(id, { bytes, time: timestamp });
  const prior = previous.get(id);
  if (!prior || bytes < prior.bytes || timestamp <= prior.time) return;
  return Math.round((8 * (bytes - prior.bytes)) / (timestamp - prior.time));
}

function recordFrames(result: WhipStats, entry: RTCOutboundRtpStreamStats) {
  if (valid(entry.framesEncoded)) result.framesEncoded = entry.framesEncoded;
  if (valid(entry.framesSent)) result.framesSent = entry.framesSent;
  if (valid(entry.framesPerSecond)) result.fps = entry.framesPerSecond;
  if (valid(entry.frameWidth)) result.width = entry.frameWidth;
  if (valid(entry.frameHeight)) result.height = entry.frameHeight;
}

// This sender has one encoding per track. Count outgoing media only, never
// expose candidate addresses, network identifiers or codec parameters.
export function sampleStats(peer: RTCPeerConnection, signal: AbortSignal) {
  let previous = new Map<string, Counter>();
  return async (): Promise<WhipStats> => {
    if (signal.aborted) return {};
    try {
      const report = await peer.getStats();
      if (signal.aborted) return {};
      const next = new Map<string, Counter>();
      const result: WhipStats = {};
      report.forEach((entry: RTCOutboundRtpStreamStats) => {
        const media = outgoingMedia(report, entry);
        if (!media) return;
        const { kind, codec } = media;
        const { bytesSent, packetsSent } = entry;
        if (codec) result[`${kind}Codec`] = codec;
        if (valid(packetsSent))
          result.packetsSent = (result.packetsSent ?? 0) + packetsSent;
        if (valid(bytesSent)) {
          result[`${kind}Bytes`] = bytesSent;
          const rate = measureRate(entry, bytesSent, previous, next);
          if (rate !== undefined) result[`${kind}Kbps`] = rate;
        }
        if (kind === "video") recordFrames(result, entry);
      });
      previous = next;
      return result;
    } catch {
      return {};
    }
  };
}
