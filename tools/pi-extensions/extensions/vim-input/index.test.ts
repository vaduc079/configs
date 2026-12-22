import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import type { CustomEditor, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import vimInput from "./index.ts";

type EditorFactory = (tui: unknown, theme: unknown, keybindings: unknown) => CustomEditor;

/** The editor the extension gives pi, built on the installed pi's real one, so a pi upgrade that moves its internals fails here. */
function startEditor() {
  const warnings: string[] = [];
  let factory: EditorFactory | undefined;
  const ctx = {
    ui: {
      theme: { bg: (_color: string, text: string) => `<${text}>` },
      notify: (message: string) => warnings.push(message),
      setEditorComponent: (created: EditorFactory) => {
        factory = created;
      },
    },
  };
  const pi = {
    on: (event: string, handler: (event: unknown, context: unknown) => void) => {
      if (event === "session_start") handler({}, ctx);
    },
  };
  vimInput(pi as unknown as ExtensionAPI);
  const terminal = { rows: 20, columns: 40, write: () => {}, start: () => {}, stop: () => {} };
  const tui = { terminal, requestRender: () => {}, getShowHardwareCursor: () => false };
  const plain = (text: string) => text;
  const editor = factory!(tui, { borderColor: plain, selectList: {} }, { matches: () => false });
  return { editor, warnings };
}

test("the installed pi's editor has the internals vim mode needs", () => {
  assert.deepEqual(startEditor().warnings, []);
});

test("VISUAL highlights the selected rows, also when the editor is scrolled", () => {
  const { editor } = startEditor();
  editor.setText(Array.from({ length: 12 }, (_, index) => `line${index}`).join("\n"));
  editor.render(40); // scrolls to the cursor on the last line
  for (const key of ["\u001b", "V", "k"]) editor.handleInput(key);
  // oxlint-disable-next-line no-control-regex -- strips the cursor's escape codes
  const rows = editor.render(40).map((row) => row.replace(/\u001b(?:\[[\d;]*m|_[^\u0007]*\u0007)/g, "").trim());
  assert.deepEqual(rows.filter((row) => row.startsWith("<")), ["<line10>", "<line11>"]);
  assert.ok(rows.includes("line9") && !rows.includes("line0"), "scrolled: only the last rows show");
});

/** Offers `values` for any `@word`, and records the text each request saw. */
function completeWith(editor: CustomEditor, values: string[]) {
  const seen: string[] = [];
  const items = values.map((value) => ({ value: `@${value}`, label: value, trigger: "@" }));
  editor.setAutocompleteProvider({
    getSuggestions: (lines, line, col) => {
      const text = lines[line].slice(0, col);
      seen.push(text);
      const prefix = /@\S*$/.exec(text)?.[0];
      return Promise.resolve(prefix === undefined ? null : { prefix, items });
    },
    applyCompletion: (lines, line, col, item, prefix) => {
      const start = lines[line].slice(0, col - prefix.length) + item.value;
      return { lines: lines.with(line, start + lines[line].slice(col)), cursorLine: line, cursorCol: start.length };
    },
  });
  return seen;
}

const type = (editor: CustomEditor, keys: string[]) => keys.forEach((key) => editor.handleInput(key));
const MENU_DELAY_MS = 60; // pi waits 20 ms before it asks for `@` completions

for (const key of ["0", "k", "x"]) {
  test(`${key} in NORMAL closes an open completion menu`, async () => {
    const { editor } = startEditor();
    editor.setText("top\n");
    completeWith(editor, ["src/", "scripts/"]);
    type(editor, ["@", "s"]);
    await sleep(MENU_DELAY_MS);
    // The first Esc closes the INSERT menu; Tab in NORMAL opens it again.
    type(editor, ["\u001b", "\u001b", "\t"]);
    await sleep(MENU_DELAY_MS);
    assert.ok(editor.isShowingAutocomplete());
    type(editor, [key]);
    assert.ok(!editor.isShowingAutocomplete());
  });
}

test("a completion menu still on its way does not open after Esc", async () => {
  const { editor } = startEditor();
  completeWith(editor, ["src/", "scripts/"]);
  type(editor, ["@", "s", "\u001b"]);
  await sleep(MENU_DELAY_MS);
  assert.ok(!editor.isShowingAutocomplete());
});

test("completion continues in an accepted path after x deletes a typo", async () => {
  const { editor } = startEditor();
  const seen = completeWith(editor, ["src/"]);
  type(editor, ["@", "s"]);
  await sleep(MENU_DELAY_MS);
  type(editor, ["\t", "z"]);
  await sleep(MENU_DELAY_MS);
  type(editor, ["\u001b", "\u001b", "x", "A", "f"]);
  await sleep(MENU_DELAY_MS);
  assert.equal(editor.getText(), "src/f");
  assert.equal(seen.at(-1), "@src/f");
});

const removals: [string, string[]][] = [
  ["undo", ["u"]],
  ["a VISUAL delete", ["v", "0", "x"]],
];
for (const [name, keys] of removals) {
  test(`${name} of an accepted path does not pass its @ to the same text behind it`, async () => {
    const { editor } = startEditor();
    editor.setText("src/");
    const seen = completeWith(editor, ["src/"]);
    type(editor, ["\u001b", "I", "@", "s"]);
    await sleep(MENU_DELAY_MS);
    type(editor, ["\t"]);
    await sleep(MENU_DELAY_MS);
    assert.equal(editor.getText(), "src/src/");
    type(editor, ["\u001b"]);
    if (editor.isShowingAutocomplete()) type(editor, ["\u001b"]);
    type(editor, keys);
    assert.equal(editor.getText(), "src/");
    seen.length = 0;
    type(editor, ["A", "f"]);
    await sleep(MENU_DELAY_MS);
    assert.equal(editor.getText(), "src/f");
    assert.deepEqual(seen, []);
  });
}

test("a jump after moving onto a wide character resets the column k aims for", () => {
  const { editor } = startEditor();
  editor.setText("abcdef\nab\u{1f600}xyz\n123456");
  editor.render(40);
  type(editor, ["\u001b", "0", "l", "l", "l", "k", "0", "k"]);
  assert.deepEqual(editor.getCursor(), { line: 0, col: 0 });
});
