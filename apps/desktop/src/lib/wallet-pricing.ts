/**
 * Wallet pricing for the composer status line.
 *
 * Prices are DeepSeek's published list prices (USD per 1M tokens), verified
 * against https://api-docs.deepseek.com/quick_start/pricing on 2026-11-27:
 *
 *   deepseek-flash   cache-hit 0.003 / 0.006   cache-miss 0.15 / 0.30   output 0.60 / 1.20
 *   deepseek-v4-pro  cache-hit 0.022 / 0.044   cache-miss 0.66 / 1.32   output 1.98 / 3.96
 *   (off-peak / peak)
 *
 * Peak hours are 01:00-04:00 and 06:00-10:00 UTC, Monday through Friday,
 * excluding Chinese public holidays. Everything else — weekends, holidays, and
 * the gaps between those windows — is off-peak. The holiday exclusion is NOT
 * modelled here: the wallet would need a holiday calendar to be exact, so a
 * Chinese public holiday falling on a weekday is still shown as peak.
 *
 * Only DeepSeek rows get a price. Any other provider is reported as unpriced
 * rather than guessed at.
 */

/** USD per 1M tokens. */
export type WalletPrice = {
  cacheRead: number;
  input: number;
  output: number;
};

export type WalletPriceBook = {
  peak: WalletPrice;
  offPeak: WalletPrice;
};

export const DEEPSEEK_FLASH_PRICES: WalletPriceBook = {
  peak: { cacheRead: 0.006, input: 0.3, output: 1.2 },
  offPeak: { cacheRead: 0.003, input: 0.15, output: 0.6 },
};

export const DEEPSEEK_V4_PRO_PRICES: WalletPriceBook = {
  peak: { cacheRead: 0.044, input: 1.32, output: 3.96 },
  offPeak: { cacheRead: 0.022, input: 0.66, output: 1.98 },
};

/**
 * Fixed conversion used only to render the estimate in CNY. DeepSeek bills the
 * topped-up balance in CNY while its list prices are published in USD. The rate
 * is the one a 430-turn bill reconciliation produced, and it stays a constant
 * rather than a live quote so a currency request can never gate the status line.
 */
export const USD_TO_CNY = 6.67;

/** Price row for a model id, or undefined when the model is not priced here. */
export function deepSeekPriceBook(modelId: string | undefined): WalletPriceBook | undefined {
  if (!modelId) return undefined;
  const id = modelId.toLowerCase();
  if (id.includes("v4-pro") || id.includes("v4_pro")) return DEEPSEEK_V4_PRO_PRICES;
  if (id.includes("deepseek")) return DEEPSEEK_FLASH_PRICES;
  return undefined;
}

const PEAK_WINDOWS_UTC: ReadonlyArray<readonly [number, number]> = [
  [1, 4],
  [6, 10],
];

/** Every peak boundary as UTC minutes-from-midnight. */
const BOUNDARY_MINUTES_UTC: readonly number[] = PEAK_WINDOWS_UTC.flatMap(
  ([start, end]) => [start * 60, end * 60],
);

/** Whether `at` is inside a DeepSeek peak window (UTC weekdays only). */
export function isDeepSeekPeak(at: Date = new Date()): boolean {
  const day = at.getUTCDay();
  if (day === 0 || day === 6) return false;
  const minute = at.getUTCHours() * 60 + at.getUTCMinutes();
  return PEAK_WINDOWS_UTC.some(([start, end]) => minute >= start * 60 && minute < end * 60);
}

/**
 * Minutes until the next peak/off-peak boundary. A weekend is off-peak until
 * Monday 01:00 UTC, so the answer can exceed 24h; callers format it.
 */
export function minutesUntilRateChange(at: Date = new Date()): number {
  const now = at.getUTCHours() * 60 + at.getUTCMinutes();
  const day = at.getUTCDay();
  const firstPeak = BOUNDARY_MINUTES_UTC[0];

  if (day === 0) return 24 * 60 + firstPeak - now;
  if (day === 6) return 2 * 24 * 60 + firstPeak - now;

  let best = Number.POSITIVE_INFINITY;
  for (const boundary of BOUNDARY_MINUTES_UTC) {
    if (boundary > now) best = Math.min(best, boundary - now);
  }
  if (best !== Number.POSITIVE_INFINITY) return best;

  // Past today's last boundary: the next change is tomorrow 01:00 UTC, and a
  // Friday evening skips the weekend.
  const daysAhead = day === 5 ? 3 : 1;
  return daysAhead * 24 * 60 + firstPeak - now;
}

export type WalletRateState = {
  peak: boolean;
  minutesUntilChange: number;
};

export function walletRateState(at: Date = new Date()): WalletRateState {
  return { peak: isDeepSeekPeak(at), minutesUntilChange: minutesUntilRateChange(at) };
}

export type TokenAmounts = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
};

/**
 * Cost of one request in USD. `inputTokens` is the total prompt size as the
 * provider reports it (cached + uncached), so the cached part is charged at the
 * cache-hit rate and only the remainder at the full input rate.
 */
export function estimateCostUsd(usage: TokenAmounts, price: WalletPrice): number {
  const cacheRead = usage.cacheReadTokens ?? 0;
  const uncachedInput = Math.max(0, usage.inputTokens - cacheRead);
  return (
    (uncachedInput * price.input +
      cacheRead * price.cacheRead +
      usage.outputTokens * price.output) /
    1_000_000
  );
}

/** `$0.0042` → `¥0.03`; sub-cent amounts keep three decimals. */
export function formatCnyFromUsd(usd: number): string {
  const cny = usd * USD_TO_CNY;
  if (!Number.isFinite(cny) || cny <= 0) return "¥0";
  if (cny < 0.01) return `¥${cny.toFixed(3)}`;
  return `¥${cny.toFixed(2)}`;
}

/** `95` → `1小时35分`, `25` → `25分`, `4320` → `3天`. */
export function formatMinutes(minutes: number): string {
  const rounded = Math.max(0, Math.round(minutes));
  if (rounded < 60) return `${rounded}分`;
  if (rounded < 24 * 60) {
    const hours = Math.floor(rounded / 60);
    const rest = rounded % 60;
    return rest === 0 ? `${hours}小时` : `${hours}小时${rest}分`;
  }
  return `${Math.floor(rounded / (24 * 60))}天`;
}
