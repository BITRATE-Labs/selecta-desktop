import { send } from "./api";
import type { harness } from "./trial";

export async function testPointers(
  host: boolean,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { wait, sleep, until, click } = h;
  const check = (ok: unknown, msg: string) => {
    if (!ok) throw new Error(msg);
  };
  const mark = (phase: string) => send("qa_phase", { phase, set: true });
  const see = (phase: string) =>
    wait(() => send<boolean>("qa_phase", { phase }), phase, 18000);
  if (host) {
    await send("room", { ip: "127.0.0.1", name: "River" });
    await until("room ready", (s) => s.room?.online);
    await send("qa_invite");
  } else {
    await wait(
      () =>
        send("qa_join")
          .then(() => true)
          .catch(() => false),
      "invitation",
      18000,
    );
  }
  await until(
    "both online",
    (s) =>
      s.room?.online && s.room.group?.people.filter((p) => p.live).length === 2,
  );
  const el = (id: string) =>
    document.querySelector<HTMLElement>(
      '[data-midi="' + id + '"],[data-point="' + id + '"]',
    )!;
  const cursor = () =>
    document.querySelector<HTMLElement>(".friendPointer:not([hidden])");
  function gesture(target: string, down = false, ratio = 0.5) {
    const node = el(target);
    const b = node.getBoundingClientRect();
    // Move and click in the test webview without moving the real mouse.
    node.dispatchEvent(
      new PointerEvent(down ? "pointerdown" : "pointermove", {
        pointerType: "mouse",
        clientX: b.left + b.width * 0.5,
        clientY: b.top + b.height * ratio,
        isPrimary: true,
        button: 0,
        bubbles: true,
      }),
    );
    if (down)
      node.dispatchEvent(
        new PointerEvent("pointerup", {
          pointerType: "mouse",
          isPrimary: true,
          button: 0,
          bubbles: true,
        }),
      );
  }
  const match = async (target: string, label: string, ratio = 0.5) => {
    const b = el(target).getBoundingClientRect();
    await wait(
      () => {
        const arrow = cursor();
        if (!arrow || !arrow.innerText.includes(label)) return false;
        const at = arrow.getBoundingClientRect();
        notes["last-" + target] = {
          expected: [b.left + b.width / 2, b.top + b.height * ratio],
          actual: [at.left, at.top],
        };
        return (
          Math.abs(at.left - b.left - b.width / 2) < 3 &&
          Math.abs(at.top - b.top - b.height * ratio) < 3
        );
      },
      "cursor on " + target + " for " + label,
      4500,
    );
  };
  await sleep(180);
  if (host) {
    await see("ready");
    gesture("a.cue", true);
    await sleep(200);
    await mark("local-only");
    await see("clear");
    gesture("tracks-0", false, 0.34);
    await see("tracks-seen");
    await match("sources-0", "Friend", 0.6);
    await mark("sources-seen");
    gesture("b.play", true);
    await see("clicked");
    for (let i = 0; i < 160; i++) gesture("a.fader", false, i / 200);
    gesture("a.fader", false, 0.25);
    await see("moved");
    check(!document.querySelector('[data-peer="dj-1"]'), "own cursor echoed");
    await match("a.play", "Friend");
    await mark("returned");
    await see("hidden");
    await sleep(350);
    check(!cursor(), "pointer survived opt-out");
    await mark("done");
  } else {
    // Give this receiver a different mixer width. Raw window coordinates miss.
    document
      .querySelector<HTMLElement>("main")!
      .style.setProperty("--mixer-w", "304px");
    await mark("ready");
    await see("local-only");
    check(!cursor(), "shared a private headphone action");
    await mark("clear");
    await match("tracks-0", "River", 0.34);
    await mark("tracks-seen");
    gesture("sources-0", false, 0.6);
    await see("sources-seen");
    await match("b.play", "River");
    const info = await until("click", (s) =>
      s.room?.group?.pointers?.some((p) => p.pulse === 1),
    );
    notes.received = info.room?.group?.pointers;
    check(
      !document.querySelector('[data-peer="dj-2"]'),
      "own cursor echoed on second computer",
    );
    await mark("clicked");
    await match("a.fader", "River", 0.25);
    await mark("cursor");
    await see("seen-cursor");
    await mark("moved");
    gesture("a.play", true);
    await see("returned");
    await click("room");
    await wait(
      () => document.querySelector('[data-id="room-pointers"]'),
      "cursor option",
    );
    await mark("settings");
    await see("seen-settings");
    await click("room-pointers");
    await wait(() => !cursor(), "pointer removed");
    await click("back-decks");
    gesture("a.play", true);
    await mark("hidden");
    await see("done");
  }
  notes.connected = true;
}
