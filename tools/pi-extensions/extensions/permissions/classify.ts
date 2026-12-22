import { globSync, statSync } from "node:fs";
import path from "node:path";
import { readCandidates } from "../../src/pi-path.ts";
import { expandHome } from "./rules.ts";
import type { Check, Location, ShellParse } from "./types.ts";

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function field(input: unknown, key: string): string {
  return input !== null && typeof input === "object" ? str((input as Record<string, unknown>)[key]) : "";
}

function absolute(p: string, loc: Location): string {
  return path.resolve(loc.cwd, expandHome(p, loc.home));
}

function isDirectory(abs: string): boolean {
  try {
    return statSync(abs).isDirectory();
  } catch {
    return false; // missing path
  }
}

/** [relative-to-cwd, absolute], deduped; plus `abs/` for an existing directory so `<dir>/*` rules match the directory itself. */
function forms(abs: string, loc: Location): string[] {
  const rel = path.relative(loc.cwd, abs).split(path.sep).join("/") || ".";
  const out = [rel, abs];
  if (isDirectory(abs)) out.push(abs === "/" ? abs : abs + "/");
  return [...new Set(out)];
}

function within(abs: string, base: string): boolean {
  return abs === base || abs.startsWith(base.endsWith("/") ? base : base + "/");
}

function isOutside(abs: string, loc: Location): boolean {
  return !within(abs, loc.cwd) && !(loc.root !== undefined && within(abs, loc.root));
}

function externalCheck(abs: string): Check {
  const dir = isDirectory(abs) ? abs : path.dirname(abs);
  return { action: "external_directory", resources: [`${dir}/*`] };
}

const GLOB = /[*?[{]/;
const MAX_GLOB_MATCHES = 200;

/** The word itself plus what bash would expand it to. Never throws; no match or an error leaves the word alone. */
function expandWord(w: string, loc: Location): string[] {
  const out = [w];
  // a bash brace range ({1..100000}, {a..z}, {1..9..2}) expands to one pattern per value before globSync touches the disk, so leave it alone;
  // other `..` inside braces (`{.env,../x}`) is a path and still gets expanded
  if (!GLOB.test(w) || /\{(?:-?\d+|[A-Za-z])\.\.(?:-?\d+|[A-Za-z])(?:\.\.-?\d+)?\}/.test(w)) return out;
  // fs boundary: a bad pattern or unreadable folder keeps the literal word
  try {
    // bash 3.2 (pi's shell) has no globstar, so a run of two or more * means *; globSync would walk the whole tree
    const pattern = expandHome(w, loc.home).replace(/\*{2,}/g, "*");
    for (const m of globSync(pattern, { cwd: loc.cwd })) {
      out.push(m);
      if (out.length > MAX_GLOB_MATCHES) break;
    }
  } catch {
    // bad pattern or unreadable directory: keep the literal word only
  }
  return out;
}

/** `p`, and for a leading `$HOME` also the home path: the model may mean home, while pi opens a folder named `$HOME`. */
function homeSpellings(p: string): string[] {
  return [p, p.replace(/^\$(?:HOME|\{HOME\})(?=\/|$)/, "~")];
}

/** Every path pi's read, edit, grep, find and ls may open for `p`. */
function lookupPaths(p: string, loc: Location): string[] {
  return [...new Set(homeSpellings(p).flatMap((s) => readCandidates(s, loc.cwd, loc.home)))];
}

/** The paths `write` may create: it takes `p` as written and tries no other spelling. */
function writePaths(p: string, loc: Location): string[] {
  return [...new Set(homeSpellings(p).map((s) => readCandidates(s, loc.cwd, loc.home)[0]))];
}

function pathChecks(action: string, paths: string[], loc: Location): Check[] {
  const checks = paths.filter((abs) => isOutside(abs, loc)).map(externalCheck);
  checks.push({ action, resources: paths.flatMap((abs) => forms(abs, loc)) });
  return checks;
}

export function classify(
  toolName: string,
  input: unknown,
  loc: Location,
  parseShell: (command: string) => ShellParse,
): Check[] {
  switch (toolName) {
    case "read":
    case "grep":
    case "find":
    case "ls":
      return pathChecks("read", lookupPaths(field(input, "path"), loc), loc);
    case "write":
      return pathChecks("edit", writePaths(field(input, "path"), loc), loc);
    case "edit":
      return pathChecks("edit", lookupPaths(field(input, "path"), loc), loc);
    case "bash": {
      const parsed = parseShell(field(input, "command"));
      const checks: Check[] = [];
      for (const dir of parsed.directories) {
        const abs = absolute(dir, loc);
        if (isOutside(abs, loc)) checks.push(externalCheck(abs));
      }
      if (parsed.commands.length > 0) checks.push({ action: "shell", resources: parsed.commands });
      const resolve = (list: string[]) => [...new Set(list.flatMap((w) => expandWord(w, loc).flatMap((x) => forms(absolute(x, loc), loc))))];
      const edited = resolve(parsed.pathWords);
      const read = [...new Set([...edited, ...resolve(parsed.readPathWords)])];
      if (read.length > 0) checks.push({ action: "read", resources: read, denyOnly: true });
      if (edited.length > 0) checks.push({ action: "edit", resources: edited, denyOnly: true });
      return checks;
    }
    case "codemode":
      return [];
    default:
      return [{ action: toolName, resources: ["*"] }];
  }
}
