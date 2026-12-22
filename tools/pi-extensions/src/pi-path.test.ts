import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createReadToolDefinition, type ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { readCandidates } from "./pi-path.ts";

const candidates = (input: string) => readCandidates(input, "/w", "/h\u00a0ome");

test("the path as written comes first; a leading @ and $HOME are part of the name", () => {
  assert.deepEqual(candidates("@types/g.d.ts"), ["/w/@types/g.d.ts"]);
  assert.deepEqual(candidates("$HOME/a"), ["/w/$HOME/a"]);
  assert.deepEqual(candidates("a\u00a0b"), ["/w/a\u00a0b", "/w/a b"]);
});

test("~ and file:// are placed, and only the argument's spelling is varied", () => {
  assert.deepEqual(candidates("~"), ["/h\u00a0ome"]);
  assert.deepEqual(candidates("~/a\u00a0b"), ["/h\u00a0ome/a\u00a0b", "/h\u00a0ome/a b"]);
  assert.deepEqual(candidates("file:///x/a%C2%A0b"), ["/x/a\u00a0b", "/x/a b"]);
});

test("macOS spellings follow the written one, then the same with plain spaces", () => {
  assert.deepEqual(candidates("shot 3 PM.png"), ["/w/shot 3 PM.png", "/w/shot 3\u202fPM.png"]);
  assert.deepEqual(candidates("\u00e9's\u00a0x"), [
    "/w/\u00e9's\u00a0x",
    "/w/e\u0301's\u00a0x",
    "/w/\u00e9\u2019s\u00a0x",
    "/w/e\u0301\u2019s\u00a0x",
    "/w/\u00e9's x",
    "/w/e\u0301's x",
    "/w/\u00e9\u2019s x",
    "/w/e\u0301\u2019s x",
  ]);
});

test("the installed pi's read tool opens the first candidate that exists", async () => {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-path-")));
  const inputs = ["@d/x", "a\u00a0b", "O'Neil", "shot 3 PM.png.txt", "caf\u00e9's", "x\u00a0y's 1 AM.txt"];
  const read = createReadToolDefinition(cwd);
  for (const input of inputs) {
    const targets = readCandidates(input, cwd, os.homedir());
    // Last to first, so each round adds a spelling pi must prefer over those already there.
    for (const target of targets.toReversed()) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, target);
      const expected = targets.find((each) => fs.existsSync(each))!;
      const result = await read.execute("id", { path: input }, undefined, undefined, { cwd } as ExtensionToolContext);
      const [content] = result.content;
      assert.equal(content.type === "text" && content.text, fs.readFileSync(expected, "utf8"), JSON.stringify(input));
    }
  }
  fs.rmSync(cwd, { recursive: true });
});
