import { spawn } from "node:child_process";
import process from "node:process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const forwardedArgs = process.argv.slice(2);

const hostTarget =
  process.platform === "win32"
    ? "win"
    : process.platform === "darwin"
      ? "mac"
      : "linux";
const requestedTarget = ["linux", "mac", "win"].includes(forwardedArgs[0])
  ? forwardedArgs.shift()
  : undefined;
const target = requestedTarget ?? hostTarget;

if (!["linux", "mac", "win"].includes(target)) {
  throw new Error(`Unsupported desktop release target: ${target}`);
}

const pnpmCommand = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/**
 * The renderer imports the compiled `APP_VERSION` from `packages/shared/dist`,
 * not from `src`. Editing the source without rebuilding `@xueer/shared` ships
 * an installer whose About surface still shows the previous version, while
 * every source file and `package.json` look correct. Fail before packaging
 * rather than trust that the rebuild happened.
 */
function assertVersionConstants() {
  const readVersion = (relPath, pattern) => {
    const file = path.join(repoRoot, relPath);
    if (!fs.existsSync(file)) return undefined;
    return fs.readFileSync(file, "utf8").match(pattern)?.[1];
  };

  const desktopVersion = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "apps/desktop/package.json"), "utf8"),
  ).version;
  const sourceVersion = readVersion(
    "packages/shared/src/protocol.ts",
    /export const APP_VERSION = "([^"]+)"/,
  );
  const compiledVersion = readVersion(
    "packages/shared/dist/protocol.js",
    /export const APP_VERSION = "([^"]+)"/,
  );

  if (sourceVersion !== desktopVersion) {
    throw new Error(
      `packages/shared/src/protocol.ts APP_VERSION is ${sourceVersion ?? "missing"} but ` +
        `apps/desktop/package.json is ${desktopVersion}. Align them before packaging.`,
    );
  }
  if (!compiledVersion) {
    throw new Error(
      "packages/shared/dist/protocol.js is missing. Run `pnpm build:js` before packaging.",
    );
  }
  if (compiledVersion !== sourceVersion) {
    throw new Error(
      `packages/shared/dist/protocol.js still declares ${compiledVersion} while src declares ` +
        `${sourceVersion}. Run \`pnpm build:js\` before packaging, or the installed app will ` +
        `show version ${compiledVersion}.`,
    );
  }
}

assertVersionConstants();

// Always start from a clean release directory so no stale half-built
// artifacts accumulate from a previous interrupted build.
const releaseDir = path.resolve(process.cwd(), "release");
if (fs.existsSync(releaseDir)) {
  fs.rmSync(releaseDir, { recursive: true, force: true });
}

function runBuilder(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(pnpmCommand, ["exec", "electron-builder", ...args], {
      // Windows exposes pnpm as a .cmd shim. Launch it through the shell so
      // Node can start the shim consistently on the hosted Windows runner.
      shell: process.platform === "win32",
      stdio: "inherit",
    });

    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(
        new Error(
          `electron-builder ${target} target failed with ${
            code === null ? `signal ${signal ?? "unknown"}` : `exit code ${code}`
          }`,
        ),
      );
    });
  });
}

if (target === "win") {
  await runBuilder([
    "--win",
    "nsis",
    "--publish",
    "never",
    ...forwardedArgs,
    "-c.extraMetadata.piDistribution=installed",
  ]);
  await runBuilder([
    "--win",
    "zip",
    "--publish",
    "never",
    ...forwardedArgs,
    "-c.extraMetadata.piDistribution=zip",
  ]);
  await runBuilder([
    "--win",
    "portable",
    "--publish",
    "never",
    ...forwardedArgs,
    "-c.extraMetadata.piDistribution=portable",
  ]);
} else {
  await runBuilder([
    `--${target}`,
    "--publish",
    "never",
    ...forwardedArgs,
  ]);
}

// Always leave only final deliverables. electron-builder leaves scaffolding
// (win-unpacked, builder-debug.yml, latest.yml, *.blockmap) behind — strip it.
const cleanups = [
  "win-unpacked",
  "win-unpacked.tmp",
  "builder-debug.yml",
  "latest.yml",
  // .blockmap files sit next to the .exe deliverables with no user value.
  ...fs.readdirSync(releaseDir).filter((f) => f.endsWith(".blockmap")),
];
for (const name of cleanups) {
  const p = path.join(releaseDir, name);
  if (fs.existsSync(p)) {
    fs.rmSync(p, { recursive: true, force: true });
  }
}
