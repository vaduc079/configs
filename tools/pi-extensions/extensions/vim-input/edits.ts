import { charEnd, clampNormal, firstNonBlank, type Pos, type Range, type Segment } from "./motions.ts";

export interface Snapshot {
  lines: string[];
  cursor: Pos;
}

/** Text in `range`. Linewise text ends with "\n", which is how `p` tells whole lines from characters. */
export function rangeText(lines: string[], range: Range): string {
  if (range.linewise) return `${lines.slice(range.start.line, range.end.line + 1).join("\n")}\n`;
  const { start, end } = range;
  if (start.line === end.line) return (lines[start.line] ?? "").slice(start.col, end.col);
  const first = (lines[start.line] ?? "").slice(start.col);
  const middle = lines.slice(start.line + 1, end.line);
  const last = (lines[end.line] ?? "").slice(0, end.col);
  return [first, ...middle, last].join("\n");
}

/**
 * Remove `range`. For `c` (`keepLine`), a linewise range leaves one empty line to type on and the cursor may sit
 * past the last character, as in INSERT.
 */
export function deleteRange(lines: string[], range: Range, keepLine: boolean, segment?: Segment): Snapshot {
  const { start, end } = range;
  if (range.linewise) {
    const kept = keepLine ? [""] : [];
    const rest = [...lines.slice(0, start.line), ...kept, ...lines.slice(end.line + 1)];
    const next = rest.length > 0 ? rest : [""];
    const line = Math.min(start.line, next.length - 1);
    return { lines: next, cursor: keepLine ? { line, col: 0 } : firstNonBlank(next, line, segment) };
  }
  const joined = (lines[start.line] ?? "").slice(0, start.col) + (lines[end.line] ?? "").slice(end.col);
  const next = [...lines.slice(0, start.line), joined, ...lines.slice(end.line + 1)];
  return { lines: next, cursor: keepLine ? start : clampNormal(next, start, segment) };
}

export function replaceChar(lines: string[], cursor: Pos, char: string, segment?: Segment): Snapshot {
  const text = lines[cursor.line] ?? "";
  if (text === "") return { lines, cursor };
  const replaced = text.slice(0, cursor.col) + char + text.slice(charEnd(lines, cursor, segment));
  return { lines: lines.with(cursor.line, replaced), cursor };
}

export function yankCursor(lines: string[], cursor: Pos, range: Range, segment?: Segment): Pos {
  if (!range.linewise) return range.start;
  return range.start.line === cursor.line ? cursor : firstNonBlank(lines, range.start.line, segment);
}

const INDENT = "  ";

/**
 * `>` adds INDENT to, and `<` removes up to INDENT's width of leading spaces from, each non-empty line from `first`
 * to `last`. `shifts[line]` is how far that line's text moved, so a selection on it can follow its characters.
 */
export function indentLines(lines: string[], first: number, last: number, direction: ">" | "<"): { lines: string[]; shifts: number[] } {
  const shifts = lines.map((text, line) => {
    const isTouched = line >= first && line <= last && text !== "";
    if (!isTouched) return 0;
    if (direction === ">") return INDENT.length;
    const removed = Math.min(INDENT.length, text.search(/[^ ]|$/u));
    // 0, not -0, so an untouched line compares equal to one that did not move.
    return removed === 0 ? 0 : -removed;
  });
  const shifted = lines.map((text, line) => (shifts[line] > 0 ? INDENT + text : text.slice(-shifts[line])));
  return { lines: shifted, shifts };
}

const PASTE_MARKER = /\[paste #(\d+)( (\+\d+ lines|\d+ chars))?\]/gu;

export function expandPastes(text: string, pastes: ReadonlyMap<number, string>): string {
  return text.replaceAll(PASTE_MARKER, (marker, id: string) => pastes.get(Number(id)) ?? marker);
}

// Same normalization as pi's editor, so the cursor we compute matches the text it stores. Control characters
// (C0 except LF, DEL, C1) are dropped so clipboard text cannot drive the terminal.
function normalize(text: string): string {
  const expanded = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n").replaceAll("\t", "    ");
  // oxlint-disable-next-line no-control-regex -- matching control characters is the point.
  return expanded.replaceAll(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/gu, "");
}

export function put(lines: string[], cursor: Pos, clipboard: string, before: boolean, segment?: Segment): Snapshot {
  const text = normalize(clipboard);
  if (text === "") return { lines, cursor };
  if (text.endsWith("\n")) {
    const added = text.slice(0, -1).split("\n");
    const at = before ? cursor.line : cursor.line + 1;
    const next = [...lines.slice(0, at), ...added, ...lines.slice(at)];
    return { lines: next, cursor: firstNonBlank(next, at, segment) };
  }
  const current = lines[cursor.line] ?? "";
  const afterCursor = !before && current !== "";
  const col = afterCursor ? charEnd(lines, cursor, segment) : cursor.col;
  const added = text.split("\n");
  const head = current.slice(0, col);
  const tail = current.slice(col);
  const middle = added.length === 1 ? [head + text + tail] : [head + added[0], ...added.slice(1, -1), added.at(-1) + tail];
  const next = [...lines.slice(0, cursor.line), ...middle, ...lines.slice(cursor.line + 1)];
  // Vim leaves the cursor on the last put character for one line, at the start of the put text for several.
  const last = added.length === 1 ? { line: cursor.line, col: col + text.length - 1 } : { line: cursor.line, col };
  return { lines: next, cursor: clampNormal(next, last, segment) };
}

/** A history snapshot also keeps pi's large-paste map and counter, so a restored marker still expands to its paste. */
export interface Saved extends Snapshot {
  pastes: ReadonlyMap<number, string>;
  pasteCounter: number;
}

function expandedText({ lines, pastes }: Saved): string {
  return expandPastes(lines.join("\n"), pastes);
}

/** Undo/redo over whole-buffer snapshots. */
export class History {
  private undoStack: Saved[] = [];
  private redoStack: Saved[] = [];

  /** Records `before` as one undo step when the expanded text changed; false for a no-op, which keeps redo. */
  record(before: Saved, after: Saved): boolean {
    const changed = expandedText(before) !== expandedText(after);
    if (!changed) return false;
    this.undoStack.push(before);
    this.redoStack = [];
    return true;
  }

  undo(current: Saved): Saved | undefined {
    const previous = this.undoStack.pop();
    if (previous) this.redoStack.push(current);
    return previous;
  }

  redo(current: Saved): Saved | undefined {
    const next = this.redoStack.pop();
    if (next) this.undoStack.push(current);
    return next;
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }
}
