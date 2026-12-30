import assert from "node:assert/strict";
import test from "node:test";
import {
  hsv,
  isHex,
  readHex,
  rgb,
  swatchInk,
  contrast,
} from "../src/color-value.ts";
import { accepts } from "../src/settings-values.ts";
import { cueColor, cueText } from "../src/cue-art.ts";

test("custom colors keep every channel through HSV, including black and gray", () => {
  for (let value = 0; value <= 0xffffff; value += 4111) {
    const hex = "#" + value.toString(16).padStart(6, "0");
    assert.equal(rgb(hsv(hex)), hex);
    assert.ok(contrast(hex, swatchInk(hex)) >= 4.5);
  }
  assert.equal(rgb({ h: 360, s: 100, v: 100 }), "#ff0000");
  assert.equal(hsv("#000000", 237).h, 237);
  assert.equal(hsv("#eeeeee", 123).h, 123);
  assert.equal(readHex("  73C "), "#7733cc");
  assert.equal(readHex("#bb00A9"), "#bb00a9");
});

test("settings accept named colors and full hex only for a color control", () => {
  for (const key of ["view.barColor", "view.needleColor"]) {
    assert.ok(accepts(key, "White"));
    assert.ok(accepts(key, "Gold"));
    assert.ok(accepts(key, "#987ABC"));
    assert.ok(!accepts(key, "transparent"));
  }
  assert.ok(accepts("view.vocalColor", "Blue"));
  assert.ok(accepts("view.vocalColor", "#012345"));
  assert.ok(accepts("view.colorA@keyboard.mix", "#123aFF"));
  assert.ok(!accepts("view.mode", "#112233"));
  for (const value of [
    "junk",
    "#19d",
    "#AABBCC77",
    "green",
    "#123456;",
    "url(x)",
    {},
    null,
  ]) {
    assert.ok(!isHex(value));
    assert.ok(!accepts("view.vocalColor", value));
  }
  assert.equal(cueColor("mint"), "#49e5a8");
  assert.equal(cueColor("#0c1136"), "#0c1136");
  assert.equal(cueText("#0c1136"), "#ffffff");
  assert.equal(cueText("#ffffaa"), "#000000");
});
