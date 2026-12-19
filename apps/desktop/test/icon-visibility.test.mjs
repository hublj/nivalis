/**
 * Regression coverage for the icon resources that Windows and macOS actually
 * draw.
 *
 * v1.3.2 replaced the artwork with a light tile whose mark sat within a few
 * luminance steps of the tile itself. The packaged executable therefore showed
 * as a blank white square in the Windows taskbar, and the macOS menu bar
 * template became the whole opaque tile. These tests read the real pixels so
 * that neither failure can come back unnoticed.
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  contrastStats,
  decodePng,
  luminance,
  luminanceRange,
  readIcoEntries,
} from "./helpers/png-pixels.mjs";

const buildUrl = new URL("../build/", import.meta.url);

const brandSource = decodePng(
  await readFile(new URL("icon_1024.png", buildUrl)),
);
const windowsIcon = await readFile(new URL("icon.ico", buildUrl));
const trayTemplate = decodePng(
  await readFile(new URL("tray-icon-mac.png", buildUrl)),
);

/** Opaque pixels of a decoded image, as luminance values. */
function opaqueLuminance(image) {
  const values = [];
  for (let i = 0; i < image.data.length; i += 4) {
    if (image.data[i + 3] > 200) values.push(luminance(image.data, i));
  }
  return values;
}

test("brand artwork keeps the mark darker than its tile", () => {
  assert.equal(brandSource.width, 1024);
  assert.equal(brandSource.height, 1024);
  const stats = contrastStats(brandSource);
  assert.ok(stats.tileCount > 0, "artwork must contain the light tile");
  assert.ok(stats.markCount > 0, "artwork must contain a mark");
  assert.ok(
    stats.tileMean > 230,
    `tile must stay light, got mean ${stats.tileMean.toFixed(0)}`,
  );
  assert.ok(
    stats.markMean < 180,
    `mark must read as ink, not as texture, got mean ${stats.markMean.toFixed(0)}`,
  );
  assert.ok(
    stats.markMin < 120,
    `mark must be visibly darker than the tile, got min ${stats.markMin.toFixed(0)}`,
  );
});

test("Windows icon ships every taskbar size", () => {
  const sizes = readIcoEntries(windowsIcon)
    .map((entry) => entry.width)
    .sort((a, b) => a - b);
  assert.deepEqual(sizes, [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]);
});

test("every Windows icon size draws a visible mark", () => {
  for (const entry of readIcoEntries(windowsIcon)) {
    const image = decodePng(entry.payload);
    assert.equal(image.width, entry.width);
    const values = opaqueLuminance(image);
    assert.ok(values.length > 0, `${entry.width}px entry must be opaque`);
    const { min: darkest, max: brightest } = luminanceRange(values);
    assert.ok(
      values.some((value) => value > 236),
      `${entry.width}px entry must keep the light tile`,
    );
    assert.ok(
      brightest - darkest > 100,
      `${entry.width}px entry has too little contrast`,
    );
    assert.ok(
      darkest < 170,
      `${entry.width}px entry is a blank tile, darkest pixel ${darkest.toFixed(0)}`,
    );
  }
});

test("macOS tray template drops the light tile", () => {
  const { width, height, data } = trayTemplate;
  const alphaAt = (x, y) => data[(y * width + x) * 4 + 3];
  for (const [x, y] of [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
  ]) {
    assert.equal(alphaAt(x, y), 0, `corner ${x},${y} must be transparent`);
  }
  const coverage = opaqueLuminance(trayTemplate).length / (width * height);
  assert.ok(
    coverage < 0.25,
    `template must not be the whole tile, coverage ${(coverage * 100).toFixed(1)}%`,
  );
  assert.ok(coverage > 0.01, "template must carry a mark");
});
