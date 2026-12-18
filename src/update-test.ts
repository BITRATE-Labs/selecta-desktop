import type { harness } from "./trial";
import { send, type BuildInfo } from "./api";
import type { UpdateState } from "./updates";
function check(value: unknown, why: string): asserts value {
  if (!value) throw Error(why);
}
export async function updateTest(
  name: string,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { click, wait } = h;
  const read = () => send<UpdateState>("updates");
  const build = await send<BuildInfo>("build");
  const photo = async (phase: string) => {
    await send("qa_phase", { phase, set: true });
    await wait(
      () => send<boolean>("qa_phase", { phase: "seen-" + phase }),
      phase,
      25000,
    );
  };
  const el = (id: string) =>
    document.querySelector<HTMLElement>('[data-id="update-' + id + '"]');
  const state = await read();
  notes.startup = state;
  check(
    state.isolated && state.configured && !state.checked && !state.pending,
    "Lab made a request",
  );
  await click("menu-Help");
  (
    await wait(
      () =>
        Array.from(
          document.querySelectorAll<HTMLButtonElement>(".menuList button"),
        ).find((b) => b.innerText.includes("Version and updates")),
      "Help update item",
    )
  ).click();
  const choice = await wait(() => el("policy") as HTMLSelectElement, "policy");
  async function select(mode: UpdateState["policy"]) {
    choice.value = mode;
    choice.dispatchEvent(new Event("change", { bubbles: true }));
    await wait(
      async () =>
        (await read()).policy === mode &&
        !choice.disabled &&
        choice.value === mode,
      "policy " + mode,
    );
  }
  const current = name === "updates-review";
  if (!current) {
    check(choice.value === "off", "Lab must start off");
    await select("notify");
    await select("auto");
    const automatic = await send<UpdateState>("updates", { action: "startup" });
    check(!automatic.checked, "Automatic update in lab");
  } else {
    check(
      choice.value === "auto" && state.current.app === build.app,
      "Version after restart",
    );
  }
  await click("update-check");
  if (current) {
    await wait(() => el("current"), "current version after restart");
    await select("off");
    await photo("installed");
    const done = await read();
    check(
      done.checked && !done.update && done.policy === "off",
      "current version or disabled updates",
    );
    notes.final = done;
    return;
  }
  await wait(() => el("candidate"), "release for older test version");
  const found = await read();
  check(
    found.update?.compatible &&
      found.update.build.app === build.app &&
      found.update.build.network.major === build.network.major,
    "Wrong update target",
  );
  notes.found = found;
  await photo("available");
  await click("update-prepare");
  await wait(() => el("ready"), "staged release", 50000);
  const saved = await read();
  check(saved.pending, "no verified pending release");
  notes.ready = saved;
  await photo("ready");
  await select("off");
  check(!(await read()).pending, "off failed to cancel");
  await select("auto");
  await click("update-prepare");
  await wait(() => el("ready"), "second staging", 50000);
  check((await read()).pending, "second stage lost");
  notes.canceled = true;
}
