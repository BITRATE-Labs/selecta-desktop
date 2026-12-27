import { test } from "node:test";
import assert from "node:assert/strict";
import { BrowserOutputs } from "../src/browser-outputs.ts";

function graph() {
  const links = new Set<string>(["0>out:0"]);
  function node(name: string) {
    return {
      name,
      connect(to: { name: string }, from = 0, input = 0) {
        links.add(name + from + ">" + to.name + ":" + input);
      },
      disconnect(to: { name: string }, from = 0) {
        for (const link of links)
          if (link.startsWith(name + from + ">" + to.name + ":"))
            links.delete(link);
      },
    };
  }
  const ctx = {
    destination: { name: "out", channelCount: 2, maxChannelCount: 4 },
    createChannelSplitter: () => node("split"),
    createChannelMerger: () => node("merge"),
  };
  const status: boolean[] = [];
  const media = new EventTarget();
  const routes = new BrowserOutputs(
    ctx as unknown as AudioContext,
    node("") as unknown as AudioWorkletNode,
    async (v) => {
      status.push(v);
    },
    media as MediaDevices,
  );
  return { routes, links, status, media, ctx };
}
test("private monitoring uses only discrete channels 3 and 4 and is dropped on device change", async () => {
  const { routes, links, status, media, ctx } = graph();
  const changes: [boolean, boolean][] = [];
  routes.onMonitorChange = (separate) =>
    changes.push([separate, links.has("0>out:0")]);
  await routes.open({ main: "", phones: "", pair: 1 });
  assert.equal(ctx.destination.channelCount, 4);
  assert.ok(links.has("1>split:0"));
  assert.ok(links.has("split0>merge:2"));
  assert.ok(links.has("split1>merge:3"));
  assert.ok(!links.has("1>out:0"));
  media.dispatchEvent(new Event("devicechange"));
  assert.deepEqual([...links], ["0>out:0"]);
  assert.deepEqual(status, [true, false]);
  // The WAV player is stopped before reconnecting the default output.
  assert.deepEqual(changes, [
    [true, true],
    [false, false],
  ]);
  media.dispatchEvent(new Event("devicechange"));
  assert.deepEqual(changes.at(-1), [false, true]);
  assert.equal(changes.length, 3);
  assert.equal(ctx.destination.channelCount, 2);
});
test("refuses stale, default and unsupported cue routes before rewiring master", async () => {
  const { routes, links, ctx } = graph();
  ctx.destination.maxChannelCount = 2;
  await assert.rejects(routes.open({ main: "", phones: "", pair: 1 }));
  await assert.rejects(routes.open({ main: "", phones: "Default", pair: 0 }));
  await assert.rejects(
    routes.open({ main: "", phones: "", pair: 0, speaker_cue: true }),
  );
  assert.deepEqual([...links], ["0>out:0"]);
});
test("explicit sinks connect only after permission and playback succeed, and unplug restores master only", async () => {
  const { routes, links, media, ctx } = graph();
  const devices = ["default", "a", "b"].map((deviceId) => ({
    kind: "audiooutput",
    label: deviceId,
    deviceId,
  }));
  Object.assign(media, { enumerateDevices: async () => devices.slice() });
  let deny = true;
  let count = 0;
  const stopped: number[] = [];
  Object.assign(ctx, {
    createMediaStreamDestination() {
      const n = ++count;
      return {
        name: "bus" + n,
        stream: { getTracks: () => [{ stop: () => stopped.push(n) }] },
      };
    },
  });
  class Player {
    sinkId = "";
    async setSinkId(id: string) {
      assert.notEqual(id, "default");
      if (deny && id === "b") throw Error("denied");
      this.sinkId = id;
    }
    async play() {
      assert.ok(this.sinkId);
      assert.deepEqual([...links], ["0>out:0"]);
    }
    pause() {}
  }
  Object.assign(globalThis, { HTMLMediaElement: Player, Audio: Player });
  try {
    await routes.refresh(false);
    await assert.rejects(
      routes.open({ main: "default", phones: "b", pair: 0 }),
    );
    await assert.rejects(routes.open({ main: "a", phones: "a", pair: 0 }));
    await assert.rejects(
      routes.open({ main: "a", phones: "b", pair: 0 }),
      /denied/,
    );
    assert.deepEqual([...links], ["0>out:0"]);
    assert.equal(stopped.length, 2);
    deny = false;
    await routes.open({ main: "a", phones: "b", pair: 0 });
    assert.deepEqual([...links], ["0>bus3:0", "1>bus4:0"]);
    media.dispatchEvent(new Event("devicechange"));
    assert.deepEqual([...links], ["0>out:0"]);
    assert.equal(stopped.length, 4);
  } finally {
    Reflect.deleteProperty(globalThis, "HTMLMediaElement");
    Reflect.deleteProperty(globalThis, "Audio");
  }
});
