import assert from "node:assert/strict";
import { test } from "node:test";
import { clampNormal, findCol, motionRange, move, repeatFind, type Find, type FindKind, type Pos, type Segment } from "./motions.ts";

const at = (line: number, col: number): Pos => ({ line, col });
const find = (kind: FindKind, char: string): Find => ({ kind, char, repeat: false });
const oneLine = (start: number, end: number) => ({ start: at(0, start), end: at(0, end), linewise: false });

test("h and l move within the line and stop at its ends", () => {
  const lines = ["abc"];
  assert.deepEqual(move(lines, at(0, 1), "h"), at(0, 0));
  assert.deepEqual(move(lines, at(0, 0), "h"), at(0, 0));
  assert.deepEqual(move(lines, at(0, 1), "l"), at(0, 2));
  assert.deepEqual(move(lines, at(0, 2), "l"), at(0, 2), "NORMAL never moves past the last character");
  assert.deepEqual(move(["a😀b"], at(0, 1), "l"), at(0, 3), "a surrogate pair is one character");
});

test("j and k move by logical line and clamp to shorter lines", () => {
  const lines = ["abcdef", "ab", "", "abcdef"];
  assert.deepEqual(move(lines, at(0, 4), "j"), at(1, 1));
  assert.deepEqual(move(lines, at(1, 1), "j"), at(2, 0), "empty line: column 0");
  assert.deepEqual(move(lines, at(3, 4), "j"), at(3, 4), "no line below");
  assert.deepEqual(move(lines, at(0, 4), "k"), at(0, 4), "no line above");
});

test("0, $, gg and G", () => {
  const lines = ["  abc", "def", "  ghi"];
  assert.deepEqual(move(lines, at(1, 2), "0"), at(1, 0));
  assert.deepEqual(move(lines, at(1, 0), "$"), at(1, 2));
  assert.deepEqual(move(["", "x"], at(0, 0), "$"), at(0, 0));
  assert.deepEqual(move(lines, at(1, 2), "gg"), at(0, 2), "gg lands on the first non-blank");
  assert.deepEqual(move(lines, at(0, 0), "G"), at(2, 2));
});

test("w moves to the next word start across classes and lines, and stops on empty lines", () => {
  const lines = ["foo.bar  baz", "", "  qux"];
  assert.deepEqual(move(lines, at(0, 0), "w"), at(0, 3), "keyword to punctuation");
  assert.deepEqual(move(lines, at(0, 3), "w"), at(0, 4));
  assert.deepEqual(move(lines, at(0, 4), "w"), at(0, 9), "skips whitespace");
  assert.deepEqual(move(lines, at(0, 9), "w"), at(1, 0), "an empty line is a stop");
  assert.deepEqual(move(lines, at(1, 0), "w"), at(2, 2));
  assert.deepEqual(move(lines, at(2, 2), "w"), at(2, 4), "no next word: the last character");
  assert.deepEqual(move(["foo", "bar"], at(0, 1), "w"), at(1, 0), "a line break separates words");
});

test("b moves to the previous word start across lines and stops on empty lines", () => {
  const lines = ["foo.bar", "", "  baz qux"];
  assert.deepEqual(move(lines, at(2, 6), "b"), at(2, 2));
  assert.deepEqual(move(lines, at(2, 7), "b"), at(2, 6), "from inside a word: its start");
  assert.deepEqual(move(lines, at(2, 2), "b"), at(1, 0), "an empty line is a stop");
  assert.deepEqual(move(lines, at(1, 0), "b"), at(0, 4));
  assert.deepEqual(move(lines, at(0, 4), "b"), at(0, 3));
  assert.deepEqual(move(lines, at(0, 3), "b"), at(0, 0));
  assert.deepEqual(move(lines, at(0, 0), "b"), at(0, 0));
});

test("e moves to the next word end, skipping whitespace and empty lines", () => {
  const lines = ["foo.bar", "", "  baz"];
  assert.deepEqual(move(lines, at(0, 0), "e"), at(0, 2));
  assert.deepEqual(move(lines, at(0, 2), "e"), at(0, 3), "from a word end: the next word's end");
  assert.deepEqual(move(lines, at(0, 4), "e"), at(0, 6));
  assert.deepEqual(move(lines, at(0, 6), "e"), at(2, 4), "empty lines are not word ends");
  assert.deepEqual(move(lines, at(2, 4), "e"), at(2, 4));
});

test("the NORMAL cursor clamps onto a character", () => {
  assert.deepEqual(clampNormal(["abc"], at(0, 3)), at(0, 2));
  assert.deepEqual(clampNormal([""], at(0, 5)), at(0, 0));
  assert.deepEqual(clampNormal(["a😀"], at(0, 3)), at(0, 1), "never inside a surrogate pair");
  assert.deepEqual(clampNormal(["a", "b"], at(5, 0)), at(1, 0));
});

test("operator ranges: h l w b 0 are exclusive, e $ inclusive, j k gg G linewise", () => {
  const lines = ["foo bar baz", "two", "three"];
  const cursor = at(0, 4);
  const charwise = (start: Pos, end: Pos) => ({ start, end, linewise: false });
  const linewise = (first: number, last: number) => ({ start: at(first, 0), end: at(last, 0), linewise: true });
  assert.deepEqual(motionRange(lines, cursor, "h", "d"), charwise(at(0, 3), at(0, 4)));
  assert.deepEqual(motionRange(lines, cursor, "l", "d"), charwise(at(0, 4), at(0, 5)));
  assert.deepEqual(motionRange(lines, cursor, "w", "d"), charwise(at(0, 4), at(0, 8)));
  assert.deepEqual(motionRange(lines, cursor, "b", "d"), charwise(at(0, 0), at(0, 4)));
  assert.deepEqual(motionRange(lines, cursor, "0", "d"), charwise(at(0, 0), at(0, 4)));
  assert.deepEqual(motionRange(lines, cursor, "e", "d"), charwise(at(0, 4), at(0, 7)));
  assert.deepEqual(motionRange(lines, cursor, "$", "d"), charwise(at(0, 4), at(0, 11)));
  assert.deepEqual(motionRange(lines, cursor, "j", "d"), linewise(0, 1));
  assert.deepEqual(motionRange(lines, at(1, 0), "k", "d"), linewise(0, 1));
  assert.deepEqual(motionRange(lines, at(1, 0), "gg", "d"), linewise(0, 1));
  assert.deepEqual(motionRange(lines, at(1, 0), "G", "d"), linewise(1, 2));
  assert.deepEqual(motionRange(lines, at(2, 0), "j", "d"), undefined, "j with no line below fails, as in vim");
});

test("cw on a word changes to the word end, like ce; on whitespace it acts like dw", () => {
  const lines = ["foo bar"];
  assert.deepEqual(motionRange(lines, at(0, 0), "w", "c"), { start: at(0, 0), end: at(0, 3), linewise: false });
  assert.deepEqual(motionRange(lines, at(0, 2), "w", "c"), { start: at(0, 2), end: at(0, 3), linewise: false }, "on the last character: just it");
  assert.deepEqual(motionRange(["a  b"], at(0, 1), "w", "c"), { start: at(0, 1), end: at(0, 3), linewise: false });
});

test("dw on the last word of a line stops at the line end instead of joining the next line", () => {
  const lines = ["foo bar", "baz"];
  assert.deepEqual(motionRange(lines, at(0, 4), "w", "d"), { start: at(0, 4), end: at(0, 7), linewise: false });
  assert.deepEqual(motionRange(["foo bar"], at(0, 4), "w", "d"), { start: at(0, 4), end: at(0, 7), linewise: false }, "last word of the buffer");
});

const marker = "[paste #1 1001 chars]";
const keepMarker: Segment = (text) => [...text.matchAll(/\[paste #1 1001 chars\]|./gsu)].map((m) => ({ segment: m[0], index: m.index }));

test("a large-paste marker is one character for motions and ranges", () => {
  const lines = [`a ${marker} b`];
  const afterMarker = 2 + marker.length;
  assert.deepEqual(move(lines, at(0, 2), "l", keepMarker), at(0, afterMarker));
  assert.deepEqual(move(lines, at(0, afterMarker), "h", keepMarker), at(0, 2));
  assert.deepEqual(clampNormal(lines, at(0, 10), keepMarker), at(0, 2), "never inside a marker");
  assert.deepEqual(motionRange(lines, at(0, 2), "l", "d", keepMarker), { start: at(0, 2), end: at(0, afterMarker), linewise: false });
  assert.deepEqual(motionRange([marker], at(0, 0), "w", "d", keepMarker), { start: at(0, 0), end: at(0, marker.length), linewise: false });
});

test("f t F T find a character on the cursor's line, and fail when it is not there", () => {
  const lines = ["a,b,c,d", "x"];
  assert.equal(findCol(lines, at(0, 0), find("f", ",")), 1);
  assert.equal(findCol(lines, at(0, 1), find("f", ",")), 3, "the character under the cursor does not count");
  assert.equal(findCol(lines, at(0, 0), find("t", "c")), 3, "t: just before the match");
  assert.equal(findCol(lines, at(0, 6), find("F", ",")), 5);
  assert.equal(findCol(lines, at(0, 6), find("T", "b")), 3, "T: just after the match");
  assert.equal(findCol(lines, at(0, 6), find("f", ",")), undefined, "no match after the cursor");
  assert.equal(findCol(lines, at(0, 0), find("F", ",")), undefined, "no match before the cursor");
  assert.equal(findCol(lines, at(0, 0), find("f", "x")), undefined, "never searches another line");
});

test("; repeats a find and , reverses it; after t and T they skip the match next to the cursor", () => {
  const lines = ["a,b,c"];
  const f = find("f", ",");
  assert.equal(findCol(lines, at(0, 1), repeatFind(f, false)), 3);
  assert.equal(findCol(lines, at(0, 3), repeatFind(f, true)), 1);
  const t = find("t", ",");
  assert.equal(findCol(lines, at(0, 0), t), 0, "t next to its match stays put");
  assert.equal(findCol(lines, at(0, 0), repeatFind(t, false)), 2);
  assert.equal(findCol(lines, at(0, 4), find("T", ",")), 4, "T next to its match stays put");
  assert.equal(findCol(lines, at(0, 4), repeatFind(t, true)), 2);
  assert.equal(findCol(lines, at(0, 2), repeatFind(t, false)), undefined, "no further match");
  const longer = ["a,b,c,d"];
  assert.equal(findCol(longer, at(0, 3), repeatFind(find("F", ","), true)), 5, ", after F searches forward");
  assert.equal(findCol(longer, at(0, 2), repeatFind(find("T", ","), true)), 4, ", after T searches forward");
});

test("find ranges: f and t include the landing character, F and T stop short of the cursor's", () => {
  const lines = ["a,b,c,d"];
  assert.deepEqual(motionRange(lines, at(0, 0), find("f", ","), "d"), oneLine(0, 2));
  assert.deepEqual(motionRange(lines, at(0, 0), find("t", "c"), "d"), oneLine(0, 4));
  assert.deepEqual(motionRange(lines, at(0, 0), find("t", ","), "d"), oneLine(0, 1), "t next to its match: the cursor character");
  assert.deepEqual(motionRange(lines, at(0, 6), find("F", "b"), "d"), oneLine(2, 6));
  assert.deepEqual(motionRange(lines, at(0, 6), find("T", "b"), "d"), oneLine(3, 6));
  assert.deepEqual(motionRange(lines, at(0, 6), find("T", ","), "d"), oneLine(6, 6), "T next to its match: nothing");
  assert.equal(motionRange(lines, at(0, 0), find("f", "z"), "d"), undefined, "a failed search has no range");
  assert.equal(motionRange(lines, at(0, 0), find("F", ","), "d"), undefined);
});

test("finds match whole graphemes, and a paste marker is one character", () => {
  const lines = ["a😀b👍🏽c"];
  assert.equal(findCol(lines, at(0, 0), find("f", "👍🏽")), 4);
  assert.equal(findCol(lines, at(0, 0), find("f", "👍")), undefined, "the emoji without its skin tone is another character");
  assert.equal(findCol(lines, at(0, 8), find("T", "😀")), 3);
  assert.equal(findCol(lines, at(0, 0), find("t", "b")), 1, "t lands on the emoji's start");
  assert.deepEqual(motionRange(lines, at(0, 0), find("f", "👍🏽"), "d"), oneLine(0, 8), "the range ends past the whole grapheme");
  const withMarker = [`a${marker}b`];
  const markerEnd = 1 + marker.length;
  assert.equal(findCol(withMarker, at(0, 0), find("t", "b"), keepMarker), 1);
  assert.equal(findCol(withMarker, at(0, 0), find("f", "["), keepMarker), undefined, "never inside a marker");
  assert.equal(findCol(withMarker, at(0, markerEnd), find("F", "a"), keepMarker), 0);
});
