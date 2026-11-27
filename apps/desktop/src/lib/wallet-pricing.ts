/**
 * 钱包条价格计算。
 *
 * 价格直接从 price book 里读，单位就是人民币元 / 百万 token。
 * 不再做美元→人民币换算——主人填什么单位就是什么单位，
 * 默认值是官方人民币价。
 *
 * 高峰/空闲时段逻辑硬编码在这里（DeepSeek 的计费规则，不是价格本身）。
 */
import type { HolidayMap, ModelPriceBook, ModelPriceRow } from "@xueer/shared";

/** 运行时价格结构，单位与 price book 一致（默认人民币元 / 百万 token）。 */
export type WalletPrice = {
  cacheRead: number;
  input: number;
  output: number;
};

export type WalletPriceBook = {
  peak: WalletPrice;
  offPeak: WalletPrice;
};

/**
 * 从 model id 在 price book 里找匹配行（大小写不敏感的子串匹配）。
 * 找不到返回 undefined —— 钱包条显示「未定价」。
 */
export function lookupPriceRow(
  modelId: string | undefined,
  book: ModelPriceBook,
): ModelPriceRow | undefined {
  if (!modelId) return undefined;
  const id = modelId.toLowerCase();
  for (const row of book) {
    if (row.match.trim() === "") continue;
    if (id.includes(row.match.toLowerCase())) return row;
  }
  return undefined;
}

/**
 * 把一行 price book 数据解析成 off-peak / peak 两份运行时价格。
 * peak = offPeak × peakMultiplier（默认 2）。
 */
export function resolveWalletPriceBook(
  modelId: string | undefined,
  book: ModelPriceBook,
): WalletPriceBook | undefined {
  const row = lookupPriceRow(modelId, book);
  if (!row) return undefined;
  const offPeak: WalletPrice = {
    input: row.input,
    output: row.output,
    cacheRead: row.cacheRead,
  };
  const mult = row.peakMultiplier ?? 2;
  const peak: WalletPrice = {
    input: row.input * mult,
    output: row.output * mult,
    cacheRead: row.cacheRead * mult,
  };
  return { peak, offPeak };
}

const PEAK_WINDOWS_UTC: ReadonlyArray<readonly [number, number]> = [
  [1, 4],
  [6, 10],
];

const BOUNDARY_MINUTES_UTC: readonly number[] = PEAK_WINDOWS_UTC.flatMap(
  ([start, end]) => [start * 60, end * 60],
);

function dateKeyUTC(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * DeepSeek 高峰判断（北京时间 9:00-12:00、14:00-18:00 转 UTC）。
 *
 * 优先级：
 *   1. holidayMap 里有 → holiday 永远平峰 / workday 按时段
 *   2. 否则周六周日平峰
 *   3. 否则按时段
 */
export function isDeepSeekPeak(
  at: Date = new Date(),
  holidayMap?: HolidayMap,
): boolean {
  const kind = holidayMap?.[dateKeyUTC(at)];
  if (kind === "holiday") return false;
  if (kind === "workday") {
    // 调休补班日，按时段
    const minute = at.getUTCHours() * 60 + at.getUTCMinutes();
    return PEAK_WINDOWS_UTC.some(([s, e]) => minute >= s * 60 && minute < e * 60);
  }
  const day = at.getUTCDay();
  if (day === 0 || day === 6) return false;
  const minute = at.getUTCHours() * 60 + at.getUTCMinutes();
  return PEAK_WINDOWS_UTC.some(([s, e]) => minute >= s * 60 && minute < e * 60);
}

/** 距离下一次变价还有多少分钟。 */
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

  const daysAhead = day === 5 ? 3 : 1;
  return daysAhead * 24 * 60 + firstPeak - now;
}

export type WalletRateState = {
  peak: boolean;
  minutesUntilChange: number;
};

export function walletRateState(
  at: Date = new Date(),
  holidayMap?: HolidayMap,
): WalletRateState {
  return { peak: isDeepSeekPeak(at, holidayMap), minutesUntilChange: minutesUntilRateChange(at) };
}

export type TokenAmounts = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
};

/**
 * 单次请求费用（单位：元）。cacheRead 部分按缓存价，剩余 input 按全价。
 */
export function estimateCostYuan(usage: TokenAmounts, price: WalletPrice): number {
  const cacheRead = usage.cacheReadTokens ?? 0;
  const uncachedInput = Math.max(0, usage.inputTokens - cacheRead);
  return (
    (uncachedInput * price.input +
      cacheRead * price.cacheRead +
      usage.outputTokens * price.output) /
    1_000_000
  );
}

/**
 * Conversion for the USD figures the runtime reports. Applies to a reported
 * per-turn cost only — never to a price-book row, which is already CNY.
 */
export const USD_TO_CNY = 6.67;

/** `estimateCostUsd` 别名到 `estimateCostYuan`，兼容旧调用方。 */
export const estimateCostUsd = estimateCostYuan;

/**
 * `$0.0042` → `¥0.03`.
 *
 * A per-turn cost the runtime reports is USD at the provider's list price; this
 * converts it before formatting. A price-book row already speaks CNY, so it is
 * never passed through here. Dropping the conversion made every figure read
 * 6.67x low.
 */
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
