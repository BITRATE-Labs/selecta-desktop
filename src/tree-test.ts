const frame = () => new Promise(requestAnimationFrame);
/** Shows a linked library or Beatport in every pane, with all folders open.
 * With a list, the source that has it. */
export async function openLibraries(list?: string) {
  for (const tree of document.querySelectorAll<HTMLElement>(".sourceList")) {
    const row = tree.querySelector<HTMLElement>(".sourceRow");
    const picked = () =>
      row?.querySelector<HTMLElement>('[aria-pressed="true"]')?.dataset.pick;
    const change = async (act: () => void) => {
      const before = picked();
      act();
      for (let i = 0; i < 60 && picked() === before; i++) await frame();
    };
    if (picked())
      await change(() =>
        row!.querySelector<HTMLElement>('[data-pick=""]')!.click(),
      );
    // The arrow keys also reach the sources a narrow row folds into +N. One
    // source has no row to choose from.
    for (let step = 0; step < 40; step++) {
      if (row)
        await change(() =>
          row.dispatchEvent(
            new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
          ),
        );
      const key = picked();
      if (key !== undefined && ["", "you", "paths"].includes(key)) continue;
      for (let i = 0; i < 60; i++) {
        const shut = tree.querySelector<HTMLElement>(
          '.sourceBranch[aria-expanded="false"]:not(.practiceLists)',
        );
        if (!shut) break;
        shut.click();
        await frame();
        await frame();
      }
      if (!row || !list || tree.querySelector(list)) break;
    }
  }
}
