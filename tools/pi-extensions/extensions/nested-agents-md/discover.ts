import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { readCandidates } from "../../src/pi-path.ts";

/** Context file names in priority order, as in pi's own discovery (resource-loader.js). */
const NAMES = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];

/** The realpath of `p`, or undefined when it cannot be resolved. */
export function realpath(p: string): string | undefined {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return undefined;
  }
}

/** The realpath of the file pi's read tool opened for a path argument: the first spelling it tries that exists. */
export function resolveReadPath(input: string, cwd: string, home: string = os.homedir()): string | undefined {
  const opened = readCandidates(input, cwd, home).find((p) => fs.lstatSync(p, { throwIfNoEntry: false }));
  return opened === undefined ? undefined : realpath(opened);
}

/** True when `target` is strictly inside `root`. Both must be absolute. */
export function isBelow(target: string, root: string): boolean {
  const rel = path.relative(root, target);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * The realpath of the first context file in `dir`, or undefined.
 * Names must match exactly: on a case-insensitive filesystem (macOS) `stat("AGENTS.md")` also finds `agents.md`.
 */
function contextFileIn(dir: string): string | undefined {
  let entries: Set<string>;
  try {
    entries = new Set(fs.readdirSync(dir));
  } catch {
    return undefined;
  }
  for (const name of NAMES) {
    if (!entries.has(name)) continue;
    const candidate = path.join(dir, name);
    // fs boundary: the entry can vanish or be unreadable between readdir and stat
    try {
      if (fs.statSync(candidate).isFile()) return fs.realpathSync.native(candidate);
    } catch {
      // missing or unreadable: try the next name
    }
  }
  return undefined;
}

/**
 * Context files in the folders from `file`'s folder up to `root` (exclusive), outermost first.
 * `file` and `root` are realpaths. `file` itself is excluded; `root` and its ancestors are never searched.
 */
export function findContextFiles(file: string, root: string): string[] {
  const found: string[] = [];
  for (let dir = path.dirname(file); isBelow(dir, root); dir = path.dirname(dir)) {
    const hit = contextFileIn(dir);
    if (hit && hit !== file) found.unshift(hit);
  }
  return found;
}

