export interface Pos {
  line: number;
  col: number;
}

export type FindKind = "f" | "t" | "F" | "T";

export interface Find {
  kind: FindKind;
  char: string;
  repeat: boolean;
}

export type Motion = "h" | "j" | "k" | "l" | "w" | "b" | "e" | "0" | "$" | "gg" | "G" | Find;

/**
 * Text an operator acts on. Charwise ranges run from `start` up to, but not including, `end`.
 * Linewise ranges cover whole lines `start.line` through `end.line`; their columns are unused.
 */
export interface Range {
  start: Pos;
  end: Pos;
  linewise: boolean;
}

const LINEWISE_MOTIONS = new Set<Motion>(["j", "k", "gg", "G"]);

// Vim word classes. A line break counts as whitespace; an empty line is a word of its own for `w` and `b`.
const WHITESPACE = 0;
const PUNCTUATION = 1;
const KEYWORD = 2;
const EMPTY_LINE = 3;

interface Cell extends Pos {
  /** Column just past this character (a UTF-16 offset past the whole grapheme). */
  end: number;
  kind: number;
  /** The line break after a non-empty line: whitespace for word motions, never a cursor position. */
  lineBreak: boolean;
}

function charKind(char: string): number {
  if (/^\s/u.test(char)) return WHITESPACE;
  if (/^[\p{L}\p{N}_]/u.test(char)) return KEYWORD;
  return PUNCTUATION;
}

/**
 * Splits a line into the units pi's editor moves its cursor by: graphemes, and with pi's own segmenter also each
 * large-paste marker as one unit.
 */
export type Segment = (text: string) => Iterable<{ segment: string; index: number }>;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const graphemeSegment: Segment = (text) => graphemes.segment(text);

function lineCells(text: string, line: number, segment: Segment): Cell[] {
  if (text === "") return [{ line, col: 0, end: 0, kind: EMPTY_LINE, lineBreak: false }];
  return [...segment(text)].map(({ segment: char, index }) => ({
    line,
    col: index,
    end: index + char.length,
    kind: charKind(char),
    lineBreak: false,
  }));
}

function cells(lines: string[], segment: Segment): Cell[] {
  return lines.flatMap((text, line) => {
    const chars = lineCells(text, line, segment);
    const hasLineBreak = text !== "" && line < lines.length - 1;
    return hasLineBreak ? [...chars, { line, col: text.length, end: text.length + 1, kind: WHITESPACE, lineBreak: true }] : chars;
  });
}

function cellIndex(all: Cell[], pos: Pos): number {
  const index = all.findIndex((cell) => cell.line === pos.line && cell.col === pos.col && !cell.lineBreak);
  return Math.max(0, index);
}

function lineEnd(lines: string[], line: number): number {
  return (lines[line] ?? "").length;
}

/** The NORMAL-mode cursor rests on a character: the last one at most, column 0 on an empty line. */
export function clampNormal(lines: string[], pos: Pos, segment = graphemeSegment): Pos {
  const line = Math.min(Math.max(0, pos.line), lines.length - 1);
  const starts = lineCells(lines[line] ?? "", line, segment).map((cell) => cell.col);
  const col = starts.findLast((start) => start <= pos.col) ?? 0;
  return { line, col };
}

/** Column just past the character at `pos`; `pos.col` on an empty line or past the end. */
export function charEnd(lines: string[], pos: Pos, segment = graphemeSegment): number {
  const cell = lineCells(lines[pos.line] ?? "", pos.line, segment).find((each) => each.col === pos.col);
  return cell?.end ?? pos.col;
}

function stepChar(lines: string[], cursor: Pos, step: 1 | -1, segment: Segment): Pos {
  const row = lineCells(lines[cursor.line] ?? "", cursor.line, segment);
  const index = row.findIndex((cell) => cell.col === cursor.col);
  const cell = row.at(Math.min(Math.max(0, index + step), row.length - 1));
  return { line: cursor.line, col: cell?.col ?? 0 };
}

export function firstNonBlank(lines: string[], line: number, segment = graphemeSegment): Pos {
  const text = lines[line] ?? "";
  const col = text.search(/\S/u);
  return clampNormal(lines, { line, col: col === -1 ? text.length : col }, segment);
}

/** Index of the next word start after `from`, or `all.length` when there is none. */
function nextWordStart(all: Cell[], from: number): number {
  const startKind = all[from]?.kind;
  let index = from + 1;
  if (startKind === PUNCTUATION || startKind === KEYWORD) {
    while (index < all.length && all[index]?.kind === startKind) index++;
  }
  while (index < all.length && all[index]?.kind === WHITESPACE) index++;
  return index;
}

function wordEnd(all: Cell[], from: number): number {
  let index = from + 1;
  while (index < all.length && (all[index]?.kind === WHITESPACE || all[index]?.kind === EMPTY_LINE)) index++;
  return currentWordEnd(all, index);
}

function currentWordEnd(all: Cell[], index: number): number {
  if (index >= all.length) return all.length - 1;
  const kind = all[index]?.kind;
  while (index + 1 < all.length && all[index + 1]?.kind === kind) index++;
  return index;
}

function wordStartBackward(all: Cell[], from: number): number {
  let index = from - 1;
  while (index > 0 && all[index]?.kind === WHITESPACE) index--;
  if (index <= 0) return 0;
  const kind = all[index]?.kind;
  if (kind === EMPTY_LINE) return index;
  while (index > 0 && all[index - 1]?.kind === kind) index--;
  return index;
}

function cellAt(all: Cell[], index: number): Cell {
  return all[Math.min(index, all.length - 1)] ?? { line: 0, col: 0, end: 0, kind: EMPTY_LINE, lineBreak: false };
}

function cellPos(all: Cell[], index: number): Pos {
  const cell = cellAt(all, index);
  return { line: cell.line, col: cell.col };
}

function wordTarget(all: Cell[], here: number, motion: "w" | "b" | "e"): number {
  if (motion === "w") return nextWordStart(all, here);
  return motion === "b" ? wordStartBackward(all, here) : wordEnd(all, here);
}

function isForward(kind: FindKind): boolean {
  return kind === "f" || kind === "t";
}

/** The column a find lands on in the cursor's line, or undefined when the character is not there. */
export function findCol(lines: string[], cursor: Pos, find: Find, segment = graphemeSegment): number | undefined {
  const units = [...segment(lines[cursor.line] ?? "")];
  const here = units.findIndex((unit) => unit.index === cursor.col);
  const forward = isForward(find.kind);
  const till = find.kind === "t" || find.kind === "T";
  // A repeated `t`/`T` skips a match next to the cursor: landing in front of it would leave the cursor where it is
  // (vim's default, `cpo` without `;`).
  const skip = till && find.repeat ? 2 : 1;
  const match = forward
    ? units.findIndex((unit, index) => index >= here + skip && unit.segment === find.char)
    : units.findLastIndex((unit, index) => index <= here - skip && unit.segment === find.char);
  if (match === -1) return undefined;
  const landing = till ? match - (forward ? 1 : -1) : match;
  return units[landing]?.index;
}

const OPPOSITE = { f: "F", F: "f", t: "T", T: "t" } as const satisfies Record<FindKind, FindKind>;

export function repeatFind(last: Find, reverse: boolean): Find {
  return { kind: reverse ? OPPOSITE[last.kind] : last.kind, char: last.char, repeat: true };
}

/** Where `motion` moves the NORMAL-mode cursor. Plain `j`/`k` move by display row in the editor; here they are logical, for operators. */
export function move(lines: string[], cursor: Pos, motion: Exclude<Motion, Find>, segment = graphemeSegment): Pos {
  switch (motion) {
    case "h":
      return stepChar(lines, cursor, -1, segment);
    case "l":
      return stepChar(lines, cursor, 1, segment);
    case "j":
      return clampNormal(lines, { line: cursor.line + 1, col: cursor.col }, segment);
    case "k":
      return clampNormal(lines, { line: cursor.line - 1, col: cursor.col }, segment);
    case "0":
      return { line: cursor.line, col: 0 };
    case "$":
      return clampNormal(lines, { line: cursor.line, col: lineEnd(lines, cursor.line) }, segment);
    case "gg":
      return firstNonBlank(lines, 0, segment);
    case "G":
      return firstNonBlank(lines, lines.length - 1, segment);
    case "w":
    case "b":
    case "e": {
      const all = cells(lines, segment);
      return cellPos(all, wordTarget(all, cellIndex(all, cursor), motion));
    }
  }
}

function linewise(first: number, last: number): Range {
  return { start: { line: Math.min(first, last), col: 0 }, end: { line: Math.max(first, last), col: 0 }, linewise: true };
}

function charwise(a: Pos, b: Pos): Range {
  const aFirst = a.line < b.line || (a.line === b.line && a.col <= b.col);
  return aFirst ? { start: a, end: b, linewise: false } : { start: b, end: a, linewise: false };
}

/** `dd`, `cc`, `yy`: the cursor line. */
export function currentLineRange(cursor: Pos): Range {
  return linewise(cursor.line, cursor.line);
}

/**
 * The range `operator` + `motion` acts on, or undefined when the motion fails (vim then does nothing).
 * `h` `l` `w` `b` `0` `F` `T` are exclusive, `e` `$` `f` `t` inclusive, `j` `k` `gg` `G` linewise.
 */
export function motionRange(
  lines: string[],
  cursor: Pos,
  motion: Motion,
  operator: "d" | "c" | "y",
  segment = graphemeSegment,
): Range | undefined {
  if (typeof motion === "object") {
    const col = findCol(lines, cursor, motion, segment);
    if (col === undefined) return undefined;
    const target = { line: cursor.line, col };
    return isForward(motion.kind) ? charwise(cursor, { line: cursor.line, col: charEnd(lines, target, segment) }) : charwise(target, cursor);
  }
  if (motion === "l") return charwise(cursor, { line: cursor.line, col: charEnd(lines, cursor, segment) });
  if (motion === "$") return charwise(cursor, { line: cursor.line, col: lineEnd(lines, cursor.line) });
  if (motion !== "w" && motion !== "b" && motion !== "e") {
    const target = move(lines, cursor, motion, segment);
    if (LINEWISE_MOTIONS.has(motion)) {
      const moved = target.line !== cursor.line || motion === "gg" || motion === "G";
      return moved ? linewise(cursor.line, target.line) : undefined;
    }
    return charwise(target, cursor);
  }
  const all = cells(lines, segment);
  const here = cellIndex(all, cursor);
  const hereKind = all[here]?.kind;
  const onWord = hereKind === KEYWORD || hereKind === PUNCTUATION;
  // `cw` on a word changes to the end of that word, like `ce`, keeping the following space.
  if (motion === "w" && operator === "c" && onWord) {
    const end = cellAt(all, currentWordEnd(all, here));
    return charwise(cursor, { line: end.line, col: end.end });
  }
  const target = wordTarget(all, here, motion);
  switch (motion) {
    case "e":
      return charwise(cursor, { line: cellAt(all, target).line, col: cellAt(all, target).end });
    case "w": {
      // `{operator}w` never joins lines: when the next word is on a later line (or there is none), stop at this line's end.
      const crossesLine = target >= all.length || cellPos(all, target).line !== cursor.line;
      return charwise(cursor, crossesLine ? { line: cursor.line, col: lineEnd(lines, cursor.line) } : cellPos(all, target));
    }
    case "b":
      return charwise(cellPos(all, target), cursor);
  }
}
