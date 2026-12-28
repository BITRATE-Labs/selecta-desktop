import assert from "node:assert/strict";
import test from "node:test";
import type { Program, Venue, VisualScene } from "../../src/visual-show.ts";
import { CaptureSession, privateProgram } from "../src/visual-capture.ts";
import { editVisuals, emptyVisuals } from "../src/visual-inventory.ts";
import { visualCommand } from "../src/visual-store.ts";

const camera = (): VisualScene => ({
  name: "Camera",
  size: [1280, 720],
  zones: [{ id: "camera", content: "webcam", rect: [0, 0, 1280, 720] }],
});
const both = (): VisualScene => ({
  name: "Two sources",
  size: [1920, 1080],
  zones: [
    { id: "camera", content: "webcam", rect: [0, 0, 856, 1080] },
    { id: "laptop", content: "window", rect: [856, 0, 856, 1080] },
    {
      id: "dmx",
      content: "blank",
      color: "#000000",
      inset: 0,
      rect: [1712, 0, 208, 1080],
    },
  ],
});
const click = new Event("click");
function setup() {
  const feeds: AbortSignal[] = [];
  const state = emptyVisuals();
  const session = new CaptureSession(
    async (_kind, signal) => {
      feeds.push(signal);
      return {
        video: { frame: feeds.length } as unknown as HTMLVideoElement,
        valid: () => !signal.aborted,
      };
    },
    (e) => e === click,
  );
  function command(layout: VisualScene, venue: Venue = "simple") {
    return {
      action: "take",
      layout,
      venue,
      fadeMs: 0,
      captureTake: session.authorize(click, venue, layout),
    };
  }
  function publish(layout: VisualScene, venue: Venue = "simple") {
    const request = command(layout, venue);
    const grant = session.consume(request);
    assert.ok(grant);
    const live = editVisuals(state, request, () => {}, [], !!grant) as Program;
    session.published(venue, live, grant);
    return live;
  }
  return { session, feeds, state, command, publish };
}

test("preview is local until a single trusted Take authorizes this exact venue and revision", async () => {
  const { session, feeds, state, publish } = setup();
  const draft = camera();
  session.preview(draft);
  assert.equal(feeds.length, 0);
  assert.throws(() => session.authorize(click, "simple", draft), /press Take/);
  await session.start("webcam", click);
  const preview = session.get("webcam");
  assert.ok(preview);
  assert.equal(session.status("webcam"), "preview");
  assert.equal(session.get("webcam", "simple", 1), undefined);
  assert.throws(
    () => session.authorize(new Event("click"), "simple", draft),
    /press Take/,
  );
  const { revision } = publish(draft);
  assert.equal(session.status("webcam"), "live");
  assert.equal(session.get("webcam", "simple", revision), preview);
  assert.equal(session.get("webcam", "simple", revision + 1), undefined);
  assert.equal(session.get("webcam", "orbit", revision), undefined);
  assert.equal(session.get("webcam", "simple"), undefined);
  assert.equal(session.get("webcam", undefined, revision), undefined);
  assert.equal(state.shows.simple?.layout.zones[0].content, "blank");
  const here = structuredClone(state.shows);
  session.restore(here);
  assert.equal(here.simple?.layout.zones[0].content, "webcam");
  const elsewhere = structuredClone(state.shows);
  new CaptureSession().restore(elsewhere);
  assert.equal(elsewhere.simple?.layout.zones[0].content, "blank");
  session.preview();
  assert.equal(session.get("webcam"), undefined);
  assert.equal(session.get("webcam", "simple", revision), preview);
  session.close();
  assert.equal(feeds[0].aborted, true);
  assert.equal(session.get("webcam", "simple", revision), undefined);
  session.restore(here);
  assert.equal(here.simple?.layout.zones[0].content, "blank");
});

test("unrelated storage with a reused revision cannot inherit camera consent", async () => {
  const { session, feeds, publish, state } = setup();
  const draft = camera();
  session.preview(draft);
  await session.start("webcam", click);
  const { revision } = publish(draft);
  session.preview();
  const replaced = structuredClone(state.shows);
  replaced.simple!.layout.name = "Another layout";
  session.restore(replaced);
  assert.equal(replaced.simple!.layout.name, "Another layout");
  assert.equal(replaced.simple!.layout.zones[0].content, "blank");
  assert.equal(session.get("webcam", "simple", revision), undefined);
  assert.ok(feeds[0].aborted);
});

test("synthetic or repeated requests and mutated scenes cannot borrow a Take", async () => {
  const { session, command, state } = setup();
  const draft = camera();
  session.preview(draft);
  await session.start("webcam", click);
  const forged = {
    action: "take",
    layout: draft,
    venue: "simple",
    fadeMs: 0,
    approved: true,
    captureTake: {},
  };
  assert.throws(() => session.consume(forged), /press Take/);
  await assert.rejects(visualCommand(forged), /press Take/);
  assert.throws(() => editVisuals(state, forged, () => {}), /press Take/);
  const ticket = command(draft);
  assert.ok(session.consume(ticket));
  assert.throws(() => session.consume(ticket), /press Take/);
  assert.throws(
    () => session.consume({ ...command(draft), agentRequest: true }),
    /press Take/,
  );
  assert.throws(
    () => session.consume({ ...command(draft), venue: "orbit" }),
    /press Take/,
  );
  assert.throws(
    () => session.consume({ ...command(draft), layout: camera() }),
    /press Take/,
  );
  const altered = command(draft);
  draft.zones[0].zoom = 1.25;
  assert.throws(() => session.consume(altered), /press Take/);
  assert.deepEqual(state.shows, {});
  session.close();
});

test("replacing a source or stopping during a pending commit requires new consent", async () => {
  const { session, feeds, publish, command } = setup();
  const draft = camera();
  session.preview(draft);
  await session.start("webcam", click);
  const initial = publish(draft);
  const stale = command(draft);
  const pending = session.consume(command(draft));
  const checks: Array<HTMLVideoElement | undefined> = [];
  const unwatch = session.watch(() =>
    checks.push(session.get("webcam", "simple", initial.revision)),
  );
  await session.start("webcam", click);
  unwatch();
  assert.ok(checks.length && checks.every((frame) => frame === undefined));
  assert.equal(feeds[0].aborted, true);
  assert.equal(session.status("webcam"), "preview");
  assert.throws(() => session.consume(stale), /source changed/);
  session.published("simple", { ...initial, revision: 2 }, pending);
  assert.equal(session.get("webcam", "simple", 2), undefined);
  assert.equal(session.live(draft, "simple", initial.revision), false);
  publish(draft);
  assert.equal(session.status("webcam"), "live");
  session.stop("webcam");
  assert.equal(session.status("webcam"), "off");
  assert.equal(feeds[1].aborted, true);
});

test("one stopped source is black while another approved source can keep showing", async () => {
  const { session, feeds, publish, state } = setup();
  const scene = both();
  session.preview(scene);
  await session.start("window", click);
  assert.equal(session.ready(scene), false);
  await session.start("webcam", click);
  const { revision } = publish(scene, "orbit");
  assert.deepEqual(
    state.shows.orbit?.layout.zones.map((z) => z.content),
    ["blank", "blank", "blank"],
  );
  session.stop("window");
  assert.equal(feeds[0].aborted, true);
  assert.equal(session.get("window", "orbit", revision), undefined);
  assert.ok(session.get("webcam", "orbit", revision));
  const read = structuredClone(state.shows);
  session.restore(read);
  assert.deepEqual(
    read.orbit?.layout.zones.map((z) => z.content),
    ["webcam", "blank", "blank"],
  );
  session.preview();
  session.restore({
    orbit: {
      ...read.orbit!,
      revision: revision + 1,
      layout: privateProgram(scene),
    },
  });
  assert.equal(feeds[1].aborted, true);
  assert.equal(session.get("webcam", "orbit", revision), undefined);
});

test("a cached page retains its draft but needs a new start and Take", async () => {
  const { session, feeds, command, publish } = setup();
  const draft = camera();
  session.preview(draft);
  await session.start("webcam", click);
  const { revision } = publish(draft);
  const old = command(draft);
  session.suspend();
  assert.equal(session.get("webcam"), undefined);
  assert.equal(session.get("webcam", "simple", revision), undefined);
  assert.equal(feeds.length, 1);
  assert.ok(feeds[0].aborted);
  await session.start("webcam", click);
  assert.equal(session.status("webcam"), "preview");
  assert.equal(session.get("webcam", "simple", revision), undefined);
  assert.throws(() => session.consume(old), /press Take/);
  publish(draft);
  assert.equal(session.status("webcam"), "live");
  session.close();
  assert.ok(feeds[1].aborted);
  await assert.rejects(session.start("webcam", click), /press Take/);
});

test("leaving a private preview releases the device and rejects any outstanding Take", async () => {
  const { session, feeds, command } = setup();
  const draft = camera();
  session.preview(draft);
  await session.start("webcam", click);
  const request = command(draft);
  session.preview();
  assert.ok(feeds[0].aborted);
  assert.throws(() => session.consume(request), /source changed/);
  session.preview(draft);
  assert.equal(session.get("webcam"), undefined);
  assert.equal(feeds.length, 1);
});
