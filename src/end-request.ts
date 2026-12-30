// The header, Visuals and the recording list share a single confirmation.
export const endRequest = "selecta-end-set";
export function askToEnd() {
  window.dispatchEvent(new Event(endRequest));
}
type BrowserTake = {
  sample: (s: import("./api").Snapshot) => void;
  finish: () => Promise<void>;
  review: () => void;
};
export let browserTake: BrowserTake | undefined;
export function activeBrowserTake(take?: BrowserTake) {
  browserTake = take;
}

let closing: string | undefined;
export function closingTake(key?: string) {
  closing = key;
}
export function newPractice(key?: string) {
  return !!closing && key !== closing;
}
