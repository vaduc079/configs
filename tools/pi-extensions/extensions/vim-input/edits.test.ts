import assert from "node:assert/strict";
import { test } from "node:test";
import { History, deleteRange, expandPastes, indentLines, put, rangeText, replaceChar, yankCursor, type Saved } from "./edits.ts";
import { currentLineRange, motionRange, type Pos } from "./motions.ts";

const at = (line: number, col: number): Pos => ({ line, col });
const saved = (lines: string[], cursor: Pos): Saved => ({ lines, cursor, pastes: new Map(), pasteCounter: 0 });

test("dd deletes the line, yanks it with a trailing newline, and lands on the next line's first non-blank", () => {
  const lines = ["one", "  two", "three"];
  const range = currentLineRange(at(0, 1));
  assert.equal(rangeText(lines, range), "one\n");
  assert.deepEqual(deleteRange(lines, range, false), { lines: ["  two", "three"], cursor: at(0, 2) });
  assert.deepEqual(deleteRange(lines, currentLineRange(at(2, 0)), false), { lines: ["one", "  two"], cursor: at(1, 2) }, "last line: moves up");
  assert.deepEqual(deleteRange(["only"], currentLineRange(at(0, 0)), false), { lines: [""], cursor: at(0, 0) });
});

test("yy yanks the line with a trailing newline without moving; yk moves to the upper line", () => {
  const lines = ["one", "two"];
  const range = currentLineRange(at(1, 2));
  assert.equal(rangeText(lines, range), "two\n");
  assert.deepEqual(yankCursor(lines, at(1, 2), range), at(1, 2));
  const up = motionRange(lines, at(1, 2), "k", "y");
  assert.ok(up);
  assert.equal(rangeText(lines, up), "one\ntwo\n");
  assert.deepEqual(yankCursor(lines, at(1, 2), up), at(0, 0));
  const back = motionRange(lines, at(1, 2), "b", "y");
  assert.ok(back);
  assert.deepEqual(yankCursor(lines, at(1, 2), back), at(1, 0), "charwise: the start of the range");
});

test("cc and c{linewise} leave one empty line to type on", () => {
  const lines = ["one", "two", "three"];
  const range = motionRange(lines, at(0, 0), "j", "c");
  assert.ok(range);
  assert.deepEqual(deleteRange(lines, range, true), { lines: ["", "three"], cursor: at(0, 0) });
  assert.deepEqual(deleteRange(lines, currentLineRange(at(1, 1)), true), { lines: ["one", "", "three"], cursor: at(1, 0) });
});

test("charwise delete across lines joins them; c keeps the cursor past the last character", () => {
  const lines = ["foo bar", "baz"];
  const range = { start: at(0, 4), end: at(1, 1), linewise: false };
  assert.equal(rangeText(lines, range), "bar\nb");
  assert.deepEqual(deleteRange(lines, range, false), { lines: ["foo az"], cursor: at(0, 4) });
  const toEnd = motionRange(lines, at(0, 4), "$", "c");
  assert.ok(toEnd);
  assert.deepEqual(deleteRange(lines, toEnd, true), { lines: ["foo ", "baz"], cursor: at(0, 4) });
  assert.deepEqual(deleteRange(lines, toEnd, false), { lines: ["foo ", "baz"], cursor: at(0, 3) }, "d clamps onto a character");
});

test("cw keeps the space after the word", () => {
  const lines = ["foo bar", "baz"];
  const cw = motionRange(lines, at(0, 0), "w", "c");
  assert.ok(cw);
  assert.deepEqual(deleteRange(lines, cw, true).lines, [" bar", "baz"]);
});

test("r replaces the whole grapheme under the cursor with a whole grapheme, and the cursor stays", () => {
  assert.deepEqual(replaceChar(["foo"], at(0, 0), "X"), { lines: ["Xoo"], cursor: at(0, 0) });
  assert.deepEqual(replaceChar(["a😀b"], at(0, 1), "X"), { lines: ["aXb"], cursor: at(0, 1) });
  assert.deepEqual(replaceChar(["abc", "d"], at(0, 1), "👍🏽"), { lines: ["a👍🏽c", "d"], cursor: at(0, 1) });
  assert.deepEqual(replaceChar(["", "x"], at(0, 0), "X"), { lines: ["", "x"], cursor: at(0, 0) }, "an empty line has nothing to replace");
});

test("p and P put whole lines below and above when the text ends with a newline", () => {
  const lines = ["one", "two"];
  assert.deepEqual(put(lines, at(0, 1), "  new\n", false), { lines: ["one", "  new", "two"], cursor: at(1, 2) });
  assert.deepEqual(put(lines, at(0, 1), "a\nb\n", true), { lines: ["a", "b", "one", "two"], cursor: at(0, 0) });
  assert.deepEqual(put(lines, at(0, 1), "x\r\n", false).lines, ["one", "x", "two"], "CRLF counts as a newline");
});

test("p and P put characters after and before the cursor", () => {
  assert.deepEqual(put(["abc"], at(0, 1), "XY", false), { lines: ["abXYc"], cursor: at(0, 3) });
  assert.deepEqual(put(["abc"], at(0, 1), "XY", true), { lines: ["aXYbc"], cursor: at(0, 2) });
  assert.deepEqual(put([""], at(0, 0), "X", false), { lines: ["X"], cursor: at(0, 0) });
  assert.deepEqual(put(["abc"], at(0, 0), "X\nY", false), { lines: ["aX", "Ybc"], cursor: at(0, 1) });
  assert.deepEqual(put(["abc"], at(0, 0), "\tX", false).lines, ["a    Xbc"], "tabs expand like pi's editor");
  assert.deepEqual(put(["abc"], at(0, 0), "", false), { lines: ["abc"], cursor: at(0, 0) });
});

test("p drops control characters except newlines, like pi's paste filter", () => {
  assert.deepEqual(put(["abc"], at(0, 0), "X\u0007\u001b[31mY\u009b\u007f", false).lines, ["aX[31mYbc"]);
  assert.deepEqual(put(["abc"], at(0, 0), "\u0007\u001b", false), { lines: ["abc"], cursor: at(0, 0) }, "nothing left: no edit");
});

test("yanked text expands the large-paste markers pi still knows", () => {
  const pastes = new Map([[1, "long text"]]);
  assert.equal(expandPastes("a [paste #1 1001 chars] b\n", pastes), "a long text b\n");
  assert.equal(expandPastes("[paste #2 +12 lines]", pastes), "[paste #2 +12 lines]", "unknown id: kept");
});

test("undo and redo walk snapshots; a new change clears redo", () => {
  const history = new History();
  const s0 = saved([""], at(0, 0));
  const s1 = saved(["a"], at(0, 0));
  const s2 = saved(["ab"], at(0, 1));
  history.record(s0, s1);
  history.record(s1, s2);
  assert.deepEqual(history.undo(s2), s1);
  assert.deepEqual(history.undo(s1), s0);
  assert.equal(history.undo(s0), undefined);
  assert.deepEqual(history.redo(s0), s1);
  assert.deepEqual(history.redo(s1), s2);
  assert.equal(history.redo(s2), undefined);
  assert.deepEqual(history.undo(s2), s1);
  history.record(s1, s0);
  assert.equal(history.redo(s0), undefined, "a new change clears redo");
  history.clear();
  assert.equal(history.undo(s1), undefined);
});

test("a no-op change records nothing and keeps redo", () => {
  const history = new History();
  const abc = saved(["abc"], at(0, 0));
  const dl = motionRange(abc.lines, at(0, 0), "l", "d");
  assert.ok(dl);
  const bc = { ...abc, ...deleteRange(abc.lines, dl, false) };
  assert.ok(history.record(abc, bc));
  assert.deepEqual(history.undo(bc), abc);
  const d0 = motionRange(abc.lines, at(0, 0), "0", "d");
  assert.ok(d0);
  assert.equal(history.record(abc, { ...abc, ...deleteRange(abc.lines, d0, false) }), false, "d0 at column 0");
  assert.equal(history.record(abc, { ...abc, ...put(abc.lines, abc.cursor, "", false) }), false, "empty put");
  assert.deepEqual(history.redo(abc), bc);
});

test("history keeps the paste map, and a changed paste behind the same marker is a change", () => {
  const history = new History();
  const lines = ["[paste #1 1100 chars]"];
  const pasted = { lines, cursor: at(0, 0), pastes: new Map([[1, "Z".repeat(1100)]]), pasteCounter: 1 };
  const replaced = { ...pasted, pastes: new Map([[1, "Y".repeat(1100)]]) };
  const deleted = { lines: [""], cursor: at(0, 0), pastes: new Map<number, string>(), pasteCounter: 0 };
  assert.equal(history.record(pasted, { ...pasted, pastes: new Map(pasted.pastes) }), false, "same expanded text");
  assert.ok(history.record(pasted, replaced), "same marker, different paste");
  assert.ok(history.record(replaced, deleted));
  assert.deepEqual(history.undo(deleted), replaced);
  assert.deepEqual(history.undo(replaced), pasted);
});

test("> indents every non-empty line in the range by 2 spaces and reports each line's shift", () => {
  const lines = ["above", "one", "", "  two", "below"];
  assert.deepEqual(indentLines(lines, 1, 3, ">"), {
    lines: ["above", "  one", "", "    two", "below"],
    shifts: [0, 2, 0, 2, 0],
  });
});

test("< removes up to 2 leading spaces from each line in the range", () => {
  const lines = ["   three", " one", "none", "", "    four"];
  assert.deepEqual(indentLines(lines, 0, 3, "<"), {
    lines: [" three", "one", "none", "", "    four"],
    shifts: [-2, -1, 0, 0, 0],
  });
});
