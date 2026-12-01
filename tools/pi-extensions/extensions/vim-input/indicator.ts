export type Mode = "insert" | "normal" | "visual" | "vline";

const LABELS: Record<Mode, string> = { insert: " INSERT ", normal: " NORMAL ", visual: " VISUAL ", vline: " V-LINE " };
const LEAD = "──";

/**
 * The editor's top border with the mode label near its left: `── NORMAL ─────`. When rows are hidden above, pi's
 * `↑ N more` indicator stays centred, or moves right of the label when the centre would overlap it, and is dropped
 * when both do not fit. Undefined when even the label does not fit; the caller then draws pi's stock border.
 */
export function topBorder(width: number, hiddenAbove: number, mode: Mode): string | undefined {
  const head = LEAD + LABELS[mode];
  if (width < head.length) return undefined;
  const plain = head + "─".repeat(width - head.length);
  if (hiddenAbove === 0) return plain;
  const more = ` ↑ ${hiddenAbove} more `;
  const start = Math.max(Math.floor((width - more.length) / 2), head.length + 1);
  if (start + more.length > width) return plain;
  return head + "─".repeat(start - head.length) + more + "─".repeat(width - start - more.length);
}

const BAR = "\x1b[6 q";
const BLOCK = "\x1b[2 q";
export const DEFAULT_SHAPE = "\x1b[0 q";

export function wantedShape(mode: Mode, focused: boolean, hardwareCursor: boolean): string {
  if (!focused || !hardwareCursor) return DEFAULT_SHAPE;
  return mode === "insert" ? BAR : BLOCK;
}
