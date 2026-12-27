const frame = () => new Promise(requestAnimationFrame);
async function expandBranches(tree: HTMLElement) {
  for (let i = 0; i < 60; i++) {
    const shut = tree.querySelector<HTMLElement>(
      '.sourceBranch[aria-expanded="false"]:not(.practiceLists)',
    );
    if (!shut) break;
    shut.click();
    await frame();
    await frame();
  }
}

/** Scrolls every pane to a linked library or Beatport and opens its folders.
 * With a list, to the source that has it. */
export async function openLibraries(list?: string) {
  for (const tree of document.querySelectorAll<HTMLElement>(".sourceList")) {
    const row = tree.querySelector<HTMLElement>(".sourceRow");
    // The arrow keys also reach the sources a narrow row folds into +N. One
    // source has no row to choose from.
    for (let step = 0; step < 40; step++) {
      row?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
      await frame();
      await frame();
      const key = row?.querySelector<HTMLElement>('[aria-pressed="true"]')
        ?.dataset.pick;
      if (key && ["you", "paths"].includes(key)) continue;
      await expandBranches(tree);
      if (!row || !list || tree.querySelector(list)) break;
    }
  }
}
