import type { reporter } from "./analytics-core";
// An inert hook until the analytics runtime starts with explicit consent.
let current: ReturnType<typeof reporter> | undefined;
let previewJoined = false;
export function observeJoins(value?: ReturnType<typeof reporter>) {
  current = value;
  previewJoined = false;
}
export function trackJoin<T>(request: Promise<T>, preview: boolean) {
  const a = current;
  if (!a || (preview && previewJoined)) return request;
  const n = a.join();
  request.then(
    () => {
      if (a !== current) return;
      previewJoined = preview;
      a.success(n);
    },
    (error) => a.failed(n, error),
  );
  return request;
}
