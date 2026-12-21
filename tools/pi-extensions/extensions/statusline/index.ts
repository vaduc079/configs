import fs from "node:fs";
import path from "node:path";
import { type ExtensionAPI, type ExtensionContext, SettingsManager, type Theme, type ThemeColor } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { configFile, readConfig } from "../../src/config.ts";
import { LINES_STATUS_PREFIX, STATUS_LINE_CLICK, type StatusLineClick } from "../../src/status.ts";

const SEP = " · ";
const SECTIONS = ["model", "dir", "branch", "context", "usage", "cache"] as const;
type Section = (typeof SECTIONS)[number];

type Limit = { utilization: number; resetAt: number };
type Limits = { fiveHour?: Limit; sevenDay?: Limit; status?: string };
// LiteLLM reports dollars spent by the virtual key, not a usage window. maxBudget is sent only when the key has one.
type Spend = { provider: string; spend: number; maxBudget?: number };

const THINKING_COLOR: Record<string, ThemeColor> = {
  off: "thinkingOff",
  minimal: "thinkingMinimal",
  low: "thinkingLow",
  medium: "thinkingMedium",
  high: "thinkingHigh",
  xhigh: "thinkingXhigh",
  max: "thinkingMax",
};

function isSection(value: unknown): value is Section {
  return SECTIONS.includes(value as Section);
}

function loadHidden(file: string): Set<Section> {
  const config = readConfig(file) as { hidden?: unknown } | null | undefined;
  if (config === undefined) return new Set();
  const hidden = config?.hidden;
  if (!Array.isArray(hidden) || !hidden.every(isSection)) {
    throw new Error(`${file}: "hidden" must be an array of ${SECTIONS.join(", ")}.`);
  }
  return new Set(hidden);
}

// 5h window: hours, then minutes. 7d window: days, then hours, then minutes.
function formatCountdown(resetAt: number, useDays: boolean): string {
  const seconds = Math.max(0, resetAt - Date.now() / 1000);
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds / 3600);
  if (useDays && days >= 1) return `${days}d`;
  if (hours >= 1) return `${hours}h`;
  return `${Math.floor(seconds / 60)}m`;
}

function parseLimit(headers: Record<string, string>, window: "5h" | "7d"): Limit | undefined {
  const utilization = Number(headers[`anthropic-ratelimit-unified-${window}-utilization`]);
  const resetAt = Number(headers[`anthropic-ratelimit-unified-${window}-reset`]);
  if (!Number.isFinite(utilization) || !Number.isFinite(resetAt)) return undefined;
  return { utilization, resetAt };
}

function renderModel(ctx: ExtensionContext, thinking: string, theme: Theme): string {
  const model = ctx.model;
  if (!model) return theme.fg("dim", "no model");
  // No theme color is bright magenta, so use the terminal's palette color 13 directly.
  const name = `\x1b[38;5;13m${model.name.replace(/^Claude /, "")}\x1b[39m`;
  if (!model.reasoning) return name;
  return `${name}${theme.fg("dim", SEP)}${theme.fg(THINKING_COLOR[thinking] ?? "muted", thinking)}`;
}

// Percent of the way to auto-compaction, which pi triggers once tokens exceed contextWindow - reserveTokens.
// With auto-compaction off, percent of the whole window.
function renderContext(ctx: ExtensionContext, pi: ExtensionAPI, theme: Theme): string | undefined {
  const usage = ctx.getContextUsage();
  if (!usage || !ctx.model) return undefined;
  if (usage.tokens === null) return `${theme.fg("muted", "ctx")} ?`;
  // pi resolves per-model reserveTokens overrides in SettingsManager and does not export the resolver.
  const compaction = SettingsManager.inMemory(pi.getSettings()).getCompactionSettings(ctx.model);
  const limit = compaction.enabled ? usage.contextWindow - compaction.reserveTokens : usage.contextWindow;
  // A reserve at least the window's size leaves no room before compaction, so show it as full.
  const pct = limit > 0 ? Math.round((usage.tokens / limit) * 100) : 100;
  const text = `${pct}%`;
  const colored = pct >= 90 ? theme.fg("error", text) : pct >= 70 ? theme.fg("warning", text) : text;
  return `${theme.fg("muted", "ctx")} ${colored}`;
}

// Cache hit rate of the latest response on the current branch, computed like pi's built-in footer:
// cacheRead / (input + cacheRead + cacheWrite). Responses with no prompt tokens (e.g. aborted) are skipped.
function renderCacheHit(ctx: ExtensionContext, theme: Theme): string | undefined {
  let entry = ctx.sessionManager.getLeafEntry();
  while (entry) {
    if (entry.type === "message" && entry.message.role === "assistant") {
      const { input, cacheRead, cacheWrite } = entry.message.usage;
      const promptTokens = input + cacheRead + cacheWrite;
      if (promptTokens > 0) {
        const hit = Math.round((cacheRead / promptTokens) * 100);
        const color = hit < 50 ? "error" : hit < 80 ? "warning" : "muted";
        return theme.fg(color, `cache ${hit}%`);
      }
    }
    entry = entry.parentId ? ctx.sessionManager.getEntry(entry.parentId) : undefined;
  }
  return undefined;
}

function renderLimits(limits: Limits, theme: Theme): string | undefined {
  const { fiveHour, sevenDay } = limits;
  if (!fiveHour || !sevenDay) return undefined;
  // Status is allowed, allowed_warning (nearing a limit), or rejected; only rejected means blocked.
  const blocked = limits.status === "rejected";
  const part = (limit: Limit, useDays: boolean) => {
    const left = Math.round(100 - limit.utilization * 100);
    const low = blocked || left < 25;
    const pct = low ? theme.fg(blocked || left < 10 ? "error" : "warning", `${left}%`) : `${left}%`;
    return `${theme.fg("muted", formatCountdown(limit.resetAt, useDays))} ${pct}`;
  };
  return `${part(fiveHour, false)}${theme.fg("dim", SEP)}${part(sevenDay, true)}`;
}

// x-litellm-key-spend is the key's total before this request, so it trails by one call.
function parseSpend(headers: Record<string, string>, provider: string): Spend | undefined {
  const spend = Number(headers["x-litellm-key-spend"]);
  if (!Number.isFinite(spend)) return undefined;
  const maxBudget = Number(headers["x-litellm-key-max-budget"]);
  return { provider, spend, maxBudget: Number.isFinite(maxBudget) && maxBudget > 0 ? maxBudget : undefined };
}

// pi's estimate from the prices in models.json, summed over every branch since abandoned branches were billed too.
// The key total moves too slowly to show what one session costs.
function sessionCost(ctx: ExtensionContext, provider: string): number {
  let total = 0;
  for (const entry of ctx.sessionManager.getEntries()) {
    if (entry.type === "message" && entry.message.role === "assistant" && entry.message.provider === provider) {
      total += entry.message.usage.cost.total;
    }
  }
  return total;
}

function renderSpend(spend: Spend, sessionTotal: number, theme: Theme): string {
  const session = theme.fg("dim", ` (+$${sessionTotal.toFixed(2)})`);
  if (spend.maxBudget === undefined) return theme.fg("muted", `$${spend.spend.toFixed(2)}`) + session;
  const left = 1 - spend.spend / spend.maxBudget;
  const color = left < 0.1 ? "error" : left < 0.25 ? "warning" : "muted";
  return theme.fg(color, `$${spend.spend.toFixed(2)}/$${spend.maxBudget.toFixed(2)}`) + session;
}

export default function (pi: ExtensionAPI) {
  let limits: Limits = {};
  let spend: Spend | undefined;
  let requestRender: (() => void) | undefined;
  const rerender = () => requestRender?.();
  const file = configFile("statusline");
  let hidden = loadHidden(file);
  const show = (section: Section) => !hidden.has(section);

  pi.registerCommand("statusline", {
    description: `Toggle a status line section: ${SECTIONS.join(", ")}`,
    getArgumentCompletions: (prefix) =>
      SECTIONS.filter((s) => s.startsWith(prefix.trim())).map((s) => ({ value: s, label: `${s} (${show(s) ? "shown" : "hidden"})` })),
    handler: async (args, ctx) => {
      const arg = args.trim();
      if (!arg) return ctx.ui.notify(SECTIONS.map((s) => `${s}: ${show(s) ? "shown" : "hidden"}`).join(", "), "info");
      if (!isSection(arg)) return ctx.ui.notify(`Usage: /statusline <${SECTIONS.join("|")}>`, "error");
      // Start from the file, not memory, so a toggle made in another pi session is kept.
      const next = loadHidden(file);
      if (next.has(arg)) next.delete(arg);
      else next.add(arg);
      fs.writeFileSync(file, `${JSON.stringify({ hidden: SECTIONS.filter((s) => next.has(s)) }, null, 2)}\n`);
      hidden = next;
      rerender();
    },
  });

  pi.on("after_provider_response", (event, ctx) => {
    const provider = ctx.model?.provider;
    const headers = event.headers;
    const litellmSpend = provider ? parseSpend(headers, provider) : undefined;
    if (litellmSpend) {
      spend = litellmSpend;
      rerender();
      return;
    }
    if (provider !== "anthropic") return;
    const fiveHour = parseLimit(headers, "5h");
    const sevenDay = parseLimit(headers, "7d");
    if (!fiveHour && !sevenDay) return;
    limits = { fiveHour, sevenDay, status: headers["anthropic-ratelimit-unified-status"] };
    rerender();
  });

  pi.on("model_select", rerender);
  pi.on("thinking_level_select", rerender);
  pi.on("turn_end", rerender);
  pi.on("message_end", rerender);
  pi.on("agent_end", rerender);
  pi.on("session_tree", rerender);

  pi.on("session_start", (_event, ctx) => {
    if (!ctx.hasUI) return;
    ctx.ui.setFooter((tui, theme, footerData) => {
      requestRender = () => tui.requestRender();
      const unsubscribe = footerData.onBranchChange(() => tui.requestRender());
      // The `lines:` status line drawn on each footer row below the status line, as last rendered.
      let rows: StatusLineClick[] = [];
      return {
        dispose() {
          unsubscribe();
          requestRender = undefined;
        },
        invalidate() { },
        // pi sends mouse events only in fullscreen mode; `y` counts from the footer's first row, the status line.
        handleMouse(event) {
          const isLeftClick = event.type === "click" && event.button === "left";
          const row = rows[event.y - 1] as StatusLineClick | undefined;
          if (!isLeftClick || !row) return undefined;
          pi.events.emit(STATUS_LINE_CLICK, row);
          return { handled: true };
        },
        render(width: number): string[] {
          const branch = footerData.getGitBranch();
          const statuses = [...footerData.getExtensionStatuses()];
          const inline = statuses.filter(([key]) => !key.startsWith(LINES_STATUS_PREFIX)).map(([, text]) => text);
          const lineStatuses = statuses.filter(([key]) => key.startsWith(LINES_STATUS_PREFIX)).map(([key, text]) => ({ key, lines: text.split("\n") }));
          rows = lineStatuses.flatMap(({ key, lines }) => lines.map((_, line) => ({ key, line })));
          const below = lineStatuses.flatMap(({ lines }) => lines).map((line) => truncateToWidth(line, width));
          const provider = ctx.model?.provider;
          const parts = [
            show("model") ? renderModel(ctx, pi.getThinkingLevel(), theme) : undefined,
            show("dir") ? theme.fg("success", path.basename(ctx.cwd)) : undefined,
            show("branch") && branch ? theme.fg("mdLink", branch) : undefined,
            show("context") ? renderContext(ctx, pi, theme) : undefined,
            show("usage") && provider === "anthropic" ? renderLimits(limits, theme) : undefined,
            show("usage") && spend && provider === spend.provider ? renderSpend(spend, sessionCost(ctx, spend.provider), theme) : undefined,
            ...inline,
          ].filter((part): part is string => !!part);
          const left = parts.join(theme.fg("dim", SEP));
          const right = show("cache") ? renderCacheHit(ctx, theme) : undefined;
          if (!right) return [truncateToWidth(left, width), ...below];
          // Keep the right part visible; truncate the left part to make room.
          const rightWidth = visibleWidth(right);
          const leftText = truncateToWidth(left, Math.max(0, width - rightWidth - 1));
          const gap = Math.max(1, width - visibleWidth(leftText) - rightWidth);
          return [truncateToWidth(leftText + " ".repeat(gap) + right, width), ...below];
        },
      };
    });
  });
}
