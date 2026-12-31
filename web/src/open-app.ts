// Before a room link opens in the browser, the installed Selecta gets the first
// try. A page cannot ask whether an app is installed. It can only see that it
// lost the focus: to the app, or to the browser's own question about it.
// Browser rules and sources: web/README.md.
import {
  chooseLinks,
  hasApp,
  linkChoice,
  linkPlan,
} from "../../src/link-choice.ts";
import { lookupRoom } from "./relay.ts";
import "./web.css";
import "./open-app.css";

/** How long a browser may take to hand the link to the app. */
const patience = 1500;

/** In a frame of its own, a browser that knows no selecta: links shows its
 * error page where nobody sees it. */
function launch(invite: string) {
  const frame = document.createElement("iframe");
  frame.hidden = true;
  frame.src = invite;
  document.body.append(frame);
}

/** Resolves when the browser version should open, and never while the app has
 * the link. `code` is the public code. A DJ invitation has none to look up. */
export function openApp(invite: string | undefined, code?: string) {
  const plan = linkPlan(hasApp(navigator), invite, linkChoice());
  if (plan === "browser" || !invite) return Promise.resolve();
  return new Promise<void>((go) => {
    const card = document.createElement("main");
    card.className = "openApp";
    const logo = new Image(66, 48);
    logo.src = "/selecta.svg";
    logo.alt = "";
    const title = document.createElement("h1");
    title.textContent = code ? "Room " + code : "DJ invite";
    const button = (id: string, text: string, press: () => void) => {
      const node = document.createElement("button");
      node.dataset.id = id;
      node.textContent = text;
      node.onclick = press;
      return node;
    };
    let timer = 0;
    // Waiting for the app, or for an answer to the browser's question.
    let waits = plan === "app";
    const finish = () => {
      clearTimeout(timer);
      removeEventListener("blur", left);
      removeEventListener("focus", first);
      card.remove();
      go();
    };
    function left() {
      if (!timer) return;
      waits = true;
      chooseLinks("app");
    }
    function open() {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = 0;
        if (!waits) finish();
      }, patience);
      launch(invite!);
    }
    // A tab in the background would open the app behind someone's back, and
    // could not tell that it did.
    function first() {
      removeEventListener("focus", first);
      open();
    }
    card.append(
      logo,
      title,
      button("open-app", "Open in Selecta", () => {
        waits = true;
        removeEventListener("focus", first);
        chooseLinks("app");
        open();
      }),
      button("open-browser", "Continue in the browser", () => {
        chooseLinks("browser");
        finish();
      }),
    );
    document.getElementById("root")!.replaceChildren(card);
    addEventListener("blur", left);
    if (document.hasFocus()) open();
    else addEventListener("focus", first);
    if (code)
      void lookupRoom(code).then((room) => {
        if (room?.name) title.textContent = room.name;
      });
  });
}
