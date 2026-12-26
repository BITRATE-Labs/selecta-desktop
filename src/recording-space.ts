// Minutes until a recording into `free` bytes stops by itself. The desk ends
// it while there is still room to save: 1 GB for an automatic one, 64 MB for
// one the DJ started. Bytes per second: 48 kHz stereo 32-bit float WAV, and
// replay files (38 kB/s measured in a busy four-deck mix, rounded up). Silence
// takes almost nothing. The desk counts the open recording the same way
// (minutes_left in takes.rs).
export function minutesLeft(
  free: number | null | undefined,
  replay: boolean,
  wav: boolean,
  automatic = false,
) {
  if (free == null || !(replay || wav)) return undefined;
  const usable = Math.max(0, free - (automatic ? 2 ** 30 : 2 ** 26));
  return Math.floor(
    usable / ((wav ? 384_000 : 0) + (replay ? 60_000 : 0)) / 60,
  );
}
