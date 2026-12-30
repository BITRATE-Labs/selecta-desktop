import assert from "node:assert/strict";
import test from "node:test";
import { dimensions } from "../src/cover-size.ts";
import { coverCache, embeddedCover } from "../src/cover.ts";
import { TemporaryFiles } from "../src/temporary-files.ts";
import { music, page } from "../src/commands.ts";

const be = (n: number) => [
  n >>> 24,
  (n >>> 16) & 255,
  (n >>> 8) & 255,
  n & 255,
];
const jpg = [255, 216, 255, 5];
const expected = "data:image/jpeg;base64,/9j/BQ==";
function picture(type: number, bytes = jpg) {
  const frame = Buffer.from([0, 0, type, 0, ...bytes]);
  return Buffer.concat([
    Buffer.from("APIC"),
    Buffer.from([...be(frame.length), 0, 0]),
    frame,
  ]);
}
function tag(version: number, ...frames: Buffer[]) {
  const body = Buffer.concat(frames);
  return Buffer.concat([
    Buffer.from("ID3"),
    Buffer.from([version, 0, 0, ...be(body.length)]),
    body,
  ]);
}

test("browser cover request prefers the front over fallback and rejects non-image payloads", async () => {
  music.cover = async (id) =>
    id === "abc"
      ? embeddedCover(
          new Blob([tag(3, picture(0, [255, 216, 255]), picture(3))]),
        )
      : null;
  assert.equal(await page.cover({ req: { id: "abc" } }), expected);
  assert.equal(
    await embeddedCover(new Blob([tag(4, picture(3, [60, 115, 118, 103]))])),
    null,
  );
  assert.equal(
    await embeddedCover(new Blob([tag(4, picture(3)).subarray(0, -1)])),
    null,
  );
  assert.equal(
    await embeddedCover(new Blob([tag(3, picture(18), picture(3, [0]))])),
    expected,
  );
});
test("FLAC picture block and WAV ID3 after audio", async () => {
  const pic = Buffer.from([
    ...be(3),
    ...be(0),
    ...be(0),
    ...be(1),
    ...be(1),
    ...be(24),
    ...be(0),
    ...be(jpg.length),
    ...jpg,
  ]);
  assert.equal(
    await embeddedCover(
      new Blob(["fLaC", Buffer.from([134, 0, 0, pic.length]), pic]),
    ),
    expected,
  );
  const body = tag(4, picture(3));
  const audio = new Uint8Array(5_000_000);
  const le = (n: number) => Buffer.from(be(n).reverse());
  assert.equal(
    await embeddedCover(
      new Blob([
        "RIFF",
        le(20 + audio.length + body.length),
        "WAVEdata",
        le(audio.length),
        audio,
        "id3 ",
        le(body.length),
        body,
      ]),
    ),
    expected,
  );
});
test("oversized tags do not trigger full reads, misses are bounded and concurrent requests coalesce", async () => {
  let bytes = 0;
  class Sample extends Blob {
    override slice(start = 0, end = this.size) {
      bytes += end - start;
      return super.slice(start, end);
    }
    override async arrayBuffer(): Promise<ArrayBuffer> {
      throw Error("whole file read");
    }
  }
  const file = new Sample([
    "ID3",
    Buffer.from([4, 0, 0, 127, 127, 127, 127]),
    new Uint8Array(6_000_000),
  ]);
  let reads = 0;
  const read = coverCache(async () => {
    reads++;
    return file;
  });
  assert.deepEqual(await Promise.all([read("a"), read("a")]), [null, null]);
  assert.equal(reads, 1);
  assert.ok(bytes > 0 && bytes <= 65536);
  const before = bytes;
  assert.equal(await embeddedCover(new Sample([tag(2, picture(3))])), null);
  const unsynced = tag(4, picture(3));
  unsynced[5] = 128;
  assert.equal(await embeddedCover(new Sample([unsynced])), null);
  assert.equal(bytes - before, 24);
  for (let i = 0; i < 100; i++) await read(String(i));
  await read("a");
  assert.equal(reads, 102);
});

test("one file can serve different list, deck and stage images and invalidate all three", async () => {
  let n = 0;
  const read = coverCache(async () => {
    n++;
    return new Blob([tag(3, picture(3))]);
  });
  for (const size of ["list", "list", "deck", "stage", "deck"] as const)
    assert.equal(await read("edit", size), expected);
  assert.equal(n, 3);
  read.forget("edit");
  await Promise.all([
    read("edit", "list"),
    read("edit", "deck"),
    read("edit", "stage"),
  ]);
  assert.equal(n, 6);
});
test("cover sizes respect the picture aspect and reject unsafe image dimensions", () => {
  const p = Buffer.alloc(32);
  p.writeUInt32BE(1400, 16);
  p.writeUInt32BE(700, 20);
  assert.deepEqual(dimensions(p, "png", "list"), { width: 64, height: 32 });
  assert.deepEqual(dimensions(p, "png", "deck"), { width: 256, height: 128 });
  assert.deepEqual(dimensions(p, "png", "stage"), { width: 768, height: 384 });
  p.writeUInt32BE(7200, 16);
  p.writeUInt32BE(7200, 20);
  assert.equal(dimensions(p, "png", "list"), undefined);
  const j = Buffer.concat([
    Buffer.from([
      255, 216, 255, 224, 0, 4, 0, 0, 255, 192, 0, 11, 8, 5, 120, 5, 120,
    ]),
    Buffer.alloc(20),
  ]);
  assert.deepEqual(dimensions(j, "jpeg", "list"), { width: 64, height: 64 });
  const w = Buffer.alloc(32);
  w.write("VP8X", 12);
  w.writeUIntLE(511, 24, 3);
  w.writeUIntLE(255, 27, 3);
  assert.deepEqual(dimensions(w, "webp", "list"), { width: 64, height: 32 });
});
test("a denied file can reconnect and retagged files invalidate the cover", async () => {
  let calls = 0;
  const read = coverCache(async () => {
    calls++;
    if (calls === 1) throw new Error("permission denied");
    return new Blob([calls === 2 ? tag(3, picture(3)) : "no picture"]);
  });
  assert.equal(await read("deck"), null);
  assert.equal(await read("deck"), expected);
  assert.equal(await read("deck"), expected);
  read.forget("deck");
  assert.equal(await read("deck"), null);
  assert.equal(calls, 3);
});

test("disconnect during artwork decoding cannot show that cover on the next visit", async () => {
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  class Slow extends File {
    override slice(from: number, to: number) {
      const part = super.slice(from, to);
      const read = part.arrayBuffer.bind(part);
      part.arrayBuffer = async () => {
        started.resolve();
        await resume.promise;
        return read();
      };
      return part;
    }
  }
  const files = new TemporaryFiles((ids) => ids.forEach(cover.forget));
  const cover = coverCache(async (id) => {
    const file = await files.file(id, false);
    assert(file);
    return file;
  });
  const visit = (file: File) => {
    const controller = new AbortController();
    const source = {
      kind: "desktop" as const,
      signal: controller.signal,
      read: async () => file,
    };
    files.remember("deck", source, file);
    return controller;
  };
  const first = visit(new Slow([tag(3, picture(3))], "song.mp3"));
  const old = cover("deck");
  await started.promise;
  first.abort();
  const second = visit(new File([tag(3, picture(3))], "song.mp3"));
  assert.equal(await cover("deck"), expected);
  resume.resolve();
  assert.equal(await old, null);
  assert.equal(await cover("deck"), expected);
  second.abort();
  assert.equal(await cover("deck"), null);
});
