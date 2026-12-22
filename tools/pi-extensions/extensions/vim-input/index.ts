import { CustomEditor, copyToClipboard, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  decodeKittyPrintable,
  getNativeClipboard,
  matchesKey,
  type Terminal,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { DEFAULT_SHAPE, topBorder, wantedShape, type Mode } from "./indicator.ts";
import {
  History,
  deleteRange,
  expandPastes,
  indentLines,
  put,
  rangeText,
  replaceChar,
  yankCursor,
  type Saved,
  type Snapshot,
} from "./edits.ts";
import {
  charEnd,
  clampNormal,
  currentLineRange,
  findCol,
  motionRange,
  move,
  repeatFind,
  type Find,
  type FindKind,
  type Motion,
  type Pos,
  type Range,
  type Segment,
} from "./motions.ts";
import { insideEmptyPair, pairAction } from "./pairs.ts";
import { highlightRows, visualRange, type LayoutRow, type RowSpan, type Selection } from "./visual.ts";

type Operator = "d" | "c" | "y";

interface CharPending {
  key: "r" | FindKind;
  operator: Operator | undefined;
}

/** pi's private editor state. It has no public cursor setter, so NORMAL mode writes this directly. */
interface EditorState {
  lines: string[];
  cursorLine: number;
  cursorCol: number;
}

/** pi's private `removedTrigger`: the `@` it took out of an accepted completion, and where the `inserted` path starts. */
interface RemovedTrigger {
  line: number;
  col: number;
  inserted: string;
}

const MOTIONS = new Set<string>(["h", "j", "k", "l", "w", "b", "e", "0", "$", "G"]);
const OPERATORS = new Set<string>(["d", "c", "y"]);
const FIND_KEYS = new Set<string>(["f", "t", "F", "T"]);

function isMotion(key: string): key is Extract<Motion, string> {
  return MOTIONS.has(key);
}

function isOperator(key: string): key is Operator {
  return OPERATORS.has(key);
}

function isFindKey(key: string): key is FindKind {
  return FIND_KEYS.has(key);
}

function isStrayUnit(data: string): boolean {
  const code = data.length === 1 ? data.charCodeAt(0) : 0;
  const isC1 = code >= 0x80 && code <= 0x9f;
  const isSurrogateHalf = code >= 0xd800 && code <= 0xdfff;
  return isC1 || isSurrogateHalf;
}

function printableKey(data: string): string | undefined {
  const code = data.codePointAt(0) ?? 0;
  const isPlainChar = code >= 32 && code !== 0x7f && String.fromCodePoint(code) === data;
  return decodeKittyPrintable(data) ?? (isPlainChar ? data : undefined);
}

/** pi's private `moveCursor(deltaLine, deltaCol)`: moves by wrapped display row and keeps its own sticky column. */
type MoveCursor = (deltaLine: number, deltaCol: number) => void;
/** pi's private `layoutRows`: the rows from `start` to `end` that `render` draws, before it splices in the cursor. */
type LayoutRows = (layout: { rows: RowSpan[] }, start: number, end: number, cursorRow: number) => LayoutRow[];
type InsertCharacter = (char: string, skipUndoCoalescing?: boolean) => void;

function readMethod<T>(editor: object, name: string): T | undefined {
  const method: unknown = Reflect.get(editor, name);
  return typeof method === "function" ? (method.bind(editor) as T) : undefined;
}

function readSegment(editor: object): Segment | undefined {
  const segment: unknown = Reflect.get(editor, "segment");
  if (typeof segment !== "function") return undefined;
  return (text) => (segment as (text: string, mode: string) => Iterable<Intl.SegmentData>).call(editor, text, "grapheme");
}

/** pi's private `pastes` map (paste id → content). pi replaces the map on undo, so read it each time. */
function readPastes(editor: object): ReadonlyMap<number, string> | undefined {
  const pastes: unknown = Reflect.get(editor, "pastes");
  return pastes instanceof Map ? (pastes as ReadonlyMap<number, string>) : undefined;
}

function readEditorState(editor: object): EditorState | undefined {
  const state: unknown = Reflect.get(editor, "state");
  if (typeof state !== "object" || state === null) return undefined;
  const { lines, cursorLine, cursorCol } = state as Partial<EditorState>;
  const looksRight = Array.isArray(lines) && typeof cursorLine === "number" && typeof cursorCol === "number";
  return looksRight ? (state as EditorState) : undefined;
}

const EMPTY: Saved = { lines: [""], cursor: { line: 0, col: 0 }, pastes: new Map(), pasteCounter: 0 };

// The system clipboard is the register. When it is unavailable, holds no text, or fails to read, `p` puts the last
// text this editor yanked or deleted.
async function readClipboard(fallback: string): Promise<string> {
  try {
    return (await getNativeClipboard()?.getText()) ?? fallback;
  } catch {
    return fallback;
  }
}

// oxlint-disable-next-line local/no-extends -- pi keeps app keybindings (submit, interrupt, Ctrl+G) only for a CustomEditor subclass passed to setEditorComponent.
class VimEditor extends CustomEditor {
  private readonly units = readSegment(this);
  private readonly piMoveCursor = readMethod<MoveCursor>(this, "moveCursor");
  private readonly piCancelAutocomplete = readMethod<() => void>(this, "cancelAutocomplete");
  readonly supported: boolean;
  private mode: Mode = "insert";
  private anchor: Pos = { line: 0, col: 0 };
  private operator: Operator | undefined;
  private gPending = false;
  private charPending: CharPending | undefined;
  private lastFind: Find | undefined;
  private undoHistory = new History();
  private insertStart: Saved = EMPTY;
  private lastPut = "";
  /** Chain of `y`/`d`/`c` clipboard writes, in order. Settles once the latest is done, so a later `p` reads it. */
  private clipboardWrite: Promise<unknown> = Promise.resolve();
  /** Input that arrives while `p` waits for the clipboard, replayed in order once the put lands. */
  private queued: string[] | undefined;
  /** pi's raw cursor after the last `j`/`k` (`raw`) and the NORMAL cursor it was clamped to (`clamped`). */
  private vertical: { raw: Pos; clamped: Pos } | undefined;
  private readonly isFollowUp: (data: string) => boolean;
  private hasFocus = false;
  private ownedShape: string | undefined;
  /** Set while pi has given the terminal away (Ctrl+Z, Ctrl+G, quit), so renders then do not shape the cursor. */
  private terminalStopped = false;
  private retired = false;
  private restoreTerminal: (() => void) | undefined;

  constructor(selectionStyle: (text: string) => string, ...args: ConstructorParameters<typeof CustomEditor>) {
    super(...args);
    const keybindings = args[2];
    this.isFollowUp = (data) => keybindings.matches(data, "app.message.followUp");
    // pi declares `focused` as a plain field, so a subclass accessor would be shadowed. It flips while a selector or
    // dialog has focus, and the editor may not render then, so focus loss hands the cursor back here. pi sets false
    // then true on an editor that keeps focus, so check once pi's focus update is done.
    Object.defineProperty(this, "focused", {
      get: () => this.hasFocus,
      set: (focused: boolean) => {
        this.hasFocus = focused;
        if (!focused) queueMicrotask(() => this.hasFocus || this.releaseCursor());
      },
    });
    const baseLayoutRows = readMethod<LayoutRows>(this, "layoutRows");
    const baseInsert = readMethod<InsertCharacter>(this, "insertCharacter");
    const baseBackspace = readMethod<() => void>(this, "handleBackspace");
    const moveCursor = this.piMoveCursor;
    const { terminal } = this.tui;
    const { start, stop } = terminal as Partial<Terminal>;
    const supported =
      baseLayoutRows !== undefined &&
      baseInsert !== undefined &&
      baseBackspace !== undefined &&
      readEditorState(this) !== undefined &&
      moveCursor !== undefined &&
      this.piCancelAutocomplete !== undefined &&
      this.units !== undefined &&
      readPastes(this) !== undefined &&
      typeof Reflect.get(this, "pasteCounter") === "number" &&
      typeof start === "function" &&
      typeof stop === "function";
    this.supported = supported;
    if (!supported) return;
    // pi stops the terminal for Ctrl+Z, Ctrl+G and quit, and the shell or external editor may set its own shape.
    // The terminal outlives pi's renderer switches, so watch it rather than the renderer.
    const ownStart: Terminal["start"] = (...args) => {
      this.terminalStopped = false;
      start.call(terminal, ...args);
    };
    const ownStop: Terminal["stop"] = () => {
      this.releaseCursor();
      this.terminalStopped = true;
      stop.call(terminal);
    };
    terminal.start = ownStart;
    terminal.stop = ownStop;
    this.restoreTerminal = () => {
      if (terminal.start === ownStart) terminal.start = start;
      if (terminal.stop === ownStop) terminal.stop = stop;
    };
    const layoutRows: LayoutRows = (layout, start, end, cursorRow) => {
      const rows = baseLayoutRows(layout, start, end, cursorRow);
      if (!this.isVisual()) return rows;
      return highlightRows(rows, layout.rows.slice(start, end), this.getLines(), this.selection(), selectionStyle, this.units);
    };
    Reflect.set(this, "layoutRows", layoutRows);
    // Auto-closing pairs hook pi's typed-key and Backspace methods, so jumps, menus, paste, Ctrl+W/U and undo never
    // pair. Stepping over a closer is pi's Right, which keeps undo, history browsing and graphemes as they are.
    Reflect.set(this, "insertCharacter", (char: string, skipUndoCoalescing?: boolean) => {
      const action = this.mode === "insert" ? pairAction(this.cursorLineText(), this.editorState().cursorCol, char) : undefined;
      if (action?.kind === "step") {
        moveCursor(0, 1);
        return;
      }
      baseInsert(char, skipUndoCoalescing);
      if (action?.kind !== "open") return;
      // pi types the key alone, so the opener keeps pi's undo grouping and can still trigger autocomplete; the closer
      // then goes in after the cursor without moving it.
      const state = this.editorState();
      const line = this.cursorLineText();
      state.lines[state.cursorLine] = line.slice(0, state.cursorCol) + action.closer + line.slice(state.cursorCol);
      this.onChange?.(this.getText());
    });
    Reflect.set(this, "handleBackspace", () => {
      const inPair = this.mode === "insert" && insideEmptyPair(this.cursorLineText(), this.editorState().cursorCol);
      // pi takes its undo snapshot first, so its undo brings back both halves.
      baseBackspace();
      if (!inPair) return;
      const state = this.editorState();
      const line = this.cursorLineText();
      state.lines[state.cursorLine] = line.slice(0, state.cursorCol) + line.slice(state.cursorCol + 1);
      this.onChange?.(this.getText());
    });
  }

  override handleInput(data: string): void {
    if (!this.supported) {
      super.handleInput(data);
      return;
    }
    if (this.queued) {
      this.queued.push(data);
      return;
    }
    if (this.mode === "insert") {
      this.handleInsert(data);
      return;
    }
    // A click, or text pi or the app changed, can leave pi's cursor past the last character until the next render.
    this.clampCursor();
    // pi splits raw typed text into UTF-16 code units, so an emoji arrives as two halves. Drop those and raw C1
    // controls rather than let pi write them into the draft; like any non-key, they cancel pending input.
    if (isStrayUnit(data)) {
      this.clearPending();
      return;
    }
    const { charPending } = this;
    if (charPending) {
      this.clearPending();
      this.pendingChar(charPending, printableKey(data));
      return;
    }
    if (this.mode === "normal") {
      this.handleNormal(data);
      return;
    }
    this.handleVisual(data);
  }

  private handleInsert(data: string): void {
    // With the autocomplete menu open, Esc only closes the menu, as in pi's stock editor; the next Esc leaves INSERT.
    if (!matchesKey(data, "escape") || this.isShowingAutocomplete()) {
      this.passToEditor(data);
      return;
    }
    const current = this.saved();
    this.undoHistory.record(this.insertStart, current);
    this.mode = "normal";
    this.setCursor(clampNormal(current.lines, { line: current.cursor.line, col: current.cursor.col - 1 }, this.units));
  }

  private handleNormal(data: string): void {
    const { operator, gPending } = this;
    this.clearPending();
    if (matchesKey(data, "escape")) {
      const hasPending = operator !== undefined || gPending;
      if (!hasPending) super.handleInput(data);
      return;
    }
    if (matchesKey(data, "ctrl+r")) {
      this.restore(this.undoHistory.redo(this.saved()));
      return;
    }
    const key = printableKey(data);
    if (key === undefined) {
      this.passToEditor(data);
      return;
    }
    this.normalKey(key, operator, gPending);
  }

  private normalKey(key: string, operator: Operator | undefined, gPending: boolean): void {
    // `v`/`V` cancel a pending operator or `g`, as in vim.
    if (key === "v" || key === "V") {
      this.anchor = this.getCursor();
      this.mode = key === "v" ? "visual" : "vline";
      this.tui.requestRender();
      return;
    }
    let motion: Motion | undefined;
    if (gPending) {
      if (key !== "g") return;
      motion = "gg";
    } else if (key === "g") {
      this.operator = operator;
      this.gPending = true;
      return;
    } else if (isFindKey(key)) {
      this.charPending = { key, operator };
      return;
    } else {
      motion = this.keyMotion(key);
    }
    if (motion) {
      this.applyMotion(motion, operator);
      return;
    }
    const current = this.snapshot();
    if (operator) {
      if (key === operator) this.operate(operator, currentLineRange(current.cursor), current);
      return;
    }
    if (isOperator(key)) {
      this.operator = key;
      return;
    }
    this.command(key, current);
  }

  private keyMotion(key: string): Motion | undefined {
    if (isMotion(key)) return key;
    const isRepeat = key === ";" || key === ",";
    return isRepeat && this.lastFind ? repeatFind(this.lastFind, key === ",") : undefined;
  }

  private applyMotion(motion: Motion, operator: Operator | undefined): void {
    const current = this.snapshot();
    const { lines, cursor } = current;
    if (operator) {
      const range = motionRange(lines, cursor, motion, operator, this.units);
      if (range) this.operate(operator, range, current);
      return;
    }
    if (motion === "j" || motion === "k") {
      this.moveVertically(lines, cursor, motion === "j" ? 1 : -1);
      return;
    }
    if (typeof motion === "object") {
      const col = findCol(lines, cursor, motion, this.units);
      // A failed find keeps the column `j`/`k` aim for, as in vim.
      if (col !== undefined) this.setCursor({ line: cursor.line, col });
      return;
    }
    this.setCursor(move(lines, cursor, motion, this.units));
  }

  private pendingChar(pending: CharPending, char: string | undefined): void {
    if (char === undefined) return;
    if (pending.key === "r") {
      const current = this.snapshot();
      this.change(this.saved(current), replaceChar(current.lines, current.cursor, char, this.units));
      return;
    }
    this.lastFind = { kind: pending.key, char, repeat: false };
    this.applyMotion(this.lastFind, pending.operator);
  }

  private handleVisual(data: string): void {
    const { gPending } = this;
    this.clearPending();
    if (matchesKey(data, "escape")) {
      this.leaveVisual();
      return;
    }
    const key = printableKey(data);
    if (key === undefined) {
      // Submit already returned to INSERT; any other change to the text (Ctrl+C, history) ends the selection.
      const before = this.getText();
      this.passToEditor(data);
      if (this.isVisual() && this.getText() !== before) this.leaveVisual();
      return;
    }
    this.visualKey(key, gPending);
  }

  private visualKey(key: string, gPending: boolean): void {
    if (key === "v" || key === "V") {
      const mode = key === "v" ? "visual" : "vline";
      this.mode = this.mode === mode ? "normal" : mode;
      this.tui.requestRender();
      return;
    }
    if (gPending || key === "g") {
      this.gPending = !gPending;
      if (gPending && key === "g") this.applyMotion("gg", undefined);
      return;
    }
    if (isFindKey(key)) {
      this.charPending = { key, operator: undefined };
      return;
    }
    const motion = this.keyMotion(key);
    if (motion) {
      this.applyMotion(motion, undefined);
      return;
    }
    if (key === ">" || key === "<") {
      this.indentSelection(key);
      return;
    }
    if (!isOperator(key) && key !== "x") return;
    const lines = this.getLines();
    const range = visualRange(lines, this.selection(), this.units);
    this.mode = "normal";
    this.operate(key, range, { lines, cursor: range.start });
  }

  /** VISUAL stays on, and both selection ends move with their line's text, so `>` again shifts the same text. */
  private indentSelection(direction: ">" | "<"): void {
    const current = this.snapshot();
    const { anchor } = this;
    const { cursor } = current;
    const { lines, shifts } = indentLines(current.lines, Math.min(anchor.line, cursor.line), Math.max(anchor.line, cursor.line), direction);
    const follow = (pos: Pos) => clampNormal(lines, { line: pos.line, col: Math.max(0, pos.col + shifts[pos.line]) }, this.units);
    this.anchor = follow(anchor);
    this.change(this.saved(current), { lines, cursor: follow(cursor) });
  }

  private selection(): Selection {
    return { anchor: this.anchor, cursor: this.getCursor(), linewise: this.mode === "vline" };
  }

  private leaveVisual(): void {
    this.mode = "normal";
    this.clearPending();
    this.tui.requestRender();
  }

  private clearPending(): void {
    this.operator = undefined;
    this.gPending = false;
    this.charPending = undefined;
  }

  /** Pending input and a selection belong to the old text and cursor, so a host change or a click drops them. */
  private dropPending(): void {
    if (this.isVisual()) this.leaveVisual();
    else this.clearPending();
  }

  // pi calls these after the key handler returns: Ctrl+G's external editor and the Ctrl+V paste are asynchronous.
  // Extensions replace the draft through `ctx.ui.setEditorText` at any time.
  override setText(text: string): void {
    super.setText(text);
    this.dropPending();
  }

  override insertTextAtCursor(text: string): void {
    super.insertTextAtCursor(text);
    this.dropPending();
  }

  // pi may leave its cursor past a row's last character (and keeps its sticky column from there), while NORMAL sits
  // on a character. pi moves from its own raw cursor, NORMAL commands see the clamped one.
  private moveVertically(lines: string[], cursor: Pos, delta: number): void {
    const state = this.editorState();
    const { vertical } = this;
    if (vertical && vertical.clamped.line === cursor.line && vertical.clamped.col === cursor.col) {
      state.cursorLine = vertical.raw.line;
      state.cursorCol = vertical.raw.col;
    }
    this.piCancelAutocomplete?.();
    // Unlike pi's arrow keys, moveCursor never recalls prompt history at the first or last row.
    this.piMoveCursor?.(delta, 0);
    const raw = this.getCursor();
    const clamped = clampNormal(lines, raw, this.units);
    state.cursorLine = clamped.line;
    state.cursorCol = clamped.col;
    this.vertical = { raw, clamped };
    this.tui.requestRender();
  }

  private command(key: string, current: Snapshot): void {
    const { lines, cursor } = current;
    const text = lines[cursor.line] ?? "";
    switch (key) {
      case "i":
        this.startInsert(this.saved(current), cursor);
        return;
      case "a":
        this.startInsert(this.saved(current), { line: cursor.line, col: charEnd(lines, cursor, this.units) });
        return;
      case "I": {
        const firstChar = text.search(/\S/u);
        this.startInsert(this.saved(current), { line: cursor.line, col: firstChar === -1 ? text.length : firstChar });
        return;
      }
      case "A":
        this.startInsert(this.saved(current), { line: cursor.line, col: text.length });
        return;
      case "o":
      case "O": {
        const at = key === "o" ? cursor.line + 1 : cursor.line;
        const before = this.saved(current);
        this.write({ lines: lines.toSpliced(at, 0, ""), cursor: { line: at, col: 0 } });
        this.startInsert(before);
        return;
      }
      case "p":
      case "P":
        this.putClipboard(key === "P");
        return;
      case "x": {
        const range = motionRange(lines, cursor, "l", "d", this.units);
        if (range) this.operate("x", range, current);
        return;
      }
      case "r":
        this.charPending = { key, operator: undefined };
        return;
      case "u":
        this.restore(this.undoHistory.undo(this.saved(current)));
    }
  }

  /** `x` deletes like `d` but leaves the clipboard alone, so deleting a stray character never loses a copied URL. */
  private operate(operator: Operator | "x", range: Range, before: Snapshot): void {
    if (operator !== "x") {
      const text = rangeText(before.lines, range);
      if (text !== "") this.copy(text);
    }
    if (operator === "y") {
      this.setCursor(yankCursor(before.lines, before.cursor, range, this.units));
      return;
    }
    const after = deleteRange(before.lines, range, operator === "c", this.units);
    const saved = this.saved(before);
    const trigger = Reflect.get(this, "removedTrigger") as RemovedTrigger | undefined;
    const isAfterPath =
      trigger !== undefined &&
      !range.linewise &&
      range.start.line === trigger.line &&
      range.start.col >= trigger.col + trigger.inserted.length;
    if (operator === "c") {
      this.write(after);
      this.startInsert(saved);
    } else {
      this.change(saved, after);
    }
    // Deleting a typo after an accepted path leaves the path in place, so completion can continue in it.
    if (isAfterPath) Reflect.set(this, "removedTrigger", trigger);
  }

  private putClipboard(before: boolean): void {
    this.queued = [];
    void this.clipboardWrite
      .then(() => readClipboard(this.lastPut))
      .then((text) => {
        const current = this.saved();
        this.change(current, put(current.lines, current.cursor, text, before, this.units));
      })
      .finally(() => {
        const queued = this.queued ?? [];
        this.queued = undefined;
        for (const data of queued) this.handleInput(data);
      });
  }

  private copy(text: string): void {
    const full = expandPastes(text, readPastes(this) as ReadonlyMap<number, string>);
    this.lastPut = full;
    // The fallback register above already holds the text, so a failed system copy loses nothing `p` needs.
    this.clipboardWrite = this.clipboardWrite.then(() => copyToClipboard(full)).catch(() => undefined);
  }

  /** Enter INSERT. `before` is the buffer before the command that entered it, so `c`/`o` + typing undo as one. */
  private startInsert(before: Saved, cursor?: Pos): void {
    this.insertStart = before;
    this.mode = "insert";
    if (cursor) this.setCursor(cursor);
  }

  private change(before: Saved, after: Snapshot): void {
    if (this.undoHistory.record(before, { ...before, ...after })) this.write(after);
  }

  private restore(saved: Saved | undefined): void {
    if (!saved) return;
    Reflect.set(this, "pastes", new Map(saved.pastes));
    Reflect.set(this, "pasteCounter", saved.pasteCounter);
    this.write({ lines: saved.lines, cursor: clampNormal(saved.lines, saved.cursor, this.units) });
  }

  private passToEditor(data: string): void {
    const hadText = this.getText() !== "";
    this.vertical = undefined;
    super.handleInput(data);
    const submitted = hadText && this.getText() === "" && (matchesKey(data, "enter") || this.isFollowUp(data));
    if (!submitted) return;
    this.undoHistory.clear();
    this.startInsert(EMPTY);
  }

  private snapshot(): Snapshot {
    return { lines: this.getLines(), cursor: this.getCursor() };
  }

  private saved(current = this.snapshot()): Saved {
    const pastes = new Map(readPastes(this));
    const pasteCounter = Reflect.get(this, "pasteCounter") as number;
    return { ...current, pastes, pasteCounter };
  }

  private editorState(): EditorState {
    // `supported` checked the shape at construction; pi replaces the object on submit but keeps its fields.
    return readEditorState(this) as EditorState;
  }

  private cursorLineText(): string {
    const { lines, cursorLine } = this.editorState();
    return lines[cursorLine] ?? "";
  }

  private write({ lines, cursor }: Snapshot): void {
    const state = this.editorState();
    state.lines = [...lines];
    // The `@` belongs to the old text. pi only compares text, so an equal path moved into its place would inherit it.
    Reflect.set(this, "removedTrigger", undefined);
    this.setCursor(cursor);
    this.onChange?.(this.getText());
  }

  private clampCursor(): void {
    const { lines, cursor } = this.snapshot();
    const clamped = clampNormal(lines, cursor, this.units);
    const state = this.editorState();
    state.cursorLine = clamped.line;
    state.cursorCol = clamped.col;
  }

  private setCursor(cursor: Pos): void {
    const state = this.editorState();
    state.cursorLine = cursor.line;
    state.cursorCol = cursor.col;
    this.vertical = undefined;
    // An open or pending menu was made for the old cursor; Enter would insert its item here.
    this.piCancelAutocomplete?.();
    // A jump resets the column `j`/`k` aim for, as in vim. pi keeps it in the second field after landing on a wide character.
    Reflect.set(this, "preferredVisualCol", null);
    Reflect.set(this, "snappedFromCursorCol", null);
    this.tui.requestRender();
  }

  override handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const result = super.handleMouse(event);
    // A click moves pi's cursor, even onto the clamped one we saved, so `j`/`k` must not resume the old raw cursor.
    // Pending input belongs to the old position: `df` then a click must not delete from the clicked spot.
    if (result?.handled) {
      this.vertical = undefined;
      this.dropPending();
    }
    return result;
  }

  private isVisual(): boolean {
    return this.mode === "visual" || this.mode === "vline";
  }

  override render(width: number): string[] {
    // pi or the app may change the text behind our back (history, Ctrl+C); keep the cursor on a character.
    if (this.supported && this.mode !== "insert") this.clampCursor();
    this.syncCursorShape();
    return super.render(width);
  }

  protected override renderTopBorder(width: number, hiddenLineCount: number): string {
    const border = this.supported ? topBorder(width, hiddenLineCount, this.mode) : undefined;
    return border === undefined ? super.renderTopBorder(width, hiddenLineCount) : this.borderColor(border);
  }

  private syncCursorShape(): void {
    if (!this.supported || this.retired || this.terminalStopped) return;
    const wanted = wantedShape(this.mode, this.hasFocus, this.tui.getShowHardwareCursor());
    if (wanted === DEFAULT_SHAPE) {
      this.releaseCursor();
      return;
    }
    if (wanted === this.ownedShape) return;
    this.tui.terminal.write(wanted);
    this.ownedShape = wanted;
  }

  private releaseCursor(): void {
    if (this.ownedShape === undefined) return;
    this.tui.terminal.write(DEFAULT_SHAPE);
    this.ownedShape = undefined;
  }

  // pi may still focus and render this editor after shutdown (signal quit's transcript), so it never shapes again.
  retire(): void {
    this.releaseCursor();
    this.retired = true;
    this.restoreTerminal?.();
  }
}

export default function (pi: ExtensionAPI) {
  let warned = false;
  let current: VimEditor | undefined;
  pi.on("session_shutdown", () => {
    current?.retire();
  });
  pi.on("session_start", (_event, ctx) => {
    ctx.ui.setEditorComponent((tui, theme, keybindings) => {
      // Another extension may build its editor from this factory, so retire the previous one before wrapping again.
      current?.retire();
      const selectionStyle = (text: string) => ctx.ui.theme.bg("selectedBg", text);
      const editor = new VimEditor(selectionStyle, tui, theme, keybindings);
      current = editor;
      if (!editor.supported && !warned) {
        warned = true;
        ctx.ui.notify("vim-input: pi's editor internals changed; using the stock editor", "warning");
      }
      return editor;
    });
  });
}
