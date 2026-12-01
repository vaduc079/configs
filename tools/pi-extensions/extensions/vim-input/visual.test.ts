import assert from "node:assert/strict";
import { test } from "node:test";
import { deleteRange, rangeText } from "./edits.ts";
import type { Pos, Segment } from "./motions.ts";
import { highlightRows, visualRange, type LayoutRow, type RowSpan, type Selection } from "./visual.ts";

const at = (line: number, col: number): Pos => ({ line, col });
const charwise = (anchor: Pos, cursor: Pos): Selection => ({ anchor, cursor, linewise: false });
const linewise = (anchor: Pos, cursor: Pos): Selection => ({ anchor, cursor, linewise: true });

test("charwise selection includes both ends, in either direction", () => {
  const lines = ["foo bar baz"];
  const forward = visualRange(lines, charwise(at(0, 4), at(0, 6)));
  assert.deepEqual(forward, { start: at(0, 4), end: at(0, 7), linewise: false });
  assert.equal(rangeText(lines, forward), "bar");
  assert.deepEqual(visualRange(lines, charwise(at(0, 6), at(0, 4))), forward, "backward: same range");
  assert.equal(rangeText(lines, visualRange(lines, charwise(at(0, 2), at(0, 2)))), "o", "just the cursor character");
  assert.equal(rangeText(["a😀b"], visualRange(["a😀b"], charwise(at(0, 0), at(0, 1)))), "a😀", "a surrogate pair is one character");
});

test("charwise selection across lines, and onto an empty line, which takes its line break", () => {
  const lines = ["foo bar", "two", "", "end"];
  assert.equal(rangeText(lines, visualRange(lines, charwise(at(0, 4), at(1, 1)))), "bar\ntw");
  assert.equal(rangeText(lines, visualRange(lines, charwise(at(1, 1), at(0, 4)))), "bar\ntw", "backward");
  assert.equal(rangeText(lines, visualRange(lines, charwise(at(1, 2), at(2, 0)))), "o\n\n");
  assert.equal(rangeText([""], visualRange([""], charwise(at(0, 0), at(0, 0)))), "", "the only line: nothing to take");
});

test("linewise selection covers every line between anchor and cursor, and its text ends with a newline", () => {
  const lines = ["one", "two", "three"];
  const down = visualRange(lines, linewise(at(0, 2), at(1, 0)));
  assert.deepEqual(down, { start: at(0, 0), end: at(1, 0), linewise: true });
  assert.equal(rangeText(lines, down), "one\ntwo\n");
  assert.deepEqual(visualRange(lines, linewise(at(2, 1), at(1, 2))), { start: at(1, 0), end: at(2, 0), linewise: true }, "upward");
});

test("d, c and y on a selection: text and cursor", () => {
  const lines = ["foo bar", "baz qux", "end"];
  const across = visualRange(lines, charwise(at(1, 4), at(0, 4)));
  assert.equal(rangeText(lines, across), "bar\nbaz q", "y copies the selection");
  assert.deepEqual(deleteRange(lines, across, false), { lines: ["foo ux", "end"], cursor: at(0, 4) }, "d");
  const toLineEnd = visualRange(lines, charwise(at(0, 4), at(0, 6)));
  assert.deepEqual(deleteRange(lines, toLineEnd, false), { lines: ["foo ", "baz qux", "end"], cursor: at(0, 3) }, "d clamps onto a character");
  assert.deepEqual(deleteRange(lines, toLineEnd, true), { lines: ["foo ", "baz qux", "end"], cursor: at(0, 4) }, "c types at the start");
  const twoLines = visualRange(lines, linewise(at(1, 2), at(0, 0)));
  assert.equal(rangeText(lines, twoLines), "foo bar\nbaz qux\n");
  assert.deepEqual(deleteRange(lines, twoLines, false), { lines: ["end"], cursor: at(0, 0) }, "d over lines, like dd");
  assert.deepEqual(deleteRange(lines, twoLines, true), { lines: ["", "end"], cursor: at(0, 0) }, "c over lines leaves one empty line");
});

const style = (text: string) => `<${text}>`;
const row = (text: string, cursorPos?: number): LayoutRow => ({ text, hasCursor: cursorPos !== undefined, cursorPos });
const span = (logicalLine: number, startCol: number, length: number): RowSpan => ({ logicalLine, startCol, length });

test("highlight splits across wrapped rows of one line and across lines", () => {
  const lines = ["aaa bbb ccc", "dd"];
  const rows = [row("aaa "), row("bbb "), row("ccc"), row("dd")];
  const spans = [span(0, 0, 4), span(0, 4, 4), span(0, 8, 3), span(1, 0, 2)];
  const texts = highlightRows(rows, spans, lines, charwise(at(0, 2), at(1, 0)), style).map((each) => each.text);
  assert.deepEqual(texts, ["aa<a >", "<bbb >", "<ccc>", "<d>d"]);
  const lineTexts = highlightRows(rows, spans, lines, linewise(at(0, 9), at(0, 9)), style).map((each) => each.text);
  assert.deepEqual(lineTexts, ["<aaa >", "<bbb >", "<ccc>", "dd"], "linewise: the whole line");
});

test("the cursor index moves past inserted escapes and stays on its character inside the highlight", () => {
  const lines = ["abcdef"];
  const spans = [span(0, 0, 6)];
  const atStart = highlightRows([row("abcdef", 1)], spans, lines, charwise(at(0, 3), at(0, 1)), style)[0];
  assert.deepEqual(atStart, row("a<bcd>ef", 2));
  const atEnd = highlightRows([row("abcdef", 3)], spans, lines, charwise(at(0, 1), at(0, 3)), style)[0];
  assert.deepEqual(atEnd, row("a<bcd>ef", 4));
  const after = highlightRows([row("abcdef", 5)], spans, lines, linewise(at(0, 0), at(0, 0)), style)[0];
  assert.equal(after.text.slice(after.cursorPos), "f>", "a cursor inside a linewise selection");
});

test("highlight keeps a wide character and a paste marker whole", () => {
  const emoji = ["a😀b"];
  const wide = highlightRows([row("a😀b", 1)], [span(0, 0, 4)], emoji, charwise(at(0, 1), at(0, 1)), style)[0];
  assert.deepEqual(wide, row("a<😀>b", 2));
  const marker = "[paste #1 1001 chars]";
  const keepMarker: Segment = (text) => [...text.matchAll(/\[paste #1 1001 chars\]|./gsu)].map((m) => ({ segment: m[0], index: m.index }));
  const lines = [`x ${marker} y`];
  const pasted = highlightRows([row(lines[0])], [span(0, 0, lines[0].length)], lines, charwise(at(0, 2), at(0, 2)), style, keepMarker);
  assert.equal(pasted[0].text, `x <${marker}> y`);
});

test("a selected empty line shows one highlighted cell; rows outside the selection are unchanged", () => {
  const lines = ["ab", "", "cd"];
  const rows = [row("ab"), row("", 0), row("cd")];
  const spans = [span(0, 0, 2), span(1, 0, 0), span(2, 0, 2)];
  const result = highlightRows(rows, spans, lines, charwise(at(0, 1), at(1, 0)), style);
  assert.deepEqual(result, [row("a<b>"), row("< >", 1), row("cd")]);
  assert.deepEqual(highlightRows(rows, spans.slice(1), lines, charwise(at(0, 1), at(1, 0)), style), rows, "rows and spans disagree");
});

test("highlight segments a line as often in 100 wrapped rows as in one row", () => {
  const lines = ["x".repeat(1000)];
  const oneRow = { rows: [row(lines[0])], spans: [span(0, 0, 1000)] };
  const rows = Array.from({ length: 100 }, () => row("x".repeat(10)));
  const wrapped = { rows, spans: rows.map((_, index) => span(0, index * 10, 10)) };
  const graphemes = new Intl.Segmenter();
  const segmentCalls = (layout: { rows: LayoutRow[]; spans: RowSpan[] }, selection: Selection) => {
    let calls = 0;
    const counting: Segment = (text) => {
      calls++;
      return graphemes.segment(text);
    };
    const texts = highlightRows(layout.rows, layout.spans, lines, selection, style, counting).map((each) => each.text);
    return { calls, highlighted: texts.filter((text) => text.includes("<")).length };
  };
  for (const selection of [charwise(at(0, 5), at(0, 499)), linewise(at(0, 5), at(0, 499))]) {
    const wrappedResult = segmentCalls(wrapped, selection);
    assert.equal(wrappedResult.highlighted, selection.linewise ? 100 : 50);
    assert.equal(wrappedResult.calls, segmentCalls(oneRow, selection).calls);
  }
});
