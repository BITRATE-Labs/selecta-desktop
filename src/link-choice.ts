// Where a room link opens on this device: in the installed Selecta or in the
// browser. The site and the browser desk share it. No runtime imports from the
// app, so Tests run it in Node.
type Store = Pick<Storage, "getItem" | "setItem">;
const key = "selecta-open-links";
export type LinkChoice = "app" | "browser";
export type LinkPlan =
  /** Straight to the browser version. */
  | "browser"
  /** Try the app. Go on in the browser when nothing opens. */
  | "try"
  /** Try the app and wait here. It opened before. */
  | "app";

/** Only Windows has an app. Automation must never start one. */
export const hasApp = ({
  userAgent,
  webdriver,
}: Pick<Navigator, "userAgent" | "webdriver">) =>
  /Windows NT/.test(userAgent) && !webdriver;

export function linkPlan(
  app: boolean,
  invite: string | undefined,
  choice?: LinkChoice,
): LinkPlan {
  if (!app || !invite || choice === "browser") return "browser";
  return choice === "app" ? "app" : "try";
}

export function linkChoice(store?: Store): LinkChoice | undefined {
  try {
    const saved = (store ?? window.localStorage).getItem(key);
    return saved === "app" || saved === "browser" ? saved : undefined;
  } catch {
    return undefined;
  }
}
export function chooseLinks(choice: LinkChoice, store?: Store) {
  try {
    (store ?? window.localStorage).setItem(key, choice);
  } catch {
    // The choice then holds for this page only.
  }
}
