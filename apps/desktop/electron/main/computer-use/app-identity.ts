import type { ComputerTarget } from "@xueer/shared";

/**
 * Colloquial names that cannot be derived from an executable or window title.
 * Everything else is resolved generically from the requested name, path, or
 * URL, so any installed application works without a per-app branch.
 */
const APP_ALIASES: Record<string, readonly string[]> = {
  "b站": ["bilibili", "哔哩哔哩"],
  bilibili: ["bilibili", "哔哩哔哩"],
  "哔哩哔哩": ["bilibili", "哔哩哔哩"],
  "哔哩": ["bilibili", "哔哩哔哩"],
  wx: ["wechat", "微信"],
  "微信": ["wechat", "微信"],
  "网易云": ["cloudmusic", "网易云音乐"],
  "网易云音乐": ["cloudmusic", "网易云音乐"],
};

/** Shortcut names that are helpers around an app, not the app itself. */
const NON_APP_SHORTCUT = /^(卸载|uninstall|remove|帮助|help|官网|website|readme|更新|update|修复|repair)/i;

function isUrlLike(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(value) || /^mailto:/i.test(value);
}

/** Generic identity tokens for an app name, executable/path, or URL. */
export function launchMatchTokens(spec: string | undefined): string[] {
  if (!spec) return [];
  const raw = spec.trim().toLowerCase();
  if (!raw) return [];

  const tokens = new Set<string>();
  const add = (value: string) => {
    const cleaned = value.trim().toLowerCase();
    if (cleaned.length >= 2) tokens.add(cleaned);
  };
  const addAliases = (value: string) => {
    for (const alias of APP_ALIASES[value] ?? []) add(alias);
  };

  add(raw);
  addAliases(raw);

  if (isUrlLike(raw)) {
    try {
      const parsed = new URL(raw);
      add(parsed.hostname);
      for (const label of parsed.hostname.split(".")) {
        add(label);
        addAliases(label);
      }
    } catch {
      // A malformed URL still falls through to the raw text tokens.
    }
  }

  const base = raw.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? raw;
  const stem = base.replace(/\.[a-z0-9]{1,5}$/i, "");
  add(stem);
  addAliases(stem);

  for (const part of `${raw} ${stem}`.split(/[^a-z0-9\u4e00-\u9fff]+/i)) {
    if (part.length >= 2) {
      add(part);
      addAliases(part);
    }
  }
  return [...tokens];
}

export function targetMatchesLaunch(target: ComputerTarget, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return false;
  const haystack = `${target.appKey} ${target.title}`.toLowerCase();
  return tokens.some((token) => haystack.includes(token));
}

/**
 * How well a Start Menu shortcut stem matches the launch request. Higher is
 * better; 0 means no match or a helper shortcut such as an uninstaller.
 */
export function shortcutStemScore(stem: string, tokens: readonly string[]): number {
  const normalized = stem.trim().toLowerCase();
  if (!normalized || NON_APP_SHORTCUT.test(normalized)) return 0;
  let best = 0;
  for (const token of tokens) {
    if (normalized === token) best = Math.max(best, 100);
    else if (normalized.startsWith(token) || token.startsWith(normalized)) best = Math.max(best, 85);
    else if (normalized.includes(token)) best = Math.max(best, 70);
    else if (token.includes(normalized) && normalized.length >= 2) best = Math.max(best, 55);
  }
  return best;
}

export function isUrlLikeTarget(value: string): boolean {
  return isUrlLike(value);
}