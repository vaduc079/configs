import assert from "node:assert/strict";
import { test } from "node:test";
import { insideEmptyPair, pairAction } from "./pairs.ts";

test("each opener adds its closer at the end of the line, before whitespace, and before a closing bracket", () => {
  assert.deepEqual(pairAction("", 0, "("), { kind: "open", closer: ")" });
  assert.deepEqual(pairAction("a ", 2, "["), { kind: "open", closer: "]" });
  assert.deepEqual(pairAction("say  x", 4, "{"), { kind: "open", closer: "}" }, "before a space");
  assert.deepEqual(pairAction("f()", 2, "'"), { kind: "open", closer: "'" }, "before )");
  assert.deepEqual(pairAction("[]", 1, '"'), { kind: "open", closer: '"' }, "before ]");
  assert.deepEqual(pairAction("{}", 1, "`"), { kind: "open", closer: "`" }, "before }");
});

test("no pair before a word or other character, and < is never paired", () => {
  assert.equal(pairAction("foo", 0, "("), undefined);
  assert.equal(pairAction("x.y", 1, "["), undefined, "before punctuation");
  assert.equal(pairAction("", 0, "<"), undefined);
  assert.equal(pairAction("", 0, "a"), undefined);
});

test("a quote after a letter or digit types alone, so apostrophes stay single", () => {
  assert.equal(pairAction("don", 3, "'"), undefined);
  assert.equal(pairAction("x1", 2, '"'), undefined, "after a digit");
  assert.equal(pairAction("café", 4, "`"), undefined, "after a non-ASCII letter");
  assert.equal(pairAction("𠮷", 2, "'"), undefined, "after a letter outside the BMP");
  assert.deepEqual(pairAction("don", 3, "("), { kind: "open", closer: ")" }, "brackets still pair after a letter");
  assert.deepEqual(pairAction("say ", 4, "'"), { kind: "open", closer: "'" }, "after a space");
});

test("typing the closer right after the cursor steps over it", () => {
  for (const closer of [")", "]", "}", "'", '"', "`"]) {
    assert.deepEqual(pairAction(` ${closer}`, 1, closer), { kind: "step" }, closer);
  }
  assert.equal(pairAction("x)", 1, "]"), undefined, "a different closer types normally");
  assert.equal(pairAction("()", 0, ")"), undefined, "only the character right after the cursor counts");
});

test("Backspace deletes both halves only inside an empty pair", () => {
  assert.equal(insideEmptyPair("()", 1), true);
  assert.equal(insideEmptyPair("a''b", 2), true);
  assert.equal(insideEmptyPair("(]", 1), false, "mismatched");
  assert.equal(insideEmptyPair("(x)", 2), false, "not empty");
  assert.equal(insideEmptyPair("()", 0), false, "nothing before the cursor");
  assert.equal(insideEmptyPair("<>", 1), false, "< is not a pair");
});
