import { charEnd, clampNormal, type Pos, type Range, type Segment } from "./motions.ts";

/** A VISUAL selection: the `anchor` stays where VISUAL started, the `cursor` moves. Both ends are inclusive. */
export interface Selection {
  anchor: Pos;
  cursor: Pos;
  linewise: boolean;
}

function ordered(a: Pos, b: Pos): [Pos, Pos] {
  const aFirst = a.line < b.line || (a.line === b.line && a.col <= b.col);
  return aFirst ? [a, b] : [b, a];
}

// The app may replace the text while VISUAL is on, leaving the anchor past the end; keep it on a character.
function ends(lines: string[], selection: Selection, segment?: Segment): [Pos, Pos] {
  return ordered(clampNormal(lines, selection.anchor, segment), clampNormal(lines, selection.cursor, segment));
}

/**
 * The text `d`/`c`/`y` act on. Charwise includes the last character, and the line break when the selection ends on
 * an empty line, as in vim.
 */
export function visualRange(lines: string[], selection: Selection, segment?: Segment): Range {
  const [first, last] = ends(lines, selection, segment);
  if (selection.linewise) return { start: { line: first.line, col: 0 }, end: { line: last.line, col: 0 }, linewise: true };
  const endsOnEmptyLine = lines[last.line] === "" && last.line < lines.length - 1;
  const end = endsOnEmptyLine ? { line: last.line + 1, col: 0 } : { line: last.line, col: charEnd(lines, last, segment) };
  return { start: first, end, linewise: false };
}

/** A row of pi's editor layout (`layoutRows`): one wrapped display row, with the cursor as a string index. */
export interface LayoutRow {
  text: string;
  hasCursor: boolean;
  cursorPos?: number;
}

/** Where a layout row comes from (a row of pi's `getVisualLayout`): `length` characters of `logicalLine` from `startCol`. */
export interface RowSpan {
  logicalLine: number;
  startCol: number;
  length: number;
}

/**
 * Wraps the selected part of each row in `style`. pi splices its cursor into the row by string index, so the cursor
 * index moves past every escape inserted at or before it; the cursor then still lands on its character, inside the
 * highlight. A selected empty line shows one highlighted cell.
 */
export function highlightRows(
  rows: LayoutRow[],
  spans: RowSpan[],
  lines: string[],
  selection: Selection,
  style: (text: string) => string,
  segment?: Segment,
): LayoutRow[] {
  // The rows and spans come from two pi internals; if they ever disagree, show the text without a highlight.
  if (rows.length !== spans.length) return rows;
  const [open = "", close = ""] = style("\u0000").split("\u0000");
  // Resolved once per layout: clamping and `charEnd` segment a whole line, and a long line wraps into many rows.
  const [first, last] = ends(lines, selection, segment);
  const startCol = selection.linewise ? 0 : first.col;
  const endCol = selection.linewise ? Infinity : charEnd(lines, last, segment);
  return rows.map((row, index) => {
    const { logicalLine: line, startCol: rowStart, length } = spans[index];
    if (line < first.line || line > last.line) return row;
    const from = Math.max(line === first.line ? startCol : 0, rowStart) - rowStart;
    const to = Math.min(line === last.line ? endCol : Infinity, rowStart + length) - rowStart;
    const isEmptyLine = (lines[line] ?? "") === "";
    if (isEmptyLine) return { ...row, text: `${open} ${close}`, cursorPos: row.hasCursor ? open.length : row.cursorPos };
    if (from >= to) return row;
    const text = row.text.slice(0, from) + open + row.text.slice(from, to) + close + row.text.slice(to);
    if (row.cursorPos === undefined) return { ...row, text };
    const shift = (row.cursorPos >= from ? open.length : 0) + (row.cursorPos >= to ? close.length : 0);
    return { ...row, text, cursorPos: row.cursorPos + shift };
  });
}
