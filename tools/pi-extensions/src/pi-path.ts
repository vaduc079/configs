import path from "node:path";
import { fileURLToPath } from "node:url";

const UNICODE_SPACES = /[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g;

/**
 * The absolute paths pi's file tools may open for a path argument, in the order pi tries them; the first is the path
 * as written, the only one `write` uses. Follows `readCandidates` in pi's dist/core/tools/path-utils.js, which pi does
 * not export. Only the argument's own spelling is varied, never the cwd or home folder it is placed in.
 */
export function readCandidates(input: string, cwd: string, home: string): string[] {
  const written = input.startsWith("file://") ? fileURLToPath(input) : input;
  const spellings = [written, written.replace(UNICODE_SPACES, " ")].flatMap(macVariants);
  return [...new Set(spellings.map((spelling) => path.resolve(cwd, expandTilde(spelling, home))))];
}

function expandTilde(p: string, home: string): string {
  if (p === "~") return home;
  return p.startsWith("~/") ? path.join(home, p.slice(2)) : p;
}

/** The spellings macOS gives names that are usually typed otherwise: U+202F before AM/PM, NFD accents, a curly apostrophe. */
function macVariants(p: string): string[] {
  const decomposed = p.normalize("NFD");
  return [p, p.replace(/ (AM|PM)\./gi, "\u202f$1."), decomposed, p.replace(/'/g, "\u2019"), decomposed.replace(/'/g, "\u2019")];
}
