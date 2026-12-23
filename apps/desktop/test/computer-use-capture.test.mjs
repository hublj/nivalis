import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import test from "node:test";

const { build } = createRequire(new URL("../../../packages/agent-runtime/package.json", import.meta.url))(
  "esbuild",
);

async function loadCapture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pi-computer-capture-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const outfile = join(root, "capture.mjs");
  const stub = join(root, "electron-stub.mjs");
  await writeFile(
    stub,
    'export const desktopCapturer = { getSources: async () => [] };\nexport const systemPreferences = { getMediaAccessStatus: () => "not-determined" };\n',
  );
  await build({
    entryPoints: [fileURLToPath(new URL("../electron/main/computer-use/capture.ts", import.meta.url))],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    alias: { electron: stub },
  });
  return import(pathToFileURL(outfile).href);
}

test("Windows bare-HWND target ids match Electron window sources", async (t) => {
  const { captureSourceIdFor } = await loadCapture(t);
  const sources = [{ id: "window:12345:0" }, { id: "window:999:0" }];
  // Windows target ids are the decimal HWND with no colon (v1 split on ':'
  // and could never capture a window on Windows).
  assert.equal(captureSourceIdFor(sources, "12345"), "window:12345:0");
  assert.equal(captureSourceIdFor(sources, "4242:999"), "window:999:0");
  assert.equal(captureSourceIdFor(sources, "555"), undefined);
});