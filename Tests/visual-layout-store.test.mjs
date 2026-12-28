import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { exportLayout, readLayout } from "../src/visual-exchange.ts";
import { mutateLayouts, recallLayout } from "../src/visual-layout-store.ts";
import { sceneTargets } from "../src/visual-show.ts";

const { structuredClone } = globalThis;
const fixture = (name) =>
  JSON.parse(
    readFileSync(new URL("../src/stage-" + name + ".json", import.meta.url)),
  );
const simple = fixture("simple");
const orbit = fixture("orbit");

function change(current, operation, fields, venue = "simple") {
  return mutateLayouts(
    current,
    {
      action: "layout",
      operation,
      venue,
      expectedRevision: current?.revision ?? 0,
      ...fields,
    },
    { standard: simple },
  );
}

const create = (current, name, layout = simple, venue) =>
  change(current, "create", { name, layout }, venue);

test("named copies are independent of the draft, its private name and Program", () => {
  const draft = structuredClone(simple);
  const first = create(undefined, "  Blue   room  ", draft);
  const { id, name } = first.items[0];
  assert.equal(name, "Blue room");
  assert.equal(first.revision, 1);
  draft.zones[0].content = "blank";
  assert.deepEqual(first.items[0].layout, simple);

  const second = change(first, "rename", {
    id,
    name: "Sunrise",
    layout: draft,
  });
  assert.deepEqual(second.items[0], {
    id,
    venue: "simple",
    name: "Sunrise",
    layout: simple,
  });
  const third = change(second, "update", {
    id,
    name: "Ignored",
    layout: draft,
  });
  assert.equal(first.items[0].name, name);
  assert.deepEqual(second.items[0].layout, simple);
  assert.deepEqual(third.items[0], {
    id,
    venue: "simple",
    name: "Sunrise",
    layout: draft,
  });

  const preview = recallLayout(third.items[0], "simple");
  assert.deepEqual(preview, { draft, selected: [] });
  preview.draft.zones[0].content = "show";
  assert.equal(third.items[0].layout.zones[0].content, "blank");
  const empty = change(third, "delete", { id });
  assert.deepEqual(empty, { revision: 4, items: [] });
  assert.notEqual(create(empty, "Sunrise").items[0].id, id);
});

test("stale mutations cannot change, delete or recreate a layout", () => {
  const first = create(undefined, "Night");
  const { id } = first.items[0];
  for (const operation of ["rename", "update", "delete", "create"]) {
    for (const expectedRevision of [undefined, null, "1", 0, 2]) {
      assert.throws(
        () =>
          change(first, operation, {
            id,
            name: "Day",
            layout: simple,
            expectedRevision,
          }),
        /changed/,
      );
    }
  }
  assert.deepEqual(first, create(undefined, "Night"));
  const empty = change(first, "delete", { id });
  assert.throws(
    () =>
      change(empty, "create", {
        name: "Night",
        layout: simple,
        expectedRevision: 0,
      }),
    /changed/,
  );
});

test("invalid saved lists are preserved instead of overwritten", () => {
  const valid = create(undefined, "Evening");
  const [item] = valid.items;
  for (const invalid of [
    null,
    { revision: 0, items: [item] },
    { revision: 2, items: [item, item] },
    { revision: 1, items: [{ ...item, layout: {} }] },
    { revision: 1, items: [{ ...item, id: "simple" }] },
    { revision: 1, items: [{ ...item, venue: "orbit" }] },
  ]) {
    const original = structuredClone(invalid);
    assert.throws(() => create(invalid, "New"));
    assert.deepEqual(invalid, original);
  }
});

test("fixed layouts and other destinations cannot be overwritten or deleted", () => {
  const first = create(undefined, "Studio");
  const { id } = first.items[0];
  const next = create(first, "Studio", orbit, "orbit");
  for (const operation of ["update", "rename", "delete"]) {
    for (const protectedId of [
      "simple",
      "orbit",
      "standard",
      "unknown",
      next.items[1].id,
    ]) {
      assert.throws(
        () =>
          change(next, operation, {
            id: protectedId,
            name: "New",
            layout: simple,
          }),
        /destination/,
      );
    }
  }
  assert.throws(() => recallLayout(next.items[1], "simple"), /destination/);
  assert.deepEqual(
    recallLayout(next.items[1], "orbit").selected,
    sceneTargets(orbit),
  );
  assert.deepEqual(change(next, "delete", { id }).items, [next.items[1]]);
});

test("blank, duplicate, reserved and oversized names never replace an existing copy", () => {
  const before = create(create(undefined, "Day one"), "Day two");
  for (const name of [" ", null, "bad\0name", "a".repeat(65)]) {
    assert.throws(() => create(before, name), /name/);
  }
  for (const name of [
    "  DAY    one ",
    "Full frame",
    "SIMPLE",
    "Orbit",
    "STANDARD",
  ]) {
    assert.throws(() => create(before, name), /already/);
    assert.throws(
      () => change(before, "rename", { id: before.items[1].id, name }),
      /already/,
    );
  }
  const changed = change(before, "rename", {
    id: before.items[0].id,
    name: "Day One",
  });
  assert.equal(changed.items[0].name, "Day One");
});

test("layout copies respect destination size, layer bounds and the reserved Orbit strip", () => {
  assert.throws(
    () => create(undefined, "Missing", { ...simple, size: undefined }),
    /output/,
  );
  assert.throws(() => create(undefined, "Wrong", orbit), /output/);
  assert.throws(
    () => create(undefined, "Empty", { ...simple, zones: [] }),
    /zones/,
  );
  const first = create(undefined, "First", orbit, "orbit");
  const moved = structuredClone(orbit);
  moved.zones[0].rect = [1700, 0, 18, 500];
  assert.throws(
    () =>
      change(
        first,
        "update",
        {
          id: first.items[0].id,
          layout: moved,
        },
        "orbit",
      ),
    /DMX/,
  );
  moved.zones[0].rect[0] = -1;
  assert.throws(() => create(first, "Broken", moved, "orbit"), /outside/);
  assert.deepEqual(first.items[0].layout, orbit);
});

test("saving an imported draft keeps the exchange format and private sources separate", () => {
  const draft = structuredClone(orbit);
  const laptop = draft.zones.find((zone) => zone.id === "laptop");
  laptop.content = "window";
  const local = create(undefined, "Window", draft, "orbit");
  const { layout } = readLayout(
    exportLayout(local.items[0].layout),
    orbit.size,
  );
  assert.equal(
    layout.zones.find((zone) => zone.id === "laptop").content,
    "mirror",
  );
  const both = create(local, "Shared", layout, "orbit");
  assert.deepEqual(recallLayout(both.items[0], "orbit").draft, draft);
  assert.deepEqual(recallLayout(both.items[1], "orbit").draft, layout);
});
