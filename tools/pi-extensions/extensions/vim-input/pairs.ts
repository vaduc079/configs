const CLOSERS: ReadonlyMap<string, string> = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
  ["'", "'"],
  ['"', '"'],
  ["`", "`"],
]);
const QUOTES = new Set(["'", '"', "`"]);
const CLOSING_BRACKETS = new Set([")", "]", "}"]);

type PairAction = { kind: "step" } | { kind: "open"; closer: string };

/** Step-over is checked first, so a second quote closes the pair instead of opening another. */
export function pairAction(line: string, col: number, key: string): PairAction | undefined {
  const next = line.charAt(col);
  const isCloser = CLOSING_BRACKETS.has(key) || QUOTES.has(key);
  if (isCloser && next === key) return { kind: "step" };
  const closer = CLOSERS.get(key);
  if (closer === undefined) return undefined;
  const roomAfter = next === "" || /\s/u.test(next) || CLOSING_BRACKETS.has(next);
  // `/v`, not `/u`: on Node 26's V8, a `/u` character class misses letters and digits outside the BMP.
  const quoteAfterWord = QUOTES.has(key) && /[\p{L}\p{N}]$/v.test(line.slice(0, col));
  return roomAfter && !quoteAfterWord ? { kind: "open", closer } : undefined;
}

export function insideEmptyPair(line: string, col: number): boolean {
  const closer = CLOSERS.get(line.charAt(col - 1));
  return closer !== undefined && line.charAt(col) === closer;
}
