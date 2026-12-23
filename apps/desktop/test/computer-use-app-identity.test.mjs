import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const { build } = createRequire(new URL("../../../packages/agent-runtime/package.json", import.meta.url))("esbuild");

async function loadIdentity(t) {
  const root = await mkdtemp(join(tmpdir(), "xueer-app-identity-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const outfile = join(root, "app-identity.mjs");
  await build({
    entryPoints: [fileURLToPath(new URL("../electron/main/computer-use/app-identity.ts", import.meta.url))],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
  });
  return import(pathToFileURL(outfile).href);
}

test("any app name resolves to generic identity tokens", async (t) => {
  const { launchMatchTokens, targetMatchesLaunch } = await loadIdentity(t);
  for (const [requested, appKey, title] of [
    ["微信", "WeChat.exe", "微信"],
    ["Notepad", "notepad.exe", "无标题 - 记事本"],
    ["C:\\Tools\\Obsidian\\Obsidian.exe", "Obsidian.exe", "笔记 - Obsidian"],
    ["https://example.com/page", "chrome.exe", "Example Domain - Google Chrome"],
  ]) {
    const tokens = launchMatchTokens(requested);
    assert.ok(tokens.length > 0, requested);
    assert.equal(
      targetMatchesLaunch({ targetId: "1", appKey, title, bounds: { x: 0, y: 0, width: 10, height: 10 } }, tokens),
      true,
      `${requested} should match ${appKey} / ${title}`,
    );
  }
});

test("shortcut scoring prefers the app and ignores uninstall helpers", async (t) => {
  const { launchMatchTokens, shortcutStemScore } = await loadIdentity(t);
  const tokens = launchMatchTokens("哔哩哔哩");
  assert.equal(shortcutStemScore("哔哩哔哩", tokens), 100);
  assert.equal(shortcutStemScore("卸载哔哩哔哩", tokens), 0);
  assert.ok(shortcutStemScore("哔哩哔哩直播姬", tokens) > 0);
  assert.equal(shortcutStemScore("完全无关", tokens), 0);
});