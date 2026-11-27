import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_MODEL_PRICES } from "@xueer/shared";
import {
  estimateCostYuan,
  formatCnyFromUsd,
  formatMinutes,
  isDeepSeekPeak,
  minutesUntilRateChange,
  resolveWalletPriceBook,
} from "../src/lib/wallet-pricing.ts";
// Peak rule: 01:00-04:00 and 06:00-10:00 UTC, Monday through Friday.

test("a weekday lunch gap is off-peak with the next boundary at 06:00 UTC", () => {
  // 2026-11-27 is a Friday. 04:41 UTC = 12:41 Beijing.
  const at = new Date("2026-11-27T04:41:00Z");
  assert.equal(isDeepSeekPeak(at), false);
  assert.equal(minutesUntilRateChange(at), 79);
});

test("a morning weekday falls inside the first peak window", () => {
  // 02:00 UTC = 10:00 Beijing, inside 01:00-04:00.
  const at = new Date("2026-11-27T02:00:00Z");
  assert.equal(isDeepSeekPeak(at), true);
  assert.equal(minutesUntilRateChange(at), 120);
});

test("the afternoon peak is recognised and ends at 10:00 UTC", () => {
  const at = new Date("2026-11-27T06:30:00Z"); // 14:30 Beijing
  assert.equal(isDeepSeekPeak(at), true);
  assert.equal(minutesUntilRateChange(at), 210);
});

test("weekends are off-peak all day", () => {
  assert.equal(isDeepSeekPeak(new Date("2026-11-28T02:00:00Z")), false); // Saturday
  assert.equal(isDeepSeekPeak(new Date("2026-11-29T07:00:00Z")), false); // Sunday
});

test("a Friday evening waits for Monday 01:00 UTC", () => {
  // Friday 2026-11-27 11:00 UTC = 19:00 Beijing. The weekend is off-peak, so
  // the next change is 62 hours away (Fri 13h + Sat 24h + Sun 24h + 1h).
  const at = new Date("2026-11-27T11:00:00Z");
  assert.equal(isDeepSeekPeak(at), false);
  assert.equal(minutesUntilRateChange(at), 62 * 60);
});

test("cost splits cached and uncached input at the given unit rate", () => {
  // Flash off-peak in the default book: input 1, output 4, cacheRead 0.02,
  // all CNY per 1M tokens.
  const price = { input: 1, output: 4, cacheRead: 0.02 };
  const close = (actual, expected) => {
    assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≉ ${expected}`);
  };
  // 1M uncached input at 1.
  close(estimateCostYuan({ inputTokens: 1_000_000, outputTokens: 0 }, price), 1);
  // 1M cached input at 0.02.
  close(
    estimateCostYuan({ inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 1_000_000 }, price),
    0.02,
  );
  // Half cached, half not: 0.5 + 0.01.
  close(
    estimateCostYuan({ inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 500_000 }, price),
    0.51,
  );
});

test("only DeepSeek model ids resolve to a price row", () => {
  const book = DEFAULT_MODEL_PRICES;
  assert.ok(resolveWalletPriceBook("deepseek-flash", book));
  assert.ok(resolveWalletPriceBook("deepseek-v4-pro", book));
  assert.equal(resolveWalletPriceBook("sensenova-6.8-flash-lite", book), undefined);
  assert.equal(resolveWalletPriceBook(undefined, book), undefined);
});

test("currency and duration formatting stay compact", () => {
  assert.equal(formatCnyFromUsd(0.0042), "¥0.03");
  assert.equal(formatCnyFromUsd(0), "¥0");
  assert.equal(formatMinutes(25), "25分");
  assert.equal(formatMinutes(79), "1小时19分");
  assert.equal(formatMinutes(4320), "3天");
});
