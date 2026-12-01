import assert from "node:assert/strict";
import { test } from "node:test";
import { topBorder, wantedShape } from "./indicator.ts";

test("the label sits near the left of the top border, in every mode", () => {
  assert.equal(topBorder(20, 0, "normal"), "── NORMAL ──────────");
  assert.equal(topBorder(20, 0, "insert"), "── INSERT ──────────");
  assert.equal(topBorder(20, 0, "visual"), "── VISUAL ──────────");
  assert.equal(topBorder(20, 0, "vline"), "── V-LINE ──────────");
});

test("the scroll indicator stays centred when it clears the label", () => {
  assert.equal(topBorder(40, 3, "normal"), "── NORMAL ───── ↑ 3 more ───────────────");
});

test("the scroll indicator moves right of the label when the centre would overlap it", () => {
  assert.equal(topBorder(24, 12, "normal"), "── NORMAL ─ ↑ 12 more ──");
  assert.equal(topBorder(22, 12, "normal"), "── NORMAL ─ ↑ 12 more ", "exactly fits");
});

test("the label wins when both do not fit, and pi's stock border is used when the label alone does not", () => {
  assert.equal(topBorder(21, 12, "normal"), "── NORMAL ───────────");
  assert.equal(topBorder(10, 0, "normal"), "── NORMAL ");
  assert.equal(topBorder(9, 0, "normal"), undefined);
  assert.equal(topBorder(0, 5, "normal"), undefined);
});

test("cursor shape: bar in INSERT, block otherwise, default without focus or hardware cursor", () => {
  assert.equal(wantedShape("insert", true, true), "\x1b[6 q");
  assert.equal(wantedShape("normal", true, true), "\x1b[2 q");
  assert.equal(wantedShape("visual", true, true), "\x1b[2 q");
  assert.equal(wantedShape("vline", true, true), "\x1b[2 q");
  assert.equal(wantedShape("insert", false, true), "\x1b[0 q");
  assert.equal(wantedShape("normal", true, false), "\x1b[0 q");
});
