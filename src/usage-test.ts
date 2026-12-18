// Uses the actual preferences dialog. Every --lab invocation disables delivery in Rust.
import type { harness } from "./trial";
import type { Preferences } from "./usage";
import { send } from "./api";

function check(ok: unknown, label: string): asserts ok {
  if (!ok) throw Error(label);
}
export async function usageTest(
  name: string,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { input, click, wait, sleep } = h;
  const state = () => send<Preferences>("usage_settings");
  const before = await state();
  notes.before = before;
  check(!("project_token" in before), "token in readback");
  await click("menu-Help");
  const item = await wait(
    () =>
      Array.from(
        document.querySelectorAll<HTMLButtonElement>(".menuList button"),
      ).find((b) => b.innerText.includes("Usage analytics")),
    "usage menu",
  );
  item.click();
  const opt = await wait(
    () => document.querySelector<HTMLInputElement>('[data-id="usage-opt"]'),
    "usage preferences",
  );
  check(opt.checked === before.enabled, "saved value not reflected");
  if (name === "usage-again") {
    check(
      before.enabled &&
        before.region === "eu" &&
        before.configured &&
        before.status === "isolated",
      "restart or test network gate",
    );
    document.querySelector<HTMLElement>('[data-id="usage-project"]')!.click();
    await sleep(100);
    check(
      !document.querySelector<HTMLInputElement>('[data-id="usage-token"]')!
        .value,
      "token exposure",
    );
    await click("usage-clear");
    check(!opt.checked, "forget did not opt out");
    await click("usage-save");
  } else {
    check(
      !before.enabled && before.status === "off" && !before.configured,
      "unexpected permission",
    );
    if (name === "usage-start") {
      await click("usage-opt");
      const save = document.querySelector<HTMLButtonElement>(
        '[data-id="usage-save"]',
      )!;
      check(save.disabled, "enabled without a project");
      document.querySelector<HTMLElement>('[data-id="usage-project"]')!.click();
      await sleep(100);
      const key = document.querySelector<HTMLInputElement>(
        '[data-id="usage-token"]',
      )!;
      const region = document.querySelector<HTMLSelectElement>(
        '[data-id="usage-region"]',
      )!;
      region.value = "eu";
      region.dispatchEvent(new Event("change", { bubbles: true }));
      input(key, "invalid-test-token");
      await click("usage-save");
      await wait(
        () => document.querySelector('.usage [role="alert"]'),
        "invalid token",
      );
      check(!(await state()).enabled, "invalid project persisted");
      input(key, "phc_exampleForOfflineTesting");
      await click("usage-save");
    } else await sleep(1500);
  }
  const after = await state();
  check(
    name === "usage-start"
      ? after.enabled && after.status === "isolated"
      : !after.enabled && !after.configured,
    "wrong usage state",
  );
  notes.after = after;
}
